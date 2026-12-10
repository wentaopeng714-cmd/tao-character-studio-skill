#!/usr/bin/env python3
"""Build an offline, interactive motion-check page from a rig and optional speech."""
import argparse
import base64
import json
import math
import mimetypes
from pathlib import Path

from inspect_layers import compose, load_rig


def data_url(path, mime):
    return f"data:{mime};base64," + base64.b64encode(path.read_bytes()).decode("ascii")


def calculate_bounds(size, layer_images):
    foreground = [(part, image, media) for part, image, media in layer_images if part["group"] != "credit"]
    left, top, right, bottom = compose(size, foreground).getchannel("A").getbbox()
    return left, top, right - left, bottom - top


def face_bounds(layers, portrait):
    parts = [part for part, _, _ in layers if part["group"] in {"head", "eye", "mouth", "ear"}]
    if not parts:
        return portrait
    x, y = min(p["x"] for p in parts), min(p["y"] for p in parts)
    width = max(p["x"] + p["w"] for p in parts) - x
    height = max(p["y"] + p["h"] for p in parts) - y
    return x, y, width, height


def export(args):
    size, layers, errors = load_rig(args.manifest)
    if errors:
        raise ValueError("\n".join(errors))
    manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
    pivots = dict(manifest.get("pivots", {}))
    head = pivots.get("head")
    if not isinstance(head, list) or len(head) != 2 or not all(isinstance(v, (float, int)) and math.isfinite(v) for v in head):
        raise ValueError("Set the head rotation pivot in rig.json after checking the jaw and neck overlap.")
    if bool(args.audio) != bool(args.timeline) or bool(args.audio) != bool(args.envelope):
        raise ValueError("--audio, --timeline and --envelope belong to the same speech render and must be supplied together.")
    portrait = calculate_bounds(size, layers)
    face = face_bounds(layers, portrait)
    manifest_dir = args.manifest.resolve().parent
    scene = {
        "name": args.name, "width": size[0], "height": size[1], "pivots": pivots, "maxAngle": args.max_angle,
        "visibleBounds": portrait, "face": face, "audio": None, "lines": [], "fps": 30, "envelope": [],
        "closedSides": [l.get("side", "") for l, _, _ in layers if l["group"] == "eye" and l.get("state") == "closed"],
        "confusedSides": [l.get("side", "") for l, _, _ in layers if l["group"] == "brow" and l.get("state") == "confused"],
        "mouthStates": [l["state"] for l, _, _ in layers if l["group"] == "mouth" and l.get("state")],
        "layers": [{**l, "data": data_url(manifest_dir / l["file"], "image/png")} for l, _, _ in layers],
    }
    if args.audio:
        timing = json.loads(args.timeline.read_text(encoding="utf-8"))
        envelope = json.loads(args.envelope.read_text(encoding="utf-8"))["frame_envelope"]
        if (timing["frames"] != len(envelope) or not isinstance(timing["fps"], (int, float))
                or timing["fps"] <= 0 or not all(isinstance(x, (int, float)) and math.isfinite(x) for x in envelope)):
            raise ValueError("The audio timeline and the finite per-frame envelope must have the same frame count.")
        media_type = mimetypes.guess_type(args.audio)[0]
        if not media_type or not media_type.startswith("audio/"):
            raise ValueError("Use an audio file supported by the browser, e.g. WAV or MP3.")
        scene["audio"] = data_url(args.audio, media_type)
        scene["lines"], scene["fps"], scene["envelope"] = timing["lines"], timing["fps"], envelope
    template = Path(__file__).resolve().parents[1] / "assets/motion-preview.html"
    token = json.dumps(scene, ensure_ascii=False, allow_nan=False).replace("<", "\\u003c")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with args.out.open("x", encoding="utf-8") as output:
        output.write(template.read_text(encoding="utf-8").replace("__TAO_BUNDLE__", token))
    return args.out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--name", required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--max-angle", type=float, default=3.5)
    parser.add_argument("--audio", type=Path)
    parser.add_argument("--timeline", type=Path)
    parser.add_argument("--envelope", type=Path)
    args = parser.parse_args()
    if not 0 < args.max_angle <= 25:
        parser.error("The maximum roll must be between 0 and 25 degrees.")
    try:
        print(export(args))
    except (OSError, ValueError, KeyError) as exc:
        parser.exit(1, f"{exc}\n")


if __name__ == "__main__":
    main()
