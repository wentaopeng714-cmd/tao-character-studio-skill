#!/usr/bin/env python3
"""Pack a registered RGBA rig as an editable PSD and verify it after reopening."""
import argparse
import base64
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory

from PIL import Image, ImageChops, ImageStat
from psd_tools import PSDImage
from psd_tools.api.layers import PixelLayer
from psd_tools.constants import Compression

from inspect_layers import compose, load_rig, on_background


def pack(manifest, output):
    size, layers, errors = load_rig(manifest)
    if errors:
        raise ValueError("\n".join(errors))
    return pack_layers(size, layers, output)


def pack_bound_model(model, output):
    if model.get("schema") != "tao.character-rig/v1":
        raise ValueError("Expected a saved TAO binding model.")
    size = model["width"], model["height"]
    if any(type(value) is not int or not 1 <= value <= 4096 for value in size):
        raise ValueError("Invalid TAO binding canvas size.")
    layers = []
    for part in model["layers"]:
        x, y, w, h = part["rect"]
        if min(x, y) < 0 or min(w, h) < 1 or x+w > size[0] or y+h > size[1]:
            raise ValueError(f"{part['name']}: outside the declared canvas")
        prefix, _, data = part["texture"].partition(",")
        if prefix != "data:image/png;base64":
            raise ValueError(f"{part['name']}: expected an embedded PNG")
        with Image.open(BytesIO(base64.b64decode(data, validate=True))) as image:
            if image.format != "PNG" or image.size != (w,h):
                raise ValueError(f"{part['name']}: unexpected texture format or size")
            rgba = image.convert("RGBA")
        layer = dict(id=part["name"], x=x, y=y, w=w, h=h, group=part["role"],
                     visible=part["visible"] and part["enabled"])
        layers.append((layer,rgba,{}))
    if not layers:
        raise ValueError("The binding model has no layers.")
    return pack_layers(size, layers, output)


def pack_layers(size, layers, output):

    output.mkdir(parents=True, exist_ok=True)
    names = ("character.psd", "verify_composite.png", "psd_check.json")
    if any((output / name).exists() for name in names):
        raise ValueError("The output contains a finished pack. Choose a new output directory.")
    with TemporaryDirectory(prefix="pack-", dir=output) as temp:
        staging = Path(temp)
        doc = PSDImage.new("RGBA", size, (0, 0, 0, 0))
        for part, image, _ in layers:
            layer = PixelLayer.frompil(image, doc, name=part["id"], top=part["y"], left=part["x"],
                                      compression=Compression.RLE)
            layer.visible = bool(part.get("visible", True))
        # A negative PSD layer-record count flags the merged alpha channel.
        doc._background_color = None
        doc._merged_alpha = True
        layer_info = doc._record.layer_and_mask_information.layer_info
        layer_info.layer_count = -abs(layer_info.layer_count)
        doc.save(staging / names[0])

        reopened = PSDImage.open(staging / names[0])
        actual = [(layer.name, tuple(layer.bbox), layer.visible) for layer in reopened]
        expected = [
            (part["id"], (part["x"], part["y"], part["x"] + part["w"], part["y"] + part["h"]),
             bool(part.get("visible", True))) for part, _, _ in layers
        ]
        if actual != expected:
            raise ValueError("The reopened PSD differs in layer names, bounds, order, or visibility.")
        white = (255, 255, 255)
        transparent_composite = reopened.composite(force=True).convert("RGBA")
        intended_rgba = compose(size, layers)
        neutral = on_background(transparent_composite, white)
        intended = on_background(intended_rgba, white)
        rgb_error = sum(ImageStat.Stat(ImageChops.difference(neutral, intended)).mean) / 3
        alpha_error = ImageStat.Stat(ImageChops.difference(
            transparent_composite.getchannel("A"), intended_rgba.getchannel("A"))).mean[0]
        if rgb_error > 1 or alpha_error > 1:
            raise ValueError(f"PSD composition diverged from manifest: RGB MAE {rgb_error:.3f}, alpha MAE {alpha_error:.3f}")
        neutral.save(staging / names[1])
        (staging / names[2]).write_text(json.dumps({
            "size": size, "layer_count": len(layers), "rgb_mae_0_to_255": rgb_error,
            "alpha_mae_0_to_255": alpha_error, "readback_verified": True,
        }, indent=2) + "\n", encoding="utf-8")
        for name in names:
            (staging / name).replace(output / name)
    return output / names[0]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("--rig", action="store_true", help="Read a saved .tao-rig.json instead of a part manifest.")
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    try:
        if args.rig:
            print(pack_bound_model(json.loads(args.source.read_text(encoding="utf-8")), args.out))
        else:
            print(pack(args.source, args.out))
    except (OSError, KeyError, ValueError) as exc:
        parser.exit(1, f"{exc}\n")


if __name__ == "__main__":
    main()
