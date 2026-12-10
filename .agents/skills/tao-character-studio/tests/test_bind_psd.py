"""Regression checks for PSD layering, masks and automatic joint coordinates."""
import base64
from io import BytesIO
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest

from PIL import Image, ImageDraw
from psd_tools import PSDImage
from psd_tools.api.layers import Group, PixelLayer

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from bind_psd import classify, make_rig


def patch(parent, name, left, top, size, color, visible=True):
    image = Image.new("RGBA", size)
    ImageDraw.Draw(image).ellipse((2, 2, size[0]-3, size[1]-3), fill=color)
    layer = PixelLayer.frompil(image, parent, name=name, left=left, top=top)
    layer.visible = visible
    return layer


class BinderTest(unittest.TestCase):
    def test_screen_side_names(self):
        self.assertEqual(classify("右眼_閉眼"), ("eye", "R", "closed"))
        self.assertEqual(classify("mouth_half"), ("mouth", "", "half"))
        self.assertEqual(classify("cat_ear_L"), ("ear", "L", ""))

    def test_real_psd_with_mask_hidden_blink_and_groups(self):
        doc = PSDImage.new("RGBA", (260, 340), (0, 0, 0, 0))
        patch(doc, "body", 45, 160, (170, 170), (165, 98, 44, 255))
        patch(doc, "neck", 106, 135, (58, 66), (227, 172, 121, 255))
        patch(doc, "head_face", 59, 35, (142, 137), (248, 202, 148, 255))
        group = Group.new(doc, name="eye_L")
        patch(group, "open", 84, 92, (31, 22), (81, 43, 142, 255))
        patch(group, "closed", 84, 92, (31, 22), (43, 11, 13, 255), False)
        patch(doc, "eye_R_open", 149, 92, (31, 22), (68, 36, 130, 255))
        patch(doc, "mouth_closed", 110, 129, (38, 18), (170, 78, 70, 255))
        with TemporaryDirectory() as directory:
            file = Path(directory) / "fixture.psd"
            doc.save(file)
            rig = make_rig(file, "测试")
        self.assertEqual(len(rig["layers"]), 7)
        self.assertEqual(rig["joints"]["head"], "neck")
        self.assertEqual(rig["joints"]["neck"], "torso")
        self.assertEqual(rig["anchors"], rig["autoAnchors"])
        self.assertAlmostEqual(rig["anchors"]["neck"]["x"], 135, delta=4)
        self.assertAlmostEqual(rig["anchors"]["eye_L"]["x"], 99.5, delta=3)
        layer = next(part for part in rig["layers"] if part["name"] == "closed")
        self.assertEqual((layer["role"], layer["state"], layer["side"]), ("eye", "closed", "L"))
        self.assertFalse(layer["visible"])
        self.assertTrue(layer["enabled"])
        self.assertEqual(layer["binding"]["anchor"], "eye_L")
        data = base64.b64decode(layer["texture"].split(",", 1)[1])
        rgba = Image.open(BytesIO(data))
        self.assertEqual(rgba.size, tuple(layer["rect"][2:]))
        self.assertEqual(rgba.getchannel("A").getextrema(), (0, 255))


if __name__ == "__main__":
    unittest.main()
