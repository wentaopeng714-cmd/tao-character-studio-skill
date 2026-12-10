#!/usr/bin/env python3
"""Validate transparent parts and render visual checks for a character rig."""
import argparse
import json
from pathlib import Path

from PIL import Image, ImageDraw, ImageOps, ImageStat, ImageChops


def inspect_png(path):
    with Image.open(path) as source:
        if source.format != "PNG":
            raise ValueError(f"{path.name}: expected a PNG")
        rgba = source.convert("RGBA")
    alpha = rgba.getchannel("A")
    visible = alpha.point(lambda value: 255 if value >= 16 else 0)
    return rgba, {"size": list(rgba.size), "alpha_min_max": list(alpha.getextrema()),
                  "visible_bounds": visible.getbbox()}


def on_background(image, color):
    backdrop = Image.new("RGBA", image.size, (*color, 255))
    backdrop.alpha_composite(image)
    return backdrop.convert("RGB")


def contact_sheet(entries, path):
    cell_w, cell_h = 252, 332
    columns = min(4, len(entries))
    rows = (len(entries) + columns - 1) // columns
    sheet = Image.new("RGB", (columns * cell_w, rows * cell_h), (233, 230, 225))
    draw = ImageDraw.Draw(sheet)
    for index, (title, image) in enumerate(entries):
        tile = image.copy().convert("RGB")
        tile.thumbnail((cell_w - 16, cell_h - 35), Image.Resampling.LANCZOS)
        x, y = index % columns * cell_w, index // columns * cell_h
        sheet.paste(tile, (x + (cell_w - tile.width) // 2, y + 7))
        draw.text((x + 8, y + cell_h - 20), title, fill=(28, 33, 34))
    sheet.save(path)


def inspect_batch(directory, out):
    paths = sorted(directory.glob("*.png"))
    if not paths:
        raise ValueError("No PNG files in the batch directory.")
    sizes, entries, info, errors = set(), [], [], []
    for index, path in enumerate(paths, 1):
        rgba, record = inspect_png(path)
        sizes.add(rgba.size)
        entries.append((f"{index:02d} / light", on_background(rgba, (249, 246, 240))))
        entries.append((f"{index:02d} / dark", on_background(rgba, (51, 58, 64))))
        info.append({"index": index, "file": path.name, **record})
        if record["visible_bounds"] is None:
            errors.append(f"{path.name}: empty layer")
    if len(sizes) != 1:
        errors.append("The plates do not share one canvas size.")
    if len(paths) > 1 and all(l["alpha_min_max"][0] == 255 for l in info):
        errors.append("Every PNG is opaque. Confirm there are separate transparent foregrounds.")
    contact_sheet(entries, out / "batch.jpg")
    return {"mode": "batch", "plates": info, "errors": errors}


def load_rig(manifest_path):
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    size = manifest["width"], manifest["height"]
    if any(type(value) is not int or value < 1 for value in size):
        raise ValueError("The rig canvas dimensions must be positive integers.")
    root = manifest_path.resolve().parent
    seen, layers, errors = set(), [], []
    for layer in manifest["layers"]:
        layer_id = layer["id"]
        if layer_id in seen:
            errors.append(f"{layer_id}: duplicate layer ID")
        seen.add(layer_id)
        file = (root / layer["file"]).resolve()
        if not file.is_relative_to(root):
            raise ValueError(f"{layer_id}: path must stay inside the rig directory")
        x, y, w, h = (layer[key] for key in ("x", "y", "w", "h"))
        if any(type(value) is not int for value in (x, y, w, h)):
            raise ValueError(f"{layer_id}: bounds must use whole pixels")
        rgba, record = inspect_png(file)
        if rgba.size != (w, h):
            errors.append(f"{layer_id}: file size differs from declared bounds")
        if min(x, y) < 0 or x + w > size[0] or y + h > size[1]:
            errors.append(f"{layer_id}: outside the declared canvas")
        if record["visible_bounds"] is None:
            errors.append(f"{layer_id}: empty layer")
        layers.append((layer, rgba, record))
    if not layers:
        raise ValueError("The manifest has no layers.")
    return size, layers, errors


def compose(size, layers, expression=None):
    result = Image.new("RGBA", size)
    for layer, rgba, _ in layers:
        visible = layer.get("visible", True)
        group, state = layer["group"], layer.get("state")
        if expression == "blink":
            if group == "eye" and state:
                visible = state == "closed"
            if group == "iris":
                visible = False
        if expression == "speak" and group == "mouth" and state:
            visible = state == "wide"
        if visible:
            result.alpha_composite(rgba, (layer["x"], layer["y"]))
    return result


def inspect_rig(manifest, out, reference):
    size, layers, errors = load_rig(manifest)
    if errors:
        return {"mode": "rig", "canvas": size, "errors": errors}
    neutral = compose(size, layers)
    if neutral.getchannel("A").getextrema()[1] == 0:
        errors.append("The default pose has no visible pixels.")
    dark = on_background(neutral, (51, 58, 64))
    light = on_background(neutral, (255, 255, 255))
    entries = [("Neutral / light", light), ("Neutral / dark", dark)]
    report = {
        "mode": "rig", "canvas": size, "layer_count": len(layers),
        "visible_by_default": sum(bool(l.get("visible", True)) for l, _, _ in layers),
        "layers": [{"id": l["id"], "group": l["group"], "state": l.get("state"), **media}
                   for l, _, media in layers],
        "errors": errors,
    }
    eye_sides = {l.get("side") for l, _, _ in layers if l["group"] == "eye" and l.get("state") == "open"}
    closed_sides = {l.get("side") for l, _, _ in layers if l["group"] == "eye" and l.get("state") == "closed"}
    if eye_sides and eye_sides <= closed_sides:
        entries.append(("Blink", on_background(compose(size, layers, "blink"), (255, 255, 255))))
    if any(l["group"] == "mouth" and l.get("state") == "wide" for l, _, _ in layers):
        entries.append(("Open mouth", on_background(compose(size, layers, "speak"), (255, 255, 255))))
    if reference:
        with Image.open(reference) as source:
            original = on_background(ImageOps.exif_transpose(source).convert("RGBA"), (255, 255, 255))
        entries.insert(0, ("Reference", original))
        if original.size == size:
            difference = ImageChops.difference(light, original)
            report["white_background_rgb_mae"] = sum(ImageStat.Stat(difference).mean) / 3
        else:
            report["reference_size"] = original.size
    neutral.save(out / "neutral.png")
    contact_sheet(entries, out / "rig.jpg")
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_subparsers(dest="mode", required=True)
    for mode in ("batch", "rig"):
        child = modes.add_parser(mode)
        child.add_argument("source", type=Path)
        child.add_argument("--out", type=Path, required=True)
        if mode == "rig":
            child.add_argument("--reference", type=Path)
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)
    try:
        report = (inspect_batch(args.source, args.out) if args.mode == "batch"
                  else inspect_rig(args.source, args.out, args.reference))
    except (OSError, ValueError, KeyError, TypeError) as exc:
        report = {"mode": args.mode, "errors": [str(exc)]}
    (args.out / "inspection.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n",
                                            encoding="utf-8")
    for error in report["errors"]:
        print(error)
    print(args.out / "inspection.json")
    return bool(report["errors"])


if __name__ == "__main__":
    raise SystemExit(main())
