#!/usr/bin/env python3
"""Install pinned Google MediaPipe runtime assets for browser-local face and pose tracking."""
import argparse
import base64
import hashlib
from io import BytesIO
from pathlib import Path
import tarfile
from tempfile import TemporaryDirectory
from urllib.request import urlopen

TRACKING_ROOT = Path(__file__).resolve().parents[1] / "assets" / "tracking-runtime"
VERSION = "0.10.35"
NPM = f"https://registry.npmjs.org/@mediapipe/tasks-vision/-/tasks-vision-{VERSION}.tgz"
SRI = "HOvadwVRE6JC+45nyYhmnywnr5h/J8KZvOeUNVOG9q/0875pZgItznFB9bRTvLc264YSJqiZ1NsIpCStJw/egg=="
STORE = "https://storage.googleapis.com/mediapipe-models"
MODELS = {
    "face_landmarker.task": (
        f"{STORE}/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
        "64184e229b263107bc2b804c6625db1341ff2bb731874b0bcc2fe6544e0bc9ff",
    ),
    "pose_landmarker.task": (
        f"{STORE}/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task",
        "59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a",
    ),
}
WASM = tuple(f"wasm/vision_wasm{variant}_internal.{ext}"
             for variant in ("","_nosimd","_module") for ext in ("js","wasm"))
RUNTIME = ("vision_bundle.mjs", *WASM)
SERVABLE = frozenset((*RUNTIME, *MODELS))


def ready(directory):
    return all((directory/name).is_file() for name in SERVABLE)


def download(url):
    with urlopen(url,timeout=60) as response:
        data = response.read(32*1024*1024+1)
    if len(data)>32*1024*1024:
        raise ValueError(f"Unexpected size from {url}")
    return data


def install(directory):
    if ready(directory):
        return
    archive = download(NPM)
    if base64.b64encode(hashlib.sha512(archive).digest()).decode() != SRI:
        raise ValueError("MediaPipe package failed the pinned integrity check.")
    directory.mkdir(parents=True,exist_ok=True)
    with TemporaryDirectory(dir=directory) as temp:
        staging = Path(temp)
        (staging/"wasm").mkdir()
        with tarfile.open(fileobj=BytesIO(archive),mode="r:gz") as tar:
            for name in RUNTIME:
                with tar.extractfile(f"package/{name}") as asset:
                    (staging/name).write_bytes(asset.read())
        for name,(url,expected) in MODELS.items():
            data = download(url)
            if hashlib.sha256(data).hexdigest()!=expected:
                raise ValueError(f"{name} failed the pinned integrity check.")
            (staging/name).write_bytes(data)
        (directory/"wasm").mkdir(exist_ok=True)
        for name in (*WASM, *MODELS, "vision_bundle.mjs"):
            (staging/name).replace(directory/name)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--out",type=Path,default=TRACKING_ROOT)
    args = cli.parse_args()
    install(args.out)
    print(f"MediaPipe {VERSION}: {args.out}")
