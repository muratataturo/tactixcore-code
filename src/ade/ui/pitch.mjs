import { svg } from './icons.mjs';
import { videoControls } from './media.mjs';
import { openAnnotator } from './annotate.mjs';
import { h, button, tool, empty, select } from './render.mjs';

const resultNames = { goal: 'ゴール', saved: 'セーブ', off: '枠外', blocked: 'ブロック' };
const playerLabel = shot => shot.minute + '分 ' + shot.player + ' ' + resultNames[shot.result] + ' xG ' + shot.xg.toFixed(2);

function marker(shot, chosen, onChoose, ...nodes) {
  const g = svg('g', { class: 'dot', tabindex: 0, role: 'button', 'aria-label': playerLabel(shot), 'aria-pressed': shot === chosen },
    svg('title', {}, playerLabel(shot)), ...nodes);
  g.addEventListener('click', () => onChoose(shot.id));
  g.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onChoose(shot.id, true); }
  });
  return g;
}

// Each recorded attempt adds its xG once. Show first-half stoppage time
// before restarting the clock at 45 minutes in the second half.
function curve(shots, chosen, onChoose, half) {
  const chart = svg('svg', { class: 'pitch trend', role: 'group', viewBox: '0 0 600 390', 'aria-label': '選択範囲の累積 xG' });
  const total = shots.reduce((n, shot) => n + shot.xg, 0);
  const high = Math.max(.5, Math.ceil(total * 2) / 2);
  let end1 = 45, maxMin = 90;
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    if (s.minute > maxMin) maxMin = s.minute;
    if (s.half === 1 && s.minute > end1) end1 = s.minute;
  }
  const start = half === 2 ? end1 : 0;
  const end = half === 1 ? end1 : end1 + maxMin - 45;
  const x = t => 68 + (t - start) / (end - start) * 497;
  const y = n => 327 - n / high * 251;
  const label = (x, y, text, anchor = 'middle') =>
    svg('text', { x, y, fill: 'currentColor', 'text-anchor': anchor, 'font-size': 17 }, text);
  chart.append(label(26, 35, '累積 xG', 'start'), label(566, 35, total.toFixed(2), 'end'));
  for (let i = 0; i <= 4; i++) {
    const value = i * high / 4;
    chart.append(svg('path', { d: 'M68 ' + y(value) + 'h497', stroke: 'currentColor', opacity: .22 }),
      label(55, y(value) + 6, value ? value.toFixed(2) : '0', 'end'));
  }
  const ticks = half === 1 ? [0, 15, 30, 45] : half === 2 ? [45, 60, 75, 90] : [0, 15, 30, 45, 60, 75, 90];
  for (const minute of ticks) chart.append(label(x(minute < 45 ? minute : end1 + minute - 45), 360, minute + '′'));
  if (!half) chart.append(svg('path', { d: 'M' + x(end1) + ' 61V328', stroke: 'currentColor', 'stroke-dasharray': '5 7', opacity: .5 }));
  let sum = 0, path = 'M68 327';
  const points = [];
  for (const shot of shots) {
    sum += shot.xg;
    const cx = x(shot.half === 1 ? shot.minute : end1 + Math.max(0, shot.minute - 45)), cy = y(sum);
    path += 'H' + cx + 'V' + cy;
    const color = shot.result === 'goal' ? '#ffce5d' : 'var(--accent)';
    const selected = shot === chosen;
    const dot = marker(shot, chosen, onChoose, svg('circle', { cx, cy, r: 15, fill: 'transparent' }),
      svg('circle', { cx, cy, r: selected ? 9 : 6.5, fill: color, stroke: 'var(--paper)', 'stroke-width': 2.5 }));
    if (selected) dot.append(svg('circle', { cx, cy, r: 13, fill: 'none', stroke: 'var(--accent)', 'stroke-width': 2 }),
      label(Math.max(87, Math.min(535, cx)), cy - 21, shot.minute + '′ ・ ' + sum.toFixed(2)));
    points.push(dot);
  }
  chart.append(svg('path', { d: path + 'H565V327H68Z', fill: 'var(--accent)', opacity: .1 }),
    svg('path', { d: path + 'H565', fill: 'none', stroke: 'var(--accent)', 'stroke-width': 3.6, 'stroke-linejoin': 'round' }), ...points);
  return chart;
}

