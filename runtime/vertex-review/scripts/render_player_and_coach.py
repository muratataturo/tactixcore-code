#!/usr/bin/env python3
"""Render Strategy Navigator Vercel/Geist HTML reports for Player Individual Analysis,
Coach Training Review, and Player Highlight Reel from Vertex AI JSON outputs.

Conforms to config/report-design-system.json (brand unity, house typography, a11y,
and Studio Desktop Video Annotation Viewer contract) with zero external framework deps.
"""
from __future__ import annotations

import html
import json
from typing import Any

from team_report import items, script_json


def esc(v: Any) -> str:
    return html.escape("" if v is None else str(v), quote=True)


def clip_links(row: dict, clip_map: dict) -> str:
    buttons = "".join(
        f'<button type="button" class="btn" data-jump-clip="{esc(cid)}">▶ {esc(clip_map[cid]["title"][:32])}</button> '
        for cid in row.get("clip_ids", []) if cid in clip_map
    )
    return buttons or '<span class="muted">根拠映像の対応を要確認</span>'


def polarity(audit: dict) -> str:
    return {"strength": "強み", "growth": "改善"}.get(audit.get("polarity"), "判定保留")


def _cost_badge(cost_info: dict[str, Any] | None, meta: dict[str, Any]) -> str:
    if cost_info and cost_info.get("estimated"):
        return f"¥{cost_info['total_jpy']} (${cost_info['total_usd']:.4f}) · {esc(meta.get('model_version') or meta.get('model'))} · {esc(meta.get('wall_sec'))}s"
    return f"{esc(meta.get('model_version') or meta.get('model'))} · {esc(meta.get('wall_sec'))}s"


COMMON_CSS = """
:root { --bg:#f8f9f7; --surface:#fff; --line:#dfe3dc; --ink:#141814; --muted:#5a6359; --accent:#205d43; --accent-soft:#e8f2ed; --warn:#925322; --warn-soft:#fef3c7; --danger:#b83227; --danger-soft:#fee2e2; --space-violet:#bb99ff; --blue:#1d4ed8; --blue-soft:#eff6ff; }
* { box-sizing:border-box; }
body { margin:0; font-family:Inter,'Noto Sans JP',system-ui,sans-serif; background:var(--bg); color:var(--ink); line-height:1.58; font-feature-settings:"palt"; word-break:auto-phrase; }
:focus-visible { outline:2px solid var(--accent); outline-offset:2px; }
body:not([data-active-tab="home"]) .hero { display:none; }
header.topbar { position:sticky; top:0; z-index:30; background:rgba(255,255,255,.94); backdrop-filter:blur(10px); border-bottom:1px solid var(--line); padding:10px 22px; display:flex; align-items:center; justify-content:space-between; gap:12px; }
.brand { display:flex; align-items:center; gap:10px; }
.brand-logo { width:28px; height:28px; border-radius:7px; object-fit:contain; background:#fff; border:1px solid var(--line); }
.brand h1 { margin:0; font-size:14.5px; font-weight:700; }
.brand .sub { font-size:11px; color:var(--muted); }
.top-meta { font-size:11.5px; color:var(--muted); background:#f1f3ef; border:1px solid var(--line); border-radius:999px; padding:4px 10px; }
nav.tabbar { background:var(--surface); border-bottom:1px solid var(--line); padding:0 22px; display:flex; gap:4px; overflow-x:auto; }
nav.tabbar button { appearance:none; border:0; background:transparent; color:var(--muted); font:600 12.5px/1 Inter,'Noto Sans JP',sans-serif; padding:12px 13px; border-bottom:2px solid transparent; cursor:pointer; white-space:nowrap; }
nav.tabbar button[aria-selected="true"] { color:var(--accent); border-bottom-color:var(--accent); }
main { max-width:1320px; margin:0 auto; padding:20px 22px 64px; }
.panel { display:none; }
.panel.active { display:block; }
.hero { background:var(--surface); border:1px solid var(--line); border-radius:14px; padding:22px; margin-bottom:16px; }
.eyebrow { font-size:11px; font-weight:700; letter-spacing:.06em; color:var(--accent); text-transform:uppercase; }
.hero h2 { margin:6px 0 8px; font-size:22px; letter-spacing:-.02em; }
.hero p { margin:0; color:var(--muted); font-size:13.5px; }
.kpi-grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(190px,1fr)); gap:12px; margin-bottom:16px; }
.kpi { background:var(--surface); border:1px solid var(--line); border-radius:12px; padding:14px 16px; }
.kpi .k { font-size:11px; color:var(--muted); font-weight:600; }
.kpi .v { font-size:24px; font-weight:800; margin-top:4px; }
.kpi .s { font-size:11.5px; color:var(--muted); margin-top:2px; }
.grid-2 { display:grid; grid-template-columns:repeat(auto-fit,minmax(320px,1fr)); gap:14px; margin-bottom:16px; }
.grid-3 { display:grid; grid-template-columns:repeat(auto-fit,minmax(260px,1fr)); gap:14px; margin-bottom:16px; }
.card { background:var(--surface); border:1px solid var(--line); border-radius:12px; padding:16px; }
.card h3 { margin:0 0 8px; font-size:14.5px; }
.card p, .card li { font-size:13px; color:#2b322b; }
.pill { display:inline-block; font-size:11px; font-weight:700; padding:2px 8px; border-radius:999px; background:var(--accent-soft); color:var(--accent); margin-right:6px; }
.pill.warn { background:var(--warn-soft); color:var(--warn); }
.pill.danger { background:var(--danger-soft); color:var(--danger); }
.pill.blue { background:var(--blue-soft); color:var(--blue); }
.clip-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(280px,1fr)); gap:12px; }
.clip-card { background:var(--surface); border:1px solid var(--line); border-radius:10px; overflow:hidden; display:flex; flex-direction:column; }
.clip-card img { width:100%; aspect-ratio:16/9; object-fit:cover; background:#000; display:block; }
.clip-card .body { padding:10px 12px; font-size:12px; }
.clip-card .title { font-weight:700; margin-bottom:4px; }
.btn { display:inline-flex; align-items:center; gap:6px; border:1px solid var(--line); background:#fff; color:var(--ink); border-radius:7px; padding:6px 11px; font-size:12px; font-weight:600; cursor:pointer; text-decoration:none; }
.btn.primary { background:var(--accent); color:#fff; border-color:var(--accent); }
.viewer-wrap { background:var(--surface); border:1px solid var(--line); border-radius:12px; overflow:hidden; }
.viewer-bar { padding:10px 14px; border-bottom:1px solid var(--line); display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; }
.viewer-frame { width:100%; height:620px; border:0; display:block; background:#0d1310; }
.studio-grid { display:grid; grid-template-columns:minmax(0,1.55fr) minmax(280px,1fr); gap:14px; }
.studio-toolbar { margin-bottom:8px; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; }
.studio-stage { position:relative; background:#000; border-radius:10px; overflow:hidden; }
.studio-stage video { width:100%; display:block; }
.studio-stage canvas { position:absolute; inset:0; width:100%; height:100%; pointer-events:auto; cursor:crosshair; }
.stage-comment-card { position:absolute; left:12px; bottom:12px; max-width:400px; background:rgba(16,24,20,.9); color:#fff; padding:10px 12px; border-radius:8px; border-left:3px solid var(--space-violet); font-size:12px; display:none; z-index:10; backdrop-filter:blur(4px); }
.stage-comment-card.visible { display:block; }
.scrubber-anno-markers { position:relative; height:10px; background:#e5e7eb; border-radius:999px; margin-top:8px; overflow:hidden; }
.scrubber-anno-markers span { position:absolute; top:0; bottom:0; width:5px; background:var(--space-violet); border-radius:2px; }
.pitch-box { background:#184a36; border-radius:12px; padding:12px; color:#fff; margin-bottom:16px; }
.pitch-box svg { width:100%; height:auto; display:block; border-radius:8px; }
table { width:100%; border-collapse:collapse; font-size:12.5px; background:var(--surface); border:1px solid var(--line); border-radius:10px; overflow:hidden; }
th,td { padding:8px 10px; border-bottom:1px solid var(--line); text-align:left; vertical-align:top; }
th { background:#f1f3ef; font-size:11.5px; color:var(--muted); }
.portrait { width:100%; height:140px; object-fit:cover; border-radius:8px; border:1px solid var(--line); background:#e5e7eb; margin-bottom:8px; }
.stair { display:grid; grid-template-columns:repeat(4,1fr); gap:10px; align-items:end; }
.step { background:var(--surface); border:1px solid var(--line); border-top:4px solid var(--accent); border-radius:10px; padding:12px; }
.step-1 { min-height:170px; } .step-2 { min-height:205px; } .step-3 { min-height:240px; } .step-4 { min-height:275px; border-top-color:var(--blue); }
select.space-size-sel { border:1px solid var(--line); border-radius:7px; padding:5px 8px; font-size:12px; background:#fff; }
@media(max-width:768px){
  header.topbar { padding:10px 14px; flex-wrap:wrap; }
  main { padding:14px 12px 48px; }
  .studio-grid { grid-template-columns:1fr; }
  .stair { grid-template-columns:1fr; }
  .viewer-frame { height:420px; }
}
"""

