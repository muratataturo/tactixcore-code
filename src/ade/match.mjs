import { ensure, line } from './errors.mjs';
import { allowedText } from './workspace.mjs';
import { loadSportProfileRegistry } from '../sport-profiles.mjs';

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
const defaultSportRegistry = loadSportProfileRegistry();

function name(value) {
  const label = line(value, 60).replace(/\s+/g, ' ');
  ensure(allowedText(label) && !/[<>\u202a-\u202e\u2066-\u2069]/.test(label), 'PROTECTED');
  return label;
}

function coordinate(value, limit = 100) {
  ensure(Number.isFinite(value) && value >= 0 && value <= limit, 'BAD_MATCH', 'シュートの位置または xG が範囲外です。');
  return value;
}

export function matchData(data, { registry = defaultSportRegistry } = {}) {
  ensure(data?.schema === 'tactixcore-shots/v1' && Array.isArray(data.shots) && data.shots.length && data.shots.length <= 300,
    'BAD_MATCH', 'tactixcore-shots/v1 形式のシュート記録を選んでください。');
  const sport = data.sport === undefined ? 'soccer' : (typeof data.sport === 'string' && registry.byId.has(data.sport) ? data.sport : null);
  ensure(sport !== null, 'BAD_MATCH', '未対応のスポーツ種別です。');
  const profile = registry.resolve(sport);
  const allowedOutcomes = new Set(profile.outcomes.map(o => o.id));
  const maxPeriods = Math.max(2, profile.periods.length);
  const xLimit = profile.coordMax?.x ?? 100;
  const yLimit = profile.coordMax?.y ?? 100;
  const splitMin = profile.periodSplitMinute ?? 45;
  const shots = data.shots.map((shot, i) => {
    ensure(shot && typeof shot === 'object', 'BAD_SHOT');
    const { minute, half, period, player, result, x, y, xg, fromX, fromY, videoSeconds } = shot;
    const chosenPeriod = period ?? half;
    const validPeriod = chosenPeriod === undefined || (Number.isInteger(chosenPeriod) && chosenPeriod >= 1 && chosenPeriod <= maxPeriods);
    ensure(Number.isInteger(minute) && minute >= 0 && minute <= 150 && typeof result === 'string'
      && allowedOutcomes.has(result) && validPeriod, 'BAD_SHOT');
    const origin = fromX === undefined && fromY === undefined ? {} : { fromX: coordinate(fromX, xLimit), fromY: coordinate(fromY, yLimit) };
    const timing = videoSeconds === undefined ? {} : { videoSeconds: coordinate(videoSeconds, 86400) };
    const resolvedPeriod = chosenPeriod ?? Math.min(maxPeriods, Math.floor(Math.max(0, minute - 1) / splitMin) + 1);
    return { id: i + 1, minute, half: resolvedPeriod, player: name(player), x: coordinate(x, xLimit),
      y: coordinate(y, yLimit), xg: coordinate(xg, sport === 'soccer' ? 1 : 10), result, ...origin, ...timing };
  }).sort((a, b) => a.half - b.half || a.minute - b.minute);
  return { ...(sport !== 'soccer' ? { sport } : {}), team: name(data.team), opponent: name(data.opponent), sample: data.sample === true, shots };
}

export function metrics(shots, profile = defaultSportRegistry.resolve('soccer')) {
  const omap = new Map(profile.outcomes.map(o => [o.id, o]));
  let goals = 0, onTarget = 0, xgSum = 0;
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    const info = omap.get(s.result);
    if (info?.isScore) { goals++; onTarget++; }
    else if (info?.isTarget) onTarget++;
    xgSum += s.xg;
  }
  return { attempts: shots.length, goals, onTarget, xg: xgSum.toFixed(2) };
}

export function matchReport(match, half = 0, player, { registry = defaultSportRegistry } = {}) {
  const profile = registry.resolve(match?.sport ?? 'soccer');
  const omap = new Map(profile.outcomes.map(o => [o.id, o]));
  const shots = half ? match.shots.filter(s => s.half === half) : match.shots;
  if (!shots.length) return '指定した時間帯には' + profile.eventLabel + 'が記録されていません。';
  const periodLabels = profile.periods;
  const title = half ? (periodLabels[half - 1] ?? ('P' + half)) : '試合全体';
  const totals = metrics(shots, profile);
  let best = shots[0];
  for (let i = 1; i < shots.length; i++) if (shots[i].xg > best.xg) best = shots[i];
  const scoreLabel = profile.outcomes.find(o => o.isScore)?.label ?? '得点';
  const targetLabel = profile.id === 'soccer' ? '枠内' : (profile.outcomes.find(o => o.isTarget && !o.isScore)?.label ?? '有効');
  const rows = [];
  for (let period = 1; period <= periodLabels.length; period++) {
    if (half && period !== half) continue;
    const periodShots = [];
    for (let i = 0; i < shots.length; i++) if (shots[i].half === period) periodShots.push(shots[i]);
    if (!periodShots.length && periodLabels.length > 2) continue;
    const m = metrics(periodShots, profile);
    rows.push('| ' + periodLabels[period - 1] + ' | ' + m.attempts + ' | ' + m.onTarget + ' | ' + m.goals + ' | ' + m.xg + ' |');
  }
  const bestOutcome = omap.get(best.result)?.label ?? best.result;
  return [
    '### ' + match.team + (player ? ' ・ ' + player : '') + ' の' + profile.eventLabel + '分析',
    title + 'で' + profile.eventLabel + 'は **' + totals.attempts + '本**、' + targetLabel + totals.onTarget + '本、' +
      totals.goals + scoreLabel + '。合計 ' + profile.metricLabel + ' は **' + totals.xg + '** です。',
    ['| 時間帯 | 本数 | ' + targetLabel + ' | ' + scoreLabel + ' | ' + profile.metricLabel + ' |', '| --- | ---: | ---: | ---: | ---: |', ...rows].join('\n'),
    '最も ' + profile.metricLabel + ' が高かったのは **' + best.minute + '分の' + best.player + '** の' + profile.eventLabel + '（' + profile.metricLabel + ' ' + best.xg.toFixed(2) + '）。結果は' + bestOutcome + 'です。'
  ].join('\n\n');
}
