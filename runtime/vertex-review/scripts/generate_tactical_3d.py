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
import re
import shutil
from pathlib import Path
from typing import Any

from review_evidence import clip_clock, clip_index, context_of, event_title, indexed_annotations, number, rows, shot_status


def _safe_json_for_script(obj: Any) -> str:
    return json.dumps(obj, ensure_ascii=False).replace("</", "<\\/")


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


def _scene_from_clip(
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

    for si, sh in enumerate(shapes):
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
            card = card_by_idx.get(str(sh.get("cardIdx", si)), {})
            lbl = str(sh.get("label") or f"空間 {len(zones) + 1}")[:18]
            zones.append({
                "x": px, "y": py, "rx": rx, "ry": ry,
                "color": color, "label": lbl,
                "kind": str(card.get("kind") or ""),
                "note": str(card.get("space") or card.get("play") or "")[:140],
            })
        elif sh.get("type") == "arrow":
            x1, y1 = _norm_to_pitch(sh.get("x1", 0.35), sh.get("y1", 0.62))
            x2, y2 = _norm_to_pitch(sh.get("x2", 0.58), sh.get("y2", 0.55))
            arrows.append({"x1": x1, "y1": y1, "x2": x2, "y2": y2, "color": color})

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
        "ink": [{key: sh[key] for key in ("type", "color", "cx", "cy", "rx", "ry", "x1", "y1", "x2", "y2")
                 if key in sh and (key == "type" or key == "color" and isinstance(sh[key], str) or number(sh[key]))}
                for sh in shapes] if annotated else [],
        "thumb": f"../../../thumbs/{cid}.jpg",
        "video": f"../../../clips/{cid}.mp4",
        "zones": zones,
        "arrows": arrows,
        "tokens": tokens,
        "source": "vertex_estimated" if annotated else "formation_example",
    }


def _write_comparison_image(src_thumb: Path, dst_jpg: Path, anno: dict[str, Any] | None, clip_path: Path) -> None:
    dst_jpg.parent.mkdir(parents=True, exist_ok=True)
    if not src_thumb.is_file():
        return
    shapes = (anno or {}).get("shapes") or []
    time_sec = (anno or {}).get("timeSec")
    if not shapes or not number(time_sec) or not clip_path.is_file():
        shutil.copy2(src_thumb, dst_jpg)
        return
    try:
        import cv2
        # Overlay only the annotated frame. A mid-clip poster may depict a different play.
        cap = cv2.VideoCapture(str(clip_path))
        try:
            cap.set(cv2.CAP_PROP_POS_MSEC, time_sec * 1000)
            ok, img = cap.read()
        finally:
            cap.release()
        if not ok or img is None:
            shutil.copy2(src_thumb, dst_jpg)
            return
        w = min(800, img.shape[1])
        img = cv2.resize(img, (w, round(w * img.shape[0] / img.shape[1])), interpolation=cv2.INTER_AREA)
        overlay = img.copy()
        h, w = img.shape[:2]
        def _bgr(hx: str) -> tuple[int, int, int]:
            c = (hx or "#38bdf8").lstrip("#")
            if len(c) != 6:
                return (248, 189, 56)
            return (int(c[4:6], 16), int(c[2:4], 16), int(c[0:2], 16))
        for sh in shapes:
            if not isinstance(sh, dict):
                continue
            col = _bgr(str(sh.get("color") or "#38bdf8"))
            if sh.get("type") == "space":
                cx, cy = round(sh["cx"] * w), round(sh["cy"] * h)
                rx, ry = max(1, round(sh["rx"] * w)), max(1, round(sh["ry"] * h))
                cv2.ellipse(overlay, (cx, cy), (rx, ry), 0, 0, 360, col, -1)
                cv2.ellipse(img, (cx, cy), (rx, ry), 0, 0, 360, col, 2, cv2.LINE_AA)
            elif sh.get("type") == "arrow":
                p1 = (round(sh["x1"] * w), round(sh["y1"] * h))
                p2 = (round(sh["x2"] * w), round(sh["y2"] * h))
                cv2.arrowedLine(img, p1, p2, col, 2, cv2.LINE_AA, tipLength=0.18)
        out = cv2.addWeighted(overlay, 0.24, img, 0.76, 0)
        cv2.imwrite(str(dst_jpg), out, [int(cv2.IMWRITE_JPEG_QUALITY), 86])
    except Exception:
        shutil.copy2(src_thumb, dst_jpg)


def _viewer_template(name: str, title: str, scenes: list[dict[str, Any]]) -> str:
    source = (Path(__file__).resolve().parents[1] / "templates" / name).read_text(encoding="utf-8")
    values = {"TITLE": html.escape(title, quote=True), "COUNT": str(len(scenes)), "SCENES_JSON": _safe_json_for_script(scenes)}
    # Insert data in a single pass so a team name can never expand into a second binding.
    return re.sub(r"@@(TITLE|COUNT|SCENES_JSON)@@", lambda match: values[match[1]], source)


def generate_tactical_3d(
    clips: list[dict[str, Any]],
    report_data: dict[str, Any],
    seeded_annos: list[dict[str, Any]] | None,
    run_dir: Path,
    team_name: str = "分析対象チーム",
) -> dict[str, Any]:
    """Build interactive 3D Spatial Pitch Viewer + Tactical Lab + comparison JPEGs."""
    clip_index(clips)
    audit_by_id: dict[str, dict[str, Any]] = {}
    for item in (report_data or {}).get("clip_audits") or []:
        if isinstance(item, dict) and item.get("clip_id"):
            audit_by_id[str(item["clip_id"])] = item
    anno_by_id = indexed_annotations(clips, seeded_annos)

    scenes = [
        _scene_from_clip(c, audit_by_id.get(str(c.get("id")), {}), anno_by_id.get(str(c.get("id"))))
        for c in clips if c["id"] in audit_by_id
        and context_of(audit_by_id[c["id"]]) in ("match", "shootout")
        and audit_by_id[c["id"]].get("polarity") != "unverified"
    ]
    if not scenes:
        return {"generated": False, "count": 0}

    viewer_dir = run_dir / "blender_3d" / "reconstruction" / "viewer"
    assets_dir = viewer_dir / "assets"
    lab_dir = run_dir / "tactical_lab"
    assets_dir.mkdir(parents=True, exist_ok=True)
    lab_dir.mkdir(parents=True, exist_ok=True)

    # Write annotated comparison thumbnails so ./blender_3d/reconstruction/<id>/comparison.jpg never 404s.
    for sc in scenes:
        cid = sc["id"]
        src_thumb = run_dir / "thumbs" / f"{cid}.jpg"
        dst_cmp = run_dir / "blender_3d" / "reconstruction" / cid / "comparison.jpg"
        anno = anno_by_id.get(cid) if sc["source"] == "vertex_estimated" else None
        _write_comparison_image(src_thumb, dst_cmp, anno, run_dir / "clips" / f"{cid}.mp4")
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
        "viewer_html": str(viewer_index.relative_to(run_dir)),
        "lab_html": str(lab_index.relative_to(run_dir)),
        "scenes_json": str(scenes_json_path.relative_to(run_dir)),
    }