function map(shots, chosen, onChoose, halfPitch) {
  const court = svg('svg', { viewBox: halfPitch ? '340 -9 367 468' : '0 0 708 460',
    class: 'pitch' + (halfPitch ? ' zoom' : ''), role: 'group', 'aria-label': 'シュート位置。右向きに攻撃' });
  const line = (d, extra = {}) => svg('path', { d, fill: 'none', ...extra });
  for (let i = 0; i < 12; i++) {
    court.append(svg('rect', { x: 24 + i * 55, y: 16, width: 55, height: 428,
      fill: i % 2 ? '#fff' : '#000', opacity: i % 2 ? 0.034 : 0.045 }));
  }
  const markings = svg('g', { stroke: '#d8f6e7', 'stroke-width': 1.8, opacity: .65, fill: 'none' },
    svg('rect', { x: 24, y: 16, width: 660, height: 428, rx: 1 }), line('M354 16v428'),
    svg('circle', { cx: 354, cy: 230, r: 57.5 }), svg('circle', { cx: 354, cy: 230, r: 2.6, fill: '#fff' }));
  for (const side of [0, 1]) {
    markings.append(svg('g', { transform: side ? 'translate(708 0) scale(-1 1)' : '' },
      line('M24 103h104v254H24M24 172h35v116H24M128 184q48 46 0 92M24 207H10v46h14M24 26a10 10 0 0 0 10-10M24 434a10 10 0 0 1 10 10'),
      svg('circle', { cx: 93, cy: 230, r: 2.4, fill: '#fff' })));
  }
  court.append(markings);
  if (!halfPitch) court.append(svg('g', { fill: '#eefffa', opacity: .75 },
    svg('text', { x: 47, y: 419, 'font-size': 16, 'letter-spacing': 1 }, '攻撃方向'),
    line('M128 413h49m-8-7 8 7-8 7', { stroke: '#eefffa', 'stroke-width': 2.5 })));
  const x = value => 24 + value * 6.6;
  const y = value => 16 + value * 4.28;
  if (chosen) {
    const cx = x(chosen.x), cy = y(chosen.y);
    if (chosen.fromX !== undefined) {
      const ox = x(chosen.fromX), oy = y(chosen.fromY);
      court.append(line('M' + ox + ' ' + oy + ' L' + cx + ' ' + cy, { stroke: '#fff', 'stroke-width': 2.5,
        'stroke-dasharray': '6 5' }), svg('circle', { cx: ox, cy: oy, r: 4.5, fill: '#fff' }));
    }
    const lx = Math.max(halfPitch ? 380 : 56, Math.min(641, cx - 127));
    const ly = Math.max(47, Math.min(408, cy - 42));
    court.append(line('M' + lx + ' ' + ly + 'H' + (lx + 35) + 'L' + cx + ' ' + cy,
      { stroke: '#FCE18B', 'stroke-width': 1.6 }),
    svg('rect', { x: lx - 30, y: ly - 17, width: 60, height: 34, rx: 9, fill: '#FFE49A' }),
    svg('text', { x: lx, y: ly + 6, fill: '#20251e', 'font-weight': 700, 'font-size': 20, 'text-anchor': 'middle' },
      chosen.minute + '′'));
  }
  const ordered = shots.filter(s => s !== chosen);
  if (chosen) ordered.push(chosen);
  for (const s of ordered) {
    const cx = x(s.x), cy = y(s.y), r = 6 + Math.sqrt(s.xg) * 12;
    const active = s === chosen;
    const goal = s.result === 'goal';
    const g = marker(s, chosen, onChoose, svg('circle', { cx, cy, r: Math.max(17, r + 3), fill: 'transparent' }));
    if (active) g.append(svg('circle', { cx, cy, r: r + 6, fill: '#ffe8882e', stroke: '#fde08c', 'stroke-width': 2.1 }));
    g.append(svg('circle', { cx, cy, r, fill: goal ? '#ffce5d' : s.result === 'saved' ? '#a1f4df' : '#26574f',
      stroke: goal ? '#fff2c8' : '#f4fffa', 'stroke-width': 2.5 }));
    if (goal) g.append(svg('circle', { cx, cy, r: 3.5, fill: '#51432a' }));
    court.append(g);
  }
  return court;
}

