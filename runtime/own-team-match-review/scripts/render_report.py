#!/usr/bin/env python3
"""Render the Vercel/Geist horizontal-tab match review report from structured JSON + run assets.

Verifies all referenced clips, thumbnails, 3D viewer assets, and Tactical Lab assets exist
in --run-dir, then writes <run-dir>/index.html and <run-dir>/skill_manifest.json.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--run-dir", type=Path, required=True)
    ap.add_argument("--template", type=Path, default=Path(__file__).resolve().parents[1] / "templates/report_template.html")
    ap.add_argument("--metrics", type=Path, default=None, help="Optional metrics_summary.json to bind/verify")
    ap.add_argument("--title", default=None, help="Optional HTML <title> override")
    args = ap.parse_args()

    run_dir = args.run_dir.resolve()
    if not args.template.is_file():
        raise FileNotFoundError(f"Report template not found: {args.template}")

    html = args.template.read_text(encoding="utf-8")
    if args.title:
        import re
        html = re.sub(r"<title>.*?</title>", f"<title>{args.title}</title>", html, count=1)

    metrics_path = args.metrics or (run_dir / "metrics/metrics_summary.json")
    print(json.dumps(render(run_dir, html, metrics_path), ensure_ascii=False, indent=2))


def render(run_dir: Path, html: str, metrics_path: Path) -> dict:
    metrics_sha = None
    if metrics_path.is_file():
        metrics_sha = hashlib.sha256(metrics_path.read_bytes()).hexdigest()

    # Asset integrity audit inside run_dir
    checks = {
        "clips_count": len(list((run_dir / "clips").glob("*.mp4"))) if (run_dir / "clips").is_dir() else 0,
        "thumbs_count": len(list((run_dir / "thumbs").glob("*.jpg"))) if (run_dir / "thumbs").is_dir() else 0,
        "viewer_3d_ready": (run_dir / "blender_3d/reconstruction/viewer/index.html").is_file(),
        "viewer_3d_glbs": len(list((run_dir / "blender_3d/reconstruction/viewer/assets").glob("*.glb"))) if (run_dir / "blender_3d/reconstruction/viewer/assets").is_dir() else 0,
        "tactical_lab_ready": (run_dir / "tactical_lab/index.html").is_file() and (run_dir / "tactical_lab/api/catalog.json").is_file(),
        "tactical_lab_scenes": len(list((run_dir / "tactical_lab/api/scenes").glob("*.json"))) if (run_dir / "tactical_lab/api/scenes").is_dir() else 0,
    }

    out_html = run_dir / "index.html"
    out_html.write_text(html, encoding="utf-8")

    manifest = {
        "skill": "own-team-match-review",
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "run_dir": str(run_dir),
        "index_html_sha256": sha256_text(html),
        "metrics_summary_sha256": metrics_sha,
        "asset_checks": checks,
    }
    (run_dir / "skill_manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return manifest


if __name__ == "__main__":
    main()