TAB_AND_STUDIO_JS = """
<script>
// Tab switching + body[data-active-tab] contract
document.body.dataset.activeTab = document.body.dataset.activeTab || 'home';
document.querySelectorAll('nav.tabbar button[data-tab]').forEach(btn => {
  btn.addEventListener('click', () => {
    const id = btn.dataset.tab;
    document.body.dataset.activeTab = id;
    document.querySelectorAll('nav.tabbar button').forEach(b => b.setAttribute('aria-selected', b === btn ? 'true' : 'false'));
    document.querySelectorAll('section.panel').forEach(p => p.classList.toggle('active', p.id === 'panel-' + id));
  });
});

// Studio Desktop-grade Video Annotation parity
const studioState = { tool: 'watch', selectedIdx: -1, autoPause: false, shapes: [], spaceSize: 1.0, activeClip: '' };
function createPitchLabeler(defaultLabel) {
  return function labelAt(nx, ny) {
    if (nx < 0.33) return defaultLabel + ' · 自陣エリア';
    if (nx > 0.67) return defaultLabel + ' · 敵陣エリア';
    return defaultLabel + ' · 中盤エリア';
  };
}
const pitchLabeler = createPitchLabeler('PITCH');

function calcSpaceEllipse(s) {
  const cx = (s.x1 + s.x2) / 2, cy = (s.y1 + s.y2) / 2;
  const rx = Math.max(12, Math.abs(s.x2 - s.x1) / 2) * (s.scale || 1);
  const ry = Math.max(8, Math.abs(s.y2 - s.y1) / 2) * (s.scale || 1);
  return { cx, cy, rx, ry };
}
function getSpaceHandles(e) {
  return [
    { name: 'n', x: e.cx, y: e.cy - e.ry },
    { name: 's', x: e.cx, y: e.cy + e.ry },
    { name: 'e', x: e.cx + e.rx, y: e.cy },
    { name: 'w', x: e.cx - e.rx, y: e.cy },
  ];
}
function findSpaceHandleAt(e, px, py, tol) {
  const hs = getSpaceHandles(e);
  for (const h of hs) { if (Math.hypot(px - h.x, py - h.y) <= (tol || 12)) return h.name; }
  return null;
}

const cv = document.getElementById('studioCanvas');
const sv = document.getElementById('studioVideo');
const scc = document.getElementById('stage-comment-card');
const sccText = document.getElementById('scc-text');
const markersEl = document.getElementById('scrubber-anno-markers');

function syncActiveAnnoShapes() {
  if (!cv) return;
  const r = cv.getBoundingClientRect();
  if (r.width > 0 && r.height > 0 && (cv.width !== Math.round(r.width) || cv.height !== Math.round(r.height))) {
    cv.width = Math.round(r.width); cv.height = Math.round(r.height);
  }
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, cv.width, cv.height);
  const t = sv ? (sv.currentTime || 0) : 0;
  studioState.shapes.forEach((s, idx) => {
    if (s.clip && studioState.activeClip && s.clip !== studioState.activeClip) return;
    if (s.tStart !== undefined && Math.abs(t - s.tStart) > 4.0) return;
    ctx.save();
    if (s.tool === 'space') {
      const e = calcSpaceEllipse(s);
      ctx.fillStyle = 'rgba(187,153,255,0.28)';
      ctx.strokeStyle = idx === studioState.selectedIdx ? '#fff' : '#bb99ff';
      ctx.lineWidth = idx === studioState.selectedIdx ? 3 : 2;
      ctx.beginPath(); ctx.ellipse(e.cx, e.cy, e.rx, e.ry, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      if (idx === studioState.selectedIdx) {
        getSpaceHandles(e).forEach(h => { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(h.x, h.y, 4, 0, Math.PI * 2); ctx.fill(); });
      }
    } else {
      ctx.strokeStyle = '#facc15'; ctx.lineWidth = 3;
      ctx.beginPath(); ctx.moveTo(s.x1, s.y1); ctx.lineTo(s.x2, s.y2); ctx.stroke();
    }
    ctx.restore();
  });
  if (markersEl && sv && sv.duration > 0) {
    const active = studioState.shapes.filter(s => !s.clip || s.clip === studioState.activeClip);
    markersEl.innerHTML = active.map(s => '<span style="left:' + Math.min(98, Math.max(0, ((s.tStart || 0) / sv.duration) * 100)).toFixed(1) + '%"></span>').join('');
  }
}

document.querySelectorAll('[data-jump-clip]').forEach(el => {
  el.addEventListener('click', () => {
    const cid = el.dataset.jumpClip;
    const lbl = document.getElementById('studioClipLabel');
    if (sv && window.CLIP_MAP && window.CLIP_MAP[cid]) {
      studioState.activeClip = cid;
      sv.src = window.CLIP_MAP[cid].file;
      if (lbl) lbl.textContent = window.CLIP_MAP[cid].title;
      if (scc && sccText) {
        sccText.textContent = window.CLIP_MAP[cid].note || window.CLIP_MAP[cid].title;
        scc.classList.add('visible');
      }
      const tabBtn = document.querySelector('nav.tabbar button[data-tab="studio"]');
      if (tabBtn) tabBtn.click();
      sv.play().catch(() => {});
      syncActiveAnnoShapes();
    }
  });
});

const resumeBtn = document.getElementById('btn-scc-resume');
if (resumeBtn) resumeBtn.addEventListener('click', () => { if (scc) scc.classList.remove('visible'); if (sv) sv.play().catch(() => {}); });
const apBtn = document.getElementById('btn-autopause');
if (apBtn) apBtn.addEventListener('click', () => { studioState.autoPause = !studioState.autoPause; apBtn.classList.toggle('primary', studioState.autoPause); apBtn.textContent = studioState.autoPause ? '自動停止 ON' : '自動停止 OFF'; });
const sizeSel = document.getElementById('space-size-sel');
if (sizeSel) sizeSel.addEventListener('change', () => { studioState.spaceSize = Number(sizeSel.value) || 1.0; if (studioState.selectedIdx >= 0 && studioState.shapes[studioState.selectedIdx]) { studioState.shapes[studioState.selectedIdx].scale = studioState.spaceSize; syncActiveAnnoShapes(); } });

document.querySelectorAll('[data-tool]').forEach(b => b.addEventListener('click', () => {
  studioState.tool = b.dataset.tool;
  document.querySelectorAll('[data-tool]').forEach(x => x.classList.toggle('primary', x === b));
  if (cv) cv.style.pointerEvents = studioState.tool === 'watch' ? 'none' : 'auto';
}));

const clr = document.getElementById('clearCanvas');
if (clr) clr.addEventListener('click', () => { studioState.shapes.length = 0; studioState.selectedIdx = -1; syncActiveAnnoShapes(); });

if (cv) {
  cv.style.pointerEvents = 'none';
  let drawing = false, sx = 0, sy = 0;
  cv.addEventListener('pointerdown', e => {
    if (studioState.tool === 'watch') return;
    const r = cv.getBoundingClientRect(); sx = e.clientX - r.left; sy = e.clientY - r.top;
    const hit = studioState.shapes.findIndex(s => s.tool === 'space' && findSpaceHandleAt(calcSpaceEllipse(s), sx, sy, 14));
    if (hit >= 0) { studioState.selectedIdx = hit; syncActiveAnnoShapes(); return; }
    drawing = true;
  });
  cv.addEventListener('pointerup', e => {
    if (!drawing) return; drawing = false;
    const r = cv.getBoundingClientRect();
    const x2 = e.clientX - r.left, y2 = e.clientY - r.top;
    const label = pitchLabeler(x2 / Math.max(1, r.width), y2 / Math.max(1, r.height));
    studioState.shapes.push({ tool: studioState.tool, x1: sx, y1: sy, x2, y2, scale: studioState.spaceSize, tStart: sv ? sv.currentTime : 0, clip: studioState.activeClip, label });
    studioState.selectedIdx = studioState.shapes.length - 1;
    syncActiveAnnoShapes();
  });
}
if (sv) sv.addEventListener('timeupdate', () => {
  syncActiveAnnoShapes();
  if (studioState.autoPause && studioState.shapes.some(s => (!s.clip || s.clip === studioState.activeClip) && Math.abs((sv.currentTime || 0) - (s.tStart || 0)) < 0.15)) {
    sv.pause();
    if (scc) scc.classList.add('visible');
  }
});

// Keyboard shortcuts: ArrowUp/ArrowDown resize or switch, Backspace delete selected shape
document.addEventListener('keydown', e => {
  if (e.target && ['INPUT','TEXTAREA','SELECT'].includes(e.target.tagName)) return;
  if (e.key === 'ArrowUp' && studioState.selectedIdx >= 0 && studioState.shapes[studioState.selectedIdx]) {
    e.preventDefault(); studioState.shapes[studioState.selectedIdx].scale = Math.min(2.2, (studioState.shapes[studioState.selectedIdx].scale || 1) + 0.1); syncActiveAnnoShapes();
  } else if (e.key === 'Backspace' && studioState.selectedIdx >= 0) {
    e.preventDefault(); studioState.shapes.splice(studioState.selectedIdx, 1); studioState.selectedIdx = -1; syncActiveAnnoShapes();
  }
});

// Viewer switcher (3D / Tactical Lab)
const vf = document.getElementById('spatialFrame');
document.querySelectorAll('[data-viewer-src]').forEach(btn => {
  btn.addEventListener('click', () => {
    if (vf) vf.src = btn.dataset.viewerSrc;
    document.querySelectorAll('[data-viewer-src]').forEach(b => b.classList.toggle('primary', b === btn));
  });
});

</script>
"""


