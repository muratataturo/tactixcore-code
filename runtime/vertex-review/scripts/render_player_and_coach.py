#!/usr/bin/env python3
"""Render standalone Strategy Navigator reports for Player Individual Analysis,
Coach Training Review, and Player Highlight Reel from Vertex AI JSON outputs.

Conforms to config/report-design-system.json (brand unity, house typography, a11y,
and Studio Desktop Video Annotation Viewer contract) with zero external framework deps.
"""
from __future__ import annotations

import html
import json
from typing import Any

from review_evidence import clip_clock
from team_report import BRAND, items, script_json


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
    parts = [esc(meta.get("model_version") or meta.get("model") or "Vertex AI")]
    if meta.get("rerender"):
        parts.append("保存データから再生成")
    elif cost_info and cost_info.get("estimated") and cost_info.get("total_jpy") is not None:
        parts.append("推定費用 ¥" + esc(cost_info["total_jpy"]))
    if meta.get("wall_sec") is not None:
        parts.append(esc(meta["wall_sec"]) + "秒")
    return " · ".join(parts)


COMMON_CSS = """
:root { --bg:#f8fafc; --surface:white; --line:#dbe3ec; --ink:#0f172a; --muted:#475569; --accent:#0f4c5c;
  --accent-soft:#ecf4f4; --warn:#925322; --warn-soft:#fcf5ec; --danger:#a2382d; --danger-soft:#fdf1f0;
  --space-violet:#bb99ff; --blue:#1d4ed8; --blue-soft:#eff6ff }
* { box-sizing:border-box; min-width:0 }
body { margin:0; font:14px/1.68 Inter,"Noto Sans JP",-apple-system,BlinkMacSystemFont,"Hiragino Sans",sans-serif;
  background:var(--bg); color:var(--ink); font-variant-numeric:tabular-nums; overflow-wrap:anywhere }
:focus-visible { outline:2px solid #117da6; outline-offset:2px }
header.topbar { position:sticky; top:0; z-index:30; background:#f9fafaf7; border-bottom:1px solid var(--line);
  padding:0 max(20px,(100% - 1280px)/2); display:flex; align-items:center; justify-content:space-between;
  min-height:56px; gap:18px }
.brand { display:flex; align-items:center; gap:10px; flex:none; white-space:nowrap }
.brand svg { width:28px; height:28px; display:block }
.brand h1 { margin:0; font-size:14px; font-weight:650 }
.brand .sub { border-left:1px solid #cbd5df; padding-left:10px; font-size:11px; color:var(--muted) }
button { font:inherit; cursor:pointer; color:inherit }
nav.tabbar { display:flex; gap:2px; overflow-x:auto; scrollbar-width:thin }
nav.tabbar button { border:0; background:transparent; color:var(--muted); padding:0 10px; border-bottom:2px solid transparent;
  white-space:nowrap; font-size:12.8px; flex:none; min-height:56px }
nav.tabbar button[aria-selected=true] { color:var(--accent); font-weight:650; border-color:var(--accent) }
nav.tabbar button:focus-visible { outline-offset:-3px }
main { max-width:1320px; margin:0 auto; padding:20px 20px 58px }
.panel { display:none }
.panel.active { display:block }
.hero { display:grid; grid-template-columns:minmax(0,1fr) auto; align-items:center; gap:20px; padding:22px 0;
  margin:-20px 0 19px; background:white; box-shadow:0 0 0 100vmax white; clip-path:inset(0 -100vmax);
  border-bottom:1px solid var(--line) }
.eyebrow,.shortcuts small { font-size:11px; font-weight:650; letter-spacing:.06em; color:var(--accent) }
.hero h2 { margin:5px 0 6px; font-size:22px; line-height:1.48; letter-spacing:-.015em; word-break:auto-phrase }
.hero p { margin:0; color:var(--muted); font-size:13px }
.subhead { font-size:17px; margin:15px 0 12px }
.metrics,.shortcuts,.preview-grid { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:12px; margin-bottom:14px }
.shortcuts { grid-template-columns:repeat(auto-fit,minmax(min(226px,100%),1fr)) }
.metrics { gap:8px; grid-template-columns:repeat(4,minmax(108px,auto)); margin-bottom:0 }
.metrics button,.shortcuts button,.preview { background:white; padding:11px 14px; border-radius:8px; border:1px solid var(--line); text-align:left }
.metrics button { background:var(--bg); padding:9px 12px }
.metrics b { display:block; font-size:18px; font-weight:650; line-height:1.25 }
.metrics span { color:var(--muted); display:block; margin-top:4px; font-size:11px }
.metrics button:hover,.shortcuts button:hover,.preview:hover,nav.tabbar button:hover { background:var(--accent-soft) }
.shortcuts button { display:flex; align-items:center; justify-content:space-between; gap:10px; font-size:13.5px; font-weight:600 }
.shortcuts small { display:block; font-size:10px }
.shortcuts b { background:var(--accent-soft); border-radius:50%; width:26px; text-align:center; line-height:26px;
  flex:none; color:var(--accent) }
.preview-grid { grid-template-columns:repeat(auto-fit,minmax(min(245px,100%),1fr)) }
.preview { display:flex; flex-direction:column; padding:0; overflow:hidden; font-size:12.5px; max-width:500px }
.preview img { width:100%; aspect-ratio:16/9; object-fit:cover }
.preview b { margin:9px 12px 3px; color:var(--accent) }
.preview span { margin:0 12px 12px; display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:3; overflow:hidden }
.scope { margin:12px 0; background:white; color:var(--muted); font-size:12px; border:1px solid var(--line); padding:10px 13px; border-radius:8px }
.scope summary { cursor:pointer; font-weight:600 }
.brief { display:flex; flex-direction:column; --tone:var(--accent); --tint:var(--accent-soft) }
.brief.risk { --tone:var(--danger); --tint:var(--danger-soft) }
.brief.plan { --tone:var(--warn); --tint:var(--warn-soft) }
.brief.card h3 { color:var(--tone); font-size:13px }
.brief ul { padding:0; margin:0 0 auto; list-style:none }
.brief li > * { display:flex; gap:8px; padding:8px 0; align-items:baseline }
.brief li button { width:100%; background:none; text-align:left; border:0 }
.brief li button:hover { background:var(--tint) }
.studio-notes { margin-top:10px; line-height:1.75; font-size:13px; background:var(--surface); border:1px solid var(--line);
  border-radius:8px; padding:11px 14px }
.studio-notes:empty { display:none }
.brief li+li { border-top:1px solid var(--line) }
.brief li b { color:var(--tone); background:var(--tint); padding:2px 7px; border-radius:4px; font-size:11.5px;
  flex:none; max-width:30%; text-align:center }
.brief .more { margin-left:auto; padding:5px 0 0; background:none; color:var(--tone); font-size:12px; border:0; font-weight:650 }
.brief .more:hover { text-decoration:underline }
.muted { color:var(--muted); font-size:12px }
.grid-2 { display:grid; grid-template-columns:repeat(auto-fit,minmax(320px,1fr)); gap:14px; margin-bottom:16px; }
.grid-3 { display:grid; grid-template-columns:repeat(auto-fit,minmax(260px,1fr)); gap:14px; margin-bottom:16px; }
.card { background:var(--surface); border:1px solid var(--line); border-radius:8px; padding:14px; }
.card h3 { margin:0 0 8px; font-size:14.5px; }
.card p, .card li { font-size:13px; color:var(--ink); }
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
.viewer-frame { width:100%; height:max(655px,78dvh); border:0; display:block; background:#0d1310; }
.studio-grid { display:grid; grid-template-columns:minmax(0,1.55fr) minmax(280px,1fr); gap:14px; }
.studio-toolbar { margin-bottom:8px; display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; }
.studio-stage { position:relative; background:#000; border-radius:10px; overflow:hidden; }
.studio-stage video { width:100%; display:block; }
.studio-stage canvas { position:absolute; inset:0; width:100%; height:100%; pointer-events:auto; cursor:crosshair; touch-action:none; }
.stage-comment-card { position:absolute; left:12px; bottom:12px; max-width:400px; background:rgba(16,24,20,.9); color:#fff; padding:10px 12px; border-radius:8px; border-left:3px solid var(--space-violet); font-size:12px; display:none; z-index:10; backdrop-filter:blur(4px); }
.stage-comment-card.visible { display:block; }
.scrubber-anno-markers { position:relative; height:10px; background:#e5e7eb; border-radius:999px; margin-top:8px; overflow:hidden; }
.scrubber-anno-markers span { position:absolute; top:0; bottom:0; width:5px; background:var(--space-violet); border-radius:2px; }
table { width:100%; border-collapse:collapse; font-size:12.5px; background:var(--surface); border:1px solid var(--line); border-radius:10px; overflow:hidden; }
th,td { padding:8px 10px; border-bottom:1px solid var(--line); text-align:left; vertical-align:top; }
th { background:#f1f3ef; font-size:11.5px; color:var(--muted); }
.portrait { width:100%; height:140px; object-fit:cover; border-radius:8px; border:1px solid var(--line); background:#e5e7eb; margin-bottom:8px; }
.stair { display:grid; grid-template-columns:repeat(4,1fr); gap:10px; align-items:end; }
.step { background:var(--surface); border:1px solid var(--line); border-top:4px solid var(--accent); border-radius:10px; padding:12px; }
.step-1 { min-height:170px; } .step-2 { min-height:205px; } .step-3 { min-height:240px; } .step-4 { min-height:275px; border-top-color:var(--blue); }
select.space-size-sel { border:1px solid var(--line); border-radius:7px; padding:5px 8px; font-size:12px; background:#fff; }
@media(max-width:1130px) {
  header.topbar { flex-wrap:wrap; gap:0 }
  .brand { min-height:44px }
  nav.tabbar { flex:0 0 100% }
  nav.tabbar button { min-height:42px }
  .hero { grid-template-columns:1fr; gap:13px }
  .metrics { grid-template-columns:repeat(4,minmax(0,1fr)) }
  .shortcuts { grid-template-columns:repeat(2,minmax(0,1fr)) }
  .shortcuts > :last-child:nth-child(odd) { grid-column:1 / -1 }
}
@media(max-width:768px) {
  header.topbar { padding:0 12px }
  .brand { white-space:normal; flex-wrap:wrap; gap:6px }
  .brand svg { width:24px; height:24px }
  .brand h1 { font-size:13px }
  main { padding:14px 12px 48px }
  .hero { margin:-14px 0 12px; padding:15px 0 }
  .hero h2 { font-size:19px }
  .metrics { grid-template-columns:repeat(2,minmax(0,1fr)) }
  .studio-grid,.stair,.grid-2,.grid-3 { grid-template-columns:1fr }
  .viewer-frame { height:840px }
  .viewer-bar { gap:8px }
  .shortcuts button { padding:9px 10px }
  .shortcuts b { display:none }
  .stage-comment-card { right:8px; left:8px; bottom:45px; max-height:60%; overflow:auto }
  table { display:block; overflow-x:auto }
  th,td { min-width:76px }
  #panel-clips td:nth-child(4),#panel-plan td:nth-child(3) { min-width:172px }
  .clip-grid { grid-template-columns:repeat(auto-fill,minmax(min(100%,265px),1fr)) }
}

"""

