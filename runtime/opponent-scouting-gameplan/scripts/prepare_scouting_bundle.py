#!/usr/bin/env python3
"""Register audited scouting artifacts and match bindings from a reviewed v4 HTML report."""
import argparse
import json
import re
from pathlib import Path

from finalize_scouting_report import check_bundle, render

HTML_BLOCKS = {
    "REPORT_TITLE": r"^<title>.*?</title>",
    "REPORT_HEADER": r'<header class="topbar">.*?</header>',
    "REPORT_MAIN": r'<main class="wrap">.*?</main>',
    "SCENES_DATA": r"(?<=^var SCENES_3D = ).*?(?=;\n)",
    "PATTERNS_DATA": r"(?<=^var PATTERNS = ).*?(?=;\n)",
    "FORMATION_DATA": r"(?<=^var FORMATION_ZONES = ).*?(?=;\n)",
    "PLAYERS_DATA": r"(?<=^var KEY_PLAYERS = ).*?(?=;\n)",
    "PATTERN_VISUALS": r"(?<=^var PAT_VISUALS = )\{.*?^\}(?=;\n)",
    "PLAYER_NODES": r"(?<=^var KP_NODES = )\[.*?^\](?=;\n)",
}


def report_bindings(html):
    bindings = {}
    for key, pattern in HTML_BLOCKS.items():
        matches = list(re.finditer(pattern, html, re.M | re.S))
        if len(matches) != 1:
            raise ValueError(f"Expected one {key} block in the reviewed v4 HTML")
        bindings[key] = matches[0][0]
    return {"schema": "opponent-scouting-layout/v1", "bindings": bindings}


def write_registration(path, data):
    if path.exists():
        if path.is_symlink() or json.loads(path.read_text(encoding="utf-8")) != data:
            raise ValueError(f"Another scouting registration already exists at {path}")
        return
    with path.open("x", encoding="utf-8") as handle:
        json.dump(data, handle, ensure_ascii=False, indent=2)
        handle.write("\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--html", type=Path, required=True, help="Reviewed, match-specific v4 report")
    parser.add_argument("--team-id", required=True)
    parser.add_argument("--opponent-id", required=True)
    parser.add_argument("--game-id", required=True, help="Identifier for this scouting report")
    parser.add_argument("--match", action="append", required=True, nargs=3, metavar=("GAME_ID", "VIDEO", "AUDIT"))
    parser.add_argument("--reference-template", type=Path,
                        default=Path(__file__).parent.parent / "templates/scouting_cli_template.html")
    args = parser.parse_args()
    bundle = args.bundle.resolve(strict=True)
    layout = report_bindings(args.html.read_text(encoding="utf-8"))
    sources = [{"game_id": game, "video": video, "audit": audit} for game, video, audit in args.match]
    manifest = {"schema": "opponent-scouting-bundle/v1", "team_id": args.team_id, "opponent_id": args.opponent_id,
                "game_id": args.game_id, "sources": sources}
    write_registration(bundle / "scouting_layout.json", layout)
    clips, scenes, manifest["artifact_sha256"] = check_bundle(bundle, manifest)
    render(args.reference_template, layout, clips, scenes, manifest)
    write_registration(bundle / "scouting_bundle.json", manifest)


if __name__ == "__main__":
    main()