def _studio_html(clip_map: dict[str, dict[str, str]], default_clip: str, clips: list[dict[str, Any]], heading: str) -> str:
    return f"""
    <div class="studio-grid">
      <div>
        <div class="studio-toolbar">
          <strong id="studioClipLabel">{esc(clip_map.get(default_clip,{}).get('title', default_clip))}</strong>
          <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
            <button type="button" class="btn primary" data-tool="watch">再生</button>
            <button type="button" class="btn" data-tool="space">スペース楕円</button>
            <button type="button" class="btn" data-tool="arrow">矢印</button>
            <select id="space-size-sel" class="space-size-sel" aria-label="楕円サイズ">
              <option value="0.8">小</option><option value="1.0" selected>標準</option><option value="1.3">大</option><option value="1.6">特大</option>
            </select>
            <button type="button" class="btn" id="btn-autopause">自動停止 OFF</button>
            <button type="button" class="btn" id="clearCanvas">消去</button>
          </div>
        </div>
        <div class="studio-stage">
          <video id="studioVideo" controls preload="metadata" src="{esc(clip_map.get(default_clip,{}).get('file',''))}"></video>
          <canvas id="studioCanvas"></canvas>
          <div id="stage-comment-card" class="stage-comment-card">
            <div id="scc-text">{esc(clip_map.get(default_clip,{}).get('note',''))}</div>
            <div style="margin-top:6px;"><button type="button" class="btn primary" id="btn-scc-resume" style="padding:3px 9px;font-size:11px;">再開</button></div>
          </div>
        </div>
        <div id="scrubber-anno-markers" class="scrubber-anno-markers" aria-label="アノテーション位置マーカー"></div>
        <div style="font-size:11px;color:var(--muted);margin-top:4px;">操作: スペース楕円/矢印を描画後、<code>ArrowUp</code> で拡大、<code>Backspace</code> で削除。</div>
      </div>
      <div class="card"><h3>{esc(heading)}</h3><div style="display:flex;flex-direction:column;gap:6px;max-height:520px;overflow:auto;">
        {''.join(f'<button type="button" class="btn" style="justify-content:flex-start;" data-jump-clip="{esc(c["id"])}">▶ {esc(clip_map[c["id"]]["title"][:34])}</button>' for c in clips)}
      </div></div>
    </div>"""


