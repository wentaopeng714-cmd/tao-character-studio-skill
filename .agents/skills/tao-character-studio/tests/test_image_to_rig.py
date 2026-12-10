"""Exercise the single-image model contract without external requests."""
import base64
from io import BytesIO
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

from PIL import Image, ImageDraw
from psd_tools import PSDImage

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from image_to_rig import ARM_BATCH, BATCHES, create, png_data
from pack_psd import pack_bound_model


SIZE = (240, 320)
SHAPES = {
    "hair_back": ((54, 24, 184, 222), "#70595a"),
    "body": ((39, 163, 202, 317), "#8eb7c7"),
    "neck": ((98, 134, 144, 196), "#efc7b1"),
    "head_face": ((63, 42, 177, 154), "#ffd6bc"),
    "brow_normal": None,
    "eye_L_open": ((82, 90, 105, 105), "#4f5150"),
    "eye_R_open": ((133, 90, 156, 105), "#4f5150"),
    "eye_L_closed": ((82, 97, 105, 101), "#4f5150"),
    "eye_R_closed": ((133, 97, 156, 101), "#4f5150"),
    "mouth_closed": ((108, 124, 130, 128), "#b86670"),
    "mouth_half": ((108, 122, 130, 130), "#b86670"),
    "mouth_wide": ((108, 119, 130, 134), "#b86670"),
    "hair_fringe": ((55, 23, 184, 83), "#896c64"),
    "hand_front": None,
}


def fixture():
    parts = {}
    for part, shape in SHAPES.items():
        plate = Image.new("RGBA", SIZE)
        if shape:
            ImageDraw.Draw(plate).ellipse(shape[0],fill=shape[1])
        parts[part] = plate
    source = Image.new("RGBA", SIZE, "white")
    for key, plate in parts.items():
        if key.endswith(("closed", "half", "wide")) and key != "mouth_closed":
            continue
        source.alpha_composite(plate)
    return source, parts


def provider(source, parts):
    def send(payload):
        names = next(batch.names for batch in BATCHES if batch.instructions in payload["input"][1]["text"])
        return {"steps":[{"type":"model_output","content":[
            {"type":"image","data":png_data(plate)} for plate in [source, *(parts[name] for name in names)]
        ]}]}
    return send


class ImageRigTest(unittest.TestCase):
    def test_one_source_three_batches_preserve_alpha_order_and_variants(self):
        source, parts = fixture()
        progress = []
        sent = []

        def send(payload):
            sent.append(payload)
            return provider(source, parts)(payload)

        result = create(base64.b64decode(png_data(source)), "测试绘图", send, progress.append)
        self.assertEqual(len(sent), 3)
        self.assertEqual(len(progress), 4)
        self.assertEqual(result["faceRect"], (63, 42, 115, 113))
        self.assertEqual(result["report"]["neutralFaceDifference"], 0)
        self.assertFalse(result["report"]["reviewRequired"])
        self.assertEqual(result["anchors"]["eye_L"]["x"], 94)
        self.assertEqual(result["layers"][0]["name"], "hair_back")
        self.assertEqual(result["layers"][-1]["name"], "hair_fringe")
        self.assertFalse(next(layer for layer in result["layers"] if layer["name"] == "mouth_wide")["visible"])
        self.assertTrue(all("background" not in payload["response_format"] for payload in sent))
        self.assertEqual(len({payload["input"][0]["data"] for payload in sent}), 1)

        with TemporaryDirectory() as directory:
            psd = PSDImage.open(pack_bound_model(result, Path(directory)))
            self.assertEqual(psd.size, SIZE)
            self.assertEqual([layer.name for layer in psd], [layer["name"] for layer in result["layers"]])
            self.assertFalse(next(layer for layer in psd if layer.name == "mouth_wide").visible)

    def test_reject_wrong_canvas_opaque_and_misaligned_mouth(self):
        source, parts = fixture()
        raw = base64.b64decode(png_data(source))
        for name, plane, message in [
            ("hair_back", Image.new("RGBA", (300,320)), "画布比例"),
            ("body", Image.new("RGBA", SIZE, "white"), "不透明"),
            ("mouth_wide", Image.new("RGBA", SIZE), "中心偏移"),
        ]:
            if name == "mouth_wide":
                ImageDraw.Draw(plane).ellipse((35, 119, 57, 134), fill="red")
            with self.subTest(layer=name), self.assertRaisesRegex(ValueError,message):
                create(raw, "测试绘图", provider(source,{**parts,name:plane}))

    def test_optional_foreground_absence_does_not_shift_layer_mapping(self):
        source, parts = fixture()

        def send(payload):
            response = provider(source, parts)(payload)
            content = response["steps"][0]["content"]
            if any(b.instructions in payload["input"][1]["text"] for b in BATCHES if b.optional_tail):
                content.pop()
            return response

        result = create(base64.b64decode(png_data(source)), "测试绘图", send)
        self.assertEqual(len(result["layers"]),12)
        self.assertEqual(result["report"]["neutralFaceDifference"],0)

    def test_fourth_batch_binds_arms_and_falls_back_on_missing_plates(self):
        source, parts = fixture()
        arms = {}
        for side,x in (("L",58),("R",182)):
            layer = Image.new("RGBA",SIZE)
            ImageDraw.Draw(layer).ellipse((x-10,180,x+10,262),fill="#8eb7c7")
            arms["arm_"+side] = layer

        def send(payload):
            if ARM_BATCH.instructions not in payload["input"][1]["text"]:
                return provider(source,parts)(payload)
            images = [source,parts["body"],*arms.values()]
            return {"outputs":[{"type":"image","data":png_data(layer)} for layer in images]}

        raw = base64.b64decode(png_data(source))
        result = create(raw,"测试绘图",send,body_tracking=True)
        self.assertEqual(result["report"]["armSides"],["L","R"])
        for side in ("L","R"):
            self.assertEqual(result["joints"][f"wrist_{side}"],f"elbow_{side}")
            self.assertGreater(result["anchors"][f"elbow_{side}"]["y"], result["anchors"][f"shoulder_{side}"]["y"])
        for name in arms:
            arms[name] = Image.new("RGBA",SIZE)
        fallback = create(raw,"测试绘图",send,body_tracking=True)
        self.assertEqual(fallback["report"]["armSides"],[])
        self.assertIn("手臂批次未通过",fallback["report"]["armNote"])


if __name__ == "__main__":
    unittest.main()
