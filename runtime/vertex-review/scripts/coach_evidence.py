"""Join training observations to the selected media, never to example IDs or display order."""
from __future__ import annotations

import json
import re
from collections import Counter
from pathlib import Path

from report_bundle import sha256
from review_evidence import CLIP_ID, clip_index, number, rows

VIEWER = "blender_3d/reconstruction/viewer"
_GOAL_CONFLICT = re.compile(
    r"(?:ボール)?ロスト(?:した|とな|にな|して|に終|。|$)|インターセプトされ(?!ず|な)|"
    r"得点(?:には?|に)?(?:至ら|なら|できな|結びつかな|つながら)|"
    r"ゴール(?:を奪え|ならず|には至ら)|無得点|決め(?:切|き)れな|(?:パスを|相手に)カットされ"
)


def _read(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (ValueError, OSError):
        return None


def attach_coach_sources(clips: list[dict], bundle: Path) -> None:
    """Only associate catalog outcomes and scene IDs when the actual video matches."""
    manifest = bundle / "clips_manifest.json"
    if not manifest.is_file():
        return
    entries = clip_index(rows(_read(manifest)))
    for clip in clips:
        clip.pop("coach_source", None)
        cid = clip["id"]
        item = entries.get(cid)
        if not item:
            continue
        rel = f"clips/{cid}.mp4"
        source = bundle / rel
        if (item.get("file") != rel or not source.is_file() or not source.resolve().is_relative_to(bundle.resolve())
                or sha256(source) != clip.get("clip_sha256")):
            continue
        clip["coach_source"] = {key: item[key] for key in ("kind", "match", "scene3d")
                                if isinstance(item.get(key), str)}


def _player_observations(audit: dict, clip: dict, roster: dict, goal: bool) -> list[dict]:
    """One substantiated action per player and play. An explicit empty array means team only."""
    observations = rows(audit.get("player_observations"))
    ids = Counter(o["player_id"] for o in observations if isinstance(o.get("player_id"), str))
    match = (clip.get("coach_source") or {}).get("match")
    if not isinstance(match, str):
        match = None
    duration = clip.get("duration_sec")
    if not number(duration) or duration <= 0:
        return []
    # A roster label may be a player's current shirt. Only a match-specific assignment
    # establishes the shirt in an older video, including when numbers are reused.
    has_lineup = any("match_numbers" in p for p in roster.values())
    lineup = {pid: p["match_numbers"].get(match) for pid, p in roster.items()
              if isinstance(p.get("match_numbers"), dict) and match
              and type(p["match_numbers"].get(match)) is int}
    shirts = Counter(n for n in lineup.values() if type(n) is int)
    claimed = Counter(o["shirt_number"] for o in observations if type(o.get("shirt_number")) is int)
    accepted = []
    for item in observations:
        pid = item.get("player_id")
        if not isinstance(pid, str) or pid not in roster or ids[pid] != 1:
            continue
        if "active_player_ids" in audit:
            active = audit["active_player_ids"]
            if not isinstance(active, list) or pid not in active:
                continue
        if item.get("polarity", audit["polarity"]) != audit["polarity"]:
            continue
        shirt = item.get("shirt_number")
        if shirt is not None and (type(shirt) is not int or not 0 <= shirt <= 999 or claimed[shirt] != 1):
            continue
        if has_lineup and (shirt is None or lineup.get(pid) != shirt or shirts[shirt] != 1):
            continue
        offsets = ("at_sec", "identity_at_sec")
        if not all(number(item.get(k)) and 0 <= item[k] < duration for k in offsets):
            continue
        fields = ("title", "aspect", "observation", "coaching_note", "identity_evidence")
        if not all(isinstance(item.get(k), str) and item[k].strip() for k in fields):
            continue
        if goal and any(_GOAL_CONFLICT.search(item[k]) for k in fields):
            continue
        obs = {k: item[k] for k in ("player_id", *fields, *offsets)}
        if shirt is not None:
            obs["shirt_number"] = shirt
        # Optional reviewed still-frame marker. Never animate a single box as a track.
        focus = item.get("focus")
        if (isinstance(focus, list) and len(focus) == 3 and all(number(n) and 0 < n < 1 for n in focus)
                and focus[2] <= .8):
            obs["focus"] = focus
        accepted.append(obs)
    return accepted


def reconcile_coach_audits(audits: list[dict], clips: list[dict],
                           roster_players: list[dict] | None = None) -> list[dict]:
    """Withhold conflicting judgments. A goal marker alone cannot identify a scorer or action."""
    media = clip_index(clips)
    records = [p for p in rows(roster_players) if isinstance(p.get("id"), str) and p["id"]]
    counts = Counter(p["id"] for p in records)
    roster = {p["id"]: p for p in records if counts[p["id"]] == 1}
    checked = []
    for audit in rows(audits):
        cid = audit.get("clip_id")
        source = media.get(cid, {}).get("coach_source") if isinstance(cid, str) else None
        goal = isinstance(source, dict) and source.get("kind") == "goal"
        text = "。".join(str(audit.get(key) or "") for key in ("title", "observation", "coaching_note"))
        conflict = goal and (audit.get("polarity") == "issue" or _GOAL_CONFLICT.search(text))
        if conflict or audit.get("polarity") not in ("good", "issue"):
            conflict = conflict or audit.get("review_reason") == "goal_conflict"
            checked.append({
                "clip_id": cid, "drill_phase": audit.get("drill_phase") or "ゲーム",
                "polarity": "unverified", "active_player_ids": [],
                "observation": ("得点の記録と分析が一致しません。ゴール前後の映像を確認してください。"
                                if conflict else "プレーの結果は映像で確認してください。"),
                "coaching_note": "", "review_reason": "goal_conflict" if conflict else "unknown_outcome",
            })
        elif "player_observations" in audit:
            observations = _player_observations(audit, media.get(cid, {}) if isinstance(cid, str) else {}, roster, goal)
            checked.append({**audit, "player_observations": observations,
                            "active_player_ids": [o["player_id"] for o in observations]})
        else:
            checked.append(audit)
    return checked


def coach_coverage(audits: list[dict], roster_players: list[dict] | None) -> dict:
    """Describe evidence gaps for the next selection pass, without assigning a score."""
    coverage = {}
    for p in rows(roster_players):
        pid = p.get("id")
        if not isinstance(pid, str):
            continue
        seen = {"good": set(), "issue": set()}
        for row in rows(audits):
            ids = row.get("active_player_ids")
            if (isinstance(ids, list) and pid in ids and row.get("polarity") in ("good", "issue")
                    and isinstance(row.get("clip_id"), str)):
                seen[row["polarity"]].add(row["clip_id"])
        coverage[pid] = {k: len(v) for k, v in seen.items()}
    return {"players": coverage, "missing_good": [p for p, n in coverage.items() if not n["good"]],
            "missing_issue": [p for p, n in coverage.items() if not n["issue"]]}


def _scene_assets(viewer: Path, sid: str) -> bool:
    assets = viewer / "assets"
    doc = _read(assets / f"{sid}.json")
    if not isinstance(doc, dict) or doc.get("clip", sid) != sid or not doc.get("blender_geometry"):
        return False
    for key in ("blender_geometry", "motion_file", "corrected_motion_file", "ball_tracking_file", "ball_trajectory_file"):
        part = doc.get(key)
        if part and (not isinstance(part, str) or not CLIP_ID.fullmatch(part) or not (assets / part).is_file()):
            return False
    return (doc.get("reference_video") in (f"./clips/{sid}.mp4", f"clips/{sid}.mp4")
            and (viewer / "clips" / f"{sid}.mp4").is_file()
            and (viewer / "clips" / f"{sid}.mp4").stat().st_size > 0)


def coach_scenes(root: Path | None, clips: list[dict]) -> list[dict]:
    """Training and match viewers have different catalogs and separate ID namespaces."""
    if not root:
        return []
    by_id = clip_index(clips)
    training = root / "training_3d"
    if (training / "index.html").is_file():
        result = []
        for item in sorted((training / "data").glob("*.json")):
            sid, doc = item.stem, _read(item)
            if sid not in by_id or not isinstance(doc, dict) or not doc:
                continue
            result.append({"id": sid, "clip_id": sid, "label": doc.get("title") or by_id[sid].get("mmss") or sid,
                           "viewer": f"training_3d/index.html?scene={sid}"})
        if result:
            return result
    viewer = root / VIEWER
    catalog = _read(viewer / "assets/catalog.json")
    if not (viewer / "index.html").is_file() or not isinstance(catalog, dict):
        return []
    linked = {}
    for clip in clips:
        sid = (clip.get("coach_source") or {}).get("scene3d")
        if sid:
            if sid in linked:
                raise ValueError("Ambiguous coach clip to 3D scene mapping")
            linked[sid] = clip["id"]
    lab = root / "tactical_lab"
    lab_catalog = _read(lab / "api/catalog.json")
    board_rows = rows(lab_catalog.get("scenes")) if isinstance(lab_catalog, dict) else []
    board_ids = {r["id"] for r in board_rows if isinstance(r.get("id"), str)}
    result = []
    seen = set()
    for entry in rows(catalog.get("clips")):
        sid = entry.get("id")
        if not isinstance(sid, str) or not CLIP_ID.fullmatch(sid) or sid in seen or not _scene_assets(viewer, sid):
            continue
        seen.add(sid)
        # A catalog can include an extra reconstruction with its own synchronized video.
        cid = linked.get(sid)
        scene = {"id": sid, "clip_id": cid, "label": entry.get("label") or sid,
                 "viewer": f"{VIEWER}/index.html?clip={sid}&scene={sid}",
                 "video": f"{VIEWER}/clips/{sid}.mp4"}
        if sid in board_ids and (lab / "index.html").is_file() and (lab / f"api/scenes/{sid}.json").is_file():
            scene["board"] = f"tactical_lab/index.html#{sid}"
        result.append(scene)
    return result