def _player_pitch_svg(audits: list[dict[str, Any]]) -> str:
    # Conceptual 3-zone soccer pitch layout plotting verified clip counts per polarity (no fabricated x/y)
    s_cnt = sum(1 for a in audits if a.get("polarity") == "strength")
    g_cnt = sum(1 for a in audits if a.get("polarity") == "growth")
    dots = []
    for i, a in enumerate(audits[:18]):
        col = i % 6
        row = i // 6
        x = 95 + col * 102
        y = 75 + row * 95
        fill = {"strength": "#22c55e", "growth": "#f59e0b"}.get(a.get("polarity"), "#b6c4c0")
        dots.append(f'<circle cx="{x}" cy="{y}" r="13" fill="{fill}" stroke="#fff" stroke-width="2"/><text x="{x}" y="{y+4}" text-anchor="middle" fill="#111" font-size="9" font-weight="700">{esc(a.get("clip_id","").replace("clip_",""))}</text>')
    return f"""
    <div class="pitch-box">
      <div style="font-size:11.5px;margin-bottom:6px;opacity:.92;"><strong>クリップの評価（先頭18本までを順に表示）</strong> · 緑=強み({s_cnt}) / 橙=伸びしろ({g_cnt}) ・灰=判定保留</div>
      <svg viewBox="0 0 700 320" role="img" aria-label="クリップ評価分布ピッチ図">
        <rect x="8" y="8" width="684" height="304" rx="10" fill="#1f6b4b" stroke="rgba(255,255,255,.7)" stroke-width="2"/>
        <line x1="350" y1="8" x2="350" y2="312" stroke="rgba(255,255,255,.6)" stroke-width="2"/>
        <circle cx="350" cy="160" r="46" fill="none" stroke="rgba(255,255,255,.6)" stroke-width="2"/>
        <rect x="8" y="80" width="96" height="160" fill="none" stroke="rgba(255,255,255,.6)" stroke-width="2"/>
        <rect x="596" y="80" width="96" height="160" fill="none" stroke="rgba(255,255,255,.6)" stroke-width="2"/>
        {''.join(dots)}
      </svg>
    </div>"""


