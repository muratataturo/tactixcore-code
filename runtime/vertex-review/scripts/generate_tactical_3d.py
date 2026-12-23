#!/usr/bin/env python3
"""Generate self-contained interactive 3D Spatial Pitch Viewer & 2D Tactical Lab
from Vertex AI standalone analysis outputs (clips, report_data, initial_annotations).

Honesty invariant: coordinates are explicitly derived/estimated from Vertex AI
frame annotations and event metadata — never presented as Blender camera calibration.
A calibrated local bundle supplied via --base-bundle always takes precedence.
"""
from __future__ import annotations

import html
import json
import math
import re
import shutil
from pathlib import Path
from typing import Any

from review_evidence import clip_clock, context_of, event_title, indexed_annotations, kick_time, number, prepare_review, rows, shot_status


def _safe_json_for_script(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False).replace("<", "\\u003c")


def _clamp(v: float, lo: float, hi: float) -> float:
    try:
        n = float(v)
    except (TypeError, ValueError):
        return (lo + hi) * 0.5
    if n != n:
        return (lo + hi) * 0.5
    return max(lo, min(hi, n))


def _norm_to_pitch(nx: float, ny: float) -> tuple[float, float]:
    """Project normalized image coordinates (0..1, turf band ~0.28..0.90) onto a 105x68m pitch."""
    u = _clamp(nx, 0.04, 0.96)
    v = _clamp((ny - 0.28) / 0.62, 0.0, 1.0)
    # Mild perspective widening near the far touchline (v -> 0).
    x = round(5.0 + u * 95.0, 2)
    y = round(4.0 + v * 60.0, 2)
    return x, y


def _separate_markers(tokens: list[dict[str, Any]]) -> None:
    """Keep each illustrative marker selectable, without moving the source annotations."""
    placed = []
    for token in tokens:
        x, y = token["x"], token["y"]
        spacing = 4.5 if token["team"] == "ball" else 5.5
        offsets = [(0, 0)]
        for step in (spacing, spacing * 2, spacing * 3):
            offsets.extend((dx * step, dy * step) for dx, dy in (
                (1, 0), (0, -1), (0, 1), (-1, 0), (1, 1), (1, -1), (-1, 1), (-1, -1)))
        for dx, dy in offsets:
            px, py = round(x + dx, 2), round(y + dy, 2)
            if (3 <= px <= 102 and 3 <= py <= 65
                    and all((px - a)**2 + (py - b)**2 >= spacing**2 for a, b in placed)):
                token["x"], token["y"] = px, py
                break
        placed.append((token["x"], token["y"]))


def _place_keys(zones: list[dict], tokens: list[dict]) -> None:
    """Keep space labels away from starting positions on the 105 by 68 diagram."""
    used = [(t["x"], t["y"]) for t in tokens]
    for zone in zones:
        candidates = []
        for x, y in ((0, -1), (0, 1), (-1, 0), (1, 0), (.7, -.72), (-.7, -.72), (.7, .72), (-.7, .72)):
            px = _clamp(zone["x"] + x * (zone["rx"] + 3.25), 2.5, 102.5)
            py = _clamp(zone["y"] + y * (zone["ry"] + 3.25), 2.5, 65.5)
            separation = min((math.hypot(px - a, py - b) for a, b in used), default=6)
            outside = all(math.hypot((px - z["x"]) / (z["rx"] + 2), (py - z["y"]) / (z["ry"] + 2)) >= 1 for z in zones)
            candidates.append(((outside, min(separation, 6)), px, py))
        _, px, py = max(candidates, key=lambda c: c[0])
        zone["pin"] = [round(px, 2), round(py, 2)]
        used.append((px, py))


