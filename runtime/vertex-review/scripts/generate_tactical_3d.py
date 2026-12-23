#!/usr/bin/env python3
"""Generate self-contained interactive 3D Spatial Pitch Viewer & 2D Tactical Lab
from Vertex AI standalone analysis outputs (clips, report_data, initial_annotations).

Honesty invariant: coordinates are explicitly derived/estimated from Vertex AI
frame annotations and event metadata — never presented as Blender camera calibration.
A calibrated local bundle supplied via --base-bundle always takes precedence.
"""
from __future__ import annotations

import json
import re
import shutil
from pathlib import Path
from typing import Any

from review_evidence import clip_index, context_of, event_title, indexed_annotations, number, rows, shot_status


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
    ts = str(clip.get("mmss") or audit.get("timestamp_mmss") or "—")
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


_VIEWER_3D_TEMPLATE = """<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>@@TITLE@@ | 3D空間ビューア</title>
<style>
:root{--bg:#0b1510;--panel:#12211a;--line:#234031;--ink:#eef5f0;--muted:#9fb7a8;--accent:#4ade80;--blue:#38bdf8;--gold:#facc15;}
*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans","Noto Sans JP",sans-serif;background:var(--bg);color:var(--ink);height:100vh;display:flex;flex-direction:column;overflow:hidden}
header{display:flex;align-items:center;gap:10px;padding:10px 14px;background:var(--panel);border-bottom:1px solid var(--line);flex-wrap:wrap}
header b{font-size:13.5px}
.badge{font-size:11px;padding:2px 8px;border-radius:999px;background:#1d3528;color:var(--accent);border:1px solid #2e5942}
.spacer{flex:1}
.btn{background:#183024;color:var(--ink);border:1px solid var(--line);border-radius:7px;padding:5px 10px;font-size:12px;cursor:pointer;text-decoration:none}
.btn:hover,.btn.active{background:#234736;border-color:var(--accent)}
main{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 290px}
@media(max-width:860px){main{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(285px,57%) minmax(0,1fr)}}
.stage{position:relative;min-height:0;background:radial-gradient(circle at 50% 40%,#153023 0%,#08110c 72%)}
canvas{display:block;width:100%;height:100%;cursor:grab;touch-action:none}
canvas:active{cursor:grabbing}
.hud{position:absolute;left:12px;bottom:12px;display:flex;gap:6px;flex-wrap:wrap;z-index:2}
.side{background:var(--panel);border-left:1px solid var(--line);overflow:auto;padding:12px;display:flex;flex-direction:column;gap:10px}
.side>*{flex-shrink:0}.scene-list{display:flex;flex-direction:column;gap:5px;max-height:210px;overflow:auto}
.scene-item{display:flex;align-items:center;gap:8px;width:100%;text-align:left;background:#0e1a14;border:1px solid var(--line);border-radius:8px;padding:7px 9px;color:var(--ink);font-size:12px;cursor:pointer}
.scene-item.active{border-color:var(--accent);background:#173124}
.scene-item small{color:var(--muted);margin-left:auto;font-variant-numeric:tabular-nums}
.card{background:#0e1a14;border:1px solid var(--line);border-radius:9px;padding:10px;font-size:12px;line-height:1.55}
.card h3{margin:0 0 6px;font-size:13px}
.thumb{width:100%;aspect-ratio:16/9;object-fit:cover;border-radius:7px;border:1px solid var(--line);background:#000}
.muted{color:var(--muted);font-size:11.5px}
.zone-chip{display:flex;gap:6px;align-items:flex-start;margin-top:6px;padding:6px 8px;border-radius:6px;background:#13261d}
.dot{width:9px;height:9px;border-radius:999px;margin-top:5px;flex-shrink:0}
</style>
</head>
<body>
<header>
  <b>@@TITLE@@ · 3D空間ビューア</b>
  <span class="badge">Vertex AI 推定 3D（@@COUNT@@シーン）</span>
  <span class="spacer"></span>
  <a class="btn" id="lab-link" href="../../../tactical_lab/full.html">Tactical Lab を開く ↗</a>
</header>
<main>
  <div class="stage">
    <canvas id="c" aria-label="3Dピッチビュー"></canvas>
    <div class="hud">
      <button type="button" class="btn active" data-cam="iso">俯瞰3D</button>
      <button type="button" class="btn" data-cam="top">真上</button>
      <button type="button" class="btn" data-cam="goal">ゴール裏</button>
      <button type="button" class="btn" data-cam="side">サイド</button>
      <button type="button" class="btn" id="reset-cam">視点リセット</button>
    </div>
  </div>
  <aside class="side">
    <div class="card">
      <img id="thumb" class="thumb" alt="シーンサムネイル">
      <div style="display:flex;gap:6px;margin-top:8px">
        <a class="btn" id="video-link" target="_blank" rel="noopener">元クリップを開く ↗</a>
      </div>
    </div>
    <div class="card">
      <h3 id="sc-title">-</h3>
      <div class="muted" id="sc-meta">-</div>
      <p id="sc-desc" style="margin:6px 0 0"></p>
      <div id="sc-zones"></div>
    </div>
    <div class="muted">シーン切替（ドラッグで回転・ホイールで拡大）</div>
    <div class="scene-list" id="scene-list"></div>
    <div class="muted">スペースと矢印は映像の注釈から推定します。選手とボールは練習用の仮配置です。位置と動きは原映像で確認してください。</div>
  </aside>
</main>
<script>
const SCENES = @@SCENES_JSON@@;
const params = new URLSearchParams(location.search);
const want = params.get("clip") || params.get("scene");
let active = Math.max(0, SCENES.findIndex(s => s.id === want));
let yaw = -0.45, pitch = 0.68, dist = 112, drag = null, animT = 0;

const canvas = document.getElementById("c");
const ctx = canvas.getContext("2d");

function resize(){
  const r = canvas.parentElement.getBoundingClientRect();
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.max(300, Math.round(r.width * dpr));
  canvas.height = Math.max(240, Math.round(r.height * dpr));
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}
window.addEventListener("resize", resize);
resize();

function project(x, y, z, w, h){
  const cx = x - 52.5, cy = y - 34, cz = z;
  const cyaw = Math.cos(yaw), syaw = Math.sin(yaw);
  const cp = Math.cos(pitch), sp = Math.sin(pitch);
  const rx = cx * cyaw - cy * syaw;
  const ry = cx * syaw + cy * cyaw;
  const rz = cz;
  const py = ry * sp - rz * cp;
  const pz = ry * cp + rz * sp + dist;
  const f = Math.min(w, h) * 0.92;
  const s = f / Math.max(12, pz);
  return { x: w * 0.5 + rx * s, y: h * 0.52 + py * s, s, z: pz };
}

function drawPoly(pts, w, h, fill, stroke, lw=1.2){
  ctx.beginPath();
  pts.forEach((p, i) => {
    const q = project(p[0], p[1], p[2] || 0, w, h);
    if (i === 0) ctx.moveTo(q.x, q.y); else ctx.lineTo(q.x, q.y);
  });
  ctx.closePath();
  if (fill){ ctx.fillStyle = fill; ctx.fill(); }
  if (stroke){ ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke(); }
}

function drawLine(a, b, w, h, stroke, lw=1.4){
  const p1 = project(a[0], a[1], a[2] || 0, w, h);
  const p2 = project(b[0], b[1], b[2] || 0, w, h);
  ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y);
  ctx.strokeStyle = stroke; ctx.lineWidth = lw; ctx.stroke();
}

function drawGoal(xSide, dir, w, h){
  const y1 = 30.34, y2 = 37.66, gh = 2.44, gd = 2.0 * dir;
  drawLine([xSide, y1, 0], [xSide, y1, gh], w, h, "#f8fafc", 2.0);
  drawLine([xSide, y2, 0], [xSide, y2, gh], w, h, "#f8fafc", 2.0);
  drawLine([xSide, y1, gh], [xSide, y2, gh], w, h, "#f8fafc", 2.2);
  drawLine([xSide, y1, gh], [xSide + gd, y1, gh], w, h, "rgba(248,250,252,.55)", 1.2);
  drawLine([xSide, y2, gh], [xSide + gd, y2, gh], w, h, "rgba(248,250,252,.55)", 1.2);
  drawLine([xSide + gd, y1, 0], [xSide + gd, y1, gh], w, h, "rgba(248,250,252,.4)", 1.1);
  drawLine([xSide + gd, y2, 0], [xSide + gd, y2, gh], w, h, "rgba(248,250,252,.4)", 1.1);
  drawPoly([[xSide,y1,0],[xSide+gd,y1,0],[xSide+gd,y2,0],[xSide,y2,0]], w, h, "rgba(255,255,255,.04)", "rgba(248,250,252,.25)", 1);
}

function render(){
  const r = canvas.parentElement.getBoundingClientRect();
  const w = r.width, h = r.height;
  ctx.clearRect(0, 0, w, h);
  const s = SCENES[active];
  // Outer apron + mowed stripes
  drawPoly([[-6,-6,0],[111,-6,0],[111,74,0],[-6,74,0]], w, h, "#10281b", "#204731", 1.2);
  for (let i = 0; i < 12; i++){
    const x0 = i * (105/12), x1 = (i+1) * (105/12);
    drawPoly([[x0,0,0],[x1,0,0],[x1,68,0],[x0,68,0]], w, h, i % 2 === 0 ? "#1b4a31" : "#1f5538", null);
  }
  // Pitch markings
  const ln = "rgba(236,253,245,.72)";
  drawPoly([[0,0,0],[105,0,0],[105,68,0],[0,68,0]], w, h, null, ln, 1.8);
  drawLine([52.5,0,0],[52.5,68,0], w, h, ln, 1.5);
  drawPoly([[0,13.84,0],[16.5,13.84,0],[16.5,54.16,0],[0,54.16,0]], w, h, null, ln, 1.4);
  drawPoly([[88.5,13.84,0],[105,13.84,0],[105,54.16,0],[88.5,54.16,0]], w, h, null, ln, 1.4);
  drawPoly([[0,24.84,0],[5.5,24.84,0],[5.5,43.16,0],[0,43.16,0]], w, h, null, ln, 1.2);
  drawPoly([[99.5,24.84,0],[105,24.84,0],[105,43.16,0],[99.5,43.16,0]], w, h, null, ln, 1.2);
  const cc = [];
  for (let i = 0; i < 32; i++){ const a = (i/32)*Math.PI*2; cc.push([52.5+Math.cos(a)*9.15, 34+Math.sin(a)*9.15, 0]); }
  drawPoly(cc, w, h, null, ln, 1.4);
  drawGoal(0, -1, w, h);
  drawGoal(105, 1, w, h);

  if (s){
    // Space ellipses on turf plane
    for (const z of (s.zones || [])){
      const pts = [];
      for (let i = 0; i < 28; i++){
        const a = (i/28)*Math.PI*2;
        pts.push([z.x + Math.cos(a)*z.rx, z.y + Math.sin(a)*z.ry, 0.08]);
      }
      drawPoly(pts, w, h, (z.color || "#38bdf8") + "38", z.color || "#38bdf8", 2.0);
      const lblP = project(z.x, z.y, 0.3, w, h);
      ctx.font = "600 11px -apple-system, sans-serif";
      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.fillText(z.label || "", lblP.x, lblP.y);
    }
    // Animated directional pass/run arrows
    for (const ar of (s.arrows || [])){
      const p1 = project(ar.x1, ar.y1, 0.45, w, h);
      const p2 = project(ar.x2, ar.y2, 0.45, w, h);
      ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y);
      ctx.strokeStyle = ar.color || "#facc15"; ctx.lineWidth = 2.6; ctx.stroke();
      const ang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
      ctx.beginPath();
      ctx.moveTo(p2.x, p2.y);
      ctx.lineTo(p2.x - 10*Math.cos(ang - 0.42), p2.y - 10*Math.sin(ang - 0.42));
      ctx.lineTo(p2.x - 10*Math.cos(ang + 0.42), p2.y - 10*Math.sin(ang + 0.42));
      ctx.closePath(); ctx.fillStyle = ar.color || "#facc15"; ctx.fill();
      const pulse = (animT * 0.6) % 1;
      const mx = p1.x + (p2.x - p1.x)*pulse, my = p1.y + (p2.y - p1.y)*pulse;
      ctx.beginPath(); ctx.arc(mx, my, 3.8, 0, Math.PI*2); ctx.fillStyle = "#fff"; ctx.fill();
    }
    // Depth-sorted 3D player pawns + ball
    const sorted = [...(s.tokens || [])].map(tk => ({ tk, p: project(tk.x, tk.y, 0, w, h) })).sort((a,b) => b.p.z - a.p.z);
    for (const { tk } of sorted){
      if (tk.team === "ball"){
        const bp = project(tk.x, tk.y, 0.55, w, h);
        ctx.beginPath(); ctx.arc(bp.x, bp.y, Math.max(4, bp.s * 0.55), 0, Math.PI*2);
        ctx.fillStyle = "#ffffff"; ctx.fill(); ctx.strokeStyle = "#111"; ctx.lineWidth = 1.2; ctx.stroke();
        continue;
      }
      const foot = project(tk.x, tk.y, 0, w, h);
      const head = project(tk.x, tk.y, 2.3, w, h);
      const col = tk.team === "own" ? "#38bdf8" : "#f87171";
      ctx.beginPath(); ctx.ellipse(foot.x, foot.y, Math.max(5, foot.s*1.0), Math.max(2.6, foot.s*0.48), 0, 0, Math.PI*2);
      ctx.fillStyle = "rgba(0,0,0,.38)"; ctx.fill();
      ctx.beginPath(); ctx.moveTo(foot.x, foot.y); ctx.lineTo(head.x, head.y);
      ctx.strokeStyle = col; ctx.lineWidth = Math.max(4.5, foot.s * 1.15); ctx.lineCap = "round"; ctx.stroke();
      ctx.beginPath(); ctx.arc(head.x, head.y - Math.max(3, head.s*0.55), Math.max(3.6, head.s*0.72), 0, Math.PI*2);
      ctx.fillStyle = col; ctx.fill(); ctx.strokeStyle = "#08110c"; ctx.lineWidth = 1; ctx.stroke();
      ctx.font = "600 10px -apple-system, sans-serif"; ctx.fillStyle = "#fff"; ctx.textAlign = "center";
      ctx.fillText(tk.id, head.x, head.y - Math.max(9, head.s*1.6));
    }
  }
  animT += 0.016;
  requestAnimationFrame(render);
}

function selectScene(idx){
  active = Math.max(0, Math.min(SCENES.length - 1, idx));
  const s = SCENES[active];
  if (!s) return;
  document.getElementById("sc-title").textContent = s.title;
  if (parent !== window && window.name === "vertex-review") parent.postMessage({type: "vertex-scene", id: s.id}, location.protocol === "file:" ? "*" : location.origin);
  document.getElementById("sc-meta").textContent = `${s.phase} ・ ${s.time} ・ ${s.dur} ・ ${s.residual}`;
  document.getElementById("sc-desc").textContent = s.desc || "配置は練習用です。原映像も確認してください。";
  document.getElementById("thumb").src = s.thumb;
  document.getElementById("video-link").href = s.video;
  document.getElementById("lab-link").href = `../../../tactical_lab/full.html#${encodeURIComponent(s.id)}`;
  const zHost = document.getElementById("sc-zones");
  zHost.innerHTML = "";
  for (const z of (s.zones || [])){
    const row = document.createElement("div"); row.className = "zone-chip";
    const dot = document.createElement("span"); dot.className = "dot"; dot.style.background = z.color || "#38bdf8";
    const txt = document.createElement("div");
    txt.innerHTML = `<b></b><div class="muted"></div>`;
    txt.querySelector("b").textContent = z.label + (z.kind ? `（${z.kind}）` : "");
    txt.querySelector("div").textContent = z.note || "";
    row.append(dot, txt); zHost.append(row);
  }
  document.querySelectorAll(".scene-item").forEach((el, i) => el.classList.toggle("active", i === active));
}

const list = document.getElementById("scene-list");
SCENES.forEach((s, i) => {
  const b = document.createElement("button"); b.type = "button"; b.className = "scene-item";
  const lbl = document.createElement("span"); lbl.textContent = s.shortLabel;
  const sm = document.createElement("small"); sm.textContent = s.time;
  b.append(lbl, sm); b.onclick = () => selectScene(i); list.append(b);
});

const presets = {
  iso: { yaw: -0.45, pitch: 0.68, dist: 112 },
  top: { yaw: 0, pitch: 1.52, dist: 120 },
  goal: { yaw: -1.55, pitch: 0.42, dist: 102 },
  side: { yaw: 0, pitch: 0.36, dist: 108 },
};
document.querySelectorAll("[data-cam]").forEach(btn => btn.onclick = () => {
  const p = presets[btn.dataset.cam]; if (!p) return;
  yaw = p.yaw; pitch = p.pitch; dist = p.dist;
  document.querySelectorAll("[data-cam]").forEach(b => b.classList.toggle("active", b === btn));
});
document.getElementById("reset-cam").onclick = () => { yaw = -0.45; pitch = 0.68; dist = 112; };
canvas.addEventListener("pointerdown", e => { drag = { x: e.clientX, y: e.clientY, yaw, pitch }; canvas.setPointerCapture(e.pointerId); });
canvas.addEventListener("pointermove", e => {
  if (!drag) return;
  yaw = drag.yaw + (e.clientX - drag.x) * 0.007;
  pitch = Math.max(0.18, Math.min(1.54, drag.pitch + (e.clientY - drag.y) * 0.006));
});
for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) canvas.addEventListener(event, () => { drag = null; });
canvas.addEventListener("wheel", e => { e.preventDefault(); dist = Math.max(55, Math.min(190, dist + e.deltaY * 0.08)); }, { passive: false });

selectScene(active);
render();
</script>
</body>
</html>
"""


