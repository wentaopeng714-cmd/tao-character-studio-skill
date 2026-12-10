#!/usr/bin/env python3
"""Convert a layered PSD into a self-contained TAO 2.5D rig."""
import argparse
import base64
from dataclasses import dataclass
from io import BytesIO
import json
from pathlib import Path
import re
import unicodedata
import warnings

from PIL import Image
from psd_tools import PSDImage
from psd_tools.api.layers import PixelLayer
from arm_binding import ARM_ROLES, arm_anchors

SCHEMA = "tao.character-rig/v1"
MAX_DIMENSION = 4096
MAX_LAYER_COUNT = 160
MAX_LAYER_PIXELS = 64_000_000


@dataclass
class Part:
    name: str
    role: str
    side: str
    state: str
    rect: tuple
    image: Image.Image
    visible: bool
    enabled: bool

    def center(self, fraction=(0.5, 0.5)):
        x, y, w, h = self.rect
        return x + w * fraction[0], y + h * fraction[1]

    def alpha_band(self, fraction, radius=0.10):
        """Read the occupied contour around one vertical anchor band."""
        x, y, w, h = self.rect
        top = max(0, int(h * (fraction - radius)))
        bottom = min(h, max(top + 1, round(h * (fraction + radius))))
        alpha = self.image.getchannel("A")
        bounds = alpha.crop((0, top, w, bottom)).point(lambda a: 255 if a > 32 else 0).getbbox()
        if not bounds:
            return self.center((0.5, fraction))
        return x + (bounds[0] + bounds[2]) / 2, y + h * fraction


    def contour_center(self, position_y, near_x=None):
        """Follow the strongest row span around the neck, not its distant shoulder."""
        x, y, w, h = self.rect
        row = max(0, min(h - 1, round(position_y - y)))
        mask = self.image.getchannel("A").crop((0, row, w, row + 1))
        spans = []
        start = None
        for index, alpha in enumerate(mask.tobytes() + b"\0"):
            if alpha >= 96 and start is None:
                start = index
            elif alpha < 96 and start is not None:
                if index - start > 2:
                    spans.append((start, index))
                start = None
        if not spans:
            return self.center()[0]
        if near_x is None:
            left, right = max(spans, key=lambda span: span[1] - span[0])
        else:
            left, right = min(spans, key=lambda span: abs(x+(span[0]+span[1])/2-near_x)
                              - .25*(span[1]-span[0]))
        return x + (left + right) / 2


def classify(name):
    text = unicodedata.normalize("NFKC", name).casefold()
    words = re.findall(r"[a-z]+", text)
    compact = "".join(words)
    tokens = set(words)
    side = ""
    if tokens & {"l", "left"} or "左" in text:
        side = "L"
    elif tokens & {"r", "right"} or "右" in text:
        side = "R"
    def has(*terms):
        return any(t in tokens if t.isascii() and len(t) < 6 else t in compact or t in text for t in terms)
    state = ""
    if has("closed", "blink", "shut", "閉眼", "闭眼", "闭嘴", "閉口", "闭口", "まばたき"):
        state = "closed"
    elif has("half", "semiopen", "半开", "半闭", "半閉", "半開", "半目"):
        state = "half"
    elif has("wide", "fullopen", "大张", "全张", "全開"):
        state = "wide"
    elif has("open", "睁眼", "睜眼", "张嘴", "開口"):
        state = "open"
    elif has("confused", "angry", "疑惑", "困惑"):
        state = "confused"
    if has("credit", "watermark", "署名", "水印", "版权"):
        role = "credit"
    elif has("petal", "petals", "花瓣"):
        role = "decoration"
    elif has("background", "背景"):
        role = "background"
    elif has("glasses", "sunglasses", "eyewear", "眼镜", "眼鏡", "墨镜"):
        role = "glasses"
    elif has("earring", "earrings", "耳环", "耳飾", "イヤリング"):
        role = "earring"
    elif has("brow", "eyebrow", "eyebrows", "眉"):
        role = "brow"
        state = state or "normal"
    elif has("iris", "pupil", "瞳", "虹膜"):
        role = "iris"
    elif has("eye", "eyes", "eyelid", "sclera", "lash", "lashes", "眼", "目"):
        role = "eye"
        state = state or "open"
    elif has("mouth", "lip", "lips", "liplower", "lipupper", "嘴", "唇", "口"):
        role = "mouth"
        specials = {"round": ("round", "pucker", "嘟嘴", "圆口"), "press": ("press", "抿嘴"),
                    "frown": ("frown", "垂嘴角"), "smile": ("smile", "微笑")}
        state = state or next((name for name, aliases in specials.items() if has(*aliases)),"closed")
    elif has("hair", "bangs", "fringe", "ahoge", "髪", "髮", "头发", "長髪", "刘海", "前髪", "前发", "后发", "後髮"):
        role = "hair"
    elif has("ear", "ears", "catear", "耳"):
        role = "ear"
    elif has("neck", "脖", "颈", "頸", "首"):
        role = "neck"
    elif has("blush", "cheek", "腮红", "頬"):
        role = "feature"
    elif has("forearm", "lowerarm", "前臂", "小臂"):
        role = "forearm"
    elif has("upperarm", "上臂", "大臂"):
        role = "upper_arm"
    elif has("hand", "手掌", "手部") and not has("front", "occlusion"):
        role = "hand"
    elif has("arm", "手臂", "袖"):
        role = "arm"
    elif has("body", "torso", "arm", "hand", "clothes", "dress", "shirt", "skirt", "衣", "胴", "躯干", "身体"):
        role = "body"
    elif has("head", "face", "脸", "臉", "顔", "头部"):
        role = "face"
    elif has("nose", "鼻"):
        role = "feature"
    else:
        role = "unclassified"
    return role, side, state