TAB_AND_STUDIO_JS = """
<script>
// Tab switching + body[data-active-tab] contract
document.body.dataset.activeTab = document.body.dataset.activeTab || 'home';
const sections = Array.from(document.querySelectorAll('nav.tabbar button[data-tab]'));
sections.forEach((btn, index) => {
  const id = btn.dataset.tab, panel = document.getElementById('panel-' + id);
  btn.id = 'tab-' + id;
  btn.tabIndex = id === 'home' ? 0 : -1;
  btn.setAttribute('aria-controls', panel.id);
  panel.setAttribute('aria-labelledby', btn.id);
  panel.setAttribute('role', 'tabpanel');
  btn.addEventListener('click', () => {
    document.body.dataset.activeTab = id;
    for (const b of sections) {
      b.setAttribute('aria-selected', String(b === btn));
      b.tabIndex = b === btn ? 0 : -1;
    }
    document.querySelectorAll('section.panel').forEach(p => p.classList.toggle('active', p === panel));
    if (id !== 'studio') sv?.pause();
    else syncActiveAnnoShapes();
    if (id !== 'spatial' && vf?.contentWindow) vf.contentWindow.postMessage(
      { type:'vertex-pause' }, location.protocol === 'file:' ? '*' : location.origin);
    btn.focus({preventScroll:true});
    btn.scrollIntoView({block:'nearest',inline:'nearest'});
    window.scrollTo(0,0);
  });
  btn.addEventListener('keydown', e => {
    if (e.isComposing || e.keyCode === 229 || e.defaultPrevented) return;
    const dest = { ArrowLeft:index-1, ArrowRight:index+1, Home:0, End:sections.length-1 }[e.key];
    if (dest === undefined) return;
    e.preventDefault();sections[(dest+sections.length)%sections.length].click();
  });
});
document.querySelectorAll('[data-section]').forEach(button => {
  button.onclick = () => sections.find(b => b.dataset.tab === button.dataset.section)?.click();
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

function projectedShape(s) {
  return { ...s, x1:s.x1*cv.width, y1:s.y1*cv.height, x2:s.x2*cv.width, y2:s.y2*cv.height };
}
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
if (sv) {
  studioState.activeClip = sv.dataset.clip;
  const warning = document.getElementById('studio-error');
  sv.addEventListener('error', () => { if (sv.error) warning.hidden = false; });
  sv.addEventListener('loadstart', () => { warning.hidden = true; });
  if (sv.error) warning.hidden = false;
}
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
      const e = calcSpaceEllipse(projectedShape(s));
      ctx.fillStyle = 'rgba(187,153,255,0.28)';
      ctx.strokeStyle = idx === studioState.selectedIdx ? '#fff' : '#bb99ff';
      ctx.lineWidth = idx === studioState.selectedIdx ? 3 : 2;
      ctx.beginPath(); ctx.ellipse(e.cx, e.cy, e.rx, e.ry, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      if (idx === studioState.selectedIdx) {
        getSpaceHandles(e).forEach(h => { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(h.x, h.y, 4, 0, Math.PI * 2); ctx.fill(); });
      }
    } else {
      ctx.strokeStyle = '#facc15'; ctx.lineWidth = 3;
      const {x1,y1,x2,y2} = projectedShape(s), angle = Math.atan2(y2-y1, x2-x1);
      ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2);
      for (const a of [angle-.48, angle+.48]) {
        ctx.moveTo(x2, y2); ctx.lineTo(x2-12*Math.cos(a), y2-12*Math.sin(a));
      }
      ctx.stroke();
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
      studioState.selectedIdx = -1;
      sv.dataset.clip = cid;
      sv.poster = 'thumbs/' + cid + '.jpg';
      sv.src = window.CLIP_MAP[cid].file;
      if (lbl) lbl.textContent = window.CLIP_MAP[cid].title;
      if (scc && sccText) {
        sccText.textContent = window.CLIP_MAP[cid].note || window.CLIP_MAP[cid].title;
        document.getElementById('studio-notes').textContent = window.CLIP_MAP[cid].note;
        scc.classList.remove('visible');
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

for (const thumb of document.querySelectorAll('.preview img,.clip-card img')) {
  const missing = () => { thumb.hidden = true; };
  thumb.addEventListener('error', missing);
  if (thumb.complete && !thumb.naturalWidth) missing();
}
const clr = document.getElementById('clearCanvas');
if (clr) clr.addEventListener('click', () => { studioState.shapes = studioState.shapes.filter(s => s.clip !== studioState.activeClip); studioState.selectedIdx = -1; syncActiveAnnoShapes(); });

if (cv) {
  new ResizeObserver(syncActiveAnnoShapes).observe(cv);
  cv.style.pointerEvents = 'none';
  let drawing = null, sx = 0, sy = 0;
  cv.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0 || drawing !== null || studioState.tool === 'watch') return;
    const r = cv.getBoundingClientRect(); sx = e.clientX - r.left; sy = e.clientY - r.top;
    const hit = studioState.shapes.findIndex(s => s.clip === studioState.activeClip && Math.abs(s.tStart - sv.currentTime) <= 4 && s.tool === 'space' && findSpaceHandleAt(calcSpaceEllipse(projectedShape(s)), sx, sy, 14));
    if (hit >= 0) { studioState.selectedIdx = hit; syncActiveAnnoShapes(); return; }
    cv.setPointerCapture(e.pointerId);
    drawing = e.pointerId;
    sv.pause();
  });
  for (const event of ['pointercancel','lostpointercapture']) {
    cv.addEventListener(event, e => { if (drawing === e.pointerId) drawing = null; });
  }
  cv.addEventListener('pointerup', e => {
    if (drawing !== e.pointerId) return; drawing = null;
    const r = cv.getBoundingClientRect();
    const x2 = e.clientX - r.left, y2 = e.clientY - r.top;
    const label = pitchLabeler(x2 / Math.max(1, r.width), y2 / Math.max(1, r.height));
    studioState.shapes.push({ tool: studioState.tool, x1: sx/r.width, y1: sy/r.height, x2:x2/r.width, y2:y2/r.height, scale: studioState.spaceSize, tStart: sv ? sv.currentTime : 0, clip: studioState.activeClip, label });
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
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || document.body.dataset.activeTab !== 'studio') return;
  if (e.target && ['INPUT','TEXTAREA','SELECT','VIDEO'].includes(e.target.tagName)) return;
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
    if (vf && vf.getAttribute("src") !== btn.dataset.viewerSrc) vf.src = btn.dataset.viewerSrc;
    document.querySelectorAll('[data-viewer-src]').forEach(b => b.classList.toggle('primary', b === btn));
  });
});

</script>
"""


