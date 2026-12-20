import { ensure, line } from './errors.mjs';
import { allowedText } from './workspace.mjs';

export const example = {
  schema: 'tactixcore-shots/v1', team: 'North FC', opponent: 'Bay United', sample: true,
  shots: [
    [8, '鈴木', 74, 38, .05, 'blocked', 64, 27],
    [14, '田中', 86, 60, .16, 'saved', 74, 78],
    [21, '佐藤', 82, 24, .04, 'off', 68, 32],
    [29, '田中', 89, 45, .24, 'goal', 82, 20],
    [39, '山本', 78, 55, .08, 'blocked', 66, 70],
    [47, '佐藤', 84, 68, .09, 'saved', 72, 74],
    [53, '鈴木', 76, 46, .07, 'off', 60, 41],
    [58, '田中', 89, 55, .26, 'saved', 80, 31],
    [64, '田中', 93, 42, .43, 'goal', 92, 80],
    [71, '山本', 86, 35, .14, 'blocked', 77, 17],
    [77, '佐藤', 81, 51, .09, 'saved', 85, 29],
    [84, '鈴木', 91, 61, .21, 'off', 89, 84]
  ].map(([minute, player, x, y, xg, result, fromX, fromY]) => ({ minute, player, x, y, xg, result, fromX, fromY }))
};

export const outcomes = { goal: 'ゴール', saved: 'セーブ', blocked: 'ブロック', off: '枠外' };

function name(value) {
  const label = line(value, 60).replace(/\s+/g, ' ');
  ensure(allowedText(label) && !/[<>\u202a-\u202e\u2066-\u2069]/.test(label), 'PROTECTED');
  return label;
}

function coordinate(value, limit = 100) {
  ensure(Number.isFinite(value) && value >= 0 && value <= limit, 'BAD_MATCH', 'シュートの位置または xG が範囲外です。');
  return value;
}

export function matchData(data) {
  ensure(data?.schema === 'tactixcore-shots/v1' && Array.isArray(data.shots) && data.shots.length && data.shots.length <= 300,
    'BAD_MATCH', 'tactixcore-shots/v1 形式のシュート記録を選んでください。');
  const shots = data.shots.map((shot, i) => {
    ensure(shot && typeof shot === 'object', 'BAD_SHOT');
    const { minute, half, player, result, x, y, xg, fromX, fromY, videoSeconds } = shot;
    ensure(Number.isInteger(minute) && minute >= 0 && minute <= 150 && typeof result === 'string'
      && Object.hasOwn(outcomes, result) && [1, 2, undefined].includes(half), 'BAD_SHOT');
    const origin = fromX === undefined && fromY === undefined ? {} : { fromX: coordinate(fromX), fromY: coordinate(fromY) };
    const timing = videoSeconds === undefined ? {} : { videoSeconds: coordinate(videoSeconds, 86400) };
    return { id: i + 1, minute, half: half ?? (minute > 45 ? 2 : 1), player: name(player), x: coordinate(x),
      y: coordinate(y), xg: coordinate(xg, 1), result, ...origin, ...timing };
  }).sort((a, b) => a.half - b.half || a.minute - b.minute);
  return { team: name(data.team), opponent: name(data.opponent), sample: data.sample === true, shots };
}

export function metrics(shots) {
  let goals = 0, onTarget = 0, xgSum = 0;
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    if (s.result === 'goal') { goals++; onTarget++; }
    else if (s.result === 'saved') onTarget++;
    xgSum += s.xg;
  }
  return { attempts: shots.length, goals, onTarget, xg: xgSum.toFixed(2) };
}

export function matchReport(match, half = 0, player) {
  const shots = half ? match.shots.filter(s => s.half === half) : match.shots;
  if (!shots.length) return '指定した時間帯にはシュートが記録されていません。';
  const title = ['試合全体', '前半', '後半'][half];
  const totals = metrics(shots);
  let best = shots[0];
  for (let i = 1; i < shots.length; i++) if (shots[i].xg > best.xg) best = shots[i];
  const rows = [];
  for (let period = 1; period <= 2; period++) {
    if (half && period !== half) continue;
    const periodShots = [];
    for (let i = 0; i < shots.length; i++) if (shots[i].half === period) periodShots.push(shots[i]);
    const m = metrics(periodShots);
    rows.push('| ' + (period === 1 ? '前半' : '後半') + ' | ' + m.attempts + ' | ' + m.onTarget + ' | ' + m.goals + ' | ' + m.xg + ' |');
  }
  return [
    '### ' + match.team + (player ? ' ・ ' + player : '') + ' のシュート分析',
    title + 'でシュートは **' + totals.attempts + '本**、枠内' + totals.onTarget + '本、' +
      totals.goals + '得点。合計 xG は **' + totals.xg + '** です。',
    ['| 時間帯 | 本数 | 枠内 | 得点 | xG |', '| --- | ---: | ---: | ---: | ---: |', ...rows].join('\n'),
    '最も xG が高かったのは **' + best.minute + '分の' + best.player + '** のシュート（xG ' + best.xg.toFixed(2) + '）。結果は' + outcomes[best.result] + 'です。'
  ].join('\n\n');
}
