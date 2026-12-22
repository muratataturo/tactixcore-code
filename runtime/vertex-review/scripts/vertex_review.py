#!/usr/bin/env python3
"""Generate own-team or opponent-scouting 9-tab reports via Vertex AI (gemini-4-neon / gemini-helium)."""
from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import math
import os
import statistics
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

from google import genai
from google.genai import types
from google.oauth2.credentials import Credentials

from render_vertex_report import estimate_vertex_cost, mmss, render_generic_html, render_opponent_html, render_own_team_html
from render_player_and_coach import render_coach_html, render_player_html
from render_skill_templates import render_official_coach_html, render_official_player_html
from generate_space_annotations import generate_space_annotations
from generate_tactical_3d import generate_tactical_3d

OWN_TEAM_SCHEMA = {
    "type": "OBJECT",
    "required": [
        "home_summary_3pillars", "clip_audits", "tactical_findings",
        "position_evaluations", "attack_defense_linkages", "next_match_actions", "limitations"
    ],
    "properties": {
        "home_summary_3pillars": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["tag", "headline", "body"],
                "properties": {
                    "tag": {"type": "STRING"},
                    "headline": {"type": "STRING"},
                    "body": {"type": "STRING"},
                },
            },
        },
        "clip_audits": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": [
                    "clip_id", "timestamp_mmss", "event_type", "is_shot",
                    "shot_team", "shot_outcome", "shot_confidence", "is_goal",
                    "observation", "interpretation", "visible_jersey_numbers", "practice"
                ],
                "properties": {
                    "clip_id": {"type": "STRING"},
                    "timestamp_mmss": {"type": "STRING"},
                    "event_type": {"type": "STRING"},
                    "is_shot": {"type": "BOOLEAN"},
                    "shot_team": {"type": "STRING", "enum": ["own", "opp", "none"]},
                    "shot_outcome": {"type": "STRING", "enum": ["goal", "saved", "blocked", "off_target", "none"]},
                    "shot_confidence": {"type": "STRING", "enum": ["high", "medium", "low"]},
                    "shot_x_pct": {"type": "NUMBER"},
                    "shot_y_pct": {"type": "NUMBER"},
                    "is_goal": {"type": "BOOLEAN"},
                    "observation": {"type": "STRING"},
                    "interpretation": {"type": "STRING"},
                    "visible_jersey_numbers": {"type": "ARRAY", "items": {"type": "STRING"}},
                    "practice": {"type": "STRING"},
                },
            },
        },
        "tactical_findings": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["id", "category", "title", "clip_ids", "bullets", "coaching_rule"],
                "properties": {
                    "id": {"type": "STRING"},
                    "category": {"type": "STRING", "enum": ["strength", "issue"]},
                    "title": {"type": "STRING"},
                    "clip_ids": {"type": "ARRAY", "items": {"type": "STRING"}},
                    "bullets": {"type": "ARRAY", "items": {"type": "STRING"}},
                    "coaching_rule": {"type": "STRING"},
                },
            },
        },
        "position_evaluations": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["position", "rating_1to5", "strength", "issue", "evidence_clip_ids"],
                "properties": {
                    "position": {"type": "STRING"},
                    "rating_1to5": {"type": "INTEGER"},
                    "strength": {"type": "STRING"},
                    "issue": {"type": "STRING"},
                    "evidence_clip_ids": {"type": "ARRAY", "items": {"type": "STRING"}},
                },
            },
        },
        "attack_defense_linkages": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["id", "phase", "title", "summary", "clip_ids"],
                "properties": {
                    "id": {"type": "STRING"},
                    "phase": {"type": "STRING", "enum": ["attack", "defense", "transition"]},
                    "title": {"type": "STRING"},
                    "summary": {"type": "STRING"},
                    "clip_ids": {"type": "ARRAY", "items": {"type": "STRING"}},
                },
            },
        },
        "next_match_actions": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["priority", "title", "drill_name", "success_criteria", "evidence_clip_ids"],
                "properties": {
                    "priority": {"type": "INTEGER"},
                    "title": {"type": "STRING"},
                    "drill_name": {"type": "STRING"},
                    "success_criteria": {"type": "STRING"},
                    "evidence_clip_ids": {"type": "ARRAY", "items": {"type": "STRING"}},
                },
            },
        },
        "limitations": {"type": "ARRAY", "items": {"type": "STRING"}},
    },
}

OPPONENT_SCHEMA = {
    "type": "OBJECT",
    "required": [
        "blueprint_3pillars", "clip_audits", "neutralize_weapons",
        "exploit_weaknesses", "unit_matchups", "key_players",
        "set_pieces", "training_menus", "coaching_keywords", "limitations"
    ],
    "properties": {
        "blueprint_3pillars": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["tag", "headline", "body"],
                "properties": {
                    "tag": {"type": "STRING"},
                    "headline": {"type": "STRING"},
                    "body": {"type": "STRING"},
                },
            },
        },
        "clip_audits": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": [
                    "clip_id", "timestamp_mmss", "is_shot", "shot_team",
                    "shot_outcome", "shot_confidence", "is_goal", "observation", "pattern_tags"
                ],
                "properties": {
                    "clip_id": {"type": "STRING"},
                    "timestamp_mmss": {"type": "STRING"},
                    "is_shot": {"type": "BOOLEAN"},
                    "shot_team": {"type": "STRING", "enum": ["own", "opp", "none"]},
                    "shot_outcome": {"type": "STRING", "enum": ["goal", "saved", "blocked", "off_target", "none"]},
                    "shot_confidence": {"type": "STRING", "enum": ["high", "medium", "low"]},
                    "shot_x_pct": {"type": "NUMBER"},
                    "shot_y_pct": {"type": "NUMBER"},
                    "is_goal": {"type": "BOOLEAN"},
                    "observation": {"type": "STRING"},
                    "pattern_tags": {"type": "ARRAY", "items": {"type": "STRING"}},
                },
            },
        },
        "neutralize_weapons": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["id", "title", "bullets", "counter_rule", "clip_ids"],
                "properties": {
                    "id": {"type": "STRING"},
                    "title": {"type": "STRING"},
                    "bullets": {"type": "ARRAY", "items": {"type": "STRING"}},
                    "counter_rule": {"type": "STRING"},
                    "clip_ids": {"type": "ARRAY", "items": {"type": "STRING"}},
                },
            },
        },
        "exploit_weaknesses": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["id", "title", "bullets", "attack_rule", "clip_ids"],
                "properties": {
                    "id": {"type": "STRING"},
                    "title": {"type": "STRING"},
                    "bullets": {"type": "ARRAY", "items": {"type": "STRING"}},
                    "attack_rule": {"type": "STRING"},
                    "clip_ids": {"type": "ARRAY", "items": {"type": "STRING"}},
                },
            },
        },
        "unit_matchups": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["zone", "risk_level", "counter_action", "clip_ids"],
                "properties": {
                    "zone": {"type": "STRING"},
                    "risk_level": {"type": "STRING", "enum": ["high_alert", "balanced", "target_weakness"]},
                    "counter_action": {"type": "STRING"},
                    "clip_ids": {"type": "ARRAY", "items": {"type": "STRING"}},
                },
            },
        },
        "key_players": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["label", "role", "threat_1to5", "traits", "counter_rule", "clip_ids"],
                "properties": {
                    "label": {"type": "STRING"},
                    "role": {"type": "STRING"},
                    "threat_1to5": {"type": "INTEGER"},
                    "traits": {"type": "ARRAY", "items": {"type": "STRING"}},
                    "counter_rule": {"type": "STRING"},
                    "clip_ids": {"type": "ARRAY", "items": {"type": "STRING"}},
                },
            },
        },
        "set_pieces": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["type", "observation", "counter_plan", "clip_ids"],
                "properties": {
                    "type": {"type": "STRING"},
                    "observation": {"type": "STRING"},
                    "counter_plan": {"type": "STRING"},
                    "clip_ids": {"type": "ARRAY", "items": {"type": "STRING"}},
                },
            },
        },
        "training_menus": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["day", "title", "focus", "success_criteria"],
                "properties": {
                    "day": {"type": "STRING"},
                    "title": {"type": "STRING"},
                    "focus": {"type": "STRING"},
                    "success_criteria": {"type": "STRING"},
                },
            },
        },
        "coaching_keywords": {"type": "ARRAY", "items": {"type": "STRING"}},
        "limitations": {"type": "ARRAY", "items": {"type": "STRING"}},
    },
}


HORIZON_AUDIT_SCHEMA = {
    "type": "OBJECT",
    "required": [
        "has_goal_attempt_or_shot", "shot_team", "shot_outcome", "shot_confidence",
        "shot_sec_in_clip", "is_goal", "kickoff_observed_after", "restart_after",
        "goal_reason", "event_type", "visible_jersey_numbers", "observation",
    ],
    "properties": {
        "has_goal_attempt_or_shot": {"type": "BOOLEAN"},
        "shot_team": {"type": "STRING", "enum": ["own", "opp", "none"]},
        "shot_outcome": {"type": "STRING", "enum": ["goal", "saved", "gk_1v1_stop", "blocked", "off_target", "none"]},
        "shot_confidence": {"type": "STRING", "enum": ["high", "medium", "low"]},
        "shot_sec_in_clip": {"type": "NUMBER"},
        "is_goal": {"type": "BOOLEAN"},
        "kickoff_observed_after": {"type": "BOOLEAN"},
        "restart_after": {"type": "STRING", "enum": ["kickoff", "goal_kick", "corner_kick", "throw_in", "free_kick", "play_continues", "unclear"]},
        "goal_reason": {"type": "STRING"},
        "event_type": {"type": "STRING"},
        "visible_jersey_numbers": {"type": "ARRAY", "items": {"type": "STRING"}},
        "observation": {"type": "STRING"},
    },
}