def _studio_html(clip_map: dict[str, dict[str, str]], default_clip: str, clips: list[dict[str, Any]], heading: str) -> str:
    if not clips:
        return '<div class="card">利用できる映像がありません。</div>'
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
          <video id="studioVideo" data-clip="{esc(default_clip)}" playsinline controls preload="metadata" poster="thumbs/{esc(default_clip)}.jpg" src="{esc(clip_map.get(default_clip,{}).get('file',''))}"></video>
          <canvas id="studioCanvas"></canvas>
          <div id="stage-comment-card" class="stage-comment-card">
            <div id="scc-text">{esc(clip_map.get(default_clip,{}).get('note',''))}</div>
            <div style="margin-top:6px;"><button type="button" class="btn primary" id="btn-scc-resume" style="padding:3px 9px;font-size:11px;">再開</button></div>
          </div>
        </div>
        <div role="status" id="studio-error" class="studio-notes" hidden>映像ファイルを開けません。レポートと同じ場所に clips フォルダがあるか確認してください。</div>
        <div id="studio-notes" class="studio-notes">{esc(clip_map.get(default_clip,{}).get('note',''))}</div>
        <div id="scrubber-anno-markers" class="scrubber-anno-markers" aria-label="アノテーション位置マーカー"></div>
        <div style="font-size:11px;color:var(--muted);margin-top:4px;">映像の上でドラッグして描画。↑で楕円を拡大、Backspaceで選択中の図形を削除します。</div>
      </div>
      <div class="card"><h3>{esc(heading)}</h3><div style="display:flex;flex-direction:column;gap:6px;max-height:520px;overflow:auto;">
        {''.join(f'<button type="button" class="btn" style="justify-content:flex-start;" data-jump-clip="{esc(c["id"])}">▶ {esc(clip_map[c["id"]]["title"][:34])}</button>' for c in clips)}
      </div></div>
    </div>"""


def _dashboard(kind, name, headline, summary, stats, groups, links, clips, audits, data, cost):
    """Summarize verified rows without implying a pitch position for a player or a clip."""
    metrics = "".join(
        f'<button type="button" data-section="{key}"><b>{esc(value)}</b><span>{label}</span></button>'
        for key, value, label in stats)
    cards = ""
    by_id = {c["id"]: c for c in clips}
    for target, title, tone, rows, prop, label in groups:
        lines = ""
        for row in [r for r in rows if r.get(prop)][:3]:
            tag = row.get(label) if label else None
            # Only a section processed by prepare_review can supply a playable citation.
            cid = next((ref for ref in row.get("clip_ids", []) if ref in by_id), None) if target in (
                "strengths", "players", "tempo") else None
            if cid and not tag:
                tag = clip_clock(by_id[cid])
            tag_html = f'<b>{esc(tag)}</b>' if tag else ""
            body = f'{tag_html}<span>{esc(row[prop])}</span>'
            if cid:
                body = f'<button type="button" data-jump-clip="{esc(cid)}">{body}</button>'
            else:
                body = f'<div>{body}</div>'
            lines += f'<li>{body}</li>'
        if lines:
            cards += (f'<article class="card brief {tone}"><h3>{title}</h3><ul>{lines}</ul>'
                      f'<button type="button" class="more" data-section="{target}">詳細を見る →</button></article>')
    shortcuts = "".join(
        f'<button type="button" data-section="{key}"><span><small>{code}</small>{label}</span><b>→</b></button>'
        for key, code, label, available in links if available)
    tiles = ""
    count = 0
    for row in audits:
        cid = row.get("clip_id")
        if cid not in by_id or row.get("polarity") == "unverified":
            continue
        if kind == "PLAYER ANALYSIS" and row.get("polarity") not in ("strength", "growth"):
            continue
        caption = row.get("drill_phase") or row.get("title") or row.get("observation")
        if not caption:
            continue
        tiles += (f'<button type="button" class="preview" data-jump-clip="{esc(cid)}">'
                  f'<img src="thumbs/{esc(cid)}.jpg" loading="lazy" alt="">'
                  f'<b>▶ {esc(clip_clock(by_id[cid]) or "映像を見る")}</b><span>{esc(caption)}</span></button>')
        count += 1
        if count >= 4:
            break
    return (
        f'<div class="hero"><div><div class="eyebrow">{kind} · {esc(name)}</div>'
        f'<h2>{esc(headline)}</h2><p>{esc(summary)}</p></div><div class="metrics">{metrics}</div></div>'
        + (f'<div class="grid-3">{cards}</div>' if cards else "")
        + (f'<div class="shortcuts">{shortcuts}</div>' if shortcuts else "")
        + (f'<h2 class="subhead">映像から振り返る</h2><div class="preview-grid">{tiles}</div>' if tiles else "")
        + f'<details class="scope"><summary>分析の範囲と生成情報</summary>{items(data.get("limitations") or [])}'
        f'<p>{cost}</p></details>'
    )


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
            "title": f"{clip_clock(c) or ''} {audit_by.get(c['id'],{}).get('title') or c.get('label') or '映像を確認'}",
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
        f'<iframe id="spatialFrame" class="viewer-frame" name="vertex-standalone" allowfullscreen title="3D空間・Tactical Lab" src="{esc(first_spatial)}" loading="lazy"></iframe></div>'
        if spatial_links else '<div class="card"><p>このレポートには3Dデータがありません。映像一覧から各場面を確認できます。</p></div>'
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
        f'{polarity(audit_by.get(c["id"],{}))}</span>{esc(c["id"])} · {esc(clip_clock(c))}</div>'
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
    dashboard = _dashboard(
        "PLAYER ANALYSIS", player_name, headline, summary,
        [("clips", f"{len(clips)}本", "映像（判定保留含む）"), ("strengths", f"{len(strengths)}件", "強み"),
         ("strengths", f"{len(growths)}件", "伸びしろ"), ("kpi", f"{len(drills)}件", "練習メニュー")],
        [("strengths", "プレーの強み", "good", strengths, "title", None),
         ("strengths", "改善するポイント", "risk", growths, "title", None),
         ("kpi", "次戦で確かめること", "plan", kpis, "metric", None)],
        [("spatial", "SPATIAL VIEW", "3D空間・Tactical Lab", spatial_links), ("stair", "DEVELOPMENT", "成長階段", stair),
         ("kpi", "PRACTICE PLAN", "次戦の目標と練習", kpis or drills), ("studio", "VIDEO STUDIO", "動画編集スタジオ", clips)],
        clips, audits, data, _cost_badge(cost_info, meta))
    return f"""<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{esc(player_name)} 選手個人分析 | Strategy Navigator</title><style>{COMMON_CSS}</style></head><body data-active-tab="home">