def _coach_court_svg(player_feedbacks: list[dict[str, Any]], clips: list[dict[str, Any]]) -> str:
    nodes = []
    n = max(1, len(player_feedbacks))
    for i, pf in enumerate(player_feedbacks[:12]):
        angle = 2 * 3.14159 * i / n
        cx = 350 + 200 * __import__("math").cos(angle)
        cy = 155 + 95 * __import__("math").sin(angle)
        nodes.append(f'<line x1="350" y1="155" x2="{cx:.1f}" y2="{cy:.1f}" stroke="rgba(255,255,255,.35)" stroke-width="1.5"/>'
                     f'<circle cx="{cx:.1f}" cy="{cy:.1f}" r="18" fill="#e8f2ed" stroke="#fff" stroke-width="2"/>'
                     f'<text x="{cx:.1f}" y="{cy+4:.1f}" text-anchor="middle" fill="#185c42" font-size="10" font-weight="800">{esc(pf.get("player_id",""))}</text>')
    return f"""
    <div class="pitch-box">
      <div style="font-size:11.5px;margin-bottom:6px;opacity:.92;"><strong>トレーニング参加選手＆コーチング連携図（概念配置）</strong> · 監査 {len(clips)} 場面 / {len(player_feedbacks)} 名FBカード生成</div>
      <svg viewBox="0 0 700 310" role="img" aria-label="トレーニングコート連携図">
        <rect x="10" y="10" width="680" height="290" rx="10" fill="#1f6b4b" stroke="rgba(255,255,255,.7)" stroke-width="2"/>
        <rect x="90" y="40" width="520" height="230" fill="none" stroke="rgba(255,255,255,.45)" stroke-dasharray="6 4" stroke-width="2"/>
        {''.join(nodes)}
        <circle cx="350" cy="155" r="24" fill="#bb99ff" stroke="#fff" stroke-width="2"/>
        <text x="350" y="159" text-anchor="middle" fill="#141814" font-size="10" font-weight="800">COACH</text>
      </svg>
    </div>"""


