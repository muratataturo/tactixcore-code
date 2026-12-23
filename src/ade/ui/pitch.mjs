import { svg } from './icons.mjs';
import { videoControls } from './media.mjs';
import { openAnnotator } from './annotate.mjs';
import { h, button, tool, empty, select, skipShortcut } from './render.mjs';

const DEFAULT_SOCCER = {
  id: 'soccer',
  label: 'サッカー',
  surfaceLabel: 'ピッチ',
  title: 'シュートマップ',
  eventLabel: 'シュート',
  metricLabel: 'xG',
  metricTotalLabel: '合計 xG',
  metricUnit: 'xG',
  curveLabel: 'xG 推移',
  backLabel: 'ピッチに戻す',
  zoomLabel: '攻撃側を拡大',
  fullLabel: 'ピッチ全体を表示',
  annotateLabel: 'ピッチに注釈を描く',
  annotateTitle: 'ピッチ図に注釈を描く',
  attackLabel: '攻撃方向',
  directionAria: 'シュート位置。右向きに攻撃',
  bg: '#17493e',
  lineColor: '#d8f6e7',
  width: 708,
  height: 460,
  fieldBox: { x: 24, y: 16, width: 660, height: 428 },
  halfViewBox: '340 -9 367 468',
  coordMax: { x: 100, y: 100 },
  periods: ['前半', '後半'],
  periodSplitMinute: 45,
  outcomes: [
    { id: 'goal', label: 'ゴール', tone: 'gold', isScore: true, isTarget: true },
    { id: 'saved', label: 'セーブ', tone: 'mint', isScore: false, isTarget: true },
    { id: 'blocked', label: 'ブロック', tone: 'neutral', isScore: false, isTarget: false },
    { id: 'off', label: '枠外', tone: 'neutral', isScore: false, isTarget: false }
  ],
  markings: []
};

function resolveProfile(ctx, sportId) {
  const list = ctx.info?.()?.sportProfiles;
  if (Array.isArray(list) && list.length) {
    const id = sportId || 'soccer';
    return list.find(p => p.id === id) ?? list.find(p => p.id === 'general') ?? list[0];
  }
  return DEFAULT_SOCCER;
}

function outcomeMap(profile) {
  const m = new Map();
  for (const o of profile.outcomes ?? DEFAULT_SOCCER.outcomes) m.set(o.id, o);
  return m;
}

function playerLabel(shot, omap, profile) {
  const name = omap.get(shot.result)?.label ?? shot.result;
  return shot.minute + '分 ' + shot.player + ' ' + name + ' ' + profile.metricLabel + ' ' + shot.xg.toFixed(2);
}

function marker(shot, chosen, onChoose, omap, profile, ...nodes) {
  const text = playerLabel(shot, omap, profile);
  const g = svg('g', { class: 'dot', tabindex: 0, role: 'button', 'aria-label': text, 'aria-pressed': shot === chosen },
    svg('title', {}, text), ...nodes);
  g.addEventListener('click', () => onChoose(shot.id));
  g.addEventListener('keydown', e => {
    if (skipShortcut(e)) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onChoose(shot.id, true); }
  });
  return g;
}

