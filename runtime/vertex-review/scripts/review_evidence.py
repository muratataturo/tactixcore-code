"""Join a model response to the actual clips. Never invent a missing observation or citation."""
from __future__ import annotations

import math
import re
from collections import Counter
from typing import Any

CONTEXTS = ("match", "shootout", "non_play", "unclear")
SHOT_OUTCOMES = {"goal": "得点", "saved": "GKセーブ", "blocked": "ブロック", "off_target": "枠外"}
CONFIDENCE = {"high": "高", "medium": "中", "low": "低"}
EVENTS = {
    "match_start_kickoff": "試合開始", "kickoff": "キックオフ", "throw_in": "スローイン",
    "throw_in_clearance": "スローインとクリア", "long_ball_out_of_play": "ロングボールがライン外へ",
    "dead_ball_goal_kick_setup": "ゴールキックの準備", "corner_kick_setup": "CKの準備",
    "corner_kick": "コーナーキック", "goal_kick": "ゴールキック", "free_kick_setup": "FKの準備",
    "free_kick": "フリーキック", "midfield_play": "中盤の攻防", "midfield_battle": "中盤の競り合い",
    "midfield_duel": "中盤の競り合い", "dribble_advance": "ドリブルで前進", "gk_catch": "GKのキャッチ",
    "warmup": "ウォームアップ", "warmup_or_halftime": "ウォームアップ・休憩",
    "warmup_or_non_match": "試合外の場面", "post_match": "試合後", "no_play": "プレーなし",
    "gk_1v1_stop": "GKの飛び出し", "play": "プレー", "shot": "シュート", "none": "場面の判定保留",
}
REFERENCE_FIELDS = {
    "own": ("home_summary_3pillars", "tactical_findings", "position_evaluations",
            "attack_defense_linkages", "next_match_actions"),
    "opponent": ("blueprint_3pillars", "neutralize_weapons", "exploit_weaknesses",
                 "unit_matchups", "key_players", "set_pieces", "training_menus"),
    "player": ("strengths", "growth_points"),
    "coach": ("player_feedbacks", "coaching_tempo"),
}
# Legacy reports did not ask for citations in these sections.
OPTIONAL_REFS = {"home_summary_3pillars", "blueprint_3pillars", "training_menus",
                 "coaching_tempo"}
CLIP_ID = re.compile(r"[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}")


def rows(items: Any) -> list[dict[str, Any]]:
    return [item for item in items if isinstance(item, dict)] if isinstance(items, list) else []


def number(value: Any) -> bool:
    # The browser consumes these as IEEE-754 numbers.
    return type(value) in (int, float) and abs(value) <= 2**53 - 1 and math.isfinite(value)


def mmss(sec: float) -> str:
    m, s = divmod(int(round(sec)), 60)
    return f"{m:02d}:{s:02d}"


def clip_clock(clip: dict[str, Any]) -> str:
    clock = mmss(clip["start_sec"]) if number(clip.get("start_sec")) else clip.get("mmss")
    index = clip.get("video_index")
    return f"映像{index}・{clock}" if index and clock else clock


def context_of(audit: dict[str, Any]) -> str:
    # Explicit phase wins. A penalty during regular play is still a match shot.
    value = audit.get("play_context")
    if value in CONTEXTS:
        return value
    if value is not None:
        return "unclear"
    event = str(audit.get("event_type") or "").lower()
    if re.search(r"warm[_ -]?up|half[_ -]?time|pre_match|post_match|no_play|non_match|"
                 r"ウォー?ムアップ|ハーフタイム|試合前|試合後|映像暗転|(?:pk|ｐｋ|ペナルティキック)戦.*準備", event):
        return "non_play"
    text = " ".join(str(audit.get(k) or "") for k in ("event_type", "observation", "goal_reason"))
    if not audit.get("is_shot") and re.search(r"プレー開始前|試合開始前の円陣|全編真っ暗|映像が完全に真っ暗", text):
        return "non_play"
    if re.search(r"(?:(?:PK|ＰＫ|ペナルティ(?:ー)?キック)\s*戦(?!ではな|でな|に備え|を想定)|shoot[_ -]?out)", text, re.I):
        return "shootout"
    if not audit or event == "none":
        return "unclear"
    return "match"


