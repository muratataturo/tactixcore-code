#!/usr/bin/env python3
"""Shared Strategy Navigator Waiting & Loading UX module (zero external deps).

Enforces `loading_ux_contract` in config/report-design-system.json across ALL
Strategy Navigator HTML reports (`own`, `opponent`, `player`, `coach`, `highlights`):
- Immediate skeleton/spinner overlay (`sn-loading-overlay`) on every `<video>` and `<iframe>`
  stage while loading or buffering (`data-sn-loading="true|false|error"`).
- Debounced `waiting` handling (120ms) so quick seeks never flicker.
- Clean error/stall recovery UI (`再読み込み` button) when media fails or stalls >8s.
- Defensive first-entry initialization for Video Studio tabs so clip list and first
  clip (`src` + `poster`) are never left blank on initial entry.
"""
from __future__ import annotations

SN_LOADING_UX_SNIPPET = """
<style id="sn-loading-ux-css">
.sn-stage-host { position: relative; }
.sn-loading-overlay {
  position: absolute; inset: 0; z-index: 25;
  display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px;
  background: rgba(16, 22, 18, 0.78); color: #f3f6f4;
  font: 500 12.5px/1.5 Inter, 'Noto Sans JP', system-ui, sans-serif;
  backdrop-filter: blur(4px);
  opacity: 0; pointer-events: none; transition: opacity .18s ease;
  border-radius: inherit; text-align: center; padding: 16px;
}
.sn-stage-host[data-sn-loading="true"] > .sn-loading-overlay,
.sn-stage-host[data-sn-loading="error"] > .sn-loading-overlay {
  opacity: 1; pointer-events: auto;
}
.sn-spinner {
  width: 28px; height: 28px; border-radius: 50%;
  border: 2.5px solid rgba(255,255,255,.22); border-top-color: #d3ff4d;
  animation: sn-spin .75s linear infinite;
}
.sn-stage-host[data-sn-loading="error"] .sn-spinner { display: none; }
.sn-shimmer-bar {
  width: 140px; height: 4px; border-radius: 999px; overflow: hidden;
  background: rgba(255,255,255,.16);
}
.sn-shimmer-bar::after {
  content: ""; display: block; width: 45%; height: 100%; border-radius: 999px;
  background: linear-gradient(90deg, transparent, rgba(211,255,77,.85), transparent);
  animation: sn-shimmer 1.1s ease-in-out infinite;
}
.sn-stage-host[data-sn-loading="error"] .sn-shimmer-bar { display: none; }
.sn-retry-btn {
  display: none; appearance: none; border: 1px solid rgba(255,255,255,.35);
  background: #205d43; color: #fff; border-radius: 7px; padding: 6px 12px;
  font: 600 12px/1 Inter, 'Noto Sans JP', sans-serif; cursor: pointer;
}
.sn-stage-host[data-sn-loading="error"] .sn-retry-btn { display: inline-flex; align-items: center; gap: 6px; }
@keyframes sn-spin { to { transform: rotate(360deg); } }
@keyframes sn-shimmer { from { transform: translateX(-100%); } to { transform: translateX(240%); } }
@media (prefers-reduced-motion: reduce) {
  .sn-spinner, .sn-shimmer-bar::after { animation: none; }
}
</style>
<script id="sn-loading-ux-js">
(function(){
  'use strict';
  if (window.__SN_LOADING_UX_INSTALLED__) return;
  window.__SN_LOADING_UX_INSTALLED__ = true;

  function makeOverlay(msg) {
    var ov = document.createElement('div');
    ov.className = 'sn-loading-overlay';
    ov.setAttribute('role', 'status');
    ov.setAttribute('aria-live', 'polite');
    ov.innerHTML =
      '<div class="sn-spinner" aria-hidden="true"></div>' +
      '<div class="sn-loading-msg">' + (msg || '映像を読み込み中...') + '</div>' +
      '<div class="sn-shimmer-bar" aria-hidden="true"></div>' +
      '<button type="button" class="sn-retry-btn">再読み込み</button>';
    return ov;
  }

  function attachVideo(vid) {
    if (!vid || vid.dataset.snUxBound === '1') return;
    vid.dataset.snUxBound = '1';
    var host = vid.parentElement;
    if (!host) return;
    host.classList.add('sn-stage-host');
    var ov = host.querySelector(':scope > .sn-loading-overlay');
    if (!ov) { ov = makeOverlay('映像を読み込み中...'); host.appendChild(ov); }
    var msgEl = ov.querySelector('.sn-loading-msg');
    var retryBtn = ov.querySelector('.sn-retry-btn');
    var waitTimer = null;
    var stallTimer = null;

    function clearTimers() {
      if (waitTimer) { clearTimeout(waitTimer); waitTimer = null; }
      if (stallTimer) { clearTimeout(stallTimer); stallTimer = null; }
    }
    function setState(st, text) {
      host.setAttribute('data-sn-loading', st);
      if (text && msgEl) msgEl.textContent = text;
    }
    function startWait(text) {
      clearTimers();
      waitTimer = setTimeout(function(){ setState('true', text || '映像を読み込み中...'); }, 120);
      stallTimer = setTimeout(function(){
        if (vid.readyState < 2 && vid.getAttribute('src')) {
          setState('error', '読み込みに時間がかかっています。通信状態をご確認のうえ再試行してください。');
        }
      }, 8000);
    }
    function ready() { clearTimers(); setState('false'); }

    vid.addEventListener('loadstart', function(){ if (vid.getAttribute('src')) startWait('映像を読み込み中...'); });
    vid.addEventListener('waiting', function(){ if (vid.getAttribute('src')) startWait('バッファリング中...'); });
    vid.addEventListener('seeking', function(){ if (vid.getAttribute('src') && vid.readyState < 2) startWait('シーンへ移動中...'); });
    vid.addEventListener('emptied', ready);
    vid.addEventListener('loadeddata', ready);
    vid.addEventListener('canplay', ready);
    vid.addEventListener('playing', ready);
    vid.addEventListener('error', function(){
      clearTimers();
      if (vid.getAttribute('src')) setState('error', '映像を読み込めませんでした。');
    });
    if (retryBtn) {
      retryBtn.addEventListener('click', function(){
        var src = vid.getAttribute('src');
        if (!src) return;
        setState('true', '再読み込み中...');
        vid.src = src;
        vid.load();
      });
    }
    if (!vid.getAttribute('src')) {
      setState('false');
    } else if (vid.readyState >= 2) {
      ready();
    } else {
      startWait('映像を読み込み中...');
    }
  }

  function attachIframe(ifr) {
    if (!ifr || ifr.dataset.snUxBound === '1') return;
    ifr.dataset.snUxBound = '1';
    var host = ifr.parentElement;
    if (!host) return;
    host.classList.add('sn-stage-host');
    var ov = host.querySelector(':scope > .sn-loading-overlay');
    if (!ov) { ov = makeOverlay('3D / 空間ビューを読み込み中...'); host.appendChild(ov); }
    var retryBtn = ov.querySelector('.sn-retry-btn');
    var timer, text = ov.querySelector('.sn-loading-msg');
    function trackLoading() {
      clearTimeout(timer);
      var src = ifr.getAttribute('src');
      if (!src || src === 'about:blank') {
        if (host.dataset.snLoading !== 'false') host.dataset.snLoading = 'false';
        return;
      }
      if (host.dataset.snLoading !== 'true') return;
      text.textContent = '3D / 空間ビューを読み込み中...';
      timer = setTimeout(function(){
        if (ifr.getAttribute('src') !== src || host.dataset.snLoading !== 'true') return;
        text.textContent = '空間ビューを読み込めません。映像付きZIPを展開したか確認し、再読み込みしてください。';
        host.dataset.snLoading = 'error';
      }, 10000);
    }
    // A browser also fires load for a missing local HTML file. The bundled viewers
    // signal readiness only after selecting a scene. Other bundles use native load.
    ifr.addEventListener('load', function(){
      if (ifr.dataset.waitForScene !== 'true') host.dataset.snLoading = 'false';
    });
    new MutationObserver(trackLoading).observe(host, {attributes:true, attributeFilter:['data-sn-loading']});
    new MutationObserver(trackLoading).observe(ifr, {attributes:true, attributeFilter:['src']});
    if (!host.dataset.snLoading) host.dataset.snLoading = ifr.getAttribute('src') ? 'true' : 'false';
    trackLoading();
    if (retryBtn) {
      retryBtn.addEventListener('click', function(){
        var cur = ifr.getAttribute('src');
        if (!cur || cur === 'about:blank') return;
        host.setAttribute('data-sn-loading', 'true');
        delete ifr.dataset.interactive;
        ifr.src = cur;
      });
    }
  }

  function ensureStudioPopulated() {
    if (typeof window.CLIPS === 'undefined' || !Array.isArray(window.CLIPS) || !window.CLIPS.length) return;
    var first = window.CLIPS[0];
    var sv = document.querySelector('#tab-clips video, #panel-clips video, #panel-studio video, #studio-video, #studio-vid');
    if (sv && !sv.getAttribute('src') && (first.video || first.file)) {
      if (first.thumb) sv.poster = first.thumb;
      if (typeof window.openClipInStudio === 'function') window.openClipInStudio(first.id, false);
      else if (typeof window.loadStudioClip === 'function') window.loadStudioClip(first.id);
      else { sv.src = first.video || first.file; sv.load(); }
    }
    var listEl = document.getElementById('clips-list');
    if (listEl && listEl.children.length === 0 && typeof window.renderClipsList === 'function') {
      window.renderClipsList('all');
    }
  }

  function boot() {
    document.querySelectorAll('video').forEach(attachVideo);
    document.querySelectorAll('iframe').forEach(attachIframe);
    ensureStudioPopulated();
    document.querySelectorAll('[role="tab"]').forEach(function(tab){
      tab.addEventListener('click', function(){
        setTimeout(function(){
          document.querySelectorAll('video').forEach(attachVideo);
          document.querySelectorAll('iframe').forEach(attachIframe);
          if (tab.dataset.tab === 'clips' || tab.dataset.tab === 'studio') ensureStudioPopulated();
        }, 40);
      });
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
</script>
"""