// Each recorded attempt adds its metric once. Show first-period stoppage time
// cleanly before continuing across later periods.
function curve(shots, chosen, onChoose, half, omap, profile) {
  const chart = svg('svg', { class: 'pitch trend', role: 'group', viewBox: '0 0 600 390', 'aria-label': '選択範囲の累積 ' + profile.metricLabel });
  const total = shots.reduce((n, shot) => n + shot.xg, 0);
  const high = Math.max(.5, Math.ceil(total * 2) / 2);
  const split = profile.periodSplitMinute ?? 45;
  const maxPeriod = Math.max(2, profile.periods?.length ?? 2);
  let end1 = split, maxMin = split * maxPeriod;
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    if (s.minute > maxMin) maxMin = s.minute;
    if (s.half === 1 && s.minute > end1) end1 = s.minute;
  }
  const start = half === 2 ? end1 : 0;
  const end = half === 1 ? end1 : Math.max(start + 1, end1 + maxMin - split);
  const x = t => 68 + (t - start) / (end - start) * 497;
  const y = n => 327 - n / high * 251;
  const label = (x, y, text, anchor = 'middle') =>
    svg('text', { x, y, fill: 'currentColor', 'text-anchor': anchor, 'font-size': 17 }, text);
  chart.append(label(26, 35, '累積 ' + profile.metricLabel, 'start'), label(566, 35, total.toFixed(2), 'end'));
  for (let i = 0; i <= 4; i++) {
    const value = i * high / 4;
    chart.append(svg('path', { d: 'M68 ' + y(value) + 'h497', stroke: 'currentColor', opacity: .22 }),
      label(55, y(value) + 6, value ? value.toFixed(2) : '0', 'end'));
  }
  const isSoccer = profile.id === 'soccer';
  const ticks = isSoccer
    ? (half === 1 ? [0, 15, 30, 45] : half === 2 ? [45, 60, 75, 90] : [0, 15, 30, 45, 60, 75, 90])
    : [0, Math.round(maxMin / 4), Math.round(maxMin / 2), Math.round(maxMin * 3 / 4), maxMin];
  for (const minute of ticks) {
    const tx = isSoccer ? (minute < 45 ? minute : end1 + minute - 45) : minute;
    chart.append(label(Math.max(68, Math.min(565, x(tx))), 360, minute + '′'));
  }
  if (!half && isSoccer) chart.append(svg('path', { d: 'M' + x(end1) + ' 61V328', stroke: 'currentColor', 'stroke-dasharray': '5 7', opacity: .5 }));
  let sum = 0, path = 'M68 327';
  const points = [];
  for (const shot of shots) {
    sum += shot.xg;
    const tx = isSoccer ? (shot.half === 1 ? shot.minute : end1 + Math.max(0, shot.minute - 45)) : shot.minute;
    const cx = Math.max(68, Math.min(565, x(tx))), cy = y(sum);
    path += 'H' + cx + 'V' + cy;
    const info = omap.get(shot.result);
    const color = info?.isScore ? '#ffce5d' : 'var(--accent)';
    const selected = shot === chosen;
    const dot = marker(shot, chosen, onChoose, omap, profile,
      svg('circle', { cx, cy, r: 15, fill: 'transparent' }),
      svg('circle', { cx, cy, r: selected ? 9 : 6.5, fill: color, stroke: 'var(--paper)', 'stroke-width': 2.5 }));
    if (selected) dot.append(svg('circle', { cx, cy, r: 13, fill: 'none', stroke: 'var(--accent)', 'stroke-width': 2 }),
      label(Math.max(87, Math.min(535, cx)), cy - 21, shot.minute + '′ ・ ' + sum.toFixed(2)));
    points.push(dot);
  }
  chart.append(svg('path', { d: path + 'H565V327H68Z', fill: 'var(--accent)', opacity: .1 }),
    svg('path', { d: path + 'H565', fill: 'none', stroke: 'var(--accent)', 'stroke-width': 3.6, 'stroke-linejoin': 'round' }), ...points);
  return chart;
}

function drawCustomMarkings(parent, markings, lineColor) {
  for (let i = 0; i < markings.length; i++) {
    const m = markings[i];
    const common = {
      stroke: m.stroke ?? lineColor,
      fill: m.fill ?? 'none',
      ...(m.strokeWidth !== undefined ? { 'stroke-width': m.strokeWidth } : {}),
      ...(m.opacity !== undefined ? { opacity: m.opacity } : {}),
      ...(m.dash ? { 'stroke-dasharray': m.dash } : {})
    };
    if (m.type === 'rect') {
      parent.append(svg('rect', { x: m.x, y: m.y, width: m.width, height: m.height, ...(m.rx ? { rx: m.rx } : {}), ...common }));
    } else if (m.type === 'circle') {
      parent.append(svg('circle', { cx: m.cx, cy: m.cy, r: m.r, ...common }));
    } else if (m.type === 'line') {
      parent.append(svg('line', { x1: m.x1, y1: m.y1, x2: m.x2, y2: m.y2, ...common }));
    } else if (m.type === 'path') {
      parent.append(svg('path', { d: m.d, ...common }));
    }
  }
}

