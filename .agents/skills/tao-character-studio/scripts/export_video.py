#!/usr/bin/env python3
"""Encode contiguous rendered frames with a final mix and verify the actual MP4."""
import argparse
import json
from fractions import Fraction
from pathlib import Path
import re
import subprocess
from tempfile import TemporaryDirectory

from PIL import Image


def probe(path, count_frames=False):
    options = ["-count_frames"] if count_frames else []
    return json.loads(subprocess.check_output(
        ["ffprobe", "-v", "error", *options, "-show_streams", "-show_format", "-of", "json", str(path)]
    ))


def check_sequence(directory, size):
    frames = sorted(directory.glob("frame_*.png"))
    if not frames:
        raise ValueError("No PNG frames were found.")
    for index, frame in enumerate(frames):
        if not re.fullmatch(r"frame_\d{6}\.png", frame.name) or frame.name != f"frame_{index:06d}.png":
            raise ValueError(f"Expected frame_{index:06d}.png, found {frame.name}.")
        with Image.open(frame) as image:
            if image.size != size:
                raise ValueError(f"{frame.name}: {image.size} differs from requested size {size}.")
    return len(frames)


def encode(args):
    count = check_sequence(args.frames, tuple(args.size))
    duration = count / args.fps
    audio_info = probe(args.audio)
    if not any(stream["codec_type"] == "audio" for stream in audio_info["streams"]):
        raise ValueError("The supplied mix has no audio stream.")
    audio_seconds = float(audio_info["format"]["duration"])
    if abs(audio_seconds - duration) > max(.06, 1 / args.fps):
        raise ValueError(f"Mix length {audio_seconds:.3f}s does not match the {duration:.3f}s frame sequence.")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    check_path = args.out.with_suffix(".check.json")
    if args.out.exists() or check_path.exists():
        raise ValueError("The destination is occupied. Choose an unused output path.")
    with TemporaryDirectory(prefix="encode-", dir=args.out.parent) as stage:
        target = Path(stage) / "result.mp4"
        subprocess.run([
            "ffmpeg", "-v", "error", "-framerate", str(args.fps), "-start_number", "0",
            "-i", str(args.frames / "frame_%06d.png"), "-i", str(args.audio), "-map", "0:v:0",
            "-map", "1:a:0", "-frames:v", str(count), "-c:v", "libx264", "-preset", "fast",
            "-crf", str(args.crf), "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k",
            "-movflags", "+faststart", str(target),
        ], check=True)
        result = probe(target, count_frames=True)
        video = next(s for s in result["streams"] if s["codec_type"] == "video")
        audio = next(s for s in result["streams"] if s["codec_type"] == "audio")
        actual = (video["width"], video["height"], Fraction(video["avg_frame_rate"]), int(video["nb_read_frames"]))
        if actual != (*args.size, args.fps, count):
            raise ValueError(f"Decoded video properties differ from requested properties: {actual}.")
        if abs(float(audio["duration"]) - duration) > max(.08, 1 / args.fps):
            raise ValueError("The encoded AAC length differs from the rendered frame sequence.")
        subprocess.run(["ffmpeg", "-v", "error", "-xerror", "-i", str(target), "-f", "null", "-"], check=True)
        (Path(stage) / "check.json").write_text(json.dumps({
            "frame_count": count, "size": args.size, "fps": args.fps, "duration_seconds": duration,
            "video_codec": video["codec_name"], "audio_codec": audio["codec_name"], "fully_decoded": True,
        }, indent=2) + "\n", encoding="utf-8")
        target.replace(args.out)
        (Path(stage) / "check.json").replace(check_path)
    return args.out


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("frames", type=Path)
    parser.add_argument("--audio", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--size", nargs=2, type=int, default=[1080, 1920])
    parser.add_argument("--fps", type=int, default=30)
    parser.add_argument("--crf", type=int, default=18)
    args = parser.parse_args()
    if args.fps <= 0 or min(args.size) <= 0 or any(n % 2 for n in args.size):
        parser.error("Choose positive FPS and even width and height.")
    if args.out.suffix.lower() != ".mp4" or not 0 <= args.crf <= 51:
        parser.error("Use a .mp4 output and a CRF from 0 to 51.")
    try:
        print(encode(args))
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as exc:
        parser.exit(1, f"{exc}\n")


if __name__ == "__main__":
    main()