def canonical_parts(document):
    width, height = document.size
    parts, skipped, unsupported_blends, pixel_count = [], [], [], 0
    for layer in document.descendants():
        if layer.is_group():
            continue
        left, top, right, bottom = layer.bbox
        x0, y0, x1, y1 = max(0, left), max(0, top), min(width, right), min(height, bottom)
        if (not isinstance(layer, PixelLayer) and layer.kind not in {"smartobject", "type", "shape"}) or x1 <= x0 or y1 <= y0:
            skipped.append(layer.name)
            continue
        pixel_count += (right - left) * (bottom - top)
        if len(parts) >= MAX_LAYER_COUNT or pixel_count > MAX_LAYER_PIXELS:
            raise ValueError("PSD 的图层超过当前处理容量。请缩小画布，或先移除与角色无关的图层。")
        if layer.blend_mode.name != "NORMAL":
            unsupported_blends.append(layer.name)
        with warnings.catch_warnings():
            warnings.filterwarnings("ignore", category=DeprecationWarning)
            if layer.has_mask() or layer.has_vector_mask() or layer.opacity != 255:
                # Composite this leaf in isolation, including its user mask, even
                # when it is an alternate hidden by default in the PSD.
                pixels = layer.composite(viewport=(x0, y0, x1, y1),
                                         layer_filter=lambda _layer: True, force=True)
            else:
                pixels = layer.topil()
                if pixels is not None:
                    pixels = pixels.crop((x0 - left, y0 - top, x1 - left, y1 - top))
        if pixels is None:
            skipped.append(layer.name)
            continue
        image = pixels.convert("RGBA")
        bounds = image.getchannel("A").getbbox()
        if not bounds:
            skipped.append(layer.name)
            continue
        cropped = image.crop(bounds)
        rect = (x0 + bounds[0], y0 + bounds[1], cropped.width, cropped.height)
        role, side, state = classify(layer.name)
        if role == "unclassified" or (role in ARM_ROLES and not side):
            ancestry = " / ".join(reversed([p.name for p in ancestors(layer)]))
            role, side, state = classify(f"{ancestry} / {layer.name}")
        if role == "unclassified" and not isinstance(layer, PixelLayer):
            role = "credit"
        if role == "unclassified" and rect[2] >= width * .96 and rect[3] >= height * .96:
            if cropped.getchannel("A").getextrema()[0] >= 250:
                role = "background"
        enabled = all(parent.visible for parent in ancestors(layer))
        parts.append(Part(layer.name, role, side, state, rect, cropped, layer.visible and enabled, enabled))
    return parts, skipped, unsupported_blends


def ancestors(layer):
    parent = layer.parent
    while parent and isinstance(parent, PSDImage) is False:
        yield parent
        parent = parent.parent


def extent(parts):
    return (
        min(p.rect[0] for p in parts), min(p.rect[1] for p in parts),
        max(p.rect[0] + p.rect[2] for p in parts), max(p.rect[1] + p.rect[3] for p in parts),
    )


