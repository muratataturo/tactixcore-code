import { $, h, button, tool, empty, storageGet, storageSet, storageRemove, skipShortcut } from './render.mjs';
import { filesPanel, changesPanel, analysisPanel } from './panels.mjs';
import { terminalPanel } from './terminal.mjs';
import { pitchPanel } from './pitch.mjs';
import { releaseVideo } from './media.mjs';
import { comparePanel } from './compare.mjs';
import { studioPanel } from './studio.mjs';
import { icon } from './icons.mjs';

const localTabs = [
  ['pitch', 'ピッチ', 'pitch', pitchPanel],
  ['files', 'ファイル', 'folder', filesPanel],
  ['changes', '変更', 'diff', changesPanel],
  ['terminal', '端末', 'terminal', terminalPanel],
  ['analysis', '分析', 'chart', analysisPanel]
];

export function inspector(ctx) {
  const states = new Map();
  const tabs = ctx.info().studio.enabled ? [['studio', 'チーム', 'team', studioPanel], ...localTabs] : localTabs;
  const first = ctx.thread().id;
  let ticket = 0;
  // A CLI login can change while the user is in another window. Invalidate
  // every previous in-memory catalog, including inactive threads.
  async function checkStudio() {
    const studio = ctx.info().studio;
    if (!studio.enabled) return;
    const next = await ctx.query('studio', { action: 'status' });
    if (next.generation < studio.generation) return;
    Object.assign(studio, next);
    let refresh = false;
    for (const s of states.values()) {
      const nav = s.library;
      if (!nav || nav.session === undefined || nav.page === 'loading' && ['teams', 'signingIn'].includes(nav.loading)) continue;
      if (nav.session === next.generation && !(nav.page === 'signingIn' && !next.signingIn)) continue;
      nav.generation++;
      delete s.library;
      if (s === current() && s.tab === 'studio') refresh = true;
    }
    if (refresh) await draw();
  }
  // Throttle idle focus checks and skip hidden tabs (orca #77211).
  let lastStudioCheckAt = 0;
  if (ctx.info().studio.enabled) {
    window.addEventListener('focus', () => {
      if (document.hidden || Date.now() - lastStudioCheckAt < 15_000) return;
      lastStudioCheckAt = Date.now();
      checkStudio().catch(() => {});
    });
  }
  function current() {
    const t = ctx.thread();
    if (!states.has(t.id)) {
      const pending = t.changes.find(c => c.status === 'pending');
      const devFirst = ctx.info().studio.landing && t.id === first;
      const openTeams = ctx.info().studio.enabled && (t.studio || ctx.info().studio.landing && !t.messages.length);
      states.set(t.id, { tab: devFirst || openTeams ? 'studio' : pending ? 'changes' : t.match ? 'pitch' : 'files',
        change: pending?.id, zoom: false,
        half: 0, focus: null, directory: '', filter: '', plan: {}, part: 'report' });
    }
    return states.get(t.id);
  }
  let lastTabsSig = '';
  function navigation() {
    const changes = ctx.thread().changes;
    let pending = 0;
    for (let i = 0; i < changes.length; i++) if (changes[i].status === 'pending') pending++;
    const activeTab = current().tab;
    const studioEnabled = ctx.info().studio.enabled;
    const sig = `${studioEnabled ? 1 : 0}\0${activeTab}\0${pending}`;
    if (sig === lastTabsSig && $('tabs').childNodes.length) return;
    lastTabsSig = sig;
    $('tabs').classList.toggle('with-studio', studioEnabled);
    $('tabs').replaceChildren(...tabs.map(([key, label, symbol]) => h('button', {
      class: 'tab', onclick: () => open(key), 'aria-pressed': activeTab === key
    }, icon(symbol), label, key === 'changes' && pending > 0 && h('span', 'counter', pending))),
    h('span', 'push'), tool('パネルを閉じる', 'close', ctx.hidePanel, 'tool'));
  }
  async function draw(preserve = false) {
    const state = current();
    const turn = ++ticket;
    const view = $('panel');
    const scroll = preserve ? view.scrollTop : 0;
    navigation();
    // Keep active playback, Lab edits and tab selection across unrelated chat updates.
    if (preserve && state.tab === 'analysis' && state.report && state.part === 'report'
      && state.artifact?.messageId === state.report && state.artifact?.interactive && Date.now() - state.artifact.at < 90 * 60 * 1000
      && view.querySelector('.report-frame')?.getAttribute('src') === (state.viewerUrl || state.artifact.entryUrl)) return;
    const delayed = setTimeout(() => {
      if (turn === ticket) view.replaceChildren(h('div', 'pending-load', '読み込み中…'));
    }, 170);
    try {
      for (const item of states.values()) {
        if (item !== state || state.tab !== 'pitch') item.video?.player.pause();
      }
      const render = state.tab === 'compare' ? comparePanel : (tabs.find(([key]) => key === state.tab)?.[3] ?? localTabs[1][3]);
      const content = await render(ctx, state, draw);
      if (turn !== ticket || state !== current()) return;
      view.replaceChildren(content);
      view.scrollTop = scroll;
    } catch (error) {
      if (turn !== ticket) return;
      view.replaceChildren(empty('表示できません', error.display ?? '作業領域を確認してください。',
        button('一覧に戻る', 'back', () => {
          Object.assign(state, { file: null, directory: '', filter: '', offset: 0, change: null, gitPath: null, report: null,
            reviews: false, candidate: null });
          draw();
        })));
    } finally { clearTimeout(delayed); }
  }
  function open(key, extra = {}) {
    const state = current();
    if (key === 'changes') {
      state.change = state.gitPath = state.candidate = null;
      state.reviews = false;
      state.allDiffs = false;
    }
    if (key === 'analysis') {
      if (state.report !== extra.report) {
        Object.assign(state, { viewerUrl: null, viewerLabel: null, artifact: null, gcsPlan: null, gcsReceipt: null });
      }
      state.report = null;
    }
    if (key !== 'analysis' || !extra.report) $('shell')?.classList.remove('wide-panel');
    Object.assign(state, { tab: key }, extra);
    ctx.showPanel();
    if (key === 'studio' && state.library?.session !== undefined) void checkStudio().catch(() => {});
    return draw();
  }
  function invalidate(previous, next) {
    const state = current();
    if (previous.matchKey !== next.matchKey) {
      releaseVideo(state);
      Object.assign(state, { half: 0, focus: null, player: '', zoom: false, curve: false });
    }
    if (state.file && state.draft === undefined) {
      const file = state.file;
      if (next.changes.some(c => c.path === file.path && ['applied', 'reverted'].includes(c.status)
        && !previous.changes.some(p => p.id === c.id && p.status === c.status))) state.file = null;
    }
  }
  function resize() {
    const panes = $('panes');
    const stored = Number(storageGet('localStorage', 'ade.ratio'));
    let ratio = stored > 0 ? stored : 0.43;
    const split = $('split');
    function setRatio(value) {
      const room = panes.getBoundingClientRect().width;
      if (!room) return;
      const min = Math.min(0.48, Math.max(.29, 337 / room));
      const max = Math.max(.51, Math.min(.7, 1 - 389 / room));
      const rendered = Math.max(min, Math.min(max, value));
      panes.style.setProperty('--inspector', (100 * rendered).toFixed(2) + '%');
      split.setAttribute('aria-valuenow', Math.round(rendered * 100));
    }
    function slide(event) {
      const area = panes.getBoundingClientRect();
      ratio = Math.max(.29, Math.min(.7, (area.right - event.clientX) / area.width));
      setRatio(ratio);
    }
    let activePointer = null;
    split.onpointerdown = e => {
      if (activePointer !== null || !e.isPrimary || e.button !== 0) return;
      split.setPointerCapture(e.pointerId);
      activePointer = e.pointerId;
      panes.classList.add('dragging');
      split.onpointermove = move => { if (move.pointerId === activePointer) slide(move); };
    };
    split.onlostpointercapture = e => {
      if (e.pointerId !== activePointer) return;
      activePointer = null;
      split.onpointermove = null;
      panes.classList.remove('dragging');
      storageSet('localStorage', 'ade.ratio', String(ratio));
    };
    split.onkeydown = e => {
      if (skipShortcut(e)) return;
      if (e.key === 'Home') {
        e.preventDefault();
        setRatio(ratio = .43);
        storageRemove('localStorage', 'ade.ratio');
      } else if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        e.preventDefault();
        ratio = Math.max(.29, Math.min(.7, ratio + (e.key === 'ArrowRight' ? -.04 : .04)));
        setRatio(ratio);
        storageSet('localStorage', 'ade.ratio', String(ratio));
      }
    };
    split.ondblclick = () => { setRatio(ratio = .43); storageRemove('localStorage', 'ade.ratio'); };
    new ResizeObserver(() => setRatio(ratio)).observe(panes);
    setRatio(ratio);
  }
  resize();
  return { current, navigation, open, draw, invalidate, checkStudio, dirty: () => [...states.values()].some(s =>
    (s.draft !== undefined && s.draft !== s.file?.text) || s.video?.marks.size) };
}
