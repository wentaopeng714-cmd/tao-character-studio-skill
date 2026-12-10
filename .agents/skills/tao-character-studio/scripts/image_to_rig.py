#!/usr/bin/env python3
"""Nano Banana 3 single-image architecture and local binding validation."""
import argparse
import base64
from dataclasses import dataclass
from io import BytesIO
import json
from math import log
import os
from pathlib import Path

from PIL import Image, ImageChops, ImageOps, ImageStat
from bind_psd import Part, anchor_map, bind_parts, classify
from nano_banana import MODEL, submit

MAX_IMAGE_BYTES = 15 * 1024 * 1024
RATIOS = ((9, 16), (2, 3), (3, 4), (4, 5), (1, 1), (5, 4), (4, 3), (3, 2), (16, 9))


@dataclass(frozen=True)
class Batch:
    label: str
    names: tuple
    instructions: str
    optional_tail: bool = False


BATCHES = (
    Batch("拆头颈、衣身和头发", ("hair_back", "body", "neck", "head_face", "hair_fringe"), """
1 Rear hair. Include the hidden roots and long tails behind head and shoulders. No face.
2 Body, clothes, arms and held props. Keep the original pose and costume. Leave head, hair and detached neck empty. Exclude the part of any hand or held object that overlaps the face so that part can be layered above the face separately.
3 Neck and skin above the collar. Extend under the jaw and collar. Exclude jaw, face, hair and sleeves.
4 Face base, including nose and marks characteristic of the face. Preserve shape and lighting, cleanly fill skin behind the eyes, eyebrows, lips and fringe.
5 Foreground fringe, side locks and hair accessories. Keep exact occlusion. Disconnected head decorations are allowed in this foreground part.
"""),
    Batch("拆眼睛与眉毛", ("eye_L_open", "eye_R_open", "eye_L_closed", "eye_R_closed", "brow_normal"), """
1 Open eye on SCREEN LEFT, source expression and exact pixel location. Eye, iris, lashes, with small feathered lid margin.
2 Open eye on SCREEN RIGHT, configured as the eye above.
3 Closed eye on SCREEN LEFT with the same corners and lid color. No iris. Use the same location and dimensions as image 1 where the lashes and eyelids sit.
4 Closed eye on SCREEN RIGHT, aligned to the same eye corners as image 2.
5 Both eyebrows on one transparent plate, preserving left and right in place. Where bangs conceal them, include only visible pieces so they layer naturally. A blank transparent plate is allowed only for this output.
""", optional_tail=True),
    Batch("生成三态口型与前景遮挡", ("mouth_closed", "mouth_half", "mouth_wide", "hand_front"), """
1 Mouth from the source, closed or near-closed. Use exact source lip corners, color and thickness.
2 The same mouth slightly open while speaking. Preserve lip corners and local angle. Rebuild only mouth interior.
3 The same mouth open in natural speech, with the same center and corners. Use this as the wide shape, keeping mouth interior and lips separate from the face.
4 Foreground hand or held prop covering any part of the face. Keep only the visible pixels in front of the face, with exact positions and edges. When none overlaps the face, omit this last image or return a blank transparent plate.
""", optional_tail=True),
)
COMMON = """Decompose the supplied locked illustration into {count} separate full-canvas registered PNG images.
Return Layer 0 first as an inpainted base, then the numbered foreground parts strictly in the listed order.
Keep the whole identical source framing, exact scale, orientation and location of each part; do not re-center or crop.
Draw just the named part, with real alpha outside it, no labels and no checkerboard. Preserve identity and texture.
Keep the original tilted or frontal posture, hairstyle, lighting, linework, colors, and silhouette.
Reconstruct only areas hidden under adjacent parts. Make matched expression variants look like the same character.
"""
ARM_BATCH = Batch("拆躯干与可见的双臂", ("body", "arm_L", "arm_R"), """
1 Clean torso and clothing, with hips and legs if visible. Remove both arms but fill clothing hidden beneath sleeves and hands. Include shoulder sockets under the arms. Exclude head, neck and hair.
2 The entire arm on SCREEN LEFT, including shoulder cap, sleeve, forearm and the original hand when visible. Fill under the shoulder seam. Preserve the exact source pose. Use a blank transparent plate if cropped out or completely hidden.
3 The entire arm on SCREEN RIGHT, with the same rules. Use a fully transparent plate in place of an entirely hidden or cropped-out arm. Do not invent missing arms.
""")