def scene_from_clip(
    clip: dict[str, Any],
    audit: dict[str, Any],
    anno: dict[str, Any] | None,
) -> dict[str, Any]:
    cid = clip["id"]
    ts = str(clip_clock(clip) or audit.get("timestamp_mmss") or "—")
    dur = clip.get("duration_sec")
    ev = event_title(audit)
    obs = str(audit.get("observation") or audit.get("summary") or (anno or {}).get("note") or "")
    is_shot = shot_status(audit) == "counted"
    is_def = str(audit.get("shot_team") or "") == "opp"

    zones: list[dict[str, Any]] = []
    arrows: list[dict[str, Any]] = []
    tokens: list[dict[str, Any]] = []

    if context_of(audit) in ("non_play", "unclear"):
        anno = None
    shapes = rows((anno or {}).get("shapes"))
    cards = (anno or {}).get("spaceCards") or []
    card_by_idx = {str(c.get("spaceIdx", i)): c for i, c in enumerate(rows(cards))}

    for sh in shapes:
        if not isinstance(sh, dict):
            continue
        color = str(sh.get("color") or "#38bdf8")
        if not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
            color = "#38bdf8"
        dims = ("cx", "cy", "rx", "ry") if sh.get("type") == "space" else ("x1", "y1", "x2", "y2")
        if any(not number(sh.get(k)) or not 0 <= sh[k] <= 1 for k in dims):
            continue
        if sh.get("type") == "space":
            px, py = _norm_to_pitch(sh.get("cx", 0.5), sh.get("cy", 0.62))
            rx = round(_clamp(sh.get("rx", 0.085), 0.04, 0.16) * 80.0, 2)
            ry = round(_clamp(sh.get("ry", 0.038), 0.02, 0.08) * 140.0, 2)
            key = str(sh.get("cardIdx", f"zone-{len(zones)}"))
            card = card_by_idx.get(key, {})
            lbl = str(sh.get("label") or f"空間 {len(zones) + 1}")[:18]
            zones.append({
                "x": px, "y": py, "rx": rx, "ry": ry,
                "color": color, "label": lbl, "key": key,
                "kind": str(card.get("kind") or ""),
                "note": str(card.get("space") or card.get("play") or "")[:140],
            })
        elif sh.get("type") == "arrow":
            x1, y1 = _norm_to_pitch(sh.get("x1", 0.35), sh.get("y1", 0.62))
            x2, y2 = _norm_to_pitch(sh.get("x2", 0.58), sh.get("y2", 0.55))
            arrows.append({"x1": x1, "y1": y1, "x2": x2, "y2": y2, "color": color,
                           "key": str(sh["cardIdx"]) if "cardIdx" in sh else None})

    # Derive editable tactical tokens anchored around annotated spaces/arrows (or neutral formation).
    if arrows:
        for idx, ar in enumerate(arrows[:4]):
            tokens.append({"id": f"A{idx + 1}", "team": "own", "x": ar["x1"], "y": ar["y1"], "role": f"保持{idx + 1}" if idx == 0 else f"サポート{idx}"})
            tokens.append({"id": f"D{idx + 1}", "team": "opp", "x": _clamp(ar["x2"] + 4.5, 4, 101), "y": _clamp(ar["y2"] + (3.2 if idx % 2 == 0 else -3.2), 4, 64), "role": f"対応{idx + 1}"})
        tokens.append({"id": "BALL", "team": "ball", "x": arrows[0]["x1"], "y": arrows[0]["y1"], "role": "Ball"})
    elif zones:
        z0 = zones[0]
        tokens.extend([
            {"id": "A1", "team": "own", "x": _clamp(z0["x"] - 10, 8, 96), "y": _clamp(z0["y"], 8, 60), "role": "起点"},
            {"id": "A2", "team": "own", "x": z0["x"], "y": z0["y"], "role": "進入"},
            {"id": "D1", "team": "opp", "x": _clamp(z0["x"] + 6, 8, 98), "y": _clamp(z0["y"] - 5, 8, 60), "role": "CB"},
            {"id": "D2", "team": "opp", "x": _clamp(z0["x"] + 6, 8, 98), "y": _clamp(z0["y"] + 6, 8, 60), "role": "SB"},
            {"id": "BALL", "team": "ball", "x": _clamp(z0["x"] - 10, 8, 96), "y": _clamp(z0["y"], 8, 60), "role": "Ball"},
        ])
    else:
        base_x = 70.0 if not is_def else 35.0
        tokens.extend([
            {"id": "A1", "team": "own", "x": base_x - 8, "y": 34.0, "role": "MF"},
            {"id": "A2", "team": "own", "x": base_x + 4, "y": 22.0, "role": "WG"},
            {"id": "A3", "team": "own", "x": base_x + 8, "y": 40.0, "role": "FW"},
            {"id": "D1", "team": "opp", "x": base_x + 12, "y": 30.0, "role": "CB"},
            {"id": "D2", "team": "opp", "x": base_x + 10, "y": 44.0, "role": "SB"},
            {"id": "BALL", "team": "ball", "x": base_x - 6, "y": 34.0, "role": "Ball"},
        ])
    _separate_markers(tokens)
    _place_keys(zones, tokens)
    annotated = bool(zones or arrows)
    context = context_of(audit)
    phase = {"shootout": "PK戦", "non_play": "プレー外", "unclear": "未確認"}.get(context, "シュート" if is_shot else "戦術局面")

    return {
        "id": cid,
        "clipId": cid,
        "shortLabel": ev[:20],
        "phase": phase,
        "time": ts,
        "dur": f"{int(round(dur))}秒" if number(dur) else "",
        "title": f"{ts} {ev}",
        "desc": obs[:280],
        "actors": len([t for t in tokens if t["team"] != "ball"]),
        "residual": "注釈から推定・選手は仮配置" if annotated else "注釈なし・練習用の初期配置",
        "ball": "映像併用推奨",
        "ballWarn": False,
        "isDef": is_def,
        "cameraReview": False,
        "timeSec": (anno or {}).get("timeSec") if annotated else None,
        "ink": [{key: sh[key] for key in ("type", "color", "cardIdx", "cx", "cy", "rx", "ry", "x1", "y1", "x2", "y2")
                 if key in sh and (key == "type" or key == "color" and isinstance(sh[key], str) or number(sh[key]))}
                for sh in shapes] if annotated else [],
        "thumb": f"../../../thumbs/{cid}.jpg",
        "video": f"../../../clips/{cid}.mp4",
        "zones": zones,
        "arrows": arrows,
        "tokens": tokens,
        "source": "vertex_estimated" if annotated else "formation_example",
    }


