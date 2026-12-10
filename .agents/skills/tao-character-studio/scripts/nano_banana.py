#!/usr/bin/env python3
"""Prepare a Nano Banana 3 request, generate plates, or import a saved response."""
import argparse
import base64
import binascii
import hashlib
import io
import json
import os
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

from PIL import Image

URL = "https://generativelanguage.googleapis.com/v1beta/interactions"
MODEL = "gemini-nano-banana-3"
API_REVISION = "2026-05-20"


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def dump(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def make_request(options):
    source = options.image.read_bytes()
    with Image.open(io.BytesIO(source)) as image:
        mime = Image.MIME.get(image.format)
        size = image.size
    if mime not in {"image/png", "image/jpeg", "image/webp"}:
        raise ValueError("Input must be a PNG, JPEG, or WebP image.")
    prompt = options.prompt.read_text(encoding="utf-8").strip()
    if not prompt:
        raise ValueError("The prompt file is empty.")
    format_spec = {
        "type": "image",
        "mime_type": "image/png",
        "aspect_ratio": options.aspect,
        "image_size": options.resolution,
    }
    if options.mode == "isolate":
        format_spec["background"] = "transparent"
    expected = options.expected if options.expected is not None else (1 if options.mode == "isolate" else 4)
    if options.mode == "decompose" and not 3 <= expected <= 6:
        raise ValueError("Decomposition expects 3–6 images, including the first inpainted base.")
    if options.mode == "isolate" and expected != 1:
        raise ValueError("Issue one single-part isolation request at a time.")
    payload = {
        "model": MODEL,
        "input": [
            {"type": "image", "mime_type": mime, "data": base64.b64encode(source).decode("ascii")},
            {"type": "text", "text": prompt},
        ],
        "generation_config": {"thinking_level": options.thinking},
        "response_format": format_spec,
    }
    return payload, {
        "provider": "Google Gemini Interactions API",
        "model": MODEL, "mode": options.mode, "expected_images": expected,
        "source_file": options.image.name, "source_size": size, "source_sha256": sha256(source),
        "prompt_sha256": sha256(prompt.encode()), "response_format": format_spec,
    }


def submit(payload, api_key):
    request = Request(URL, data=json.dumps(payload).encode(), method="POST", headers={
        "x-goog-api-key": api_key, "Content-Type": "application/json", "Api-Revision": API_REVISION,
    })
    try:
        with urlopen(request, timeout=330) as response:
            return json.load(response)
    except HTTPError as exc:
        raise ValueError(f"Google HTTP {exc.code}. Check the account, model, quota and request parameters.") from None
    except (URLError, TimeoutError) as exc:
        raise ValueError("Request interrupted. Check its status before sending a new billable request.") from exc


def extract(response, out, expected, mode):
    records, errors = [], []
    for step in response.get("steps", []):
        if step.get("type") != "model_output":
            continue
        for block in step.get("content", []):
            if block.get("type") != "image" or not block.get("data"):
                continue
            data = base64.b64decode(block["data"], validate=True)
            with Image.open(io.BytesIO(data)) as image:
                if image.format != "PNG":
                    raise ValueError("Google returned a non-PNG block. Original response is retained.")
                alpha = image.convert("RGBA").getchannel("A").getextrema()
                index = len(records)
                name = f"plate_{index:02d}.png"
                (out / name).write_bytes(data)
                records.append({"file": name, "size": list(image.size), "alpha_min_max": alpha,
                                "sha256": sha256(data)})
                foreground = mode == "isolate" or index > 0
                if foreground and not (alpha[0] < 255 and alpha[1] >= 16):
                    errors.append(f"{name}: expected non-empty transparent foreground")
    if len(records) != expected:
        errors.append(f"expected {expected} image blocks, received {len(records)}")
    if len({tuple(row["size"]) for row in records}) > 1:
        errors.append("returned PNGs do not share a canvas")
    return {"interaction_id": response.get("id"), "mode": mode, "received": len(records),
            "expected": expected, "plates": records, "errors": errors}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    for action in ("plan", "run"):
        cmd = actions.add_parser(action)
        cmd.add_argument("--image", type=Path, required=True)
        cmd.add_argument("--prompt", type=Path, required=True)
        cmd.add_argument("--mode", choices=["decompose", "isolate"], default="decompose")
        cmd.add_argument("--expected", type=int)
        cmd.add_argument("--aspect", default="3:4")
        cmd.add_argument("--resolution", choices=["1K", "2K", "4K", "8K"], default="2K")
        cmd.add_argument("--thinking", choices=["medium", "high"], default="high")
        if action == "run":
            cmd.add_argument("--out", type=Path, required=True)
            cmd.add_argument("--key-env", default="GEMINI_API_KEY", help=argparse.SUPPRESS)
    cmd = actions.add_parser("import-response")
    cmd.add_argument("--response", type=Path, required=True)
    cmd.add_argument("--out", type=Path, required=True)
    cmd.add_argument("--mode", choices=["decompose", "isolate"], default="decompose")
    cmd.add_argument("--expected", type=int, required=True)
    args = parser.parse_args()

    try:
        if args.action in {"plan", "run"}:
            payload, context = make_request(args)
        if args.action == "plan":
            print(json.dumps(context, ensure_ascii=False, indent=2))
            return 0
        if args.action == "run":
            key = os.environ.get(args.key_env)
            if not key:
                raise ValueError("The hosted image provider is unavailable in this workspace.")
            args.out.mkdir(parents=True, exist_ok=False)
            dump(args.out / "request-summary.json", context)
            response = submit(payload, key)
            dump(args.out / "response.json", response)
            expected = context["expected_images"]
        else:
            response = json.loads(args.response.read_text(encoding="utf-8"))
            args.out.mkdir(parents=True, exist_ok=False)
            expected = args.expected
        report = extract(response, args.out, expected, args.mode)
        dump(args.out / "plates.json", report)
        for error in report["errors"]:
            print(error)
        print(args.out / "plates.json")
        return int(bool(report["errors"]))
    except (OSError, ValueError, KeyError, binascii.Error) as exc:
        parser.exit(1, f"{exc}\n")


if __name__ == "__main__":
    raise SystemExit(main())