def render_player_html(
    data: dict[str, Any],
    clips: list[dict[str, Any]],
    meta: dict[str, Any],
    spatial_links: list[dict[str, str]],
    highlight_url: str | None = None,
    cost_info: dict[str, Any] | None = None,
) -> str:
    player_name = meta.get("player_name") or meta.get("team_name") or "対象選手"
    headline = data.get("headline") or f"{player_name} 個人成長分析レポート"
    summary = data.get("summary") or ""
    strengths = data.get("strengths") or []
    growths = data.get("growth_points") or []
    kpis = data.get("next_match_kpis") or []
    drills = data.get("drills") or []
    stair = data.get("growth_staircase") or []
    audits = data.get("clip_audits") or []
    audit_by = {a.get("clip_id"): a for a in audits if isinstance(a, dict)}
    clip_map = {
        c["id"]: {
            "file": f"clips/{c['id']}.mp4",
            "title": f"{c.get('mmss','')} {audit_by.get(c['id'],{}).get('title') or c.get('label', c['id'])}",
            "note": audit_by.get(c["id"], {}).get("observation") or "",
        }
        for c in clips
    }
    default_clip = clips[0]["id"] if clips else "clip_01"

    spatial_btns = "".join(
        f'<button type="button" class="btn{" primary" if i==0 else ""}" data-viewer-src="{esc(s["href"])}">{esc(s["label"])}</button>'
        for i, s in enumerate(spatial_links)
    )
    first_spatial = spatial_links[0]["href"] if spatial_links else ""
    spatial_section = (
        f'<div class="viewer-wrap"><div class="viewer-bar"><strong>3D空間 / Tactical Lab</strong><div style="display:flex;flex-wrap:wrap;gap:6px;">{spatial_btns}</div></div>'
        f'<iframe id="spatialFrame" class="viewer-frame" src="{esc(first_spatial)}" loading="lazy"></iframe></div>'
        if spatial_links else '<div class="card"><p>空間ビューアは生成されていません。</p></div>'
    )

    hl_banner = (
        f'<div class="card" style="border-left:4px solid var(--accent);margin-bottom:14px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;">'
        f'<div><span class="pill">1.0x HIGHLIGHT REEL</span><strong>{esc(player_name)} 個人ハイライト動画（再生可能MP4）</strong><div style="font-size:12px;color:var(--muted);">強み・改善基準プレーを自動連結したチャプター付きリール</div></div>'
        f'<a class="btn primary" href="{esc(highlight_url)}">ハイライトリールを開く →</a></div>'
        if highlight_url else ""
    )

    clip_cards = "".join(
        f'<article class="clip-card"><img src="thumbs/{esc(c["id"])}.jpg" loading="lazy" alt="">'
        f'<div class="body"><div class="title"><span class="pill {"" if (audit_by.get(c["id"],{}).get("polarity")=="strength") else "warn"}">'
        f'{polarity(audit_by.get(c["id"],{}))}</span>{esc(c["id"])} · {esc(c.get("mmss",""))}</div>'
        f'<div>{esc((audit_by.get(c["id"],{}).get("observation") or c.get("label",""))[:88])}</div>'
        f'<div style="margin-top:8px;"><button type="button" class="btn" data-jump-clip="{esc(c["id"])}">▶ スタジオで再生</button></div></div></article>'
        for c in clips
    )
    str_cards = "".join(
        f'<div class="card"><span class="pill">強み {i+1}</span><h3>{esc(s.get("title",""))}</h3><p>{esc(s.get("detail",""))}</p>'
        f'<div>{clip_links(s, clip_map)}</div></div>'
        for i, s in enumerate(strengths)
    )
    gr_cards = "".join(
        f'<div class="card"><span class="pill warn">伸びしろ {i+1}</span><h3>{esc(g.get("title",""))}</h3><p>{esc(g.get("detail",""))}</p>'
        f'<p><strong>修正基準：</strong>{esc(g.get("coaching_rule",""))}</p>'
        f'<div>{clip_links(g, clip_map)}</div></div>'
        for i, g in enumerate(growths)
    )
    stair_html = "".join(
        f'<div class="step step-{min(4,i+1)}"><span class="pill{" blue" if i==3 else ""}">STEP {i+1} · {esc(st.get("stage",""))}</span>'
        f'<h3 style="margin:8px 0 4px;font-size:14px;">{esc(st.get("focus",""))}</h3><p style="font-size:12px;margin:0 0 6px;">{esc(st.get("criteria",""))}</p>'
        f'<div style="font-size:11.5px;color:var(--muted);">練習：{esc(st.get("drill",""))}</div></div>'
        for i, st in enumerate(stair[:4])
    )
    audit_rows = "".join(
        f'<tr><td>{esc(a.get("clip_id",""))}</td><td>{polarity(a)}</td><td>{esc(a.get("phase",""))}</td>'
        f'<td>{esc(a.get("observation",""))}</td><td>{esc(a.get("action_cue",""))}</td>'
        f'<td><button type="button" class="btn" data-jump-clip="{esc(a.get("clip_id",""))}">▶</button></td></tr>'
        for a in audits
    )
    return f"""<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{esc(player_name)} 選手個人分析 | Strategy Navigator</title><style>{COMMON_CSS}</style></head><body data-active-tab="home">
<header class="topbar">
  <div class="brand"><div><h1>Strategy Navigator · {esc(player_name)}</h1><div class="sub">選手個人分析 · {esc(meta.get('game_id',''))}</div></div></div>
  <div class="top-meta">{_cost_badge(cost_info, meta)}</div>
</header>
<nav class="tabbar" role="tablist" aria-label="レポートナビゲーション">
  <button role="tab" data-tab="home" aria-selected="true">ホーム</button>
  <button role="tab" data-tab="spatial" aria-selected="false">3D / Tactical Lab ({len(spatial_links)})</button>
  <button role="tab" data-tab="strengths" aria-selected="false">強み・課題</button>
  <button role="tab" data-tab="stair" aria-selected="false">成長階段 ({len(stair[:4])}段階)</button>
  <button role="tab" data-tab="kpi" aria-selected="false">次戦KPI・練習</button>
  <button role="tab" data-tab="clips" aria-selected="false">証拠クリップ ({len(clips)})</button>
  <button role="tab" data-tab="studio" aria-selected="false">動画編集スタジオ</button>
</nav>
<main>
  <section class="panel active" id="panel-home">
    <div class="hero"><div class="eyebrow">PLAYER INDIVIDUAL ANALYSIS</div><h2>{esc(headline)}</h2><p>{esc(summary)}</p></div>
    {items(data.get("limitations") or [])}
    {hl_banner}
    <div class="kpi-grid">
      <div class="kpi"><div class="k">分析クリップ数</div><div class="v">{len(clips)}</div><div class="s">提供映像（判定保留を含む）</div></div>
      <div class="kpi"><div class="k">強みテーマ</div><div class="v" style="color:var(--accent);">{len(strengths)}</div><div class="s">再現・拡張したい武器</div></div>
      <div class="kpi"><div class="k">改善・伸びしろ</div><div class="v" style="color:var(--warn);">{len(growths)}</div><div class="s">次戦優先修正ポイント</div></div>
      <div class="kpi"><div class="k">3D / Lab連携</div><div class="v" style="color:var(--blue);">{len(spatial_links)}</div><div class="s">3D空間 / Tactical Lab</div></div>
    </div>
    {_player_pitch_svg(audits)}
    <div class="grid-2">{''.join(f'<div class="card"><span class="pill">次戦KPI {i+1}</span><h3>{esc(k.get("metric",""))}</h3><p>目標：<strong>{esc(k.get("target",""))}</strong></p><p style="color:var(--muted);">{esc(k.get("how_to_measure",""))}</p></div>' for i, k in enumerate(kpis[:4]))}</div>
  </section>
  <section class="panel" id="panel-spatial">{spatial_section}</section>
  <section class="panel" id="panel-strengths"><div class="grid-2">{str_cards}</div><div class="grid-2">{gr_cards}</div></section>
  <section class="panel" id="panel-stair"><div class="stair">{stair_html}</div></section>
  <section class="panel" id="panel-kpi">
    <div class="grid-2">{''.join(f'<div class="card"><span class="pill blue">KPI {i+1}</span><h3>{esc(k.get("metric",""))}</h3><p>{esc(k.get("target",""))} — {esc(k.get("how_to_measure",""))}</p></div>' for i, k in enumerate(kpis))}</div>
    <div class="grid-2">{''.join(f'<div class="card"><span class="pill">練習 {i+1}</span><h3>{esc(d.get("name",""))}</h3><p>{esc(d.get("focus",""))}</p><p><strong>成功条件：</strong>{esc(d.get("success_criteria",""))}</p></div>' for i, d in enumerate(drills))}</div>
  </section>
  <section class="panel" id="panel-clips">
    <div class="clip-grid" style="margin-bottom:16px;">{clip_cards}</div>
    <table><thead><tr><th>Clip</th><th>分類</th><th>局面</th><th>観察事実</th><th>次回の声かけ</th><th>再生</th></tr></thead><tbody>{audit_rows}</tbody></table>
  </section>
  <section class="panel" id="panel-studio">{_studio_html(clip_map, default_clip, clips, "クリップ一覧")}</section>
</main>
<script>window.CLIP_MAP = {script_json(clip_map)};</script>
{TAB_AND_STUDIO_JS}</body></html>"""


