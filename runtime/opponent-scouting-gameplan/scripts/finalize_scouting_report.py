#!/usr/bin/env python3
"""Render a scoped opponent-scouting report from an audited local bundle."""
import argparse
import hashlib
import json
import re
from pathlib import Path

SLOT = re.compile(r"@@([A-Z_]+)@@")
IDENTIFIER = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]{0,79}")
RECONSTRUCTION = "blender_3d/reconstruction"


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def artifact(bundle, name):
    path = (bundle / name).resolve(strict=True)
    if not path.is_relative_to(bundle) or not path.is_file() or not path.stat().st_size:
        raise ValueError(f"Invalid scouting artifact: {name}")
    return path


def unique_ids(rows, kind):
    ids = [row["id"] for row in rows]
    if any(not isinstance(item, str) or not IDENTIFIER.fullmatch(item) for item in ids) or len(ids) != len(set(ids)):
        raise ValueError(f"Invalid {kind} identifiers")
    return ids


def check_bundle(bundle, manifest):
    clips = read(artifact(bundle, "clips_manifest.json"))
    clip_ids = unique_ids(clips, "clip")
    if not clip_ids:
        raise ValueError("Scouting bundle has no evidence clips")
    files = {"clips_manifest.json", "scouting_metrics.json", "scouting_layout.json"}
    sources = manifest["sources"]
    match_ids = {row["game_id"] for row in sources}
    metrics = read(artifact(bundle, "scouting_metrics.json"))
    if not 1 <= len(sources) <= 3 or len(match_ids) != len(sources) or metrics["matches_analyzed"] != len(sources):
        raise ValueError("Scouting metrics do not cover the requested matches")
    metric_match_ids = unique_ids(metrics["matches"], "metrics match")
    if len(metric_match_ids) != len(sources) or set(metric_match_ids) != {clip["match"] for clip in clips}:
        raise ValueError("Clip evidence does not cover the matches listed in the metrics")
    for row in sources:
        findings = read(artifact(bundle, row["audit"]))
        if findings.get("match_id") != row["game_id"]:
            raise ValueError("Scouting audit does not match its registered game")
        files.add(row["audit"])
    for clip in clips:
        cid = clip["id"]
        if clip["video"] != f"clips/{cid}.mp4" or clip["thumb"] != f"thumbs/{cid}.jpg":
            raise ValueError(f"Unexpected clip paths: {cid}")
        files.update((clip["video"], clip["thumb"]))

    viewer = f"{RECONSTRUCTION}/viewer"
    viewer_catalog = f"{viewer}/assets/catalog.json"
    lab_catalog = "tactical_lab/api/catalog.json"
    views = unique_ids(read(artifact(bundle, viewer_catalog))["clips"], "3D scene")
    labs = unique_ids(read(artifact(bundle, lab_catalog))["scenes"], "Tactical Lab scene")
    if not views or set(views) != set(labs):
        raise ValueError("3D and Tactical Lab scene catalogs disagree")
    files.update((viewer_catalog, lab_catalog, f"{viewer}/index.html", "tactical_lab/index.html", "tactical_lab/full.html"))
    for scene in views:
        files.update((f"{viewer}/assets/{scene}.glb", f"{viewer}/assets/{scene}.json",
                      f"{RECONSTRUCTION}/{scene}/reference.mp4", f"tactical_lab/api/scenes/{scene}.json"))
    return clips, views, {name: sha256(artifact(bundle, name)) for name in sorted(files)}


def render(template_path, layout, clips, scenes, manifest):
    if layout["schema"] != "opponent-scouting-layout/v1":
        raise ValueError("Unsupported scouting layout")
    bindings = dict(layout["bindings"])
    scripted_scenes = json.loads(bindings["SCENES_DATA"])
    if set(unique_ids(scripted_scenes, "report scene")) != set(scenes):
        raise ValueError("The report scene list disagrees with the audited catalogs")
    clip_ids = {clip["id"] for clip in clips}
    if any(scene["clip"] not in clip_ids for scene in scripted_scenes):
        raise ValueError("Every report scene must reference an evidence clip")
    scope = [manifest[key] for key in ("team_id", "opponent_id", "game_id")]
    bindings.update(
        CLIPS_DATA=json.dumps(clips, ensure_ascii=False).replace("<", "\\u003c"),
        STORAGE_KEY=json.dumps("tactixcore-scouting:" + ":".join(scope))
    )
    template = template_path.read_text(encoding="utf-8")
    if set(SLOT.findall(template)) != set(bindings) or not all(isinstance(value, str) for value in bindings.values()):
        raise ValueError("Scouting layout bindings must match the current template slots")
    return SLOT.sub(lambda match: bindings[match[1]], template)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--review-bundle", type=Path, required=True)
    parser.add_argument("--bundle-sha256", required=True)
    parser.add_argument("--reference-template", type=Path, required=True)
    parser.add_argument("--run-dir", type=Path, required=True)
    args = parser.parse_args()
    bundle = args.review_bundle.resolve(strict=True)
    manifest_path = artifact(bundle, "scouting_bundle.json")
    if sha256(manifest_path) != args.bundle_sha256:
        raise ValueError("Scouting bundle changed after input selection")
    manifest = read(manifest_path)
    if manifest.get("schema") != "opponent-scouting-bundle/v1":
        raise ValueError("Unsupported scouting bundle")
    clips, scenes, hashes = check_bundle(bundle, manifest)
    if manifest.get("artifact_sha256") != hashes:
        raise ValueError("Scouting evidence hashes changed. Review and register the updated bundle.")
    html = render(args.reference_template, read(artifact(bundle, "scouting_layout.json")), clips, scenes, manifest)
    output = args.run_dir
    output.mkdir(mode=0o700)
    for directory in ("clips", "thumbs", "tactical_lab", RECONSTRUCTION):
        source = bundle / directory
        if source.resolve() != source:
            raise ValueError(f"Unexpected linked asset directory: {directory}")
        target = output / directory
        target.parent.mkdir(exist_ok=True)
        target.symlink_to(source, target_is_directory=True)
    report = output / "index.html"
    report.write_text(html, encoding="utf-8")
    evidence = {
        "schema": "opponent-scouting-evidence/v1",
        "team_id": manifest["team_id"], "opponent_id": manifest["opponent_id"],
        "game_ids": [source["game_id"] for source in manifest["sources"]],
        "bundle_sha256": args.bundle_sha256, "template_sha256": sha256(args.reference_template),
        "html_sha256": sha256(report), "clip_count": len(clips), "scene_count": len(scenes),
        "artifact_sha256": hashes
    }
    (output / "evidence.json").write_text(json.dumps(evidence, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