export function pitchPanel(ctx, state, draw) {
  const { match } = ctx.thread();
  if (!match) return empty('シュートマップ', 'tactixcore-shots/v1 形式の JSON をファイル一覧から開くと、ここで位置と xG を確認できます。',
    button('ファイルを選ぶ', 'folder', () => ctx.open('files')), button('サンプル試合を開く', 'pitch', ctx.sample, 'btn primary'));
  const players = [...new Set(match.shots.map(shot => shot.player))];
  const shots = match.shots.filter(s => (!state.half || s.half === state.half) && (!state.player || s.player === state.player));
  const shown = state.zoom && !state.curve ? shots.filter(s => s.x >= 50) : shots;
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
    if (s.result === 'goal') { goals++; onTarget++; }
    else if (s.result === 'saved') onTarget++;
    totalXg += s.xg;
  }
  function metric(label, value) { return h('div', '', h('span', '', label), h('strong', '', value)); }
  const rows = shown.map(s => h('button', { type: 'button', class: 'shot-row' + (s === current ? ' selected' : ''),
    'aria-label': playerLabel(s), 'aria-pressed': s === current, onclick: () => focus(s.id) },
  h('span', 'minute', s.minute + '′'), h('span', 'player', s.player),
  h('span', 'outcome ' + s.result, resultNames[s.result]), h('span', 'xg', s.xg.toFixed(2))));
  const courtEl = state.curve ? curve(shown, current, focus, state.half) : map(shown, current, focus, state.zoom);
  return h('div', 'pitch-content',
    h('div', 'line-title', h('h2', '', state.curve ? '累積 xG' : 'シュートマップ'), match.sample && h('span', 'badge', 'サンプル'),
      h('span', 'push'), button(state.curve ? 'ピッチに戻す' : 'xG 推移', state.curve ? 'pitch' : 'activity',
        () => { state.curve = !state.curve; state.zoom = false; draw(); }, 'text-btn'),
      !state.curve && tool('ピッチに注釈を描く', 'draw', () => openAnnotator(ctx, {
        source: courtEl,
        title: 'ピッチ図に注釈を描く',
        caption: match.team + ' vs ' + match.opponent + (current ? ' ・ ' + current.minute + '分 ' + current.player : '')
      }), 'tool', { disabled: ctx.thread().archived }),
      !state.curve && tool(state.zoom ? 'ピッチ全体を表示' : '攻撃側を拡大', state.zoom ? 'shrink' : 'expand', () => { state.zoom = !state.zoom; draw(); })),
    h('div', 'teams', h('strong', '', match.team), h('span', '', 'vs'), match.opponent, h('span', 'push'),
      select('選手で絞り込む', [{ value: '', text: '全選手' }, ...players.map(name => ({ value: name, text: name }))],
        state.player ?? '', value => { state.player = value; state.focus = null; draw(); })),
    h('div', 'periods', ['全体', '前半', '後半'].map((period, i) =>
      button(period, null, () => { state.half = i; state.focus = null; draw(); }, 'period', { 'aria-pressed': i === state.half }))),
    h('div', 'stats', metric('シュート', shots.length), metric('枠内', onTarget),
      metric('ゴール', goals), metric('合計 xG', totalXg.toFixed(2))),
    state.curve ? courtEl : h('div', 'field', courtEl),
    h('div', 'legend', h('span', 'gold', 'ゴール'), !state.curve && [h('span', 'mint', 'セーブ'), h('span', 'ring', 'その他')],
      h('small', 'push', state.curve ? 'シュートごとに加算' : state.zoom ? '攻撃側の位置のみ' : '円の大きさは xG')),
    current ? h('div', 'selection', h('strong', 'minute', current.minute + '′'),
      h('b', 'player', current.player), h('span', 'outcome ' + current.result, resultNames[current.result]),
      h('span', 'push num', current.xg.toFixed(2), ' xG'),
      tool('この場面を引用', 'thread', () => ctx.quote(match.team + ' vs ' + match.opponent + (match.sample ? '（サンプル）' : '')
        + '\n' + playerLabel(current) + '　位置 (' + current.x + ', ' + current.y + ')'
        + (current.fromX === undefined ? '' : '　起点 (' + current.fromX + ', ' + current.fromY + ')'),
      'この場面を映像で確認するための観点を挙げてください。'), 'tool', { disabled: ctx.thread().archived }),
      tool('前のシュート', 'left', () => seek(-1)),
      tool('次のシュート', 'right', () => seek(1))) : h('p', 'muted', 'この範囲にシュートはありません。'),
    videoControls(ctx, state, current, draw),
    h('div', 'section-heading', 'シュート一覧', h('span', 'count', shown.length), h('span', 'push'),
      button('集計する', 'chart', () => ctx.sendLocal('/match ' + state.half + (state.player ? ' ' + state.player : '')),
        'text-btn', { disabled: !!ctx.thread().running || !shots.length || ctx.thread().archived })),
    h('div', 'shot-row labels', h('span', '', '時間'), h('span', '', '選手'), h('span', '', '結果'), h('span', 'xg', 'xG')), rows);
}