def render_coach_html(
    data: dict[str, Any],
    clips: list[dict[str, Any]],
    meta: dict[str, Any],
    spatial_links: list[dict[str, str]],
    roster_players: list[dict[str, Any]] | None = None,
    cost_info: dict[str, Any] | None = None,
) -> str:
    title = meta.get("team_name") or "コーチング・トレーニング分析"
    headline = data.get("headline") or title
    summary = data.get("summary") or ""
    player_cards_data = data.get("player_feedbacks") or []
    tempo_points = data.get("coaching_tempo") or []
    plan_90 = data.get("next_session_plan") or []
    audits = data.get("clip_audits") or []
    audit_by = {a.get("clip_id"): a for a in audits if isinstance(a, dict)}
    roster_by = {p.get("id"): p for p in (roster_players or []) if isinstance(p, dict)}
    clip_map = {
        c["id"]: {
            "file": f"clips/{c['id']}.mp4",
            "title": f"{c.get('mmss','')} {audit_by.get(c['id'],{}).get('drill_phase') or c.get('label', c['id'])}",
            "note": audit_by.get(c["id"], {}).get("coaching_note") or "",
        }
        for c in clips
    }
    default_clip = clips[0]["id"] if clips else "c01"

    spatial_btns = "".join(
        f'<button type="button" class="btn{" primary" if i==0 else ""}" data-viewer-src="{esc(s["href"])}">{esc(s["label"])}</button>'
        for i, s in enumerate(spatial_links)
    )
    first_spatial = spatial_links[0]["href"] if spatial_links else ""
    spatial_section = (
        f'<div class="viewer-wrap"><div class="viewer-bar"><strong>トレーニング3D空間 / Tactical Lab</strong><div style="display:flex;flex-wrap:wrap;gap:6px;">{spatial_btns}</div></div>'
        f'<iframe id="spatialFrame" class="viewer-frame" src="{esc(first_spatial)}" loading="lazy"></iframe></div>'
        if spatial_links else '<div class="card"><p>トレーニング3D未生成のため非表示です。</p></div>'
    )

    p_cards = ""
    for pf in player_cards_data:
        pid = pf.get("player_id", "")
        rp = roster_by.get(pid, {})
        img_html = f'<img class="portrait" src="{esc(rp["portrait"])}" alt="{esc(pid)}" loading="lazy">' if rp.get("portrait") else ""
        ratings = pf.get("scores") if isinstance(pf.get("scores"), dict) else {}
        scores = [f"{name}　{ratings[key]} / 100" for key, name in
                  (("core", "体幹・姿勢"), ("step", "ステップ・切替"), ("duel_tech", "対人・技術"), ("defense_decision", "守備・判断"))
                  if type(ratings.get(key)) is int and 0 <= ratings[key] <= 100]
        p_cards += (
            f'<div class="card">{img_html}<span class="pill">{esc(pid)}</span>'
            f'<h3>{esc(pf.get("label") or rp.get("short_name") or pid)}</h3>'
            f'<p><strong>良い点：</strong>{esc(pf.get("strength",""))}</p>'
            f'<p><strong>次の一歩：</strong>{esc(pf.get("focus",""))}</p>'
            f'<div>{clip_links(pf, clip_map)}</div>'
            f'{"<details><summary>確認できた映像内の参考評価</summary>" + items(scores) + "</details>" if scores and pf.get("clip_ids") else ""}'
            f'<p style="background:var(--accent-soft);padding:8px;border-radius:6px;font-size:12px;"><strong>1分フィードバック：</strong>{esc(pf.get("one_min_message",""))}</p>'
            f'</div>'
        )

    return f"""<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{esc(title)} · コーチ指導分析 | Strategy Navigator</title><style>{COMMON_CSS}</style></head><body data-active-tab="home">
<header class="topbar">
  <div class="brand"><div><h1>Strategy Navigator · {esc(title)}</h1><div class="sub">コーチ指導分析 · {esc(meta.get('game_id',''))}</div></div></div>
  <div class="top-meta">{_cost_badge(cost_info, meta)}</div>
</header>
<nav class="tabbar" role="tablist" aria-label="レポートナビゲーション">
  <button role="tab" data-tab="home" aria-selected="true">ホーム</button>
  <button role="tab" data-tab="spatial" aria-selected="false">3Dコート / Lab ({len(spatial_links)})</button>
  <button role="tab" data-tab="players" aria-selected="false">選手別カード ({len(player_cards_data)})</button>
  <button role="tab" data-tab="tempo" aria-selected="false">指導テンポ</button>
  <button role="tab" data-tab="plan" aria-selected="false">次回の練習メニュー</button>
  <button role="tab" data-tab="clips" aria-selected="false">タイムライン ({len(clips)})</button>
  <button role="tab" data-tab="studio" aria-selected="false">動画編集スタジオ</button>
</nav>
<main>
  <section class="panel active" id="panel-home">
    <div class="hero"><div class="eyebrow">COACH TRAINING REVIEW</div><h2>{esc(headline)}</h2><p>{esc(summary)}</p></div>
    <div class="kpi-grid">
      <div class="kpi"><div class="k">トレーニング観察場面</div><div class="v">{len(audits)} / {len(clips)}</div><div class="s">抽出した映像</div></div>
      <div class="kpi"><div class="k">選手フィードバック</div><div class="v" style="color:var(--accent);">{len(player_cards_data)}</div><div class="s">1分共有メッセージ付き</div></div>
      <div class="kpi"><div class="k">指導テンポ改善</div><div class="v" style="color:var(--warn);">{len(tempo_points)}</div><div class="s">声かけ・間・強度設計</div></div>
      <div class="kpi"><div class="k">3D / Lab連携</div><div class="v" style="color:var(--blue);">{len(spatial_links)}</div><div class="s">3Dコート / Tactical Lab</div></div>
    </div>
    {items(data.get("limitations") or [])}
    {_coach_court_svg(player_cards_data, clips)}
  </section>
  <section class="panel" id="panel-spatial">{spatial_section}</section>
  <section class="panel" id="panel-players"><div class="grid-3">{p_cards or "本人の関与を確認できる映像がありません。"}</div></section>
  <section class="panel" id="panel-tempo"><div class="grid-2">{''.join(f'<div class="card"><span class="pill warn">テンポ {i+1}</span><h3>{esc(t.get("topic",""))}</h3><p>{esc(t.get("observation",""))}</p><p><strong>改善案：</strong>{esc(t.get("coaching_tip",""))}</p>{clip_links(t, clip_map)}</div>' for i, t in enumerate(tempo_points))}</div></section>
  <section class="panel" id="panel-plan"><table><thead><tr><th>時間配分</th><th>メニュー名</th><th>狙い・声かけキーワード</th><th>成功基準</th></tr></thead><tbody>{''.join(f'<tr><td><strong>{esc(m.get("duration",""))}</strong></td><td>{esc(m.get("drill",""))}</td><td>{esc(m.get("focus",""))}</td><td>{esc(m.get("criteria",""))}</td></tr>' for m in plan_90)}</tbody></table></section>
  <section class="panel" id="panel-clips">
    <div class="clip-grid">{''.join(f'<article class="clip-card"><img src="thumbs/{esc(c["id"])}.jpg" loading="lazy" alt=""><div class="body"><div class="title">{esc(c["id"])} · {esc(audit_by.get(c["id"],{}).get("drill_phase",""))}</div><div>{esc((audit_by.get(c["id"],{}).get("observation") or "")[:92])}</div><div style="margin-top:8px;"><button type="button" class="btn" data-jump-clip="{esc(c["id"])}">▶ スタジオで再生</button></div></div></article>' for c in clips)}</div>
  </section>
  <section class="panel" id="panel-studio">{_studio_html(clip_map, default_clip, clips, "トレーニング映像")}</section>
</main>
<script>window.CLIP_MAP = {script_json(clip_map)};</script>
{TAB_AND_STUDIO_JS}</body></html>"""