def restart_setup(audit: dict[str, Any]) -> bool:
    """Positioning or sideline audio before a restart does not establish its outcome."""
    if context_of(audit) != "match":
        return False
    if "restart_setup_only" in audit:
        return audit["restart_setup_only"] is True
    event = str(audit.get("event_type") or "").lower()
    if re.search(r"(?:_setup|キックの?準備|スローインの?準備|[cf]kの?準備)$", event):
        return True
    observation = str(audit.get("observation") or "").split("再開確認画像")[0]
    return bool(re.search(r"(?:終盤|終了間際|終了時点|終了まで)[^。]*(?:スローイン|キック|[CF]K)の?準備", observation)
                and not re.search(r"その後[^。]*(?:投げ|蹴り|再開した)", observation))


def shot_status(audit: dict[str, Any]) -> str:
    """Reasons to hold a candidate out of the sample statistics, or 'counted' / 'none'."""
    outcome = str(audit.get("shot_outcome") or "")
    if audit.get("shot_outcome_detail") == "gk_1v1_stop" or outcome == "gk_1v1_stop":
        return "GKの飛び出しで終了"
    if audit.get("is_shot") is not True:
        return "判定に不一致" if audit.get("is_goal") or outcome in SHOT_OUTCOMES else "none"
    if audit.get("polarity") == "unverified":
        return "映像で未確認"
    if restart_setup(audit):
        return "再開前の映像"
    if context_of(audit) in ("unclear", "non_play"):
        return "試合状況が不明"
    if audit.get("shot_team") not in ("own", "opp"):
        return "チーム不明"
    if audit.get("shot_confidence") not in ("high", "medium"):
        return "確信度が低い・不明"
    if outcome not in SHOT_OUTCOMES:
        return "結果不明"
    if audit.get("is_goal") is not (outcome == "goal"):
        return "得点判定に不一致"
    if outcome == "goal" and context_of(audit) == "match" and audit.get("restart_after") in (
            "goal_kick", "corner_kick", "throw_in", "free_kick", "play_continues"):
        return "得点と再開方法が不一致"
    return "counted"


def kick_time(clip: dict[str, Any], audit: dict[str, Any]) -> float | None:
    """Use the same in-clip offset for the shot button, photo and annotation request."""
    second, duration = audit.get("shot_sec_in_clip"), clip.get("duration_sec")
    if number(second) and number(duration) and 0 <= second < duration and shot_status(audit) == "counted":
        return second
    return None


def event_title(audit: dict[str, Any]) -> str:
    if not audit:
        return "映像のみ"
    if audit.get("event_type") == "match_start_kickoff" and context_of(audit) == "non_play":
        return "試合開始前"
    if audit.get("shot_outcome_detail") == "gk_1v1_stop":
        return "GKの飛び出し"
    if audit.get("is_shot"):
        phase = "PK戦" if context_of(audit) == "shootout" else "シュート"
        side = {"own": "自チーム", "opp": "相手"}.get(str(audit.get("shot_team")), "")
        label = SHOT_OUTCOMES.get(audit.get("shot_outcome"), "結果不明") if shot_status(audit) == "counted" else "判定保留"
        return f"{side}{phase}・{label}"
    tags = audit.get("pattern_tags")
    tag = tags[0] if isinstance(tags, list) and tags else ""
    event = str(audit.get("event_type") or audit.get("title") or audit.get("drill_phase")
                or audit.get("phase") or tag).strip()
    return EVENTS.get(event.lower()) or (event.replace("_", " ") if event else "プレー")