PLAYER_AUDIT_SCHEMA = {
    "type": "OBJECT",
    "required": ["clip_id", "polarity", "phase", "title", "observation", "action_cue", "highlight_score"],
    "properties": {
        "clip_id": {"type": "STRING"},
        "polarity": {"type": "STRING", "enum": ["strength", "growth"]},
        "phase": {"type": "STRING"},
        "title": {"type": "STRING"},
        "observation": {"type": "STRING"},
        "action_cue": {"type": "STRING"},
        "highlight_score": {"type": "INTEGER"},
    },
}

PLAYER_SCHEMA = {
    "type": "OBJECT",
    "required": [
        "headline", "summary", "strengths", "growth_points",
        "growth_staircase", "next_match_kpis", "drills", "clip_audits", "limitations"
    ],
    "properties": {
        "headline": {"type": "STRING"},
        "summary": {"type": "STRING"},
        "strengths": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["title", "detail", "clip_ids"],
                "properties": {
                    "title": {"type": "STRING"},
                    "detail": {"type": "STRING"},
                    "clip_ids": {"type": "ARRAY", "items": {"type": "STRING"}},
                },
            },
        },
        "growth_points": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["title", "detail", "coaching_rule", "clip_ids"],
                "properties": {
                    "title": {"type": "STRING"},
                    "detail": {"type": "STRING"},
                    "coaching_rule": {"type": "STRING"},
                    "clip_ids": {"type": "ARRAY", "items": {"type": "STRING"}},
                },
            },
        },
        "growth_staircase": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["stage", "focus", "criteria", "drill"],
                "properties": {
                    "stage": {"type": "STRING"},
                    "focus": {"type": "STRING"},
                    "criteria": {"type": "STRING"},
                    "drill": {"type": "STRING"},
                },
            },
        },
        "next_match_kpis": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["metric", "target", "how_to_measure"],
                "properties": {
                    "metric": {"type": "STRING"},
                    "target": {"type": "STRING"},
                    "how_to_measure": {"type": "STRING"},
                },
            },
        },
        "drills": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["name", "focus", "success_criteria"],
                "properties": {
                    "name": {"type": "STRING"},
                    "focus": {"type": "STRING"},
                    "success_criteria": {"type": "STRING"},
                },
            },
        },
        "clip_audits": {"type": "ARRAY", "items": PLAYER_AUDIT_SCHEMA},
        "limitations": {"type": "ARRAY", "items": {"type": "STRING"}},
    },
}

COACH_AUDIT_SCHEMA = {
    "type": "OBJECT",
    "required": ["clip_id", "drill_phase", "polarity", "observation", "coaching_note", "active_player_ids"],
    "properties": {
        "clip_id": {"type": "STRING"},
        "drill_phase": {"type": "STRING"},
        "polarity": {"type": "STRING", "enum": ["good", "issue"]},
        "observation": {"type": "STRING"},
        "coaching_note": {"type": "STRING"},
        "active_player_ids": {"type": "ARRAY", "items": {"type": "STRING"}},
    },
}

COACH_SCHEMA = {
    "type": "OBJECT",
    "required": [
        "headline", "summary", "player_feedbacks", "coaching_tempo",
        "next_session_plan", "clip_audits", "limitations"
    ],
    "properties": {
        "headline": {"type": "STRING"},
        "summary": {"type": "STRING"},
        "player_feedbacks": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["player_id", "label", "strength", "focus", "one_min_message", "scores"],
                "properties": {
                    "player_id": {"type": "STRING"},
                    "label": {"type": "STRING"},
                    "strength": {"type": "STRING"},
                    "focus": {"type": "STRING"},
                    "one_min_message": {"type": "STRING"},
                    "scores": {
                        "type": "OBJECT",
                        "required": ["core", "step", "duel_tech", "defense_decision"],
                        "properties": {
                            "core": {"type": "INTEGER"},
                            "step": {"type": "INTEGER"},
                            "duel_tech": {"type": "INTEGER"},
                            "defense_decision": {"type": "INTEGER"},
                        },
                    },
                },
            },
        },
        "coaching_tempo": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["topic", "observation", "coaching_tip"],
                "properties": {
                    "topic": {"type": "STRING"},
                    "observation": {"type": "STRING"},
                    "coaching_tip": {"type": "STRING"},
                },
            },
        },
        "next_session_plan": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["duration", "drill", "focus", "criteria"],
                "properties": {
                    "duration": {"type": "STRING"},
                    "drill": {"type": "STRING"},
                    "focus": {"type": "STRING"},
                    "criteria": {"type": "STRING"},
                },
            },
        },
        "clip_audits": {"type": "ARRAY", "items": COACH_AUDIT_SCHEMA},
        "limitations": {"type": "ARRAY", "items": {"type": "STRING"}},
    },
}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def probe_video_info(path: Path) -> tuple[float, int, int]:
    out = subprocess.check_output([
        "ffprobe", "-v", "error", "-select_streams", "v:0",
        "-show_entries", "stream=width,height:format=duration",
        "-of", "json", str(path),
    ], text=True)
    data = json.loads(out)
    dur = float(data["format"]["duration"])
    st = (data.get("streams") or [{}])[0]
    return dur, int(st.get("width") or 1920), int(st.get("height") or 1080)


def probe_duration(path: Path) -> float:
    return float(subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(path)
    ], text=True).strip())


