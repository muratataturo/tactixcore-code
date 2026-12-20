// Translate the read-only Studio contract into the fields used by the ADE.
// Never forward account membership, original URLs, analysis payloads or free-form notes.
import { ensure } from './errors.mjs';
import { allowedText } from './workspace.mjs';
import { digest } from '../analysis-plan.mjs';

const check = ok => ensure(ok, 'STUDIO_DATA', 'Studio の応答を照合できません。一覧を更新してください。', 502);
const integer = n => Number.isSafeInteger(n) && n >= 0;
const seconds = n => Number.isFinite(n) && n >= 0 && n < 1e7;
function id(value) {
  check(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.+-]{0,127}$/.test(value) && allowedText(value));
  return value;
}
function label(value, fallback) {
  if (typeof value !== 'string' || !allowedText(value) || /(?:https?|gs|s3):\/\/|[?&](?:token|signature)=/i.test(value)) return fallback;
  return value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160) || fallback;
}
function rows(data, field, max) {
  const list = data?.[field];
  check(Array.isArray(list) && list.length <= max && integer(data.count)
    && list.length === (field === 'results' ? Math.min(data.count, 50) : data.count));
  check(list.every(row => row && typeof row === 'object' && !Array.isArray(row)));
  return list;
}
function unique(list) {
  const seen = new Set();
  for (let i = 0; i < list.length; i++) {
    const key = list[i].key;
    check(!seen.has(key));
    seen.add(key);
  }
  return list;
}

export function teamList(data, session) {
  return unique(rows(data, 'teams', 10000).map(t => {
    const account = id(t.account_id), team = id(t.team_id);
    check(integer(t.game_count));
    return { key: digest(JSON.stringify([session, account, team])), account, id: team,
      name: label(t.name, team), category: label(t.category, ''), games: t.game_count };
  }));
}

export function gameList(data, team) {
  // Studio also accepts the account ID as a team filter. Narrow its result to
  // the exact team; a workspace from a sibling team must never be selectable.
  const raw = rows(data, 'games', 10000);
  const out = [];
  for (let i = 0; i < raw.length; i++) {
    const g = raw[i];
    if (g.team_id !== team.id || g.account_id !== team.account) continue;
    const game = id(g.game_id), workspace = id(g.workspace_id);
    check(integer(g.videos_count));
    out.push({ key: digest(JSON.stringify([team.key, game, workspace])), id: game, workspace,
      name: label(g.name, game), kind: ['own', 'enemy', 'individual'].includes(g.kind) ? g.kind : 'other',
      videos: g.videos_count });
  }
  return unique(out);
}

export function verifyTarget(data, team, game) {
  check(data?.account_id === team.account && data.team_id === team.id
    && data.game_id === game.id && data.workspace_id === game.workspace);
}

export function videoView(data) {
  const videos = rows(data, 'videos', 200).map((v, i) => ({
    id: id(v.id), name: label(v.filename, '映像 ' + (i + 1)),
    seconds: seconds(v.duration_sec) ? v.duration_sec : null,
    bytes: integer(v.size_bytes) ? v.size_bytes : null,
    dimensions: integer(v.width) && integer(v.height) ? v.width + ' × ' + v.height : ''
  }));
  check(new Set(videos.map(v => v.id)).size === videos.length);
  return videos;
}

const phases = new Map([
  ['transition_to_counter', '攻撃への切替'], ['transition_to_recovery', '守備への切替'],
  ['build_up', 'ビルドアップ'], ['defensive_press', 'プレッシング'], ['pass_work', 'パスワーク']
]);
const outcomes = new Map([['attacking', '攻撃'], ['defending', '守備']]);
const plays = new Map([['open_play', 'インプレー'], ['set_play_fk', 'FK'], ['set_play_ck', 'CK']]);

export function eventView(data) {
  const items = rows(data, 'items', 10000).map(item => {
    const { start_sec: start, end_sec: end } = item.segment ?? {};
    check(seconds(start) && seconds(end) && end >= start);
    const { transition_type, outcome, play_type } = item.label ?? {};
    return { video: id(item.video?.id), start, end, phase: phases.get(transition_type) ?? 'その他',
      outcome: outcomes.get(outcome) ?? '', play: plays.get(play_type) ?? '' };
  });
  return { items, revision: integer(data.content_revision) ? data.content_revision : null };
}

function jobLabel(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,64}$/.test(value) && allowedText(value) ? value : '—';
}
function date(value) {
  if (typeof value === 'number' && value > 0) value = value < 1e11 ? value * 1000 : value;
  else if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d/.test(value)) return null;
  const time = new Date(value).getTime();
  return Number.isFinite(time) ? time : null;
}
export function resultView(data) {
  const jobs = rows(data, 'results', 50).map(job => ({
    kind: jobLabel(job.kind), status: jobLabel(job.status), created: date(job.created), finished: date(job.finished)
  }));
  return { count: data.count, jobs };
}

export function tally(items, field) {
  const counts = new Map();
  for (const item of items) {
    const name = item[field] || '未分類';
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count);
}

// This text is the only Studio attachment shared with Pi. It is built from
// numbers and a fixed vocabulary. Names, identifiers and comments stay local.
export function studioBrief(games) {
  const group = list => {
    let out = '';
    for (let i = 0; i < list.length; i++) {
      if (i > 0) out += '、';
      out += list[i].name + ' ' + list[i].count;
    }
    return out;
  };
  return [
    '### Strategy Navigator · dev の試合集計',
    '対象は選択順です。件数は登録済みの場面注釈に基づきます。得失点、試合全体の頻度、xG はこの集計からは判断できません。',
    ...games.map(({ game, events, history, totals }, i) => {
      const title = '試合 ' + (i + 1) + '　映像 ' + game.videos + ' 本　分析履歴 ' + (history ? history.count + ' 件' : '取得不可');
      if (!events) return '**' + title + '**\n\n注釈を取得できませんでした。';
      if (!events.items.length) return '**' + title + '**\n\n登録済みの注釈はありません。';
      return ['**' + title + '**', '- 注釈 ' + events.items.length + ' 件',
        '- 局面　' + group(totals.phases), '- 攻守　' + group(totals.outcomes), '- プレー　' + group(totals.plays)].join('\n');
    })
  ].join('\n\n');
}