_TACTICAL_LAB_TEMPLATE = """<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>@@TITLE@@ | Tactical Lab</title>
<style>
:root{--bg:#0d1511;--panel:#13211a;--line:#254032;--ink:#eff6f1;--muted:#9fb7a8;--accent:#4ade80;--own:#38bdf8;--opp:#f87171;}
*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Hiragino Sans","Noto Sans JP",sans-serif;background:var(--bg);color:var(--ink);height:100vh;display:flex;flex-direction:column;overflow:hidden}
header{display:flex;align-items:center;gap:10px;padding:10px 14px;background:var(--panel);border-bottom:1px solid var(--line);flex-wrap:wrap}
header b{font-size:13.5px}
.badge{font-size:11px;padding:2px 8px;border-radius:999px;background:#1d3528;color:var(--accent);border:1px solid #2e5942}
.spacer{flex:1}
.btn{background:#183024;color:var(--ink);border:1px solid var(--line);border-radius:7px;padding:5px 10px;font-size:12px;cursor:pointer;text-decoration:none}
.btn:hover,.btn.active{background:#234736;border-color:var(--accent)}
main{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) 290px}
@media(max-width:860px){main{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(285px,57%) minmax(0,1fr)}}
.board-wrap{padding:16px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:10px;min-height:0}
svg#pitch{width:100%;max-width:980px;max-height:100%;border-radius:10px;border:1px solid var(--line);background:#1a422b;touch-action:none}
.side{background:var(--panel);border-left:1px solid var(--line);overflow:auto;padding:12px;display:flex;flex-direction:column;gap:10px}
.card{background:#0e1a14;border:1px solid var(--line);border-radius:9px;padding:10px;font-size:12px;line-height:1.55}
.side>*{flex-shrink:0}.scene-list{display:flex;flex-direction:column;gap:5px;max-height:260px;overflow:auto}
.scene-item{display:flex;align-items:center;gap:8px;width:100%;text-align:left;background:#0e1a14;border:1px solid var(--line);border-radius:8px;padding:7px 9px;color:var(--ink);font-size:12px;cursor:pointer}
.scene-item.active{border-color:var(--accent);background:#173124}
.scene-item small{color:var(--muted);margin-left:auto}
.toggles{display:flex;gap:8px;flex-wrap:wrap;font-size:12px}
.kpi{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:6px}
.kpi div{background:#13251c;border:1px solid var(--line);border-radius:7px;padding:7px;text-align:center}
.kpi b{display:block;font-size:17px;color:var(--accent)}
.muted{color:var(--muted);font-size:11.5px}
</style>
</head>
<body>
<header>
  <b>@@TITLE@@ · Tactical Lab</b>
  <span class="badge">仮配置の比較・12×8 xT 参考グリッド</span>
  <span class="spacer"></span>
  <a class="btn" id="v3d-link" href="../blender_3d/reconstruction/viewer/index.html">3Dビューア ↗</a>
</header>
<main>
  <div class="board-wrap">
    <svg id="pitch" viewBox="0 0 105 68" aria-label="Tactical Lab ピッチ"></svg>
    <div class="toggles">
      <button type="button" class="btn active" id="tog-voronoi">エリア支配（Voronoi）</button>
      <button type="button" class="btn active" id="tog-xt">12×8 xT グリッド</button>
      <button type="button" class="btn" id="reset-pos">初期位置に戻す</button>
      <button type="button" class="btn" id="export-json">配置 JSON を保存</button>
    </div>
  </div>
  <aside class="side">
    <div class="card">
      <b id="sc-title">-</b>
      <div class="muted" id="sc-meta">-</div>
      <div class="kpi">
        <div><b id="kpi-own">-</b><span>自チームの面積比</span></div>
        <div><b id="kpi-opp">-</b><span>相手の面積比</span></div>
      </div>
    </div>
    <div class="card">
      <div class="muted">選手をドラッグして面積比を比較できます。色の濃さは右方向への攻撃を仮定した参考値です。変更は場面ごとに一時保持します。閉じる前に配置JSONを保存してください。</div>
      <p id="sc-desc" style="margin:6px 0 0"></p>
    </div>
    <div class="scene-list" id="scene-list"></div>
  </aside>
</main>
<script>
const SCENES = @@SCENES_JSON@@;
const SVG_NS = "http://www.w3.org/2000/svg";
const svg = document.getElementById("pitch");
let showVoronoi = true, showXt = true, dragIdx = -1;
const hashId = location.hash.slice(1);
let active = Math.max(0, SCENES.findIndex(s => s.id === hashId));
let tokens = [];
const layouts = new Map();

function el(tag, attrs={}){
  const n = document.createElementNS(SVG_NS, tag);
  for (const [k,v] of Object.entries(attrs)) n.setAttribute(k, v);
  return n;
}

function drawBoard(){
  svg.replaceChildren();
  const s = SCENES[active];
  // Base pitch
  svg.append(el("rect", { x: 0, y: 0, width: 105, height: 68, fill: "#1b4a31" }));
  // Optional 12x8 xT-inspired threat grid (higher toward right attacking box)
  if (showXt){
    for (let ix = 0; ix < 12; ix++){
      for (let iy = 0; iy < 8; iy++){
        const cw = 105/12, ch = 68/8;
        const dx = (ix + 0.5) / 12;
        const dy = Math.abs((iy + 0.5) / 8 - 0.5) * 2;
        const threat = Math.pow(dx, 2.1) * (1 - 0.45 * dy);
        svg.append(el("rect", { x: ix*cw, y: iy*ch, width: cw, height: ch, fill: "#facc15", opacity: (threat * 0.28).toFixed(3), stroke: "rgba(255,255,255,0.08)", "stroke-width": 0.1 }));
      }
    }
  }
  // Optional coarse Voronoi ownership cells
  let ownCells = 0, oppCells = 0;
  const players = tokens.filter(t => t.team !== "ball");
  if (showVoronoi && players.length){
    const step = 3.5;
    for (let x = step/2; x < 105; x += step){
      for (let y = step/2; y < 68; y += step){
        let best = null, bd = 1e9;
        for (const p of players){
          const d = (p.x - x)*(p.x - x) + (p.y - y)*(p.y - y);
          if (d < bd){ bd = d; best = p; }
        }
        if (best){
          if (best.team === "own") ownCells++; else oppCells++;
          svg.append(el("rect", { x: x-step/2, y: y-step/2, width: step, height: step, fill: best.team === "own" ? "#38bdf8" : "#f87171", opacity: "0.14" }));
        }
      }
    }
  }
  const tot = Math.max(1, ownCells + oppCells);
  document.getElementById("kpi-own").textContent = players.length && showVoronoi ? Math.round(ownCells / tot * 100) + "%" : "—";
  document.getElementById("kpi-opp").textContent = players.length && showVoronoi ? Math.round(oppCells / tot * 100) + "%" : "—";
  // Markings
  const mk = { fill: "none", stroke: "rgba(240,253,244,0.78)", "stroke-width": 0.35 };
  svg.append(
    el("rect", { x: 0.4, y: 0.4, width: 104.2, height: 67.2, ...mk }),
    el("line", { x1: 52.5, y1: 0, x2: 52.5, y2: 68, ...mk }),
    el("circle", { cx: 52.5, cy: 34, r: 9.15, ...mk }),
    el("rect", { x: 0, y: 13.84, width: 16.5, height: 40.32, ...mk }),
    el("rect", { x: 88.5, y: 13.84, width: 16.5, height: 40.32, ...mk }),
    el("rect", { x: 0, y: 24.84, width: 5.5, height: 18.32, ...mk }),
    el("rect", { x: 99.5, y: 24.84, width: 5.5, height: 18.32, ...mk })
  );
  // Zones & arrows
  for (const z of (s?.zones || [])){
    svg.append(el("ellipse", { cx: z.x, cy: z.y, rx: z.rx, ry: z.ry, fill: z.color || "#38bdf8", opacity: "0.24", stroke: z.color || "#38bdf8", "stroke-width": 0.35 }));
  }
  const defs = el("defs");
  const marker = el("marker", { id: "arr", viewBox: "0 0 10 10", refX: 8, refY: 5, markerWidth: 5, markerHeight: 5, orient: "auto-start-reverse" });
  marker.append(el("path", { d: "M 0 0 L 10 5 L 0 10 z", fill: "#facc15" }));
  defs.append(marker); svg.append(defs);
  for (const ar of (s?.arrows || [])){
    svg.append(el("line", { x1: ar.x1, y1: ar.y1, x2: ar.x2, y2: ar.y2, stroke: ar.color || "#facc15", "stroke-width": 0.55, "marker-end": "url(#arr)" }));
  }
  // Draggable tokens
  tokens.forEach((tk, idx) => {
    const g = el("g", { cursor: "grab", "data-idx": String(idx), tabindex: "0",
      "aria-label": (tk.team === "ball" ? "ボール" : tk.id) + "　矢印キーで移動" });
    if (tk.team === "ball"){
      g.append(el("circle", { cx: tk.x, cy: tk.y, r: 1.45, fill: "#ffffff", stroke: "#111", "stroke-width": 0.35 }));
    } else {
      g.append(el("circle", { cx: tk.x, cy: tk.y, r: 2.3, fill: tk.team === "own" ? "#38bdf8" : "#f87171", stroke: "#0b1510", "stroke-width": 0.38 }));
      const txt = el("text", { x: tk.x, y: tk.y + 0.8, "font-size": "1.9", "text-anchor": "middle", fill: "#061015", "font-weight": "700" });
      txt.setAttribute("pointer-events", "none");
      txt.textContent = tk.id; g.append(txt);
    }
    g.addEventListener("keydown", e => {
      if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
      const delta = {ArrowUp:[0,-1],ArrowDown:[0,1],ArrowRight:[1,0],ArrowLeft:[-1,0]}[e.key];
      if (!delta) return;
      e.preventDefault();
      moveToken(idx, tk.x + delta[0], tk.y + delta[1]);
      svg.querySelector('[data-idx="' + idx + '"]').focus({preventScroll: true});
    });
    g.addEventListener("pointerdown", e => { dragIdx = idx; svg.setPointerCapture(e.pointerId); });
    svg.append(g);
  });
}

function selectScene(idx){
  active = Math.max(0, Math.min(SCENES.length - 1, idx));
  const s = SCENES[active]; if (!s) return;
  dragIdx = -1;
  if (!layouts.has(s.id)) layouts.set(s.id, (s.tokens || []).map(token => ({...token})));
  tokens = layouts.get(s.id);
  document.getElementById("sc-title").textContent = s.title;
  if (parent !== window && window.name === "vertex-review") parent.postMessage({type: "vertex-scene", id: s.id}, location.protocol === "file:" ? "*" : location.origin);
  document.getElementById("sc-meta").textContent = `${s.phase} ・ ${s.time} ・ ${s.dur} ・ ${s.residual}`;
  document.getElementById("sc-desc").textContent = s.desc || "";
  document.getElementById("v3d-link").href = `../blender_3d/reconstruction/viewer/index.html?clip=${encodeURIComponent(s.id)}`;
  document.querySelectorAll(".scene-item").forEach((b, i) => b.classList.toggle("active", i === active));
  drawBoard();
}

svg.addEventListener("pointermove", e => {
  if (dragIdx < 0) return;
  const matrix = svg.getScreenCTM();
  if (!matrix) return;
  const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(matrix.inverse());
  moveToken(dragIdx, pt.x, pt.y);
});
function moveToken(idx, x, y) {
  tokens[idx].x = Number(Math.max(3, Math.min(102, x)).toFixed(2));
  tokens[idx].y = Number(Math.max(3, Math.min(65, y)).toFixed(2));
  drawBoard();
}
for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) svg.addEventListener(event, () => { dragIdx = -1; });
document.getElementById("tog-voronoi").onclick = e => { showVoronoi = !showVoronoi; e.currentTarget.classList.toggle("active", showVoronoi); drawBoard(); };
document.getElementById("tog-xt").onclick = e => { showXt = !showXt; e.currentTarget.classList.toggle("active", showXt); drawBoard(); };
document.getElementById("reset-pos").onclick = () => {
  layouts.delete(SCENES[active].id);
  selectScene(active);
};
document.getElementById("export-json").onclick = () => {
  const s = SCENES[active];
  const blob = new Blob([JSON.stringify({ sceneId: s?.id, tokens, exportedAt: new Date().toISOString() }, null, 2)], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = `tactical-lab-${s?.id || "scene"}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1500);
};
const list = document.getElementById("scene-list");
SCENES.forEach((s, i) => {
  const b = document.createElement("button"); b.type = "button"; b.className = "scene-item";
  const l = document.createElement("span"); l.textContent = s.shortLabel;
  const sm = document.createElement("small"); sm.textContent = s.time;
  b.append(l, sm); b.onclick = () => { location.hash = encodeURIComponent(s.id); selectScene(i); };
  list.append(b);
});
window.addEventListener("hashchange", () => {
  const h = location.hash.slice(1);
  const i = SCENES.findIndex(s => s.id === h);
  if (i >= 0 && i !== active) selectScene(i);
});
selectScene(active);
</script>
</body>
</html>
"""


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

    safe_scenes = _safe_json_for_script(scenes)
    safe_title = str(team_name or "試合分析").replace("<", "&lt;").replace(">", "&gt;")
    viewer_html = (
        _VIEWER_3D_TEMPLATE
        .replace("@@TITLE@@", safe_title)
        .replace("@@COUNT@@", str(len(scenes)))
        .replace("@@SCENES_JSON@@", safe_scenes)
    )
    lab_html = (
        _TACTICAL_LAB_TEMPLATE
        .replace("@@TITLE@@", safe_title)
        .replace("@@SCENES_JSON@@", safe_scenes)
    )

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