function map(shots, chosen, onChoose, halfPitch, omap, profile) {
  const w = profile.width ?? 708;
  const hgt = profile.height ?? 460;
  const box = profile.fieldBox ?? { x: 24, y: 16, width: 660, height: 428 };
  const court = svg('svg', { viewBox: halfPitch ? (profile.halfViewBox || `${Math.floor(w / 2)} -6 ${w - Math.floor(w / 2)} ${hgt + 12}`) : `0 0 ${w} ${hgt}`,
    class: 'pitch' + (halfPitch ? ' zoom' : ''), role: 'group', 'aria-label': profile.directionAria || 'イベント位置。右向きに攻撃' });
  const line = (d, extra = {}) => svg('path', { d, fill: 'none', ...extra });
  const isSoccer = profile.id === 'soccer' || !(profile.markings?.length);
  const bgColor = profile.bg || '#17493e';
  const lineColor = profile.lineColor || '#d8f6e7';
  if (profile.id !== 'soccer') {
    court.append(svg('rect', { x: box.x, y: box.y, width: box.width, height: box.height, rx: 4, fill: bgColor }));
  }
  if (profile.id === 'soccer') {
    for (let i = 0; i < 12; i++) {
      court.append(svg('rect', { x: 24 + i * 55, y: 16, width: 55, height: 428,
        fill: i % 2 ? '#fff' : '#000', opacity: i % 2 ? 0.034 : 0.045 }));
    }
    const markings = svg('g', { stroke: lineColor, 'stroke-width': 1.8, opacity: .65, fill: 'none' },
      svg('rect', { x: 24, y: 16, width: 660, height: 428, rx: 1 }), line('M354 16v428'),
      svg('circle', { cx: 354, cy: 230, r: 57.5 }), svg('circle', { cx: 354, cy: 230, r: 2.6, fill: '#fff' }));
    for (const side of [0, 1]) {
      markings.append(svg('g', { transform: side ? 'translate(708 0) scale(-1 1)' : '' },
        line('M24 103h104v254H24M24 172h35v116H24M128 184q48 46 0 92M24 207H10v46h14M24 26a10 10 0 0 0 10-10M24 434a10 10 0 0 1 10 10'),
        svg('circle', { cx: 93, cy: 230, r: 2.4, fill: '#fff' })));
    }
    court.append(markings);
  } else if (!isSoccer) {
    const markings = svg('g', { stroke: lineColor, 'stroke-width': 1.8, opacity: .78, fill: 'none' });
    drawCustomMarkings(markings, profile.markings, lineColor);
    court.append(markings);
  }
  const arrowY = box.y + box.height - 25;
  if (!halfPitch) court.append(svg('g', { fill: '#eefffa', opacity: .75 },
    svg('text', { x: box.x + 23, y: arrowY, 'font-size': 16, 'letter-spacing': 1 }, profile.attackLabel || '攻撃方向'),
    line(`M${box.x + 104} ${arrowY - 6}h49m-8-7 8 7-8 7`, { stroke: '#eefffa', 'stroke-width': 2.5 })));
  const maxX = profile.coordMax?.x ?? 100;
  const maxY = profile.coordMax?.y ?? 100;
  const x = value => box.x + (value / maxX) * box.width;
  const y = value => box.y + (value / maxY) * box.height;
  if (chosen) {
    const cx = x(chosen.x), cy = y(chosen.y);
    if (chosen.fromX !== undefined) {
      const ox = x(chosen.fromX), oy = y(chosen.fromY);
      court.append(line('M' + ox + ' ' + oy + ' L' + cx + ' ' + cy, { stroke: '#fff', 'stroke-width': 2.5,
        'stroke-dasharray': '6 5' }), svg('circle', { cx: ox, cy: oy, r: 4.5, fill: '#fff' }));
    }
    const lx = Math.max(halfPitch ? box.x + box.width / 2 + 26 : box.x + 32, Math.min(box.x + box.width - 43, cx - 127));
    const ly = Math.max(box.y + 31, Math.min(box.y + box.height - 36, cy - 42));
    court.append(line('M' + lx + ' ' + ly + 'H' + (lx + 35) + 'L' + cx + ' ' + cy,
      { stroke: '#FCE18B', 'stroke-width': 1.6 }),
    svg('rect', { x: lx - 30, y: ly - 17, width: 60, height: 34, rx: 9, fill: '#FFE49A' }),
    svg('text', { x: lx, y: ly + 6, fill: '#20251e', 'font-weight': 700, 'font-size': 20, 'text-anchor': 'middle' },
      chosen.minute + '′'));
  }
  const ordered = shots.filter(s => s !== chosen);
  if (chosen) ordered.push(chosen);
  for (const s of ordered) {
    const cx = x(s.x), cy = y(s.y), r = 6 + Math.sqrt(Math.max(0, s.xg)) * 12;
    const active = s === chosen;
    const info = omap.get(s.result);
    const tone = info?.tone ?? 'neutral';
    const isScore = info?.isScore === true;
    const g = marker(s, chosen, onChoose, omap, profile, svg('circle', { cx, cy, r: Math.max(17, r + 3), fill: 'transparent' }));
    if (active) g.append(svg('circle', { cx, cy, r: r + 6, fill: '#ffe8882e', stroke: '#fde08c', 'stroke-width': 2.1 }));
    g.append(svg('circle', { cx, cy, r, fill: tone === 'gold' ? '#ffce5d' : tone === 'mint' ? '#a1f4df' : '#26574f',
      stroke: isScore ? '#fff2c8' : '#f4fffa', 'stroke-width': 2.5 }));
    if (isScore) g.append(svg('circle', { cx, cy, r: 3.5, fill: '#51432a' }));
    court.append(g);
  }
  return court;
}