def render_highlight_reel_html(
    title: str,
    subtitle: str,
    reel_filename: str,
    chapters: list[dict[str, Any]],
    player_report_href: str | None = None,
) -> str:
    rows = "".join(
        f'<tr><td><button type="button" class="btn primary" data-seek="{ch["reel_start_sec"]}">▶ {int(ch["reel_start_sec"]//60):02d}:{int(ch["reel_start_sec"]%60):02d}</button></td>'
        f'<td><strong>{esc(ch["clip_id"])}</strong><br><span style="font-size:11px;color:var(--muted);">{esc(ch.get("polarity",""))}</span></td>'
        f'<td>{esc(ch.get("title",""))}<br><span style="font-size:11.5px;color:var(--muted);">{esc(ch.get("commentary",""))}</span></td>'
        f'<td>{ch["duration_sec"]:.1f}s</td></tr>'
        for ch in chapters
    )
    back_btn = f'<a class="btn" href="{esc(player_report_href)}">← 選手個人分析レポートへ戻る</a>' if player_report_href else ""
    return f"""<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{esc(title)} | Strategy Navigator</title><style>{COMMON_CSS}</style></head><body>
<header class="topbar">
  <div class="brand"><div class="brand-logo" style="display:grid;place-items:center;font-weight:800;font-size:11px;color:var(--accent);">SN</div><div><h1>{esc(title)}</h1><div class="sub">{esc(subtitle)}</div></div></div>
  <div>{back_btn}</div>
</header>
<main>
  <div class="card" style="margin-bottom:16px;">
    <video id="reelVideo" controls preload="metadata" style="width:100%;max-height:580px;background:#000;border-radius:10px;" src="{esc(reel_filename)}"></video>
  </div>
  <table><thead><tr><th>チャプター</th><th>Clip</th><th>プレー要点</th><th>長さ</th></tr></thead><tbody>{rows}</tbody></table>
</main>
<script>
const rv = document.getElementById('reelVideo');
document.querySelectorAll('[data-seek]').forEach(b => b.addEventListener('click', () => {{
  rv.currentTime = Number(b.dataset.seek || 0);
  rv.play().catch(() => {{}});
}}));
</script></body></html>"""