def format_image(raw):
    if len(raw) > MAX_IMAGE_BYTES:
        raise ValueError("立绘文件需在 15 MB 内。")
    with Image.open(BytesIO(raw)) as image:
        if image.format not in {"PNG", "JPEG", "WEBP"}:
            raise ValueError("请选择 PNG、JPG 或 WebP 立绘。")
        if min(image.size) < 128 or max(image.size) > 4096 or image.width * image.height > 16_000_000:
            raise ValueError("立绘边长需为 128–4096 像素。")
        source = ImageOps.exif_transpose(image).convert("RGBA")
    source.thumbnail((1344, 1344), Image.Resampling.LANCZOS)
    width, height = source.size
    w, h = min(RATIOS, key=lambda ratio: abs(log((width / height) / (ratio[0] / ratio[1]))))
    scale = max((width + w - 1) // w, (height + h - 1) // h)
    canvas = Image.new("RGBA", (w*scale, h*scale), (255,255,255,255))
    offset = ((canvas.width-width)//2,(canvas.height-height)//2)
    canvas.alpha_composite(source, offset)
    return canvas, f"{w}:{h}"


def png_data(image):
    stream = BytesIO()
    image.save(stream, "PNG")
    return base64.b64encode(stream.getvalue()).decode("ascii")


def response_planes(response, count, size, optional_tail=False):
    outputs = [
        block
        for step in response.get("steps", []) if step.get("type") == "model_output"
        for block in step.get("content", []) if block.get("type") == "image" and block.get("data")
    ]
    if not outputs:
        outputs = [block for block in response.get("outputs", [])
                   if block.get("type") == "image" and block.get("data")]
    if len(outputs) != count and not (optional_tail and len(outputs) == count-1):
        raise ValueError(f"模型返回 {len(outputs)} 张图，应返回 {count} 张独立分层。")
    target_ratio = size[0] / size[1]
    planes = []
    for block in outputs:
        with Image.open(BytesIO(base64.b64decode(block["data"], validate=True))) as image:
            if image.format != "PNG":
                raise ValueError("返回中有非 PNG 图层。")
            ratio_delta = abs(image.width / image.height / target_ratio - 1)
            if ratio_delta > .025 or max(image.size) > 4096:
                raise ValueError("模型改变了画布比例或输出超出处理范围，无法保证配准。")
            planes.append(image.convert("RGBA").resize(size, Image.Resampling.LANCZOS))
    return planes


def to_part(name, full):
    alpha = full.getchannel("A")
    if alpha.getextrema()[0] > 40:
        raise ValueError(f"{name} 的画布几乎整张不透明。")
    mask = alpha.point(lambda a: a if a >= 15 else 0)
    bounds = mask.getbbox()
    if not bounds:
        if name in {"brow_normal", "hand_front", "arm_L", "arm_R"}:
            return None
        raise ValueError(f"{name} 是空图层。")
    full.putalpha(mask)
    role, side, state = classify(name)
    x0,y0,x1,y1 = bounds
    hidden = state in {"half", "wide"} or (role == "eye" and state == "closed")
    return Part(name, role, side, state, (x0,y0,x1-x0,y1-y0), full.crop(bounds), not hidden, True)


def geometry_checks(parts, stage):
    by_name = {p.name:p for p in parts}
    face = by_name["head_face"]
    fx,fy,fw,fh = face.rect
    body = by_name["body"]
    neck = by_name["neck"]
    if fw < 32 or fh < 32 or body.rect[1] + body.rect[3] < fy+fh*.90:
        raise ValueError("模型识别出的脸或身体尺寸异常。")
    nx,ny = neck.center()
    if not fx-fw*.38 < nx < fx+fw*1.38 or not fy+fh*.45 < ny < fy+fh*1.87:
        raise ValueError("脸与颈的位置无法合理连接。")
    if stage >= 1:
        l, r = (by_name[f"eye_{side}_open"] for side in ("L", "R"))
        lx, ly = l.center()
        rx, ry = r.center()
        if not fw*.09 < rx-lx < fw*1.25 or max(l.rect[2],r.rect[2]) > fw*.76:
            raise ValueError("两眼顺序或尺寸与脸底不符。")
        for side, opened in (("L",l),("R",r)):
            closed = by_name[f"eye_{side}_closed"]
            ox,oy = opened.center()
            cx,cy = closed.center()
            if not fx-fw*.16 < ox < fx+fw*1.16 or not fy+fh*.12 < oy < fy+fh*.87:
                raise ValueError(f"{side} 眼落在脸部合理范围之外。")
            if abs(cx-ox)>max(10,fw*.095) or abs(cy-oy)>max(10,fh*.095):
                raise ValueError(f"{side} 眼开合图的位置不一致。")
    if stage >= 2:
        mouth = by_name["mouth_closed"]
        mx,my = mouth.center()
        if not fx+fw*.03 < mx < fx+fw*.97 or not max(ly,ry)-fh*.06 < my < fy+fh*1.13:
            raise ValueError("嘴部与脸底的位置关系不合理。")
        for state in ("half","wide"):
            sx,sy=by_name[f"mouth_{state}"].center()
            if abs(sx-mx)>max(8,fw*.085) or abs(sy-my)>max(9,fh*.10):
                raise ValueError("三态嘴型的中心偏移过大。")
        if "hand_front" in by_name:
            x,y,w,h = by_name["hand_front"].rect
            if min(x+w,fx+fw) <= max(x,fx) or min(y+h,fy+fh) <= max(y,fy) or w*h > fw*fh:
                raise ValueError("前景手部或道具与脸部的遮挡关系不符。")


def finalize(parts, canvas, name, batches, arm_note=""):
    order = {name:i for i,name in enumerate(("hair_back","body","arm_L","arm_R","neck","head_face","brow_normal",
                                             "eye_L_open","eye_L_closed","eye_R_open","eye_R_closed",
                                             "mouth_closed","mouth_half","mouth_wide","hair_fringe","hand_front"))}
    parts.sort(key=lambda p: order[p.name])
    neutral = Image.new("RGBA", canvas.size, "white")
    for p in parts:
        if p.visible:
            neutral.alpha_composite(p.image, p.rect[:2])
    face = next(p for p in parts if p.name == "head_face")
    x,y,w,h = face.rect
    compare = (x,y,x+w,y+h)
    a = neutral.crop(compare).convert("RGB")
    b = canvas.crop(compare).convert("RGB")
    mae = round(sum(ImageStat.Stat(ImageChops.difference(a,b)).mean)/3,2)
    if mae > 46:
        raise ValueError(f"中性脸部与原画差异过大（RGB 平均差 {mae}/255），建议重新检查此图的遮挡或姿势。")
    model = bind_parts(name, canvas.size, parts)
    model["reference"] = "data:image/png;base64," + png_data(canvas)
    model["report"].update(source="Nano Banana 3 单图拆件", neutralFaceDifference=mae,
                           reviewRequired=mae>20, generationBatches=batches, armNote=arm_note)
    return model


def generate_parts(batch, canvas, ratio, compiled, send):
    count = len(batch.names)+1
    text = COMMON.format(count=count) + batch.instructions
    payload = {"model":MODEL, "input":[{"type":"image","mime_type":"image/png","data":compiled},
                                      {"type":"text","text":text}],
               "generation_config":{"thinking_level":"high"},
               "response_format":{"type":"image","aspect_ratio":ratio,"mime_type":"image/png","image_size":"2K"}}
    images = response_planes(send(payload),count,canvas.size,batch.optional_tail)
    return [part for key,image in zip(batch.names,images[1:]) if (part := to_part(key,image)) is not None]


def add_arms(parts, arm_parts, size):
    original = next(part for part in parts if part.name == "body")
    body = next(part for part in arm_parts if part.name == "body")
    arms = [part for part in arm_parts if part.role == "arm"]
    face = next(part for part in parts if part.role == "face")
    axis,y = face.center()
    if not arms:
        raise ValueError("画面里没有可独立拆出的手臂。")
    if any(part.name=="hand_front" for part in parts):
        raise ValueError("手部或道具遮住脸部，需要手动检查前后层级后再绑定手臂。")
    for arm in arms:
        x0,y0,w,h = arm.rect
        x,_ = arm.center()
        if (x<axis) != (arm.side=="L") or y0+h < y or max(w,h) < face.rect[2]*.24:
            raise ValueError("手臂的左右、大小或位置与原画不符。")
    bounds = original.rect
    box = bounds[0],bounds[1],bounds[0]+bounds[2],bounds[1]+bounds[3]
    before = Image.new("RGBA",size,"white")
    before.alpha_composite(original.image,original.rect[:2])
    after = Image.new("RGBA",size,"white")
    for part in (body,*arms):
        after.alpha_composite(part.image,part.rect[:2])
    error = sum(ImageStat.Stat(ImageChops.difference(before.crop(box).convert("RGB"),
                                                    after.crop(box).convert("RGB"))).mean)/3
    if error > 29:
        raise ValueError(f"拆臂后原站姿的躯干与原件差异过大（{error:.1f}/255）。")
    replacement = [part for part in parts if part is not original] + [body,*arms]
    _,anchors = anchor_map(replacement)
    if not all(f"wrist_{part.side}" in anchors for part in arms):
        raise ValueError("手臂没有足够的可见轮廓定位肩肘腕。")
    return replacement


def create(raw, name, send, on_progress=lambda _step: None, *, body_tracking=False):
    """Send receives the exact request; injectable for local response testing."""
    canvas, ratio = format_image(raw)
    compiled = png_data(canvas)
    parts = []
    for stage, batch in enumerate(BATCHES):
        on_progress(batch.label)
        parts.extend(generate_parts(batch,canvas,ratio,compiled,send))
        geometry_checks(parts, stage)
    note,batches = "",len(BATCHES)
    if body_tracking:
        on_progress(ARM_BATCH.label)
        batches += 1
        try:
            parts = add_arms(parts,generate_parts(ARM_BATCH,canvas,ratio,compiled,send),canvas.size)
        except (OSError, ValueError) as exc:
            note = f"手臂批次未通过，保留原身体与面部绑定。{exc}"
    on_progress("生成网格并检查角色还原")
    return finalize(parts,canvas,name,batches,note)


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image",type=Path)
    parser.add_argument("--out",type=Path,required=True)
    parser.add_argument("--name")
    parser.add_argument("--key-env",default="GEMINI_API_KEY",help=argparse.SUPPRESS)
    parser.add_argument("--face-only",action="store_true",help="Skip the fourth, arm decomposition request.")
    args=parser.parse_args()
    if args.out.exists():
        parser.error("请使用尚不存在的输出路径。")
    key=os.environ.get(args.key_env)
    if not key:
        parser.error("在线拆件服务当前不可用。可在本地完成拆件后导入 PSD。")
    result=create(args.image.read_bytes(),args.name or args.image.stem,
                  lambda request:submit(request,key),lambda step:print(step,flush=True),
                  body_tracking=not args.face_only)
    args.out.parent.mkdir(parents=True,exist_ok=True)
    with args.out.open("x",encoding="utf-8") as out:
        json.dump(result,out,ensure_ascii=False,separators=(",",":"))


if __name__=="__main__":
    main()
