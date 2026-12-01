#!/usr/bin/env python3
"""Validate and assemble a local comprehensive own-team review prepared from audited match artifacts."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
from pathlib import Path

from render_report import render

SLOT = re.compile(r"@@([A-Z_]+)@@")
SCENE_ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$")
ASSET_DIRS = ("clips", "thumbs", "evidence_frames", "evidence_zoom", "goal_evidence", "event_focus",
              "shot_audit", "metrics", "tactical_lab")


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def sha(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def checked(root, relative):
    path = (root / relative).resolve(strict=True)
    if not path.is_relative_to(root) or not path.is_file() or not path.stat().st_size:
        raise ValueError(f"Missing or out-of-scope report artifact: {relative}")
    return path


def report_html(bundle, report_data_path, reference_template, *, require_reference=False):
    layout_name = "report_layout.json"
    if not (bundle / layout_name).exists():
        if require_reference:
            raise ValueError('This review requires report_layout.json for the own-team reference layout')
        return checked(bundle, "report_template.html").read_text(encoding="utf-8")
    layout = read(checked(bundle, layout_name))
    if layout.get("schema") != "own-team-reference-layout/v1" or (
        layout.get("report_data_sha256") != sha(report_data_path)
    ):
        raise ValueError("Reference layout must match the audited report data hash")
    template = reference_template.read_text(encoding="utf-8")
    bindings = layout.get("bindings")
    expected = set(SLOT.findall(template))
    if not isinstance(bindings, dict) or set(bindings) != expected:
        raise ValueError("Reference layout bindings must match the current template slots. Update report_layout.json for this skill revision.")
    if not all(isinstance(value, str) or type(value) is int for value in bindings.values()):
        raise ValueError("Reference layout bindings must contain strings or integers")
    return SLOT.sub(lambda part: str(bindings[part[1]]), template)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--review-bundle", type=Path, required=True)
    parser.add_argument("--run-dir", type=Path, required=True)
    parser.add_argument("--team-id", required=True)
    parser.add_argument("--game-id", required=True)
    parser.add_argument("--source-ref", required=True)
    parser.add_argument("--require-reference-layout", action="store_true")
    parser.add_argument("--reference-template", type=Path,
                        default=Path(__file__).parent.parent / "templates/comprehensive_reference.html")
    args = parser.parse_args()
    bundle = args.review_bundle.resolve(strict=True)
    report_data_path = checked(bundle, "report_data.json")
    data = read(report_data_path)
    if (data.get("schema"), data.get("team_id"), data.get("game_id"), data.get("source")) != (
        "own-team-antigravity-full/v1", args.team_id, args.game_id, args.source_ref
    ):
        raise ValueError("Review bundle does not match the requested team, game, and source")
    clips = data["clips"]
    if len(clips) != 24 or {c["id"] for c in clips} != {f"clip_{n:02}" for n in range(1, 25)}:
        raise ValueError("A complete review requires 24 timestamped clips")
    for clip in clips:
        cid = clip["id"]
        if clip["clip"] != f"clips/{cid}.mp4" or sha(checked(bundle, clip["clip"])) != clip["clip_sha256"]:
            raise ValueError(f"Review clip does not match its provenance: {cid}")
        for path in (f"thumbs/{cid}.jpg", f"shot_audit/{cid}.mp4", f"evidence_frames/{cid}.jpg",
                     f"evidence_zoom/{cid}.jpg"):
            checked(bundle, path)

    metrics = read(checked(bundle, "metrics/metrics_summary.json"))
    if metrics != data["metrics"] or len(metrics["candidate_audit"]) != len(clips):
        raise ValueError("Metrics do not cover the report evidence clips")
    for audit in metrics["provenance"]:
        if sha(checked(bundle, audit["artifact"])) != audit["sha256"] or (
            sha(checked(bundle, audit["stream"])) != audit["stream_sha256"]
        ):
            raise ValueError("Antigravity audit stream checksum mismatch")

    directory = "blender_3d/reconstruction"
    checked(bundle, directory + "/viewer/index.html")
    catalog = read(checked(bundle, "tactical_lab/api/catalog.json"))
    scenes = read(checked(bundle, "tactical_lab_scenes.json"))["scenes"]
    identifiers = {scene["id"] for scene in scenes}
    if len(scenes) != 12 or len(identifiers) != 12 or identifiers != {s["id"] for s in catalog["scenes"]}:
        raise ValueError("The 3D and Tactical Lab catalogs must cover the same 12 scenes")
    for scene in scenes:
        sid = scene["id"]
        if not SCENE_ID.fullmatch(sid) or scene["clip_id"] not in {c["id"] for c in clips}:
            raise ValueError("Scene identifiers must match the evidence clips")
        for path in (f"{directory}/{sid}/reference.mp4", f"{directory}/viewer/assets/{sid}.glb",
                     f"{directory}/viewer/assets/{sid}.json", f"tactical_lab/api/scenes/{sid}.json"):
            checked(bundle, path)

    html = report_html(bundle, report_data_path, args.reference_template, require_reference=args.require_reference_layout)
    output = args.run_dir.resolve()
    output.mkdir(mode=0o700)
    for name in ASSET_DIRS:
        directory_path = bundle / name
        if directory_path.is_dir() and directory_path.resolve().is_relative_to(bundle):
            (output / name).symlink_to(directory_path, target_is_directory=True)
    (output / "blender_3d").mkdir()
    (output / directory).symlink_to(bundle / directory, target_is_directory=True)
    render(output, html, bundle / "metrics/metrics_summary.json")
    shutil.copy2(report_data_path, output / "report_data.json")
    evidence = {"runner": "antigravity", "coverage": "comprehensive-review", "bundle": str(bundle),
                "source": args.source_ref, "report_data_sha256": sha(output / "report_data.json"),
                "html_sha256": sha(output / "index.html"), "clip_count": len(clips), "scene_count": len(scenes),
                "shot_candidates": len(metrics["candidate_audit"]), "unresolved_candidates": len(metrics["unresolved"])}
    (output / "evidence.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2)+"\n", encoding="utf-8")
    print(output / "index.html")


if __name__ == "__main__":
    main()