def measured_seconds(clips: list[dict[str, Any]]) -> float | None:
    """Union of source intervals. Overlapping windows must not inflate the viewing time."""
    intervals = []
    for clip in clips:
        start, duration = clip.get("start_sec"), clip.get("duration_sec")
        if not number(start) or not number(duration) or start < 0 or duration <= 0:
            return None
        # Match clocks restart at zero even when two fixtures share a single bundle.
        source = clip.get("coach_source")
        match = source.get("match") if isinstance(source, dict) else None
        key = (clip.get("video_index") or 1, match if isinstance(match, str) else "")
        intervals.append((key, start, start + duration))
    total, end = 0.0, 0.0
    current = None
    for index, start, stop in sorted(intervals):
        if current != index:
            current, end = index, 0.0
        total += max(0.0, stop - max(start, end))
        end = max(stop, end)
    return round(total, 2)


def clip_index(clips: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    result = {}
    for clip in clips:
        cid = clip.get("id") if isinstance(clip, dict) else None
        if not isinstance(cid, str) or not CLIP_ID.fullmatch(cid) or cid in result:
            raise ValueError("Invalid or duplicate source clip ID")
        if clip.get("video_index") is not None and (type(clip["video_index"]) is not int or not 1 <= clip["video_index"] <= 3):
            raise ValueError("Invalid source video number")
        result[cid] = clip
    return result


def indexed_annotations(clips: list[dict], annotations: Any) -> dict[str, dict]:
    """Do not draw a note on the wrong clip, time, or frame coordinate system."""
    source = clip_index(clips)
    result = {}
    for anno in rows(annotations):
        cid = anno.get("clipId")
        if not isinstance(cid, str) or cid not in source or cid in result:
            continue
        time = anno.get("timeSec")
        duration = source[cid].get("duration_sec")
        if not number(time) or not number(duration) or not 0 <= time < duration:
            continue
        shapes = []
        for shape in rows(anno.get("shapes")):
            keys = {"space": ("cx", "cy", "rx", "ry"), "arrow": ("x1", "y1", "x2", "y2")}.get(str(shape.get("type")))
            if keys and all(number(shape.get(k)) and 0 <= shape[k] <= 1 for k in keys):
                shape = dict(shape)
                if "cardIdx" in shape:
                    key = str(shape["cardIdx"])
                    if re.fullmatch(r"[0-9]{1,6}", key):
                        shape["cardIdx"] = int(key)
                    else:
                        shape.pop("cardIdx")
                shapes.append(shape)
        if shapes:
            # Only link arrows and descriptions to an unambiguous space.
            # Missing or repeated keys still get their own numbered pin.
            indices = Counter(s.get("cardIdx") for s in shapes if s["type"] == "space")
            for shape in shapes:
                if indices[shape.get("cardIdx")] != 1:
                    shape.pop("cardIdx", None)
            result[cid] = {"timeSec": time, "note": anno.get("note"), "shapes": shapes,
                           "spaceCards": rows(anno.get("spaceCards"))}
    return result


def prepare_review(data: dict[str, Any], clips: list[dict[str, Any]], mode: str) -> tuple[dict[str, Any], dict[str, Any]]:
    """Project the response for display and count exclusions. The raw report_data.json stays intact."""
    source = clip_index(clips)
    audits = rows(data.get("clip_audits"))
    counts = Counter(a["clip_id"] for a in audits if isinstance(a.get("clip_id"), str))
    by_id = {}
    for audit in audits:
        cid = audit.get("clip_id")
        # No last-write-wins for conflicting model rows.
        if not isinstance(cid, str) or cid not in source or counts[cid] != 1:
            continue
        if not isinstance(audit.get("observation"), str) or not audit["observation"].strip():
            continue
        clip = source[cid]
        clock = clip_clock(clip)
        by_id[cid] = {**audit, "timestamp_mmss": clock or audit.get("timestamp_mmss") or "—"}
        if mode in ("own", "opponent"):
            by_id[cid]["play_context"] = context_of(audit)
            by_id[cid]["restart_setup_only"] = restart_setup(audit)
    ordered = [by_id[cid] for cid in source if cid in by_id]
    valid = {cid for cid, row in by_id.items() if row.get("play_context") not in ("non_play", "unclear")
             and not row.get("restart_setup_only") and row.get("polarity") != "unverified"}
    clean = {**data, "clip_audits": ordered}
    invalid_refs = 0
    repeated_refs = 0
    supplemental_refs = 0
    unlinked = 0
    for field in REFERENCE_FIELDS.get(mode, ()):
        section = []
        for row in rows(data.get(field)):
            key = "evidence_clip_ids" if field in ("position_evaluations", "next_match_actions") else "clip_ids"
            # Only the schema's citation key may drive links, even for legacy records.
            row = {k: v for k, v in row.items() if k == key or k not in ("clip_ids", "evidence_clip_ids", "context_clip_ids")}
            if key not in row and field in OPTIONAL_REFS:
                section.append(row)
                continue
            refs, context_refs = [], []
            candidates = row.get(key) if isinstance(row.get(key), list) else []
            if field == "player_feedbacks" and key not in row:
                candidates = [cid for cid, a in by_id.items() if isinstance(a.get("active_player_ids"), list)
                              and row.get("player_id") in a["active_player_ids"]]
            for ref in candidates:
                if not isinstance(ref, str) or ref not in by_id or by_id[ref].get("polarity") == "unverified":
                    invalid_refs += 1
                elif field == "player_feedbacks" and (not row.get("player_id")
                        or not isinstance(by_id[ref].get("active_player_ids"), list)
                        or row["player_id"] not in by_id[ref]["active_player_ids"]):
                    invalid_refs += 1
                elif mode == "player" and by_id[ref].get("polarity") != ("strength" if field == "strengths" else "growth"):
                    invalid_refs += 1
                elif ref in refs or ref in context_refs:
                    repeated_refs += 1
                elif ref not in valid:
                    context_refs.append(ref)
                    supplemental_refs += 1
                else:
                    refs.append(ref)
            if not refs:
                unlinked += 1
            if (field == "player_feedbacks" or mode == "player") and not refs:
                continue  # Never attach a rating to an unidentified player.
            section.append({**row, key: refs, "context_clip_ids": context_refs})
        clean[field] = section
    if mode == "player" and not any(row.get("polarity") in ("growth", "strength") for row in ordered):
        clean.update(headline="本人のプレーを特定できませんでした", summary="ウェアや番号を確認し、別の角度や場面も確認してください。",
                     growth_staircase=[], next_match_kpis=[], drills=[])
    if mode == "own":
        clean["next_match_actions"].sort(key=lambda row: row["priority"] if number(row.get("priority")) else math.inf)
    quality = {
        "schema": "vertex-report-quality/v1",
        "clip_count": len(source), "reviewed_count": len(ordered),
        "reviewed_seconds": measured_seconds([source[a["clip_id"]] for a in ordered]),
        "missing_audits": len(source) - len(ordered),
        "duplicate_audits": sum(n - 1 for cid, n in counts.items() if cid in source),
        "unknown_audits": sum(1 for a in audits if not isinstance(a.get("clip_id"), str) or a["clip_id"] not in source),
        "invalid_references": invalid_refs, "supplemental_references": supplemental_refs, "repeated_references": repeated_refs, "unlinked_items": unlinked,
    }
    if mode in ("own", "opponent"):
        quality["contexts"] = {phase: sum(a["play_context"] == phase for a in ordered) for phase in CONTEXTS}
        quality["restart_setups"] = sum(a["restart_setup_only"] for a in ordered)
        quality["match_shots"] = sum(a["play_context"] == "match" and shot_status(a) == "counted" for a in ordered)
        quality["shootout_kicks"] = sum(a["play_context"] == "shootout" and shot_status(a) == "counted" for a in ordered)
        quality["held_candidates"] = sum(shot_status(a) not in ("none", "counted") for a in ordered)
    return clean, quality
