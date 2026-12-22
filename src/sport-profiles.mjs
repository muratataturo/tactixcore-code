import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';

export const SPORT_PROFILE_SCHEMA = 'tactixcore-sport-profile/v1';
const SPORT_ID_RE = /^[a-z0-9][a-z0-9-]{1,31}$/;
const HEX_COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;
const PATH_D_RE = /^[MLHVCSQTAZmlhvcsqtaz0-9.,+\-\s]+$/;
const MAX_MANIFEST_BYTES = 16 * 1024;
const MAX_CUSTOM_PROFILES = 32;
const MAX_MARKINGS = 64;

function cleanLabel(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function safeHex(value, fallback) {
  return typeof value === 'string' && HEX_COLOR_RE.test(value.trim()) ? value.trim() : fallback;
}

function safeNum(value, min, max, fallback) {
  return Number.isFinite(value) && value >= min && value <= max ? value : fallback;
}

function sanitizeMarking(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const stroke = raw.stroke === 'none' ? 'none' : safeHex(raw.stroke, undefined);
  const fill = raw.fill === 'none' ? 'none' : safeHex(raw.fill, undefined);
  const sw = raw.strokeWidth !== undefined ? safeNum(raw.strokeWidth, 0.2, 12, 1.8) : undefined;
  const op = raw.opacity !== undefined ? safeNum(raw.opacity, 0, 1, 1) : undefined;
  const base = {
    ...(stroke ? { stroke } : {}),
    ...(fill ? { fill } : {}),
    ...(sw !== undefined ? { strokeWidth: sw } : {}),
    ...(op !== undefined ? { opacity: op } : {})
  };
  if (raw.type === 'rect') {
    const x = safeNum(raw.x, -500, 1500, NaN);
    const y = safeNum(raw.y, -500, 1500, NaN);
    const w = safeNum(raw.width, 0, 1500, NaN);
    const h = safeNum(raw.height, 0, 1500, NaN);
    if (![x, y, w, h].every(Number.isFinite)) return null;
    const rx = raw.rx !== undefined ? safeNum(raw.rx, 0, 100, 0) : undefined;
    return Object.freeze({ type: 'rect', x, y, width: w, height: h, ...(rx !== undefined ? { rx } : {}), ...base });
  }
  if (raw.type === 'circle') {
    const cx = safeNum(raw.cx, -500, 1500, NaN);
    const cy = safeNum(raw.cy, -500, 1500, NaN);
    const r = safeNum(raw.r, 0, 800, NaN);
    if (![cx, cy, r].every(Number.isFinite)) return null;
    return Object.freeze({ type: 'circle', cx, cy, r, ...base });
  }
  if (raw.type === 'line') {
    const x1 = safeNum(raw.x1, -500, 1500, NaN);
    const y1 = safeNum(raw.y1, -500, 1500, NaN);
    const x2 = safeNum(raw.x2, -500, 1500, NaN);
    const y2 = safeNum(raw.y2, -500, 1500, NaN);
    if (![x1, y1, x2, y2].every(Number.isFinite)) return null;
    const dash = typeof raw.dash === 'string' && /^[0-9.\s]+$/.test(raw.dash.trim()) ? raw.dash.trim().slice(0, 24) : undefined;
    return Object.freeze({ type: 'line', x1, y1, x2, y2, ...(dash ? { dash } : {}), ...base });
  }
  if (raw.type === 'path') {
    if (typeof raw.d !== 'string' || !raw.d.trim() || raw.d.length > 600 || !PATH_D_RE.test(raw.d)) return null;
    return Object.freeze({ type: 'path', d: raw.d.trim(), ...base });
  }
  return null;
}

function sanitizeOutcomes(list, fallback) {
  if (!Array.isArray(list) || !list.length) return fallback;
  const out = [];
  const seen = new Set();
  for (let i = 0; i < list.length && out.length < 8; i++) {
    const item = list[i];
    if (!item || typeof item !== 'object') continue;
    const id = typeof item.id === 'string' ? item.id.trim() : '';
    const label = cleanLabel(item.label, 24);
    if (!/^[a-z][a-z0-9_-]{0,23}$/.test(id) || !label || seen.has(id)) continue;
    seen.add(id);
    const tone = ['gold', 'mint', 'neutral'].includes(item.tone) ? item.tone : 'neutral';
    out.push(Object.freeze({
      id,
      label,
      tone,
      isScore: item.isScore === true,
      isTarget: item.isTarget === true || item.isScore === true
    }));
  }
  return out.length ? Object.freeze(out) : fallback;
}

function sanitizePeriods(list, fallback) {
  if (!Array.isArray(list) || !list.length) return fallback;
  const out = list.slice(0, 8).map(p => cleanLabel(p, 16)).filter(Boolean);
  return out.length ? Object.freeze(out) : fallback;
}

export const BUILTIN_SPORT_PROFILES = Object.freeze([
  Object.freeze({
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
    fieldBox: Object.freeze({ x: 24, y: 16, width: 660, height: 428 }),
    halfViewBox: '340 -9 367 468',
    meters: Object.freeze({ width: 105, height: 68 }),
    coordMax: Object.freeze({ x: 100, y: 100 }),
    periods: Object.freeze(['前半', '後半']),
    periodSplitMinute: 45,
    outcomes: Object.freeze([
      Object.freeze({ id: 'goal', label: 'ゴール', tone: 'gold', isScore: true, isTarget: true }),
      Object.freeze({ id: 'saved', label: 'セーブ', tone: 'mint', isScore: false, isTarget: true }),
      Object.freeze({ id: 'blocked', label: 'ブロック', tone: 'neutral', isScore: false, isTarget: false }),
      Object.freeze({ id: 'off', label: '枠外', tone: 'neutral', isScore: false, isTarget: false })
    ]),
    markings: Object.freeze([]),
    builtin: true
  }),
  Object.freeze({
    id: 'basketball',
    label: 'バスケットボール',
    surfaceLabel: 'コート',
    title: 'ショットチャート',
    eventLabel: 'ショット',
    metricLabel: 'xPTS',
    metricTotalLabel: '合計 xPTS',
    metricUnit: 'xPTS',
    curveLabel: 'xPTS 推移',
    backLabel: 'コートに戻す',
    zoomLabel: 'ハーフコート拡大',
    fullLabel: 'コート全体を表示',
    annotateLabel: 'コートに注釈を描く',
    annotateTitle: 'コート図に注釈を描く',
    attackLabel: '攻撃方向',
    directionAria: 'ショット位置。右向きに攻撃',
    bg: '#5c3b21',
    lineColor: '#fae9d2',
    width: 708,
    height: 396,
    fieldBox: Object.freeze({ x: 24, y: 16, width: 660, height: 364 }),
    halfViewBox: '354 -6 354 408',
    meters: Object.freeze({ width: 28, height: 15 }),
    coordMax: Object.freeze({ x: 100, y: 100 }),
    periods: Object.freeze(['Q1', 'Q2', 'Q3', 'Q4']),
    periodSplitMinute: 10,
    outcomes: Object.freeze([
      Object.freeze({ id: 'made', label: '成功', tone: 'gold', isScore: true, isTarget: true }),
      Object.freeze({ id: 'missed', label: 'ミス', tone: 'neutral', isScore: false, isTarget: true }),
      Object.freeze({ id: 'blocked', label: 'ブロック', tone: 'neutral', isScore: false, isTarget: false }),
      Object.freeze({ id: 'foul', label: 'ファウル', tone: 'mint', isScore: false, isTarget: false })
    ]),
    markings: Object.freeze([
      Object.freeze({ type: 'rect', x: 24, y: 16, width: 660, height: 364 }),
      Object.freeze({ type: 'line', x1: 354, y1: 16, x2: 354, y2: 380 }),
      Object.freeze({ type: 'circle', cx: 354, cy: 198, r: 44 }),
      Object.freeze({ type: 'rect', x: 24, y: 138, width: 136, height: 120 }),
      Object.freeze({ type: 'circle', cx: 160, cy: 198, r: 44 }),
      Object.freeze({ type: 'circle', cx: 61, cy: 198, r: 7 }),
      Object.freeze({ type: 'path', d: 'M24 38H94A160 160 0 0 1 94 358H24' }),
      Object.freeze({ type: 'rect', x: 548, y: 138, width: 136, height: 120 }),
      Object.freeze({ type: 'circle', cx: 548, cy: 198, r: 44 }),
      Object.freeze({ type: 'circle', cx: 647, cy: 198, r: 7 }),
      Object.freeze({ type: 'path', d: 'M684 38H614A160 160 0 0 0 614 358H684' })
    ]),
    builtin: true
  }),
  Object.freeze({
    id: 'futsal',
    label: 'フットサル',
    surfaceLabel: 'コート',
    title: 'シュートマップ',
    eventLabel: 'シュート',
    metricLabel: 'xG',
    metricTotalLabel: '合計 xG',
    metricUnit: 'xG',
    curveLabel: 'xG 推移',
    backLabel: 'コートに戻す',
    zoomLabel: '攻撃側を拡大',
    fullLabel: 'コート全体を表示',
    annotateLabel: 'コートに注釈を描く',
    annotateTitle: 'コート図に注釈を描く',
    attackLabel: '攻撃方向',
    directionAria: 'シュート位置。右向きに攻撃',
    bg: '#184552',
    lineColor: '#e2f5fb',
    width: 708,
    height: 372,
    fieldBox: Object.freeze({ x: 24, y: 16, width: 660, height: 340 }),
    halfViewBox: '354 -6 354 384',
    meters: Object.freeze({ width: 40, height: 20 }),
    coordMax: Object.freeze({ x: 100, y: 100 }),
    periods: Object.freeze(['前半', '後半']),
    periodSplitMinute: 20,
    outcomes: Object.freeze([
      Object.freeze({ id: 'goal', label: 'ゴール', tone: 'gold', isScore: true, isTarget: true }),
      Object.freeze({ id: 'saved', label: 'セーブ', tone: 'mint', isScore: false, isTarget: true }),
      Object.freeze({ id: 'blocked', label: 'ブロック', tone: 'neutral', isScore: false, isTarget: false }),
      Object.freeze({ id: 'off', label: '枠外', tone: 'neutral', isScore: false, isTarget: false })
    ]),
    markings: Object.freeze([
      Object.freeze({ type: 'rect', x: 24, y: 16, width: 660, height: 340 }),
      Object.freeze({ type: 'line', x1: 354, y1: 16, x2: 354, y2: 356 }),
      Object.freeze({ type: 'circle', cx: 354, cy: 186, r: 48 }),
      Object.freeze({ type: 'path', d: 'M24 62A100 100 0 0 1 124 162V210A100 100 0 0 1 24 310' }),
      Object.freeze({ type: 'circle', cx: 123, cy: 186, r: 2.8, fill: '#e2f5fb' }),
      Object.freeze({ type: 'circle', cx: 189, cy: 186, r: 2.8, fill: '#e2f5fb' }),
      Object.freeze({ type: 'path', d: 'M684 62A100 100 0 0 0 584 162V210A100 100 0 0 0 684 310' }),
      Object.freeze({ type: 'circle', cx: 585, cy: 186, r: 2.8, fill: '#e2f5fb' }),
      Object.freeze({ type: 'circle', cx: 519, cy: 186, r: 2.8, fill: '#e2f5fb' })
    ]),
    builtin: true
  }),
  Object.freeze({
    id: 'volleyball',
    label: 'バレーボール',
    surfaceLabel: 'コート',
    title: 'アタック / サーブマップ',
    eventLabel: 'プレー',
    metricLabel: '効果',
    metricTotalLabel: '合計効果',
    metricUnit: 'pt',
    curveLabel: '効果推移',
    backLabel: 'コートに戻す',
    zoomLabel: '相手コート拡大',
    fullLabel: 'コート全体を表示',
    annotateLabel: 'コートに注釈を描く',
    annotateTitle: 'コート図に注釈を描く',
    attackLabel: '攻撃方向',
    directionAria: 'プレー位置。右向きに攻撃',
    bg: '#244c6b',
    lineColor: '#f8fafc',
    width: 708,
    height: 372,
    fieldBox: Object.freeze({ x: 24, y: 16, width: 660, height: 340 }),
    halfViewBox: '354 -6 354 384',
    meters: Object.freeze({ width: 18, height: 9 }),
    coordMax: Object.freeze({ x: 100, y: 100 }),
    periods: Object.freeze(['Set 1', 'Set 2', 'Set 3']),
    periodSplitMinute: 25,
    outcomes: Object.freeze([
      Object.freeze({ id: 'kill', label: '得点', tone: 'gold', isScore: true, isTarget: true }),
      Object.freeze({ id: 'dig', label: '継続', tone: 'mint', isScore: false, isTarget: true }),
      Object.freeze({ id: 'block', label: 'ブロック', tone: 'neutral', isScore: false, isTarget: false }),
      Object.freeze({ id: 'error', label: 'ミス', tone: 'neutral', isScore: false, isTarget: false })
    ]),
    markings: Object.freeze([
      Object.freeze({ type: 'rect', x: 24, y: 16, width: 660, height: 340 }),
      Object.freeze({ type: 'line', x1: 354, y1: 10, x2: 354, y2: 362, strokeWidth: 3.6 }),
      Object.freeze({ type: 'line', x1: 244, y1: 16, x2: 244, y2: 356, dash: '6 5' }),
      Object.freeze({ type: 'line', x1: 464, y1: 16, x2: 464, y2: 356, dash: '6 5' })
    ]),
    builtin: true
  }),
  Object.freeze({
    id: 'general',
    label: '汎用スポーツ',
    surfaceLabel: 'フィールド',
    title: 'イベントマップ',
    eventLabel: 'イベント',
    metricLabel: 'スコア',
    metricTotalLabel: '合計スコア',
    metricUnit: 'pt',
    curveLabel: 'スコア推移',
    backLabel: '図に戻す',
    zoomLabel: '右半分を拡大',
    fullLabel: '全体を表示',
    annotateLabel: 'フィールドに注釈を描く',
    annotateTitle: 'フィールド図に注釈を描く',
    attackLabel: '進行方向',
    directionAria: 'イベント位置。右向きに進行',
    bg: '#1f363d',
    lineColor: '#d7ebe6',
    width: 708,
    height: 420,
    fieldBox: Object.freeze({ x: 24, y: 16, width: 660, height: 388 }),
    halfViewBox: '354 -6 354 432',
    meters: Object.freeze({ width: 100, height: 60 }),
    coordMax: Object.freeze({ x: 100, y: 100 }),
    periods: Object.freeze(['前半', '後半']),
    periodSplitMinute: 30,
    outcomes: Object.freeze([
      Object.freeze({ id: 'success', label: '成功', tone: 'gold', isScore: true, isTarget: true }),
      Object.freeze({ id: 'attempt', label: '試行', tone: 'mint', isScore: false, isTarget: true }),
      Object.freeze({ id: 'blocked', label: '阻止', tone: 'neutral', isScore: false, isTarget: false }),
      Object.freeze({ id: 'miss', label: '失敗', tone: 'neutral', isScore: false, isTarget: false })
    ]),
    markings: Object.freeze([
      Object.freeze({ type: 'rect', x: 24, y: 16, width: 660, height: 388 }),
      Object.freeze({ type: 'line', x1: 354, y1: 16, x2: 354, y2: 404 }),
      Object.freeze({ type: 'line', x1: 189, y1: 16, x2: 189, y2: 404, dash: '5 6', opacity: 0.45 }),
      Object.freeze({ type: 'line', x1: 519, y1: 16, x2: 519, y2: 404, dash: '5 6', opacity: 0.45 }),
      Object.freeze({ type: 'line', x1: 24, y1: 210, x2: 684, y2: 210, dash: '5 6', opacity: 0.4 })
    ]),
    builtin: true
  })
]);

export function isValidSportId(value) {
  return typeof value === 'string' && SPORT_ID_RE.test(value);
}

function parseCustomSportManifest(dirName, dirPath) {
  let dirStat;
  try { dirStat = lstatSync(dirPath); } catch { return null; }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
  const manifestPath = join(dirPath, 'sport.json');
  let st;
  try { st = lstatSync(manifestPath); } catch { return null; }
  if (st.isSymbolicLink() || !st.isFile() || st.size <= 0 || st.size > MAX_MANIFEST_BYTES) return null;
  let raw;
  try { raw = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.schema !== undefined && raw.schema !== SPORT_PROFILE_SCHEMA) return null;
  if (!isValidSportId(raw.id) || raw.id !== dirName) return null;
  const label = cleanLabel(raw.label, 40);
  if (!label) return null;
  const fallback = BUILTIN_SPORT_PROFILES.find(p => p.id === 'general');
  const width = Math.round(safeNum(raw.width, 320, 1200, 708));
  const height = Math.round(safeNum(raw.height, 240, 900, 420));
  const padX = 24;
  const padY = 16;
  const rawBox = raw.fieldBox && typeof raw.fieldBox === 'object' ? raw.fieldBox : {};
  const bx = safeNum(rawBox.x, 0, width - 40, padX);
  const by = safeNum(rawBox.y, 0, height - 40, padY);
  const bw = safeNum(rawBox.width, 40, width - bx, width - padX * 2);
  const bh = safeNum(rawBox.height, 40, height - by, height - padY * 2);
  const halfX = Math.floor(width / 2);
  const surfaceLabel = cleanLabel(raw.surfaceLabel || 'コート', 20) || 'コート';
  const metricLabel = cleanLabel(raw.metricLabel || 'スコア', 16) || 'スコア';
  const markings = Array.isArray(raw.markings)
    ? raw.markings.slice(0, MAX_MARKINGS).map(sanitizeMarking).filter(Boolean)
    : [];
  const rawMeters = raw.meters && typeof raw.meters === 'object' ? raw.meters : {};
  const rawCoord = raw.coordMax && typeof raw.coordMax === 'object' ? raw.coordMax : {};
  const manifestReal = realpathSync(manifestPath);
  return Object.freeze({
    id: raw.id,
    label,
    surfaceLabel,
    title: cleanLabel(raw.title || (label + 'マップ'), 40) || (label + 'マップ'),
    eventLabel: cleanLabel(raw.eventLabel || 'イベント', 20) || 'イベント',
    metricLabel,
    metricTotalLabel: cleanLabel(raw.metricTotalLabel || ('合計 ' + metricLabel), 24) || ('合計 ' + metricLabel),
    metricUnit: cleanLabel(raw.metricUnit || metricLabel, 12) || metricLabel,
    curveLabel: cleanLabel(raw.curveLabel || (metricLabel + ' 推移'), 24) || (metricLabel + ' 推移'),
    backLabel: cleanLabel(raw.backLabel || (surfaceLabel + 'に戻す'), 24) || (surfaceLabel + 'に戻す'),
    zoomLabel: cleanLabel(raw.zoomLabel || '攻撃側を拡大', 24) || '攻撃側を拡大',
    fullLabel: cleanLabel(raw.fullLabel || (surfaceLabel + '全体を表示'), 24) || (surfaceLabel + '全体を表示'),
    annotateLabel: cleanLabel(raw.annotateLabel || (surfaceLabel + 'に注釈を描く'), 28) || (surfaceLabel + 'に注釈を描く'),
    annotateTitle: cleanLabel(raw.annotateTitle || (surfaceLabel + '図に注釈を描く'), 28) || (surfaceLabel + '図に注釈を描く'),
    attackLabel: cleanLabel(raw.attackLabel || '攻撃方向', 16) || '攻撃方向',
    directionAria: cleanLabel(raw.directionAria || 'イベント位置。右向きに攻撃', 48) || 'イベント位置。右向きに攻撃',
    bg: safeHex(raw.bg, fallback.bg),
    lineColor: safeHex(raw.lineColor, fallback.lineColor),
    width,
    height,
    fieldBox: Object.freeze({ x: bx, y: by, width: bw, height: bh }),
    halfViewBox: `${halfX} -6 ${width - halfX} ${height + 12}`,
    meters: Object.freeze({
      width: safeNum(rawMeters.width, 1, 500, 100),
      height: safeNum(rawMeters.height, 1, 500, 60)
    }),
    coordMax: Object.freeze({
      x: safeNum(rawCoord.x, 1, 10000, 100),
      y: safeNum(rawCoord.y, 1, 10000, 100)
    }),
    periods: sanitizePeriods(raw.periods, fallback.periods),
    periodSplitMinute: Math.round(safeNum(raw.periodSplitMinute, 1, 180, 30)),
    outcomes: sanitizeOutcomes(raw.outcomes, fallback.outcomes),
    markings: Object.freeze(markings.length ? markings : [
      Object.freeze({ type: 'rect', x: bx, y: by, width: bw, height: bh }),
      Object.freeze({ type: 'line', x1: bx + bw / 2, y1: by, x2: bx + bw / 2, y2: by + bh })
    ]),
    profileFile: manifestReal,
    builtin: false
  });
}

const customSportCache = new Map();

export function discoverCustomSportProfiles(playgroundRoot) {
  if (typeof playgroundRoot !== 'string' || !playgroundRoot) return [];
  const sportsRoot = join(playgroundRoot, '.agents', 'sports');
  if (!existsSync(sportsRoot)) { customSportCache.delete(playgroundRoot); return []; }
  let rootStat;
  try { rootStat = lstatSync(sportsRoot); } catch { return []; }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return [];
  const builtinIds = new Set(BUILTIN_SPORT_PROFILES.map(p => p.id));
  let entries = [];
  try { entries = readdirSync(sportsRoot).sort(); } catch { return []; }
  const sigParts = [String(rootStat.mtimeMs)];
  const candidateDirs = [];
  for (let i = 0; i < entries.length; i++) {
    const name = entries[i];
    if (!isValidSportId(name) || builtinIds.has(name)) continue;
    const dirPath = join(sportsRoot, name);
    try {
      const ds = lstatSync(dirPath);
      const ms = lstatSync(join(dirPath, 'sport.json'));
      sigParts.push(`${name}:${ds.mtimeMs}:${ms.mtimeMs}:${ms.size}:${ms.ino}`);
      candidateDirs.push([name, dirPath]);
    } catch { /* missing or unreadable manifest */ }
  }
  const sig = sigParts.join('|');
  const cached = customSportCache.get(playgroundRoot);
  if (cached && cached.sig === sig) return cached.items;
  const found = [];
  for (let i = 0; i < candidateDirs.length; i++) {
    const [name, dirPath] = candidateDirs[i];
    const profile = parseCustomSportManifest(name, dirPath);
    if (profile) found.push(profile);
    if (found.length >= MAX_CUSTOM_PROFILES) break;
  }
  if (customSportCache.size >= 16) customSportCache.delete(customSportCache.keys().next().value);
  customSportCache.set(playgroundRoot, { sig, items: found });
  return found;
}

export function loadSportProfileRegistry({ playgroundRoot } = {}) {
  const custom = discoverCustomSportProfiles(playgroundRoot);
  const profiles = [...BUILTIN_SPORT_PROFILES, ...custom];
  const byId = new Map();
  for (let i = 0; i < profiles.length; i++) byId.set(profiles[i].id, profiles[i]);

  function resolve(sportId) {
    if (typeof sportId === 'string' && byId.has(sportId)) return byId.get(sportId);
    return byId.get('soccer');
  }

  function resolveOrGeneral(sportId) {
    if (typeof sportId === 'string' && byId.has(sportId)) return byId.get(sportId);
    return byId.get('general');
  }

  const publicProfiles = profiles.map(p => {
    const { profileFile: _omit, ...pub } = p;
    return pub;
  });

  // Single authoritative summary of what a sport profile declares without leaking local paths (hermes-agent #174349).
  function describeProfile(id) {
    const p = resolveOrGeneral(id);
    return Object.freeze({
      id: p.id,
      label: p.label,
      surfaceLabel: p.surfaceLabel,
      periods: [...p.periods],
      coordMax: { ...p.coordMax },
      meters: { ...p.meters },
      outcomes: p.outcomes.map(o => ({ ...o })),
      custom: !p.builtin,
      hasCustomFile: Boolean(p.profileFile)
    });
  }

  return { profiles, byId, publicProfiles, resolve, resolveOrGeneral, describeProfile };
}
