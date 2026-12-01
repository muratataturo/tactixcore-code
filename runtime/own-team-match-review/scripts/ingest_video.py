#!/usr/bin/env python3
"""Unified match video ingestion for own-team-match-review skill.

Supports:
  1. Local .mp4 file path
  2. Veo match URL (https://app.veo.co/matches/...)
  3. YouTube URL (https://www.youtube.com/watch?v=... or https://youtu.be/...)
"""
from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
from pathlib import Path
from urllib.parse import urlsplit


def probe_video(video_path: Path) -> dict:
    cmd = [
        "ffprobe", "-v", "error",
        "-select_streams", "v:0",
        "-show_entries", "stream=width,height,r_frame_rate,nb_frames",
        "-show_entries", "format=duration,size",
        "-of", "json",
        str(video_path),
    ]
    out = subprocess.check_output(cmd, text=True)
    raw = json.loads(out)
    stream = (raw.get("streams") or [{}])[0]
    fmt = raw.get("format") or {}
    return {
        "path": str(video_path),
        "width": int(stream.get("width") or 0),
        "height": int(stream.get("height") or 0),
        "r_frame_rate": stream.get("r_frame_rate"),
        "duration_sec": round(float(fmt.get("duration") or 0.0), 3),
        "size_bytes": int(fmt.get("size") or 0),
    }


def detect_kind(inp: str) -> str:
    url = urlsplit(inp)
    if url.scheme.lower() not in {"http", "https"}:
        return "local_file"
    if url.hostname == "app.veo.co":
        return "veo_url"
    if url.hostname in {"youtube.com", "www.youtube.com", "youtu.be"}:
        return "youtube_url"
    return "http_url"


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--input", required=True, help="Local MP4 path, Veo URL, or YouTube URL")
    ap.add_argument("--run-dir", type=Path, required=True)
    ap.add_argument("--copy", action="store_true", help="Copy local MP4 instead of symlinking")
    args = ap.parse_args()

    src_dir = args.run_dir / "source"
    src_dir.mkdir(parents=True, exist_ok=True)
    target = src_dir / "match.mp4"
    kind = detect_kind(args.input)

    if kind == "local_file":
        src = Path(args.input).expanduser().resolve()
        if not src.is_file():
            raise FileNotFoundError(f"Input video not found: {src}")
        if target.exists() or target.is_symlink():
            target.unlink()
        if args.copy:
            shutil.copy2(src, target)
        else:
            os.symlink(src, target)
    elif kind == "veo_url":
        m = re.fullmatch(r"/matches/([a-zA-Z0-9_-]+)/?", urlsplit(args.input).path)
        if not m:
            raise ValueError(f"Cannot parse Veo match slug from: {args.input}")
        slug = m.group(1)
        api_base = f"https://app.veo.co/api/app/matches/{slug}"

        def fetch_json(url: str):
            raw = subprocess.check_output(["curl", "-sS", "-f", url], text=True)
            return json.loads(raw)

        match_info = fetch_json(f"{api_base}/")
        (src_dir / "veo_match.json").write_text(json.dumps(match_info, ensure_ascii=False, indent=2) + "\n")
        try:
            hl = fetch_json(f"{api_base}/highlights/")
            (src_dir / "veo_highlights.json").write_text(json.dumps(hl, ensure_ascii=False, indent=2) + "\n")
        except Exception:
            pass
        videos = fetch_json(f"{api_base}/videos/")
        (src_dir / "veo_videos.json").write_text(json.dumps(videos, ensure_ascii=False, indent=2) + "\n")
        best = max(videos, key=lambda v: (int(v.get("height") or 0), int(v.get("width") or 0)))
        video_url = best["url"]
        subprocess.run(["curl", "--proto", "=https", "--proto-redir", "=https", "-L", "-f", "--retry", "3", "-o", str(target), "--", video_url], check=True)
    else:
        yt_dlp = shutil.which("yt-dlp")
        if not yt_dlp:
            raise RuntimeError("yt-dlp is required to download Veo / YouTube URLs")
        fmt_sel = "bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/best[height<=1080][ext=mp4]/best"
        cmd = [
            yt_dlp,
            "-f", fmt_sel,
            "--merge-output-format", "mp4",
            "--write-info-json",
            "-o", str(src_dir / "match.%(ext)s"),
            args.input,
        ]
        subprocess.run(cmd, check=True)
        if not target.is_file():
            mp4s = sorted(src_dir.glob("match*.mp4"))
            if not mp4s:
                raise RuntimeError("Download finished but no MP4 was produced")
            mp4s[0].rename(target)

    meta = {
        "input": args.input,
        "input_kind": kind,
        "video": probe_video(target.resolve()),
    }
    (src_dir / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n")
    print(json.dumps(meta, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