def resolve_horizon_crop(w: int, h: int, override: str | None) -> tuple[int, int, int, int]:
    if override:
        parts = [int(x) for x in override.split(":")]
        if len(parts) != 4:
            raise ValueError(f"Invalid --horizon-crop (expected W:H:X:Y): {override}")
        cw, ch, cx, cy = parts
        return max(16, min(w, cw)), max(16, min(h, ch)), max(0, min(w - 16, cx)), max(0, min(h - 16, cy))
    if w == 1920 and h == 1080:
        return 1920, 460, 0, 250
    ch = max(16, int(round(h * 0.426)) // 2 * 2)
    cy = max(0, min(h - ch, int(round(h * 0.231)) // 2 * 2))
    return w, ch, 0, cy


def sum_usage(usages: list[dict[str, Any]]) -> dict[str, int]:
    keys = ["prompt_tokens", "candidates_tokens", "thoughts_tokens", "total_tokens"]
    return {k: sum(int(u.get(k) or 0) for u in usages) for k in keys}


def _is_blank_frame(cap: Any, sec: float) -> bool:
    """Return True when the sampled frame is pitch-black or near-uniform (dead feed)."""
    try:
        import cv2
        import numpy as np
        cap.set(cv2.CAP_PROP_POS_MSEC, max(0.0, sec) * 1000.0)
        ok, frame = cap.read()
        if not ok or frame is None:
            return False
        small = cv2.resize(frame, (160, 90))
        gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
        mean_val = float(np.mean(gray))
        std_val = float(np.std(gray))
        return mean_val < 16.0 or std_val < 5.0
    except Exception:
        return False


def select_clip_windows(
    dur: float,
    max_clips: int = 12,
    span: float = 16.0,
    spec_windows: list[dict[str, Any]] | None = None,
    cap: Any = None,
) -> tuple[list[tuple[float, float]], int]:
    """Select active (non-blank) clip windows from optional annotation timestamps or evenly across video."""
    cap_n = max(4, min(40, int(max_clips or 12)))
    span = min(max(4.0, float(span)), dur)
    max_start = max(0.0, dur - span)
    skipped = 0

    def active(start_s: float, clip_d: float) -> bool:
        nonlocal skipped
        if cap is None:
            return True
        if _is_blank_frame(cap, start_s + clip_d * 0.5):
            skipped += 1
            return False
        return True

    chosen: list[tuple[float, float]] = []
    if spec_windows:
        norm: list[tuple[float, float]] = []
        for entry in spec_windows:
            try:
                st = max(0.0, min(max_start, float(entry.get("start_sec", 0.0))))
                cd = float(entry.get("duration_sec", span))
                cd = max(4.0, min(20.0, cd, dur - st))
            except Exception:
                continue
            if norm and st < norm[-1][0] + norm[-1][1] * 0.6:
                continue
            norm.append((st, cd))
        if len(norm) > cap_n:
            norm = [norm[int(round(i * (len(norm) - 1) / max(1, cap_n - 1)))] for i in range(cap_n)]
        for st, cd in norm:
            if active(st, cd):
                chosen.append((round(st, 2), round(cd, 2)))

    if len(chosen) < cap_n and not (spec_windows and len(chosen) >= 4):
        target_fill = cap_n - len(chosen)
        probe_n = min(max(target_fill * 3, 12), 72)
        candidates: list[float] = []
        for i in range(probe_n):
            st = max(0.0, min(max_start, (i + 0.5) * dur / probe_n - span / 2))
            if any(abs(st - cs) < span * 0.8 for cs, _ in chosen):
                continue
            if active(st, span):
                candidates.append(st)
        if not candidates and not chosen:
            fallback_n = min(cap_n, max(4, math.floor(dur / span)))
            return [
                (round(max(0.0, (i + 0.5) * dur / fallback_n - span / 2), 2), round(span, 2))
                for i in range(fallback_n)
            ], skipped
        if len(candidates) > target_fill:
            candidates = [
                candidates[int(round(i * (len(candidates) - 1) / max(1, target_fill - 1)))]
                for i in range(target_fill)
            ]
        for st in candidates:
            chosen.append((round(st, 2), round(span, 2)))
        chosen.sort(key=lambda pair: pair[0])

    return chosen[:cap_n], skipped


def prepare_clips(args: argparse.Namespace, run_dir: Path) -> list[dict[str, Any]]:
    clips_out = run_dir / "clips"
    thumbs_out = run_dir / "thumbs"
    proxies_out = run_dir / "proxies"
    clips_out.mkdir(parents=True, exist_ok=True)
    thumbs_out.mkdir(parents=True, exist_ok=True)
    proxies_out.mkdir(parents=True, exist_ok=True)

    specs: list[dict[str, Any]] = []
    if args.clips_dir and args.clips_spec:
        raw_specs = json.loads(Path(args.clips_spec).read_text(encoding="utf-8"))
        cdir = Path(args.clips_dir).resolve()
        for entry in raw_specs:
            cid = entry["id"]
            src = cdir / entry.get("filename", f"{cid}.mp4")
            if not src.is_file():
                continue
            dst = clips_out / f"{cid}.mp4"
            if not dst.exists():
                dst.symlink_to(src)
            specs.append({
                "id": cid,
                "start_sec": float(entry.get("start_sec", 0.0)),
                "label": entry.get("label") or f"{mmss(float(entry.get('start_sec', 0.0)))} {cid}",
                "clip_path": dst,
            })
    else:
        src_video = Path(args.input).resolve()
        if not src_video.is_file():
            raise FileNotFoundError(f"Video input not found as local file: {src_video}")
        dur = probe_duration(src_video)
        if not math.isfinite(dur) or dur < 5:
            raise ValueError("Video duration too short")
        raw_spec_windows = None
        if args.clips_spec and Path(args.clips_spec).is_file():
            loaded = json.loads(Path(args.clips_spec).read_text(encoding="utf-8"))
            if isinstance(loaded, list):
                raw_spec_windows = loaded
        cap = None
        try:
            import cv2
            cap = cv2.VideoCapture(str(src_video))
            if not cap.isOpened():
                cap.release()
                cap = None
        except Exception:
            cap = None
        try:
            max_clips = max(4, min(40, int(getattr(args, "max_clips", 12) or 12)))
            windows, skipped_blank = select_clip_windows(dur, max_clips=max_clips, span=16.0, spec_windows=raw_spec_windows, cap=cap)
        finally:
            if cap is not None:
                cap.release()
        if skipped_blank:
            print(f"[vertex-review] skipped {skipped_blank} dark/blank candidate windows", file=sys.stderr, flush=True)
        for i, (start, clip_dur) in enumerate(windows):
            cid = f"clip_{i+1:02d}"
            dst = clips_out / f"{cid}.mp4"
            subprocess.run([
                "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                "-ss", f"{start:.3f}", "-i", str(src_video), "-t", f"{clip_dur:.3f}",
                "-c:v", "libx264", "-preset", "fast", "-crf", "23", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-b:a", "96k", "-movflags", "+faststart", str(dst)
            ], check=True)
            specs.append({"id": cid, "start_sec": round(start, 2), "label": f"{mmss(start)} {cid}", "clip_path": dst})

    preprocess_mode = getattr(args, "preprocess_mode", "horizon")
    horizon_crop_override = getattr(args, "horizon_crop", None)
    match_video_raw = getattr(args, "match_video", None)
    match_video_path: Path | None = None
    if match_video_raw and Path(match_video_raw).is_file():
        match_video_path = Path(match_video_raw).resolve()
    elif args.input and Path(args.input).is_file():
        match_video_path = Path(args.input).resolve()
    match_dur = probe_duration(match_video_path) if match_video_path else None

    horizon_dir = run_dir / "horizon_4fps"
    kickoff_dir = run_dir / "kickoff_strips"
    if preprocess_mode == "horizon":
        horizon_dir.mkdir(parents=True, exist_ok=True)
        if match_video_path:
            kickoff_dir.mkdir(parents=True, exist_ok=True)

    prepared = []
    for sp in specs:
        cid = sp["id"]
        cpath = sp["clip_path"]
        actual_dur, vid_w, vid_h = probe_video_info(cpath)
        thumb = thumbs_out / f"{cid}.jpg"
        if not thumb.is_file():
            t_mid = actual_dur * 0.5
            subprocess.run([
                "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                "-ss", f"{t_mid:.3f}", "-i", str(cpath),
                "-vf", "scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2,format=yuvj420p",
                "-frames:v", "1", "-q:v", "3", "-strict", "unofficial", str(thumb)
            ], check=True)
        proxy = proxies_out / f"{cid}.mp4"
        if not proxy.is_file() and preprocess_mode == "proxy":
            subprocess.run([
                "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                "-i", str(cpath),
                "-vf", "scale=854:480,fps=3",
                "-c:v", "libx264", "-preset", "fast", "-crf", "29", "-pix_fmt", "yuv420p",
                "-c:a", "aac", "-ac", "1", "-ar", "16000", "-b:a", "16k",
                "-movflags", "+faststart", str(proxy)
            ], check=True)
        horizon_path: Path | None = None
        strip_path: Path | None = None
        crop_str: str | None = None
        if preprocess_mode == "horizon":
            cw, ch, cx, cy = resolve_horizon_crop(vid_w, vid_h, horizon_crop_override)
            crop_str = f"{cw}:{ch}:{cx}:{cy}"
            horizon_path = horizon_dir / f"{cid}.mp4"
            if not horizon_path.is_file():
                subprocess.run([
                    "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                    "-i", str(cpath),
                    "-vf", f"crop={crop_str},fps=4",
                    "-c:v", "libx264", "-preset", "fast", "-crf", "28", "-pix_fmt", "yuv420p",
                    "-c:a", "aac", "-ac", "1", "-ar", "16000", "-b:a", "16k",
                    "-movflags", "+faststart", str(horizon_path)
                ], check=True)
            if match_video_path and match_dur:
                end_sec = float(sp["start_sec"]) + actual_dur
                strip_path = kickoff_dir / f"{cid}.jpg"
                if not strip_path.is_file():
                    sw = max(16, vid_w)
                    sh = max(16, min(vid_h, int(round(ch * 1.17)) // 2 * 2))
                    sy = max(0, min(vid_h - sh, cy))
                    ts = [min(max(0.0, match_dur - 1.0), end_sec + off) for off in (10.0, 22.0, 34.0, 44.0)]
                    inputs = [a for t in ts for a in ("-ss", f"{t:.2f}", "-i", str(match_video_path))]
                    flt = ";".join(
                        f"[{i}:v]crop={sw}:{sh}:0:{sy},scale=480:135,drawtext=text='+{off}s':x=8:y=6:fontsize=18:fontcolor=white:box=1:boxcolor=black@0.6[v{i}]"
                        for i, off in enumerate((10, 22, 34, 44))
                    )
                    subprocess.run([
                        "ffmpeg", "-nostdin", "-hide_banner", "-loglevel", "error", "-y",
                        *inputs,
                        "-filter_complex", f"{flt};[v0][v1][v2][v3]hstack=inputs=4,format=yuvj420p[v]",
                        "-map", "[v]", "-frames:v", "1", "-q:v", "3", "-strict", "unofficial", str(strip_path)
                    ], check=True)
        active_video = horizon_path if horizon_path else proxy
        prepared.append({
            "id": cid,
            "start_sec": sp["start_sec"],
            "duration_sec": round(actual_dur, 2),
            "mmss": mmss(sp["start_sec"]),
            "label": sp["label"],
            "clip_sha256": sha256_file(cpath),
            "proxy_path": str(active_video),
            "proxy_bytes": active_video.stat().st_size,
            "proxy_sha256": sha256_file(active_video),
            "horizon_path": str(horizon_path) if horizon_path else None,
            "horizon_crop": crop_str,
            "strip_path": str(strip_path) if strip_path else None,
            "strip_bytes": strip_path.stat().st_size if strip_path else 0,
        })
    return prepared


def build_client(project: str, location: str, account: str | None) -> genai.Client:
    if account:
        tok = subprocess.check_output(
            ["gcloud", "auth", "print-access-token", f"--account={account}"],
            text=True,
        ).strip()
        creds = Credentials(token=tok)
    else:
        import google.auth
        creds, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/cloud-platform"])
    return genai.Client(
        vertexai=True,
        project=project,
        location=location,
        credentials=creds,
        http_options=types.HttpOptions(
            api_version="v1beta1",
            timeout=300000,
            retry_options=types.HttpRetryOptions(attempts=2),
        ),
    )


def call_vertex_json(
    client: genai.Client,
    model: str,
    thinking_level: str,
    parts: list[types.Part],
    schema: dict[str, Any],
) -> tuple[dict[str, Any], dict[str, Any]]:
    level_enum = getattr(types.ThinkingLevel, thinking_level.upper())
    config = types.GenerateContentConfig(
        response_mime_type="application/json",
        response_schema=schema,
        max_output_tokens=65536,
        temperature=0.2,
        thinking_config=types.ThinkingConfig(thinking_level=level_enum),
    )
    payload_bytes = sum(len(p.inline_data.data) for p in parts if getattr(p, "inline_data", None))
    last_err = None
    for attempt in range(1, 3):
        t0 = time.perf_counter()
        try:
            resp = client.models.generate_content(
                model=model,
                contents=[types.Content(role="user", parts=parts)],
                config=config,
            )
            wall = round(time.perf_counter() - t0, 3)
            cand = resp.candidates[0] if resp.candidates else None
            finish = str(getattr(cand, "finish_reason", "UNKNOWN"))
            if "MAX_TOKENS" in finish:
                raise RuntimeError(f"Output truncated (finish_reason={finish})")
            parsed = json.loads(resp.text or "")
            um = resp.usage_metadata
            meta = {
                "model_requested": model,
                "model_version": getattr(resp, "model_version", None),
                "thinking_level": thinking_level,
                "finish_reason": finish,
                "attempt": attempt,
                "wall_sec": wall,
                "payload_bytes": payload_bytes,
                "usage": {
                    "prompt_tokens": getattr(um, "prompt_token_count", None),
                    "candidates_tokens": getattr(um, "candidates_token_count", None),
                    "thoughts_tokens": getattr(um, "thoughts_token_count", None),
                    "total_tokens": getattr(um, "total_token_count", None),
                },
            }
            return parsed, meta
        except Exception as exc:
            last_err = exc
            if attempt == 2:
                raise
            time.sleep(2.0)
    raise RuntimeError(str(last_err))


def build_horizon_prompt(team_name: str, own_kit: str, opponent_name: str, opponent_kit: str, has_strip: bool) -> str:
    strip_desc = (
        "素材2: **クリップ終了後 +10s / +22s / +34s / +44s の再開確認画像（4枚横並び）** — 得点後のセンターサークル・キックオフ再開があったかを判定するための決定的証拠。\n"
        if has_strip
        else "※本クリップには終了後再開ストリップが付属していないため、クリップ内の映像・音声のみで厳密に判断してください。\n"
    )
    return (
        "あなたは高校サッカーの映像監査官です。提供された素材を見て厳密なJSONを返してください。\n"
        "素材1: **水平ピッチ帯クロップ動画（4fps・音声付き）** — 空と手前を省き、選手・GK・ゴール・ボールを大きく映した本編クリップ。\n"
        f"{strip_desc}"
        f"- 自チーム（own）: {team_name}（{own_kit}）\n"
        f"- 相手チーム（opp）: {opponent_name}（{opponent_kit}）\n"
        "厳守判定ルール:\n"
        "1. **is_goal / kickoff_observed_after（超厳格）**: "
        "再開確認画像で「インプレー継続」「ゴールキック・CK・スローイン再開」の場合は **絶対に is_goal=false**。"
        "音声が「ナイスセーブ／ナイスカバー／（名前）ナイス！」＋拍手で、ゴールキック（パント）後に中盤へボールが飛んだ場面をキックオフと誤認しない。"
        "実際にゴールネット揺れ・攻撃側の明確な祝福・センターサークルからのキックオフ再開が確認できた時だけ is_goal=true。\n"
        "2. **has_goal_attempt_or_shot（シュート・決定機フィニッシュ判定）**: 次のいずれかが確認できれば **true** にする：\n"
        "   - 枠外へ外れたシュート（off_target）\n"
        "   - DFにブロックされたシュートやゴール前混戦の決定打ブロック（blocked）\n"
        "   - GKにセーブされたシュート（saved）\n"
        "   - **DFライン背後への1対1抜け出しに対し、GKがPA内外へ飛び出してフィニッシュを阻んだ・交錯した決定的局面（gk_1v1_stop）**\n"
        "   - ゴール（goal）\n"
        "   逆に、中盤のパス・サイドのスローイン・ゴール前へ入る前のクロス・クリア・競り合いだけ（GKやゴール前の決定打なし）は **false**。\n"
        "3. 背番号が実際に読める場合のみ visible_jersey_numbers に記載し、読めなければ空配列にする。選手名は推測しない。\n"
        "4. 実際に映像・音声で確認できた事実だけを自然な指導用日本語で記述する。"
    )


def run_horizon_audit(
    project: str,
    location: str,
    account: str | None,
    model: str,
    thinking_level: str,
    clips: list[dict[str, Any]],
    team_name: str,
    own_kit: str,
    opponent_name: str,
    opponent_kit: str,
    concurrency: int = 4,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, Any]]:
    tok = None
    if account:
        tok = subprocess.check_output(
            ["gcloud", "auth", "print-access-token", f"--account={account}"], text=True
        ).strip()
    # Pre-build Pydantic HttpOptions/HttpRetryOptions once on main thread to avoid model_rebuild race
    shared_http_options = types.HttpOptions(
        api_version="v1beta1",
        timeout=180000,
        retry_options=types.HttpRetryOptions(attempts=2),
    )

    def _one(clip: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
        if tok:
            creds = Credentials(token=tok)
        else:
            import google.auth
            creds, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/cloud-platform"])
        client = genai.Client(
            vertexai=True, project=project, location=location, credentials=creds,
            http_options=shared_http_options,
        )
        has_strip = bool(clip.get("strip_path") and Path(clip["strip_path"]).is_file())
        prompt = build_horizon_prompt(team_name, own_kit, opponent_name, opponent_kit, has_strip)
        parts = [
            types.Part.from_text(text=prompt + f"\n[CLIP {clip['id']} | 試合経過 {clip['mmss']} | クリップ長 {clip['duration_sec']}秒]"),
            types.Part.from_text(text="素材1: 水平ピッチ帯クロップ動画（4fps・音声付き）"),
            types.Part.from_bytes(data=Path(clip["proxy_path"]).read_bytes(), mime_type="video/mp4"),
        ]
        if has_strip:
            parts.append(types.Part.from_text(text="素材2: クリップ終了後 +10s / +22s / +34s / +44s の再開確認画像"))
            parts.append(types.Part.from_bytes(data=Path(clip["strip_path"]).read_bytes(), mime_type="image/jpeg"))
        parsed, meta = call_vertex_json(client, model, thinking_level, parts, HORIZON_AUDIT_SCHEMA)
        meta["clip_id"] = clip["id"]
        outcome_raw = parsed.get("shot_outcome", "none")
        # Map gk_1v1_stop cleanly into template enum while preserving detail in observation
        outcome_norm = "saved" if outcome_raw == "gk_1v1_stop" else outcome_raw
        audit_row = {
            "clip_id": clip["id"],
            "timestamp_mmss": clip["mmss"],
            "event_type": parsed.get("event_type") or ("shot" if parsed.get("has_goal_attempt_or_shot") else "play"),
            "is_shot": bool(parsed.get("has_goal_attempt_or_shot")),
            "shot_team": parsed.get("shot_team", "none"),
            "shot_outcome": outcome_norm if parsed.get("has_goal_attempt_or_shot") else "none",
            "shot_outcome_detail": outcome_raw,
            "shot_confidence": parsed.get("shot_confidence", "medium"),
            "shot_sec_in_clip": float(parsed.get("shot_sec_in_clip") or 0.0),
            "is_goal": bool(parsed.get("is_goal")),
            "kickoff_observed_after": bool(parsed.get("kickoff_observed_after")),
            "restart_after": parsed.get("restart_after", "unclear"),
            "goal_reason": parsed.get("goal_reason", ""),
            "observation": parsed.get("observation", ""),
            "interpretation": "",
            "visible_jersey_numbers": list(parsed.get("visible_jersey_numbers") or []),
            "practice": "",
            "pattern_tags": [],
        }
        return audit_row, meta

    t0 = time.perf_counter()
    audits: list[dict[str, Any]] = []
    metas: list[dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, concurrency)) as ex:
        for arow, mrow in ex.map(_one, clips):
            audits.append(arow)
            metas.append(mrow)
    batch_wall = round(time.perf_counter() - t0, 2)
    audits.sort(key=lambda r: r["clip_id"])
    metas.sort(key=lambda r: r["clip_id"])
    walls = sorted(float(m["wall_sec"]) for m in metas)
    summary = {
        "batch_wall_sec": batch_wall,
        "count": len(walls),
        "p50_sec": round(statistics.median(walls), 3) if walls else 0.0,
        "p95_sec": round(walls[min(len(walls) - 1, int(len(walls) * 0.95))], 3) if walls else 0.0,
        "max_sec": round(max(walls), 3) if walls else 0.0,
        "sum_sec": round(sum(walls), 2),
        "usage": sum_usage([m["usage"] for m in metas]),
    }
    return audits, metas, summary


def merge_audited_clips(base_audits: list[dict[str, Any]], syn_audits: list[dict[str, Any]]) -> list[dict[str, Any]]:
    by_id = {str(r.get("clip_id")): r for r in (syn_audits or [])}
    merged = []
    for base in base_audits:
        syn = by_id.get(base["clip_id"], {})
        row = dict(base)
        for field in ("interpretation", "practice", "pattern_tags", "shot_x_pct", "shot_y_pct"):
            if syn.get(field) not in (None, "", []):
                row[field] = syn[field]
        if syn.get("event_type") and not row.get("event_type"):
            row["event_type"] = syn["event_type"]
        merged.append(row)
    return merged


def merge_hybrid_audits(
    stage1_audits: list[dict[str, Any]],
    stage2_audits: list[dict[str, Any]],
    rule: str = "a",
) -> list[dict[str, Any]]:
    by_id = {str(r["clip_id"]): r for r in stage2_audits}
    merged: list[dict[str, Any]] = []
    for s1 in stage1_audits:
        cid = str(s1["clip_id"])
        if cid not in by_id:
            merged.append(dict(s1))
            continue
        s2 = dict(by_id[cid])
        if rule == "b" and s1.get("is_shot") and not s2.get("is_shot"):
            s2["is_shot"] = True
            s2["shot_team"] = s1.get("shot_team", "none")
            s2["shot_outcome"] = s1.get("shot_outcome", "none")
            s2["shot_confidence"] = "low"
            s2["observation"] = f"[1次捕捉/2次非シュート保留] {s1.get('observation', '')} | verify: {s2.get('observation', '')}"
        merged.append(s2)
    return merged


def run_single_clip_audit(
    project: str,
    location: str,
    account: str | None,
    model: str,
    thinking_level: str,
    clips: list[dict[str, Any]],
    prompt_prefix: str,
    schema: dict[str, Any],
    concurrency: int = 4,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]], dict[str, Any]]:
    tok = None
    if account:
        tok = subprocess.check_output(
            ["gcloud", "auth", "print-access-token", f"--account={account}"], text=True
        ).strip()
    shared_http_options = types.HttpOptions(
        api_version="v1beta1",
        timeout=180000,
        retry_options=types.HttpRetryOptions(attempts=2),
    )

    def _one(clip: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
        if tok:
            creds = Credentials(token=tok)
        else:
            import google.auth
            creds, _ = google.auth.default(scopes=["https://www.googleapis.com/auth/cloud-platform"])
        client = genai.Client(
            vertexai=True, project=project, location=location, credentials=creds,
            http_options=shared_http_options,
        )
        parts = [
            types.Part.from_text(text=prompt_prefix + f"\n[CLIP {clip['id']} | 時刻 {clip['mmss']} | 長さ {clip['duration_sec']}秒]"),
            types.Part.from_text(text="素材1: 音声付き動画クリップ（3fps・フルフレーム）"),
            types.Part.from_bytes(data=Path(clip["proxy_path"]).read_bytes(), mime_type="video/mp4"),
        ]
        proof_p = Path(clip["proof_path"]) if clip.get("proof_path") else None
        if proof_p and proof_p.is_file():
            parts.append(types.Part.from_text(text="素材2: ネイティブ1080p 4パネル本人確認ズーム証拠画像（背番号・ボール直接関与・結果を必ずこちらで確定すること）"))
            parts.append(types.Part.from_bytes(data=proof_p.read_bytes(), mime_type="image/jpeg"))
        parsed, meta = call_vertex_json(client, model, thinking_level, parts, schema)
        parsed["clip_id"] = clip["id"]
        meta["clip_id"] = clip["id"]
        return parsed, meta

    t0 = time.perf_counter()
    audits: list[dict[str, Any]] = []
    metas: list[dict[str, Any]] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, concurrency)) as ex:
        for arow, mrow in ex.map(_one, clips):
            audits.append(arow)
            metas.append(mrow)
    batch_wall = round(time.perf_counter() - t0, 2)
    audits.sort(key=lambda r: r["clip_id"])
    metas.sort(key=lambda r: r["clip_id"])
    walls = sorted(float(m["wall_sec"]) for m in metas)
    summary = {
        "batch_wall_sec": batch_wall,
        "count": len(walls),
        "p50_sec": round(statistics.median(walls), 3) if walls else 0.0,
        "p95_sec": round(walls[min(len(walls) - 1, int(len(walls) * 0.95))], 3) if walls else 0.0,
        "max_sec": round(max(walls), 3) if walls else 0.0,
        "sum_sec": round(sum(walls), 2),
        "usage": sum_usage([m["usage"] for m in metas]),
    }
    return audits, metas, summary


def load_personalization_and_memory(
    playground_root: Path,
    team_id: str,
    player_id: str = "",
    mode: str = "own",
) -> dict[str, Any]:
    """Read team personalization registry and entity analysis_memory (read-only)."""
    result: dict[str, Any] = {
        "team_personalization_matched": False,
        "entity_memory_matched": False,
        "active_rules": [],
        "sources": [],
    }
    p_reg = playground_root / "config" / "analysis-personalization.json"
    if p_reg.is_file():
        try:
            reg = json.loads(p_reg.read_text(encoding="utf-8"))
            agent = "opponent" if mode == "opponent" else "ownteam"
            for entry in reg.get("teams", []):
                aliases = [entry.get("team_id")] + list(entry.get("aliases") or [])
                if entry.get("agent") == agent and team_id in aliases:
                    result["team_personalization_matched"] = True
                    result["personalization_root"] = entry.get("personalization_root")
                    result["sources"].append("config/analysis-personalization.json")
                    break
        except Exception:
            pass
    m_idx = playground_root / "config" / "analysis_memory" / "index.json"
    if m_idx.is_file():
        try:
            idx = json.loads(m_idx.read_text(encoding="utf-8"))
            targets = {t for t in (team_id, player_id) if t}
            for ent in idx.get("entities", []):
                if ent.get("entity_id") in targets:
                    result["entity_memory_matched"] = True
                    result["entity_id"] = ent.get("entity_id")
                    result["revision"] = ent.get("revision")
                    result["sources"].append("config/analysis_memory/index.json")
                    local_cur = playground_root / "config" / "analysis_memory" / "entities" / ent.get("entity_type", "individual") / ent.get("entity_id", "") / "current.json"
                    if local_cur.is_file():
                        cur = json.loads(local_cur.read_text(encoding="utf-8"))
                        result["active_rules"] = [it.get("rule") or it.get("text") for it in cur.get("items", []) if it.get("status") == "active" and (it.get("rule") or it.get("text"))]
                    break
        except Exception:
            pass
    return result


CUSTOM_REVIEW_SCHEMA = {
    "type": "OBJECT",
    "required": ["title", "summary", "key_findings", "clip_audits", "next_actions", "limitations"],
    "properties": {
        "title": {"type": "STRING"},
        "summary": {"type": "STRING"},
        "key_findings": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["title", "detail"],
                "properties": {
                    "title": {"type": "STRING"},
                    "detail": {"type": "STRING"},
                    "clip_ids": {"type": "ARRAY", "items": {"type": "STRING"}},
                },
            },
        },
        "clip_audits": {
            "type": "ARRAY",
            "items": {
                "type": "OBJECT",
                "required": ["clip_id", "timestamp_mmss", "observation"],
                "properties": {
                    "clip_id": {"type": "STRING"},
                    "timestamp_mmss": {"type": "STRING"},
                    "observation": {"type": "STRING"},
                },
            },
        },
        "next_actions": {"type": "ARRAY", "items": {"type": "STRING"}},
        "limitations": {"type": "ARRAY", "items": {"type": "STRING"}},
    },
}


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--mode", choices=["own", "opponent", "player", "coach", "custom"], required=True)
    ap.add_argument("--skill-id", default="")
    ap.add_argument("--sport", default="soccer")
    ap.add_argument("--prompt-file", default=None)
    ap.add_argument("--schema-file", default=None)
    ap.add_argument("--template-file", default=None)
    ap.add_argument("--sport-profile-file", default=None)
    ap.add_argument("--team-id", required=True)
    ap.add_argument("--team-name", required=True)
    ap.add_argument("--own-kit", required=True)
    ap.add_argument("--opponent-name", default="")
    ap.add_argument("--opponent-kit", default="")
    ap.add_argument("--player-name", default="")
    ap.add_argument("--player-kit", default="")
    ap.add_argument("--roster-json", default=None)
    ap.add_argument("--highlight-url", default=None)
    ap.add_argument("--spatial-links-json", default=None)
    ap.add_argument("--seeded-annos-json", default=None)
    ap.add_argument("--auto-space-annos", dest="auto_space_annos", action="store_true", default=True, help="Default ON: generate frame-coordinate Space/Arrow initial_annotations.json for ALL clips via Vertex AI")
    ap.add_argument("--no-auto-space-annos", dest="auto_space_annos", action="store_false", help="Disable automatic Space/Arrow generation")
    ap.add_argument("--space-max-clips", type=int, default=None, help="Optional cap; defaults to None (ALL clips)")
    ap.add_argument("--game-id", required=True)
    ap.add_argument("--input", required=True)
    ap.add_argument("--model", required=True)
    ap.add_argument("--hybrid-verify-model", default=None)
    ap.add_argument("--hybrid-merge-rule", choices=["a", "b"], default="a")
    ap.add_argument("--thinking-level", choices=["low", "medium", "high"], default="low")
    ap.add_argument("--preprocess-mode", choices=["horizon", "proxy"], default="horizon")
    ap.add_argument("--horizon-crop", default=None)
    ap.add_argument("--match-video", default=None)
    ap.add_argument("--audit-concurrency", type=int, default=4)
    ap.add_argument("--vertex-project", default=os.environ.get("GOOGLE_CLOUD_PROJECT"), required=not bool(os.environ.get("GOOGLE_CLOUD_PROJECT")))
    ap.add_argument("--vertex-location", default=os.environ.get("GOOGLE_CLOUD_LOCATION", "global"))
    ap.add_argument("--vertex-account", default=os.environ.get("GOOGLE_CLOUD_ACCOUNT"))
    ap.add_argument("--clips-dir", default=None)
    ap.add_argument("--proofs-dir", default=None, help="Optional directory containing 1080p 4-panel zoomed player identity proof JPEGs (<clip_id>_proof.jpg)")
    ap.add_argument("--clips-spec", default=None)
    ap.add_argument("--max-clips", type=int, default=12)
    ap.add_argument("--base-bundle", default=None)
    ap.add_argument("--playground-root", default=None)
    ap.add_argument("--growth-sheets", default=None)
    ap.add_argument("--rerender-from", default=None)
    ap.add_argument("--allow-vertex-media", action="store_true", required=True)
    ap.add_argument("--run-dir", type=Path, required=True)
    args = ap.parse_args()
    if args.mode in ("player", "coach"):
        # Full-frame 480p 3fps with audio keeps sideline coaches, cones, and feet uncropped
        args.preprocess_mode = "proxy"

    run_dir = args.run_dir.resolve()
    run_dir.mkdir(parents=True, exist_ok=True)
    playground_root = Path(args.playground_root).resolve() if args.playground_root else Path.cwd().resolve()
    clips = prepare_clips(args, run_dir)
    if not clips:
        raise RuntimeError("No clips prepared for analysis")

    # Neutral clip metadata only (never pass human tactical labels into the prompt!)
    clip_ids_str = ", ".join(c["id"] for c in clips)
    audit_metas: list[dict[str, Any]] = []
    audit_summary: dict[str, Any] | None = None
    if args.rerender_from:
        src_data = Path(args.rerender_from).resolve()
        parsed = json.loads(src_data.read_text(encoding="utf-8"))
        audit_candidate = src_data.parent / "vertex_audit.json"
        if audit_candidate.is_file():
            vmeta = json.loads(audit_candidate.read_text(encoding="utf-8")).get("vertex", {})
        else:
            vmeta = {"model_requested": args.model, "model_version": args.model, "thinking_level": args.thinking_level, "finish_reason": "RERENDER", "wall_sec": 0.0, "usage": {}}
    elif args.mode == "player":
        player_label = args.player_name or args.team_name
        kit_desc = args.player_kit or args.own_kit
        # Attach native-1080p 4-panel zoomed identity proof JPEGs when available (auto-generate fallback strip if absent)
        proofs_out = run_dir / "proofs"
        proofs_out.mkdir(parents=True, exist_ok=True)
        src_proofs = Path(args.proofs_dir).resolve() if args.proofs_dir else (Path(args.base_bundle).resolve() / "proofs" if args.base_bundle else None)
        for c in clips:
            cid = c["id"]
            dst_p = proofs_out / f"{cid}_proof.jpg"
            cand = (src_proofs / f"{cid}_proof.jpg") if src_proofs else None
            if cand and cand.is_file():
                if dst_p.is_symlink():
                    dst_p.unlink()
                if not dst_p.exists():
                    dst_p.symlink_to(cand)
            elif not dst_p.exists():
                # Auto-generate 2x2 high-res strip from original clip MP4 so player identity is never 480p-only
                c_src = run_dir / "clips" / f"{cid}.mp4"
                if c_src.is_file():
                    try:
                        import cv2, numpy as np
                        cap = cv2.VideoCapture(str(c_src))
                        dur = max(1.0, float(c.get("duration_sec") or 10.0))
                        tiles = []
                        for frac in (0.25, 0.42, 0.58, 0.78):
                            cap.set(cv2.CAP_PROP_POS_MSEC, dur * frac * 1000.0)
                            ok, frm = cap.read()
                            if not ok or frm is None:
                                frm = np.zeros((540, 960, 3), dtype=np.uint8)
                            tiles.append(cv2.resize(frm, (960, 540), interpolation=cv2.INTER_AREA))
                        cap.release()
                        sheet = np.vstack([np.hstack(tiles[:2]), np.hstack(tiles[2:])])
                        cv2.imwrite(str(dst_p), sheet, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
                    except Exception:
                        pass
            if dst_p.is_file():
                c["proof_path"] = str(dst_p)
        audit_prompt = (
            f"あなたはサッカーの個人成長分析アナリスト（結果主義の厳格評価）です。対象選手は「{player_label}」（{kit_desc}）です。\n"
            "添付のフルフレーム動画（3fps・音声付き）と **素材2: ネイティブ1080p 4パネル本人確認ズーム画像** の両方を根拠に、"
            "対象選手本人のプレーを特定し、**結果ベースの厳格な評価** をJSONで返してください。\n"
            "- **重要**: 動画内の別の味方選手（背番号やスパイクが異なる選手）のゴールや好プレーと絶対に取り違えない。必ず素材2の本人確認フレームで対象選手と直接ボール関与・結末を確定すること。\n"
            "- **polarity（超厳格・過大評価禁止）**:\n"
            "  - **growth（改善・課題）**: 最終タッチが大きくラインを割った／パスが相手に渡り攻撃が終わった／無理なロングボールや危険なバックパスになった／ドリブル突破を止められた／1対1でかわされた／寄せが遅くシュートや前進を許した／ボールを失った／ルーズボールに反応できなかった場面は、走力や意欲があっても **必ず growth** にする。\n"
            "  - **strength（強み・成功）**: 実際にボールを保持・前進させて決定機や有効なパス・シュート・クロスに繋げた、あるいは実際にボール奪取・確実な守備阻止を完了させた場面のみ **strength** にする。\n"
            "- highlight_score: ハイライトリール収録優先度 1〜100（結果まで成功した象徴的プレーほど高スコア、ロストやミスは50以下）。\n"
            "- 映っていないプレーや未確認の背番号は推測しない。指導用で自然な日本語で書く。"
        )
        base_audits, audit_metas, audit_summary = run_single_clip_audit(
            project=args.vertex_project, location=args.vertex_location, account=args.vertex_account,
            model=args.model, thinking_level=args.thinking_level, clips=clips,
            prompt_prefix=audit_prompt, schema=PLAYER_AUDIT_SCHEMA, concurrency=args.audit_concurrency,
        )
        syn_prompt = (
            f"以下は「{player_label}」（{kit_desc}）の全{len(base_audits)}クリップ個別監査ログです。\n"
            "これを根拠に、選手個人分析レポートJSONを作成してください。\n"
            "- strengths は2〜4件、growth_points は2〜4件、growth_staircase は必ず4段階（基礎→再現→強度→試合決定力）\n"
            "- next_match_kpis は3〜4件、drills は3〜4件、clip_audits には全クリップIDを漏れなく保持する。\n"
            "- 専門略語を避け、選手本人が一読で行動に移せる自然な日本語で書く。\n"
            f"監査ログ:\n{json.dumps(base_audits, ensure_ascii=False)}"
        )
        client = build_client(args.vertex_project, args.vertex_location, args.vertex_account)
        parsed, syn_meta = call_vertex_json(client, args.model, args.thinking_level, [types.Part.from_text(text=syn_prompt)], PLAYER_SCHEMA)
        parsed["clip_audits"] = base_audits
        total_usage = sum_usage([audit_summary["usage"], syn_meta["usage"]])
        vmeta = {
            "model_requested": args.model, "model_version": syn_meta.get("model_version") or args.model,
            "thinking_level": args.thinking_level, "preprocess_mode": "proxy_per_clip",
            "finish_reason": syn_meta.get("finish_reason"),
            "wall_sec": round(audit_summary["batch_wall_sec"] + float(syn_meta["wall_sec"]), 2),
            "audit_latency": audit_summary, "synthesis_wall_sec": syn_meta.get("wall_sec"),
            "usage": total_usage, "audit_usage": audit_summary["usage"], "synthesis_usage": syn_meta["usage"],
        }
    elif args.mode == "coach":
        roster_data: list[dict[str, Any]] = []
        if args.roster_json and Path(args.roster_json).is_file():
            raw_r = json.loads(Path(args.roster_json).read_text(encoding="utf-8"))
            roster_data = raw_r.get("players", raw_r) if isinstance(raw_r, dict) else list(raw_r)
        roster_brief = ", ".join(f"{p.get('id')}({p.get('short_name') or p.get('label','')})" for p in roster_data[:14])
        audit_prompt = (
            f"あなたはサッカートレーニング・コーチング専門アナリストです。セッション「{args.team_name}」（ウェア特徴: {args.own_kit}）の"
            "トレーニング動画クリップ（3fps・音声付き）を監査し、厳密なJSONを返してください。\n"
            + (f"- 登録選手ID一覧: {roster_brief}\n" if roster_brief else "")
            + "- polarity: 良いフォーム・成功実行は good、修正余地・バランス崩れ・ミス・ロストは issue。\n"
            + "- drill_phase はメニュー局面（W-up / 基礎 / 対人 / ゲーム等）、coaching_note はコーチの声かけのタイミング・質・改善点。\n"
            "- 映っていない・聞こえない内容は推測せず、観察事実のみを自然な日本語で記述する。"
        )
        base_audits, audit_metas, audit_summary = run_single_clip_audit(
            project=args.vertex_project, location=args.vertex_location, account=args.vertex_account,
            model=args.model, thinking_level=args.thinking_level, clips=clips,
            prompt_prefix=audit_prompt, schema=COACH_AUDIT_SCHEMA, concurrency=args.audit_concurrency,
        )
        syn_prompt = (
            f"以下はトレーニングセッション「{args.team_name}」の{len(base_audits)}クリップ監査ログです。\n"
            + (f"登録選手一覧JSON:\n{json.dumps([{k:p.get(k) for k in ('id','short_name','kit','role') if k in p} for p in roster_data], ensure_ascii=False)}\n" if roster_data else "")
            + "これを根拠に、コーチ指導分析レポートJSONを作成してください。\n"
            "- player_feedbacks は登録選手IDすべてについて1分共有フィードバックを作成し、4観点スコア scores（core/step/duel_tech/defense_decision: 観察できた根拠に基づく50〜95の実評価値）を付与。\n"
            "- coaching_tempo は指導テンポ・声かけ・間に関する改善ポイントを3〜4件。\n"
            "- next_session_plan は次回90分メニュー（合計90分になる4〜5ブロック）。\n"
            "- clip_audits は全クリップを保持すること。自然な指導用日本語で書く。\n"
            f"監査ログ:\n{json.dumps(base_audits, ensure_ascii=False)}"
        )
        client = build_client(args.vertex_project, args.vertex_location, args.vertex_account)
        parsed, syn_meta = call_vertex_json(client, args.model, args.thinking_level, [types.Part.from_text(text=syn_prompt)], COACH_SCHEMA)
        parsed["clip_audits"] = base_audits
        total_usage = sum_usage([audit_summary["usage"], syn_meta["usage"]])
        vmeta = {
            "model_requested": args.model, "model_version": syn_meta.get("model_version") or args.model,
            "thinking_level": args.thinking_level, "preprocess_mode": "proxy_per_clip",
            "finish_reason": syn_meta.get("finish_reason"),
            "wall_sec": round(audit_summary["batch_wall_sec"] + float(syn_meta["wall_sec"]), 2),
            "audit_latency": audit_summary, "synthesis_wall_sec": syn_meta.get("wall_sec"),
            "usage": total_usage, "audit_usage": audit_summary["usage"], "synthesis_usage": syn_meta["usage"],
        }
    elif args.preprocess_mode == "horizon":
        base_audits, audit_metas, audit_summary = run_horizon_audit(
            project=args.vertex_project,
            location=args.vertex_location,
            account=args.vertex_account,
            model=args.model,
            thinking_level=args.thinking_level,
            clips=clips,
            team_name=args.team_name,
            own_kit=args.own_kit,
            opponent_name=args.opponent_name,
            opponent_kit=args.opponent_kit,
            concurrency=args.audit_concurrency,
        )
        verify_metas: list[dict[str, Any]] = []
        verify_summary: dict[str, Any] | None = None
        stage1_usage = audit_summary["usage"]
        stage2_usage: dict[str, int] = {"prompt_tokens": 0, "candidates_tokens": 0, "thoughts_tokens": 0, "total_tokens": 0}
        synthesis_model = args.model
        if args.hybrid_verify_model and args.hybrid_verify_model != args.model:
            cand_ids = {
                a["clip_id"] for a in base_audits
                if a.get("is_shot") or a.get("is_goal") or a.get("restart_after") == "kickoff"
            }
            cand_clips = [c for c in clips if c["id"] in cand_ids]
            if cand_clips:
                s2_audits, verify_metas, verify_summary = run_horizon_audit(
                    project=args.vertex_project,
                    location=args.vertex_location,
                    account=args.vertex_account,
                    model=args.hybrid_verify_model,
                    thinking_level=args.thinking_level,
                    clips=cand_clips,
                    team_name=args.team_name,
                    own_kit=args.own_kit,
                    opponent_name=args.opponent_name,
                    opponent_kit=args.opponent_kit,
                    concurrency=args.audit_concurrency,
                )
                base_audits = merge_hybrid_audits(base_audits, s2_audits, rule=args.hybrid_merge_rule)
                stage2_usage = verify_summary["usage"]
            synthesis_model = args.hybrid_verify_model
        audit_json_str = json.dumps(base_audits, ensure_ascii=False)
        if args.mode == "own":
            syn_prompt = (
                f"以下は{args.team_name}（{args.own_kit}・own）vs {args.opponent_name}（{args.opponent_kit}・opp）の"
                f"全{len(base_audits)}クリップ（水平ピッチ帯クロップ4fps＋終了後+10/+22/+34/+44s再開確認ストリップ）監査ログです。\n"
                "これを根拠に、自チーム分析9タブレポート用の完全JSONを作成してください。\n"
                "- clip_audits には受け取った全クリップを1件ずつ保持し、interpretation・practice・shot_x_pct・shot_y_pct を埋めること（is_shot/is_goal/shot_team/shot_outcome は改変しない）。\n"
                "- tactical_findings は強み・課題合わせて6〜7件、position_evaluations は可能な限り全ポジション、attack_defense_linkages は6〜10件、next_match_actions は3件。\n"
                "- 専門略語を使わず自然な指導用日本語で書き、未視聴時間の試合スコア等は断定しない（limitations に明記）。\n"
                f"全クリップ監査ログ:\n{audit_json_str}"
            )
            schema = OWN_TEAM_SCHEMA
        else:
            syn_prompt = (
                f"以下は{args.team_name}（{args.own_kit}・own）vs {args.opponent_name}（{args.opponent_kit}・opp）の"
                f"全{len(base_audits)}クリップ（水平ピッチ帯クロップ4fps＋終了後+10/+22/+34/+44s再開確認ストリップ）監査ログです。\n"
                "これを根拠に、敵チームスカウティング＆勝利プラン9タブレポート用の完全JSONを作成してください。\n"
                "- clip_audits には受け取った全クリップを1件ずつ保持し、pattern_tags・shot_x_pct・shot_y_pct を埋めること（is_shot/is_goal/shot_team/shot_outcome は改変しない）。\n"
                "- neutralize_weapons（消す武器 O1〜O4）、exploit_weaknesses（突く弱点 W1〜W4）、unit_matchups（4〜6ゾーン）、key_players（4〜6名）、set_pieces（3件）、training_menus（MD-3/MD-2/MD-1）、coaching_keywords（3つ）を埋めること。\n"
                "- 専門略語を使わず自然な指導用日本語で書く。\n"
                f"全クリップ監査ログ:\n{audit_json_str}"
            )
            schema = OPPONENT_SCHEMA
        client = build_client(args.vertex_project, args.vertex_location, args.vertex_account)
        parsed, syn_meta = call_vertex_json(client, synthesis_model, args.thinking_level, [types.Part.from_text(text=syn_prompt)], schema)
        parsed["clip_audits"] = merge_audited_clips(base_audits, parsed.get("clip_audits", []))
        total_usage = sum_usage([stage1_usage, stage2_usage, syn_meta["usage"]])
        verify_wall = float(verify_summary["batch_wall_sec"]) if verify_summary else 0.0
        vmeta = {
            "model_requested": args.model,
            "hybrid_verify_model": args.hybrid_verify_model,
            "hybrid_merge_rule": args.hybrid_merge_rule if args.hybrid_verify_model else None,
            "model_version": syn_meta.get("model_version") or synthesis_model,
            "thinking_level": args.thinking_level,
            "preprocess_mode": "horizon",
            "finish_reason": syn_meta.get("finish_reason"),
            "wall_sec": round(audit_summary["batch_wall_sec"] + verify_wall + float(syn_meta["wall_sec"]), 2),
            "audit_latency": audit_summary,
            "verify_latency": verify_summary,
            "verify_metas": verify_metas,
            "synthesis_wall_sec": syn_meta.get("wall_sec"),
            "usage": total_usage,
            "audit_usage": stage1_usage,
            "verify_usage": stage2_usage if verify_summary else None,
            "synthesis_usage": syn_meta["usage"],
        }
    else:
        if args.mode == "own":
            prompt = (
                "あなたは高校サッカーの戦術アナリストです。以下の試合クリップ動画（音声付き・3fpsプロキシ）だけを根拠に、"
                "自チーム分析レポート用の厳密なJSONを作成してください。\n"
                f"- 自チーム（own）: {args.team_name}（{args.own_kit}）\n"
                f"- 相手チーム（opp）: {args.opponent_name}（{args.opponent_kit}）\n"
                "厳守事項:\n"
                "- 与えられたクリップに実際に映っている・聞こえる事象だけを記述し、未視聴時間のスコアや全試合合計値は推定・断定しない（limitations に明記）。\n"
                "- 各クリップでシュート有無（is_shot）を厳密に判定する。ゴール方向へのフィニッシュが **DFにブロックされた場面・GKにセーブされた場面・枠外シュート・飛び出しGKとの1対1フィニッシュ試行** も is_shot=true にし、確信度を shot_confidence (high/medium/low) で示す。単なるクロス・クリア・パスは is_shot=false。\n"
                "- shot_x_pct / shot_y_pct は 0〜100 のピッチ概略座標（攻撃方向を右100として、ペナルティエリア内シュートなら 83〜96 付近）。\n"
                "- 専門略語（出し手非圧、即5m事前ドロップ、右HS、LDMバイタル圧縮、PA混戦）を使わず、高校生と指導者が一読でイメージできる自然な日本語で書く。\n"
                "- 背番号が実際に読める場合のみ visible_jersey_numbers に記載し、読めなければ空配列にする。選手名は推測しない。\n"
                f"- 次のクリップIDをすべて1件ずつ clip_audits に返すこと: {clip_ids_str}"
            )
            schema = OWN_TEAM_SCHEMA
        elif args.mode == "custom":
            if args.prompt_file and Path(args.prompt_file).is_file():
                base_prompt = Path(args.prompt_file).read_text(encoding="utf-8")
                prompt = (
                    f"{base_prompt}\n\n"
                    f"- スポーツ/種別: {args.sport}\n"
                    f"- 対象チーム: {args.team_name}（{args.own_kit}）\n"
                    f"- 相手チーム: {args.opponent_name}（{args.opponent_kit}）\n"
                    f"- 対象選手: {args.player_name}（{args.player_kit}）\n"
                    f"- クリップID: {clip_ids_str}\n"
                    "与えられたクリップに映っている事象のみを根拠にし、未視聴区間は断定しないでください。"
                )
            else:
                prompt = (
                    f"あなたは{args.sport}の専門アナリストです。以下の動画クリップだけを根拠に、"
                    f"スキル「{args.skill_id or 'custom'}」の分析レポート JSON を日本語で作成してください。\n"
                    f"- 対象チーム: {args.team_name}（{args.own_kit}）\n"
                    f"- 相手チーム: {args.opponent_name}（{args.opponent_kit}）\n"
                    f"- 対象選手: {args.player_name}（{args.player_kit}）\n"
                    "- 与えられたクリップに実際に映っている・聞こえる事象だけを記述し、未視聴時間の事象は推測・断定せず limitations に明記する。\n"
                    f"- 次のクリップIDをすべて1件ずつ clip_audits に返すこと: {clip_ids_str}"
                )
            if args.schema_file and Path(args.schema_file).is_file():
                schema = json.loads(Path(args.schema_file).read_text(encoding="utf-8"))
            else:
                schema = CUSTOM_REVIEW_SCHEMA
        else:
            prompt = (
                "あなたは対戦相手スカウティング専門の高校サッカー戦術アナリストです。以下の試合クリップ動画（音声付き・3fpsプロキシ）だけを根拠に、"
                "敵チーム分析＆勝利プランレポート用の厳密なJSONを作成してください。\n"
                f"- 分析対象の敵チーム（opp）: {args.opponent_name}（{args.opponent_kit}）\n"
                f"- 自チーム（own）: {args.team_name}（{args.own_kit}）\n"
                "厳守事項:\n"
                "- 与えられたクリップに実際に映っている・聞こえる事象だけを記述し、未視聴時間のスコアや全試合合計値は推定・断定しない（limitations に明記）。\n"
                "- 各クリップでシュート有無（is_shot）を厳密に判定する。ブロックされたシュート・GKセーブ・枠外シュート・飛び出しGKとの1対1フィニッシュ試行も is_shot=true にし、shot_confidence (high/medium/low) を付ける。\n"
                "- neutralize_weapons（消す武器 O1〜O3）、exploit_weaknesses（突く弱点 W1〜W3）、unit_matchups、key_players（背番号が読めれば記載、読めなければ役割表現）、set_pieces、training_menus（MD-3/MD-2/MD-1）、coaching_keywords を具体的に埋める。\n"
                "- 専門略語を使わず自然な指導用日本語で書く。\n"
                f"- 次のクリップIDをすべて1件ずつ clip_audits に返すこと: {clip_ids_str}"
            )
            schema = OPPONENT_SCHEMA

        parts = [types.Part.from_text(text=prompt)]
        for c in clips:
            parts.append(types.Part.from_text(
                text=f"[CLIP {c['id']} | 試合経過 {c['mmss']} ({c['start_sec']}s〜{c['start_sec']+c['duration_sec']:.1f}s, {c['duration_sec']}秒)]"
            ))
            parts.append(types.Part.from_bytes(data=Path(c["proxy_path"]).read_bytes(), mime_type="video/mp4"))

        client = build_client(args.vertex_project, args.vertex_location, args.vertex_account)
        parsed, vmeta = call_vertex_json(client, args.model, args.thinking_level, parts, schema)

    # Link optional base bundle's 3D viewer / Tactical Lab without copying huge assets
    has_base_3d = False
    if args.base_bundle:
        bb = Path(args.base_bundle).resolve()
        if (bb / "blender_3d/reconstruction/viewer/index.html").is_file():
            for sub in ("blender_3d", "tactical_lab"):
                if (bb / sub).is_dir():
                    dst = run_dir / sub
                    if dst.is_symlink():
                        dst.unlink()
                    if not dst.exists():
                        dst.symlink_to(bb / sub)
            has_base_3d = True

    if vmeta.get("hybrid_verify_model") and vmeta.get("verify_usage") is not None:
        c_s1 = estimate_vertex_cost(args.model, vmeta.get("audit_usage") or {})
        c_s2 = estimate_vertex_cost(vmeta["hybrid_verify_model"], sum_usage([vmeta.get("verify_usage") or {}, vmeta.get("synthesis_usage") or {}]))
        if c_s1.get("estimated") and c_s2.get("estimated"):
            tot_usd = round(c_s1["total_usd"] + c_s2["total_usd"], 6)
            cost_info = {
                "estimated": True,
                "tier": "vertex_global_standard_list_price_2026_12_19_hybrid",
                "usd_jpy_reference": c_s1["usd_jpy_reference"],
                "stage1": c_s1,
                "stage2_and_synthesis": c_s2,
                "total_usd": tot_usd,
                "total_jpy": round(tot_usd * c_s1["usd_jpy_reference"], 2),
                "batch_50pct_jpy": round(tot_usd * 0.5 * c_s1["usd_jpy_reference"], 2),
                "note": "Sum of Stage 1 and Stage 2/synthesis Vertex AI global list-price estimates; actual billing invoice may differ.",
            }
        else:
            cost_info = estimate_vertex_cost(vmeta.get("model_version") or args.model, vmeta.get("usage") or {})
    else:
        cost_info = estimate_vertex_cost(vmeta.get("model_version") or args.model, vmeta.get("usage") or {})

    meta = {
        "mode": args.mode,
        "skill_id": args.skill_id or args.mode,
        "sport": args.sport,
        "team_id": args.team_id,
        "team_name": args.team_name,
        "player_name": args.player_name,
        "own_kit": args.own_kit,
        "opponent_name": args.opponent_name,
        "opponent_kit": args.opponent_kit,
        "game_id": args.game_id,
        "model": args.model,
        "model_version": vmeta.get("model_version") or args.model,
        "thinking_level": args.thinking_level,
        "wall_sec": vmeta.get("wall_sec"),
    }
    report_data_path = run_dir / "report_data.json"
    report_data_path.write_text(json.dumps(parsed, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    grounded_growth = None
    if args.growth_sheets and Path(args.growth_sheets).is_file():
        gs_raw = json.loads(Path(args.growth_sheets).read_text(encoding="utf-8"))
        grounded_growth = gs_raw.get("growth_sheets", gs_raw)

    spatial_links: list[dict[str, str]] = []
    if args.spatial_links_json and Path(args.spatial_links_json).is_file():
        spatial_links = json.loads(Path(args.spatial_links_json).read_text(encoding="utf-8"))

    seeded_annos: list[dict[str, Any]] | None = None
    space_meta: dict[str, Any] | None = None
    if args.seeded_annos_json and Path(args.seeded_annos_json).is_file():
        seeded_annos = json.loads(Path(args.seeded_annos_json).read_text(encoding="utf-8"))
    elif args.auto_space_annos and not args.rerender_from:
        seeded_annos, space_meta = generate_space_annotations(
            clips=clips,
            mode=args.mode,
            run_dir=run_dir,
            project=args.vertex_project,
            location=args.vertex_location,
            account=args.vertex_account,
            model=args.model,
            thinking_level=args.thinking_level,
            target_desc=args.player_name or args.team_name,
            concurrency=args.audit_concurrency,
            max_clips=args.space_max_clips,
        )

    tactical_3d_meta: dict[str, Any] | None = None
    if not has_base_3d and args.mode in ("own", "opponent", "player", "coach"):
        try:
            tactical_3d_meta = generate_tactical_3d(
                clips=clips,
                report_data=parsed,
                seeded_annos=seeded_annos,
                run_dir=run_dir,
                team_name=args.team_name,
            )
        except Exception as exc:
            print(f"[vertex-review] warning: generate_tactical_3d skipped: {type(exc).__name__}: {exc}", file=sys.stderr)
            tactical_3d_meta = {"generated": False, "error": str(exc)[:200]}

    memory_status = load_personalization_and_memory(playground_root, args.team_id, args.player_name, args.mode)

    roster_players: list[dict[str, Any]] | None = None
    if args.roster_json and Path(args.roster_json).is_file():
        rr = json.loads(Path(args.roster_json).read_text(encoding="utf-8"))
        roster_players = rr.get("players", rr) if isinstance(rr, dict) else list(rr)

    if args.mode == "own":
        html_out = render_own_team_html(parsed, clips, meta, playground_root, run_dir, has_base_3d=has_base_3d, cost_info=cost_info, grounded_growth=grounded_growth, seeded_annos=seeded_annos)
    elif args.mode == "opponent":
        html_out = render_opponent_html(parsed, clips, meta, playground_root, run_dir, has_base_3d=has_base_3d, cost_info=cost_info, seeded_annos=seeded_annos)
    elif args.mode == "player":
        if (playground_root / ".agents/skills/player-individual-analysis/templates/reference_builder.py").is_file():
            html_out = render_official_player_html(playground_root, parsed, clips, meta, initial_annotations=seeded_annos, has_base_3d=has_base_3d, run_dir=run_dir, highlight_url=args.highlight_url, cost_info=cost_info)
        else:
            html_out = render_player_html(parsed, clips, meta, spatial_links=spatial_links, highlight_url=args.highlight_url, cost_info=cost_info)
    elif args.mode == "custom":
        if args.template_file and Path(args.template_file).is_file():
            tpl = Path(args.template_file).read_text(encoding="utf-8")
            safe_json = json.dumps(parsed, ensure_ascii=False).replace("</", "<\\/")
            html_out = tpl.replace("__REPORT_DATA_JSON__", safe_json)
        else:
            sport_profile = None
            if args.sport_profile_file and Path(args.sport_profile_file).is_file():
                try:
                    sport_profile = json.loads(Path(args.sport_profile_file).read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    sport_profile = None
            html_out = render_generic_html(parsed, clips, meta, cost_info=cost_info, sport_profile=sport_profile)
    else:
        if (playground_root / ".agents/skills/coach-training-review/scripts/build_training_report.py").is_file():
            html_out = render_official_coach_html(playground_root, parsed, clips, meta, roster_players=roster_players, initial_annotations=seeded_annos, has_base_3d=has_base_3d, cost_info=cost_info, run_dir=run_dir)
        else:
            html_out = render_coach_html(parsed, clips, meta, spatial_links=spatial_links, roster_players=roster_players, cost_info=cost_info)
    index_path = run_dir / "index.html"
    index_path.write_text(html_out, encoding="utf-8")

    audit = {
        "schema": "vertex-review-audit/v2",
        "mode": args.mode,
        "preprocess_mode": args.preprocess_mode,
        "project": args.vertex_project,
        "location": args.vertex_location,
        "vertex": vmeta,
        "audit_metas": audit_metas,
        "cost_estimate": cost_info,
        "clips_count": len(clips),
        "clips": [{k: c[k] for k in ("id", "start_sec", "duration_sec", "mmss", "clip_sha256", "proxy_bytes", "proxy_sha256", "horizon_crop", "strip_bytes")} for c in clips],
        "report_data_sha256": sha256_file(report_data_path),
        "index_html_sha256": sha256_file(index_path),
    }
    (run_dir / "vertex_audit.json").write_text(json.dumps(audit, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (run_dir / "evidence.json").write_text(json.dumps({
        "schema": "vertex-review-evidence/v2",
        "runner": "vertex",
        "mode": args.mode,
        "preprocess_mode": args.preprocess_mode,
        "team_id": args.team_id,
        "game_id": args.game_id,
        "model": vmeta.get("model_version") or args.model,
        "thinking_level": args.thinking_level,
        "finish_reason": vmeta.get("finish_reason"),
        "wall_sec": vmeta.get("wall_sec"),
        "usage": vmeta.get("usage"),
        "cost_estimate": cost_info,
        "clips_count": len(clips),
        "has_base_3d": has_base_3d,
        "tactical_3d_meta": tactical_3d_meta,
        "personalization_status": memory_status,
        "seeded_annos_count": len(seeded_annos) if seeded_annos is not None else None,
        "space_annos_meta": space_meta,
        "report_data_sha256": audit["report_data_sha256"],
        "index_html_sha256": audit["index_html_sha256"],
    }, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"ok": True, "mode": args.mode, "model": vmeta.get("model_version"), "wall_sec": vmeta.get("wall_sec"), "finish_reason": vmeta.get("finish_reason"), "usage": vmeta.get("usage"), "cost_estimate": cost_info}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