<header class="topbar">
  <div class="brand">{BRAND}<h1>Strategy Navigator</h1><span class="sub">選手個人分析</span></div>
<nav class="tabbar" role="tablist" aria-label="レポートナビゲーション">
  <button role="tab" data-tab="home" aria-selected="true">ホーム</button>
  <button role="tab" data-tab="spatial" aria-selected="false">3D / Tactical Lab ({len(spatial_links)})</button>
  <button role="tab" data-tab="strengths" aria-selected="false">強み・課題</button>
  <button role="tab" data-tab="stair" aria-selected="false">成長階段 ({len(stair[:4])}段階)</button>
  <button role="tab" data-tab="kpi" aria-selected="false">次戦KPI・練習</button>
  <button role="tab" data-tab="clips" aria-selected="false">映像一覧 ({len(clips)})</button>
  <button role="tab" data-tab="studio" aria-selected="false">動画編集スタジオ</button>
</nav>
</header>
<main>
  <section class="panel active" id="panel-home">
    {dashboard}
    {hl_banner}
  </section>
  <section class="panel" id="panel-spatial">{spatial_section}</section>
  <section class="panel" id="panel-strengths"><div class="grid-2">{str_cards if str_cards or gr_cards else "本人のプレーを確認できる映像がありません。"}</div><div class="grid-2">{gr_cards}</div></section>
  <section class="panel" id="panel-stair"><div class="stair">{stair_html or "成長段階を判断できる記録がありません。"}</div></section>
  <section class="panel" id="panel-kpi">
    {"" if kpis or drills else "映像と結び付いた練習メニューはありません。"}
    <div class="grid-2">{''.join(f'<div class="card"><span class="pill blue">KPI {i+1}</span><h3>{esc(k.get("metric",""))}</h3><p>{esc(k.get("target",""))} — {esc(k.get("how_to_measure",""))}</p></div>' for i, k in enumerate(kpis))}</div>
    <div class="grid-2">{''.join(f'<div class="card"><span class="pill">練習 {i+1}</span><h3>{esc(d.get("name",""))}</h3><p>{esc(d.get("focus",""))}</p><p><strong>成功条件：</strong>{esc(d.get("success_criteria",""))}</p></div>' for i, d in enumerate(drills))}</div>
  </section>
  <section class="panel" id="panel-clips">
    {"" if clips else "利用できる映像がありません。"}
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
            "title": f"{clip_clock(c) or ''} {audit_by.get(c['id'],{}).get('drill_phase') or c.get('label') or '映像を確認'}",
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
        f'<iframe id="spatialFrame" class="viewer-frame" name="vertex-standalone" allowfullscreen title="3D空間・Tactical Lab" src="{esc(first_spatial)}" loading="lazy"></iframe></div>'
        if spatial_links else '<div class="card"><p>このレポートには3Dデータがありません。タイムラインから練習映像を確認できます。</p></div>'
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

    dashboard = _dashboard(
        "TRAINING REVIEW", title, headline, summary,
        [("clips", f"{len(audits)} / {len(clips)}本", "観察した映像"), ("players", f"{len(player_cards_data)}件", "選手への助言"),
         ("tempo", f"{len(tempo_points)}件", "指導テンポ"), ("plan", f"{len(plan_90)}件", "次回の練習")],
        [("players", "選手の良かった点", "good", player_cards_data, "strength", "label"),
         ("tempo", "指導で見直すこと", "risk", tempo_points, "topic", None),
         ("plan", "次回の練習テーマ", "plan", plan_90, "drill", "duration")],
        [("spatial", "SPATIAL VIEW", "3D空間・Tactical Lab", spatial_links), ("players", "PLAYER FEEDBACK", "選手別カード", player_cards_data),
         ("clips", "TIMELINE", "練習タイムライン", clips), ("plan", "PRACTICE PLAN", "次回の練習設計", plan_90)],
        clips, audits, data, _cost_badge(cost_info, meta))
    return f"""<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{esc(title)} · コーチ指導分析 | Strategy Navigator</title><style>{COMMON_CSS}</style></head><body data-active-tab="home">
<header class="topbar">
  <div class="brand">{BRAND}<h1>Strategy Navigator</h1><span class="sub">コーチ指導分析</span></div>
<nav class="tabbar" role="tablist" aria-label="レポートナビゲーション">
  <button role="tab" data-tab="home" aria-selected="true">ホーム</button>
  <button role="tab" data-tab="spatial" aria-selected="false">3Dコート / Lab ({len(spatial_links)})</button>
  <button role="tab" data-tab="players" aria-selected="false">選手別カード ({len(player_cards_data)})</button>
  <button role="tab" data-tab="tempo" aria-selected="false">指導テンポ</button>
  <button role="tab" data-tab="plan" aria-selected="false">次回の練習メニュー</button>
  <button role="tab" data-tab="clips" aria-selected="false">タイムライン ({len(clips)})</button>
  <button role="tab" data-tab="studio" aria-selected="false">動画編集スタジオ</button>
</nav>
</header>
<main>
  <section class="panel active" id="panel-home">
    {dashboard}
  </section>
  <section class="panel" id="panel-spatial">{spatial_section}</section>
  <section class="panel" id="panel-players"><div class="grid-3">{p_cards or "本人の関与を確認できる映像がありません。"}</div></section>
  <section class="panel" id="panel-tempo">{"" if tempo_points else "指導テンポの記録がありません。"}<div class="grid-2">{''.join(f'<div class="card"><span class="pill warn">テンポ {i+1}</span><h3>{esc(t.get("topic",""))}</h3><p>{esc(t.get("observation",""))}</p><p><strong>改善案：</strong>{esc(t.get("coaching_tip",""))}</p>{clip_links(t, clip_map)}</div>' for i, t in enumerate(tempo_points))}</div></section>
  <section class="panel" id="panel-plan">{"" if plan_90 else "次回の練習メニューはありません。"}<table><thead><tr><th>時間配分</th><th>メニュー名</th><th>狙い・声かけキーワード</th><th>成功基準</th></tr></thead><tbody>{''.join(f'<tr><td><strong>{esc(m.get("duration",""))}</strong></td><td>{esc(m.get("drill",""))}</td><td>{esc(m.get("focus",""))}</td><td>{esc(m.get("criteria",""))}</td></tr>' for m in plan_90)}</tbody></table></section>
  <section class="panel" id="panel-clips">
    {"" if clips else "利用できる映像がありません。"}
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
  <div class="brand">{BRAND}<div><h1>{esc(title)}</h1><div class="sub">{esc(subtitle)}</div></div></div>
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