def anchor_map(parts):
    skin = [p for p in parts if p.role == "face" and p.visible]
    if not skin:
        raise ValueError("找不到可见的脸底。请将脸底图层命名为 head_face、face 或 脸部，再导入。")
    face = max(skin, key=lambda p: p.rect[2] * p.rect[3])
    x, y, w, h = face.rect
    eyes = [p for p in parts if p.role == "eye" and p.state == "open" and p.visible]
    if len(eyes) > 1:
        axis_x = (min(p.center()[0] for p in eyes) + max(p.center()[0] for p in eyes)) / 2
    else:
        axis_x = x + w / 2
    for p in parts:
        if p.role in {"eye", "iris", "brow", "ear", "earring"}:
            # Geometry establishes screen-left/right regardless of source convention.
            p.side = "L" if p.center()[0] < axis_x else "R"
        elif p.role in ARM_ROLES and not p.side:
            p.side = "L" if p.center()[0] < axis_x else "R"
    neck = next((p for p in parts if p.role == "neck" and p.visible), None)
    body = next((p for p in parts if p.role == "body" and p.visible), None)
    mouth = next((p for p in parts if p.role == "mouth" and p.state == "closed" and p.visible), None)
    anchors = {}

    def add(key, label, xy, method):
        anchors[key] = {"label": label, "x": round(xy[0], 2), "y": round(xy[1], 2), "method": method}

    jaw_y = y + h * .965
    jaw_x = face.contour_center(jaw_y)
    head_base = (jaw_x, jaw_y)
    if neck:
        head_y = jaw_y + min(16, h * .047)
        neck_x = neck.contour_center(head_y)
        head_x = .13 * jaw_x + .87 * neck_x
        root_y = max(head_y + h * .07, neck.rect[1] + neck.rect[3] * .82)
        stem_y = min(root_y, neck.rect[1] + neck.rect[3] * .70)
        neck_base = (neck.contour_center(stem_y, neck_x), root_y)
        head_base = (head_x, head_y)
    else:
        neck_base = (head_base[0], head_base[1] + h * .18)
    add("head", "下颌与头部支点", head_base, "jaw-neck-contour" if neck else "face-outline")
    add("neck", "颈根过渡", neck_base, "neck-contour" if neck else "below-jaw")
    add("torso", "躯干重心", body.alpha_band(.48) if body else (axis_x, neck_base[1] + h * .35), "torso-contour" if body else "below-neck")
    for side, fraction in (("L", .30), ("R", .70)):
        iris = next((p for p in parts if p.role == "iris" and p.side == side and p.visible), None)
        eye = next((p for p in eyes if p.side == side), None)
        part = iris or eye
        add(f"eye_{side}", f"{'左' if side == 'L' else '右'}眼中心",
            part.alpha_band(.52) if part else face.center((fraction, .54)), "eye-alpha" if part else "face-proportion")
    add("mouth", "唇心", mouth.alpha_band(.50) if mouth else face.center((.52, .84)), "mouth-alpha" if mouth else "face-proportion")
    long_hair = [p for p in parts if p.role == "hair" and p.visible]
    for side, fraction in (("L", .18), ("R", .82)):
        candidates = [p for p in long_hair if p.side == side and "tail" not in p.name.casefold()]
        if not candidates:
            candidates = [p for p in long_hair if (p.center()[0] < axis_x) == (side == "L")]
        if candidates:
            root = min(candidates, key=lambda p: (p.rect[1], -p.rect[3]))
            location = root.alpha_band(.23)
        else:
            location = face.center((fraction, .12))
        add(f"hair_{side}", f"{'左' if side == 'L' else '右'}发根", location, "hair-contour" if candidates else "face-proportion")
        ear = next((p for p in parts if p.role == "ear" and p.side == side and p.visible), None)
        if ear:
            add(f"ear_{side}", f"{'左' if side == 'L' else '右'}耳根", ear.alpha_band(.78), "ear-contour")
        pendant = next((p for p in parts if p.role == "earring" and p.side == side and p.visible), None)
        if pendant:
            add(f"earring_{side}", f"{'左' if side == 'L' else '右'}耳饰挂点", pendant.alpha_band(.16), "earring-contour")
        shoulder_x = axis_x + w * (.57 if side == "R" else -.57)
        shoulder_y = neck_base[1] + h*.15
        arm = arm_anchors(parts, side, (shoulder_x,shoulder_y), w)
        if arm:
            side_label = "画面左" if side == "L" else "画面右"
            for key,label,point in zip(("shoulder","elbow","wrist"),("肩","肘","腕"),arm):
                add(f"{key}_{side}",side_label+label,point,"arm-alpha-estimate")
    return face, anchors