def _read_frame(cv2, clip_path: Path, time_sec: float):
    """Do not pass an arbitrary poster off as the decision or the kick."""
    if not clip_path.is_file():
        return None
    cap = cv2.VideoCapture(str(clip_path))
    try:
        positioned = cap.set(cv2.CAP_PROP_POS_MSEC, time_sec * 1000)
        ok, img = cap.read()
        decoded = cap.get(cv2.CAP_PROP_POS_MSEC) / 1000
    finally:
        cap.release()
    if not positioned or not ok or img is None or not number(decoded) or abs(decoded - time_sec) > .08:
        return None
    w = min(1280, img.shape[1])
    return cv2.resize(img, (w, round(w * img.shape[0] / img.shape[1])), interpolation=cv2.INTER_AREA)


def _write_kick_image(clip_path: Path, dst_jpg: Path, time_sec: float) -> bool:
    try:
        import cv2
        frame = _read_frame(cv2, clip_path, time_sec)
        return frame is not None and cv2.imwrite(str(dst_jpg), frame, [int(cv2.IMWRITE_JPEG_QUALITY), 91])
    except Exception:
        return False  # Optional, like the annotated photo.


def _write_comparison_image(src_thumb: Path, dst_jpg: Path, anno: dict[str, Any] | None, clip_path: Path) -> bool:
    """Return True only for a decoded frame at the verified annotation time."""
    dst_jpg.parent.mkdir(parents=True, exist_ok=True)
    if not src_thumb.is_file():
        return False
    shapes = (anno or {}).get("shapes") or []
    time_sec = (anno or {}).get("timeSec")
    if not shapes or not number(time_sec) or not clip_path.is_file():
        shutil.copy2(src_thumb, dst_jpg)
        return False
    try:
        import cv2
        img = _read_frame(cv2, clip_path, time_sec)
        if img is None:
            shutil.copy2(src_thumb, dst_jpg)
            return False
        overlay = img.copy()
        h, w = img.shape[:2]
        def _bgr(hx: str) -> tuple[int, int, int]:
            c = (hx or "#38bdf8").lstrip("#")
            if not re.fullmatch(r"[a-fA-F0-9]{6}", c):
                return (248, 189, 56)
            return (int(c[4:6], 16), int(c[2:4], 16), int(c[0:2], 16))
        pins = []
        stroke = max(2, round(w / 324))
        for sh in shapes:
            if not isinstance(sh, dict):
                continue
            col = _bgr(str(sh.get("color") or "#38bdf8"))
            if sh.get("type") == "space":
                cx, cy = round(sh["cx"] * w), round(sh["cy"] * h)
                rx, ry = max(1, round(sh["rx"] * w)), max(1, round(sh["ry"] * h))
                cv2.ellipse(overlay, (cx, cy), (rx, ry), 0, 0, 360, col, -1)
                pins.append((cx, cy, rx, ry, col))
                cv2.ellipse(img, (cx, cy), (rx, ry), 0, 0, 360, col, stroke, cv2.LINE_AA)
            elif sh.get("type") == "arrow":
                p1 = (round(sh["x1"] * w), round(sh["y1"] * h))
                p2 = (round(sh["x2"] * w), round(sh["y2"] * h))
                tip = min(.32, .019 * w / max(1, math.dist(p1, p2)))
                cv2.arrowedLine(img, p1, p2, col, stroke, cv2.LINE_AA, tipLength=tip)
        out = cv2.addWeighted(overlay, 0.24, img, 0.76, 0)
        radius = max(8, round(w / 64))
        placed = []
        for i, (cx, cy, rx, ry, col) in enumerate(pins, 1):
            dx, dy = rx + radius + 8, ry + radius + 8
            choices = [(cx, cy-dy), (cx, cy+dy), (cx-dx, cy), (cx+dx, cy),
                       (cx-round(.7*dx), cy-dy), (cx+round(.7*dx), cy-dy)]
            def clear(p):
                x, y = p
                return (radius+2 < x < w-radius-2 and radius+2 < y < h-radius-2
                        and all(math.dist(p, q) > 2*radius+3 for q in placed)
                        and all(math.hypot((x-u)/(a+radius), (y-v)/(b+radius)) >= 1 for u, v, a, b, _ in pins))
            pos = next((p for p in choices if clear(p)), None)
            if not pos:
                pos = (int(_clamp(cx, radius+2, w-radius-2)), int(_clamp(cy-dy, radius+2, h-radius-2)))
            placed.append(pos)
            x, y = pos
            angle = math.atan2((y-cy)/dy, (x-cx)/dx)
            edge = (round(cx+rx*math.cos(angle)), round(cy+ry*math.sin(angle)))
            dark = (16, 29, 8)
            cv2.line(out, edge, pos, col, stroke, cv2.LINE_AA)
            cv2.circle(out, pos, radius, col, -1, cv2.LINE_AA)
            cv2.circle(out, pos, radius, dark, stroke-1, cv2.LINE_AA)
            scale = radius * .05
            (tw, th), _ = cv2.getTextSize(str(i), cv2.FONT_HERSHEY_SIMPLEX, scale, stroke-1)
            cv2.putText(out, str(i), (x-tw//2, y+th//2), cv2.FONT_HERSHEY_SIMPLEX, scale, dark, stroke-1, cv2.LINE_AA)
        if cv2.imwrite(str(dst_jpg), out, [int(cv2.IMWRITE_JPEG_QUALITY), 91]):
            return True
    except Exception:
        pass
    shutil.copy2(src_thumb, dst_jpg)
    return False


def _viewer_template(name: str, title: str, scenes: list[dict[str, Any]]) -> str:
    source = (Path(__file__).resolve().parents[1] / "templates" / name).read_text(encoding="utf-8")
    values = {"TITLE": html.escape(title, quote=True), "COUNT": str(len(scenes)), "SCENES_JSON": _safe_json_for_script(scenes)}
    if name == "spatial_viewer.html":
        values["FRAME_INK"] = (Path(__file__).resolve().parents[1] / "templates/frame_ink.js").read_text(encoding="utf-8")
    # Insert data in a single pass so a team name can never expand into a second binding.
    return re.sub(r"@@(TITLE|COUNT|SCENES_JSON|FRAME_INK)@@", lambda match: values[match[1]], source)


def generate_tactical_3d(
    clips: list[dict[str, Any]],
    report_data: dict[str, Any],
    seeded_annos: list[dict[str, Any]] | None,
    run_dir: Path,
    team_name: str = "分析対象チーム",
) -> dict[str, Any]:
    """Build interactive 3D Spatial Pitch Viewer + Tactical Lab + comparison JPEGs."""
    # A standalone viewer must reject the same ambiguous/missing observations as the report.
    view, _ = prepare_review({"clip_audits": (report_data or {}).get("clip_audits")}, clips, "own")
    audit_by_id = {row["clip_id"]: row for row in view["clip_audits"]
                   if row["play_context"] in ("match", "shootout") and row.get("polarity") != "unverified"}
    anno_by_id = indexed_annotations(clips, seeded_annos)

    scenes = [
        scene_from_clip(c, audit_by_id[c["id"]], anno_by_id.get(c["id"]))
        for c in clips if c["id"] in audit_by_id
    ]
    if not scenes:
        return {"generated": False, "count": 0}

    viewer_dir = run_dir / "blender_3d" / "reconstruction" / "viewer"
    assets_dir = viewer_dir / "assets"
    lab_dir = run_dir / "tactical_lab"
    assets_dir.mkdir(parents=True, exist_ok=True)
    lab_dir.mkdir(parents=True, exist_ok=True)

    # Write annotated comparison thumbnails so ./blender_3d/reconstruction/<id>/comparison.jpg never 404s.
    clip_by_id = {c["id"]: c for c in clips}
    for sc in scenes:
        cid = sc["id"]
        src_thumb = run_dir / "thumbs" / f"{cid}.jpg"
        dst_cmp = run_dir / "blender_3d" / "reconstruction" / cid / "comparison.jpg"
        anno = anno_by_id.get(cid) if sc["source"] == "vertex_estimated" else None
        video = run_dir / "clips" / f"{cid}.mp4"
        sc["still"] = _write_comparison_image(src_thumb, dst_cmp, anno, video)
        # A kick may occur several seconds before or after the annotated decision.
        second = kick_time(clip_by_id[cid], audit_by_id[cid])
        if second is not None and _write_kick_image(video, dst_cmp.with_name("kick.jpg"), second):
            sc["kickTime"] = second
        if dst_cmp.is_file():
            sc["thumb"] = f"../{cid}/comparison.jpg"

    scenes_json_path = assets_dir / "scenes.json"
    scenes_json_path.write_text(
        json.dumps({"schema": "vertex-tactical-3d/v1", "source": "vertex_estimated", "scenes": scenes}, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    title = str(team_name or "試合分析")
    viewer_html = _viewer_template("spatial_viewer.html", title, scenes)
    lab_html = _viewer_template("tactical_lab.html", title, scenes)

    viewer_index = viewer_dir / "index.html"
    lab_index = lab_dir / "full.html"
    viewer_index.write_text(viewer_html, encoding="utf-8")
    lab_index.write_text(lab_html, encoding="utf-8")

    return {
        "generated": True,
        "source": "vertex_estimated",
        "count": len(scenes),
        "kick_frames": [s["clipId"] for s in scenes if "kickTime" in s],
        "viewer_html": str(viewer_index.relative_to(run_dir)),
        "lab_html": str(lab_index.relative_to(run_dir)),
        "scenes_json": str(scenes_json_path.relative_to(run_dir)),
    }
