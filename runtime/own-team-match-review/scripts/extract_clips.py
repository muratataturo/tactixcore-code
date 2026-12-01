#!/usr/bin/env python3
"""Extract 1.0x original-speed evidence clips (1920x1080, AAC audio) and thumbnails."""
from __future__ import annotations

import argparse
import json
import subprocess
from pathlib import Path


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--video", type=Path, required=True)
    ap.add_argument("--spec", type=Path, required=True, help="JSON list of {id, filename, start_sec, duration_sec, thumb_offset_sec}")
    ap.add_argument("--run-dir", type=Path, required=True)
    ap.add_argument("--overwrite", action="store_true")
    args = ap.parse_args()

    clips_dir = args.run_dir / "clips"
    thumbs_dir = args.run_dir / "thumbs"
    clips_dir.mkdir(parents=True, exist_ok=True)
    thumbs_dir.mkdir(parents=True, exist_ok=True)

    spec = json.loads(args.spec.read_text(encoding="utf-8"))
    extracted = []
    for item in spec:
        stem = Path(item["filename"]).stem
        out_mp4 = clips_dir / f"{stem}.mp4"
        out_jpg = thumbs_dir / f"{stem}.jpg"
        start = float(item["start_sec"])
        dur = float(item["duration_sec"])
        thumb_off = float(item.get("thumb_offset_sec", min(2.0, dur / 2.0)))

        if args.overwrite or not out_mp4.is_file():
            subprocess.run([
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                "-ss", f"{start:.3f}", "-i", str(args.video),
                "-t", f"{dur:.3f}",
                "-c:v", "libx264", "-preset", "veryfast", "-crf", "20",
                "-c:a", "aac", "-b:a", "128k",
                "-movflags", "+faststart",
                str(out_mp4),
            ], check=True)
        if args.overwrite or not out_jpg.is_file():
            subprocess.run([
                "ffmpeg", "-hide_banner", "-loglevel", "error", "-y",
                "-ss", f"{start + thumb_off:.3f}", "-i", str(args.video),
                "-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "3",
                str(out_jpg),
            ], check=True)
        extracted.append({"id": item["id"], "mp4": str(out_mp4), "thumb": str(out_jpg)})

    print(f"Extracted {len(extracted)} clips & thumbnails into {args.run_dir}")


if __name__ == "__main__":
    main()