def make_rig(source, name):
    doc = PSDImage.open(source)
    width, height = doc.size
    if max(width, height) > MAX_DIMENSION or min(width, height) < 1:
        raise ValueError(f"PSD 画布须在 {MAX_DIMENSION}×{MAX_DIMENSION} px 内。")
    parts, skipped, blends = canonical_parts(doc)
    return bind_parts(name, doc.size, parts, skipped, blends)


def bind_parts(name, size, parts, skipped=(), blends=()):
    width, height = size
    face, anchors = anchor_map(parts)
    for anchor in anchors.values():
        anchor["x"] = max(0, min(width, anchor["x"]))
        anchor["y"] = max(0, min(height, anchor["y"]))
    head_x = face.center()[0]
    layers = []
    for index, p in enumerate(parts):
        data = BytesIO()
        p.image.save(data, format="PNG", compress_level=4)
        side = p.side or ("L" if p.center()[0] < head_x else "R")
        x, y, w, h = p.rect
        cols = min(32, max(3, round(w / 20)))
        rows = min(36, max(3, round(h / 20)))
        if p.role in {"credit", "background", "decoration"}:
            cols = rows = 1
        anchor = {"hair": f"hair_{side}", "ear": f"ear_{side}", "earring": f"earring_{side}",
                  "eye": f"eye_{side}", "iris": f"eye_{side}", "mouth": "mouth",
                  "arm": f"shoulder_{side}", "upper_arm": f"shoulder_{side}",
                  "forearm": f"elbow_{side}", "hand": f"wrist_{side}",
                  "neck": "neck", "body": "torso"}.get(p.role, "head")
        motion = "static" if p.role in {"background", "credit", "unclassified"} else p.role
        layers.append({"id": f"layer-{index+1}", "name": p.name, "role": p.role, "side": side,
                       "state": p.state, "visible": p.visible, "enabled": p.enabled,
                       "binding": {"anchor": anchor if anchor in anchors else "head", "motion": motion},
                       "rect": p.rect, "mesh": [cols, rows],
                       "texture": "data:image/png;base64," + base64.b64encode(data.getvalue()).decode("ascii")})
    include = [p for p in parts if p.visible and p.role not in {"background", "credit", "decoration"}]
    x0, y0, x1, y1 = extent(include or [face])
    family = {"torso": None, "neck": "torso", "head": "neck"}
    arms = [side for side in ("L","R") if f"wrist_{side}" in anchors]
    for side in arms:
        family.update({f"shoulder_{side}":"torso", f"elbow_{side}":f"shoulder_{side}",
                       f"wrist_{side}":f"elbow_{side}"})
    joints = {key: family.get(key, "head") for key in anchors}
    return {"schema": SCHEMA, "name": name, "joints": joints, "width": width, "height": height,
            "faceRect": face.rect, "contentRect": [x0, y0, x1-x0, y1-y0],
            "anchors": anchors, "autoAnchors": {k: dict(v) for k, v in anchors.items()}, "layers": layers,
            "report": {"skipped": skipped, "unclassified": [p.name for p in parts if p.role == "unclassified"],
                       "blendApproximations": blends,
                       "estimatedAnchors": [key for key, anchor in anchors.items() if anchor["method"] == "face-proportion"],
                       "source": "PSD auto-bind", "layerCount": len(layers), "armSides":arms}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("psd", type=Path)
    parser.add_argument("--name")
    parser.add_argument("--out", required=True, type=Path)
    args = parser.parse_args()
    try:
        rig = make_rig(args.psd, args.name or args.psd.stem)
        args.out.parent.mkdir(parents=True, exist_ok=True)
        with args.out.open("x", encoding="utf8") as stream:
            json.dump(rig, stream, ensure_ascii=False, separators=(",", ":"))
        print(f"{args.out} · {len(rig['layers'])} 层 · {len(rig['anchors'])} 锚点")
    except Exception as exc:
        parser.exit(1, f"PSD 导入失败：{exc}\n")


if __name__ == "__main__":
    main()