export function pitchPanel(ctx, state, draw) {
  const { match } = ctx.thread();
  if (!match) return empty('シュートマップ', 'tactixcore-shots/v1 形式の JSON をファイル一覧から開くと、ここで位置と xG を確認できます。',
    button('ファイルを選ぶ', 'folder', () => ctx.open('files')), button('サンプル試合を開く', 'pitch', ctx.sample, 'btn primary'));
  const profile = resolveProfile(ctx, match.sport);
  const omap = outcomeMap(profile);
  const players = [...new Set(match.shots.map(shot => shot.player))];
  const shots = match.shots.filter(s => (!state.half || s.half === state.half) && (!state.player || s.player === state.player));
  const halfX = (profile.coordMax?.x ?? 100) / 2;
  const shown = state.zoom && !state.curve ? shots.filter(s => s.x >= halfX) : shots;
  let best;
  for (let i = 0; i < shown.length; i++) if (!best || shown[i].xg > best.xg) best = shown[i];
  const current = shown.find(s => s.id === state.focus) ?? best;
  const focus = async (id, keyboard) => {
    state.focus = id;
    await draw(true);
    if (keyboard) document.querySelector('.dot[aria-pressed="true"]')?.focus({ preventScroll: true });
  };
  const seek = delta => {
    if (!shown.length) return;
    focus(shown[(shown.indexOf(current) + shown.length + delta) % shown.length]?.id);
  };
  let onTarget = 0, goals = 0, totalXg = 0;
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    const info = omap.get(s.result);
    if (info?.isScore) { goals++; onTarget++; }
    else if (info?.isTarget) onTarget++;
    totalXg += s.xg;
  }
  const scoreLabel = profile.outcomes?.find(o => o.isScore)?.label ?? '得点';
  const targetLabel = profile.id === 'soccer' ? '枠内' : (profile.outcomes?.find(o => o.isTarget && !o.isScore)?.label ?? '有効');
  function metric(label, value) { return h('div', '', h('span', '', label), h('strong', '', value)); }
  const rows = shown.map(s => h('button', { type: 'button', class: 'shot-row' + (s === current ? ' selected' : ''),
    'aria-label': playerLabel(s, omap, profile), 'aria-pressed': s === current, onclick: () => focus(s.id) },
  h('span', 'minute', s.minute + '′'), h('span', 'player', s.player),
  h('span', 'outcome ' + s.result, omap.get(s.result)?.label ?? s.result), h('span', 'xg', s.xg.toFixed(2))));
  const courtEl = state.curve ? curve(shown, current, focus, state.half, omap, profile) : map(shown, current, focus, state.zoom, omap, profile);
  const periods = ['全体', ...(profile.periods ?? ['前半', '後半'])];
  const goldLbl = profile.outcomes?.find(o => o.tone === 'gold')?.label ?? '得点';
  const mintLbl = profile.outcomes?.find(o => o.tone === 'mint')?.label ?? '有効';
  return h('div', 'pitch-content',
    h('div', 'line-title', h('h2', '', state.curve ? '累積 ' + profile.metricLabel : profile.title),
      match.sport && match.sport !== 'soccer' && h('span', 'badge', profile.label),
      match.sample && h('span', 'badge', 'サンプル'),
      h('span', 'push'), button(state.curve ? profile.backLabel : profile.curveLabel, state.curve ? 'pitch' : 'activity',
        () => { state.curve = !state.curve; state.zoom = false; draw(); }, 'text-btn'),
      !state.curve && tool(profile.annotateLabel, 'draw', () => openAnnotator(ctx, {
        source: courtEl,
        title: profile.annotateTitle,
        background: profile.bg,
        caption: match.team + ' vs ' + match.opponent + (current ? ' ・ ' + current.minute + '分 ' + current.player : '')
      }), 'tool', { disabled: ctx.thread().archived }),
      !state.curve && tool(state.zoom ? profile.fullLabel : profile.zoomLabel, state.zoom ? 'shrink' : 'expand', () => { state.zoom = !state.zoom; draw(); })),
    h('div', 'teams', h('strong', '', match.team), h('span', '', 'vs'), match.opponent, h('span', 'push'),
      select('選手で絞り込む', [{ value: '', text: '全選手' }, ...players.map(name => ({ value: name, text: name }))],
        state.player ?? '', value => { state.player = value; state.focus = null; draw(); })),
    h('div', 'periods', periods.map((period, i) =>
      button(period, null, () => { state.half = i; state.focus = null; draw(); }, 'period', { 'aria-pressed': i === state.half }))),
    h('div', 'stats', metric(profile.eventLabel, shots.length), metric(targetLabel, onTarget),
      metric(scoreLabel, goals), metric(profile.metricTotalLabel, totalXg.toFixed(2))),
    state.curve ? courtEl : h('div', 'field', courtEl),
    h('div', 'legend', h('span', 'gold', goldLbl), !state.curve && [h('span', 'mint', mintLbl), h('span', 'ring', 'その他')],
      h('small', 'push', state.curve ? profile.eventLabel + 'ごとに加算' : state.zoom ? '攻撃側の位置のみ' : '円の大きさは ' + profile.metricLabel)),
    current ? h('div', 'selection', h('strong', 'minute', current.minute + '′'),
      h('b', 'player', current.player), h('span', 'outcome ' + current.result, omap.get(current.result)?.label ?? current.result),
      h('span', 'push num', current.xg.toFixed(2), ' ', profile.metricUnit),
      tool('この場面を引用', 'thread', () => ctx.quote(match.team + ' vs ' + match.opponent + (match.sample ? '（サンプル）' : '')
        + '\n' + playerLabel(current, omap, profile) + '　位置 (' + current.x + ', ' + current.y + ')'
        + (current.fromX === undefined ? '' : '　起点 (' + current.fromX + ', ' + current.fromY + ')'),
      'この場面を映像で確認するための観点を挙げてください。'), 'tool', { disabled: ctx.thread().archived }),
      tool('前の' + profile.eventLabel, 'left', () => seek(-1)),
      tool('次の' + profile.eventLabel, 'right', () => seek(1))) : h('p', 'muted', 'この範囲に' + profile.eventLabel + 'はありません。'),
    videoControls(ctx, state, current, draw),
    h('div', 'section-heading', profile.eventLabel + '一覧', h('span', 'count', shown.length), h('span', 'push'),
      button('集計する', 'chart', () => ctx.sendLocal('/match ' + state.half + (state.player ? ' ' + state.player : '')),
        'text-btn', { disabled: !!ctx.thread().running || !shots.length || ctx.thread().archived })),
    h('div', 'shot-row labels', h('span', '', '時間'), h('span', '', '選手'), h('span', '', '結果'), h('span', 'xg', profile.metricLabel)), rows);
}
