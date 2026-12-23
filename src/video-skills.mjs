import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export const VIDEO_SKILL_SCHEMA = 'tactixcore-video-skill/v1';
const SKILL_ID_RE = /^[a-z0-9][a-z0-9-]{1,63}$/;
const SPORT_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const ALLOWED_MODES = new Set(['own', 'opponent', 'player', 'coach', 'custom']);
const ALLOWED_FIELDS = new Set(['teamName', 'ownKit', 'opponentName', 'opponentKit', 'playerName', 'playerKit']);
const ALLOWED_KINDS = new Set(['own', 'enemy', 'individual', 'other']);
const MAX_MANIFEST_BYTES = 16 * 1024;
const GENERIC_VIDEO_TERMS = ['動画', '映像', 'レポート', 'review', 'report'];

export const BUILTIN_VIDEO_SKILLS = Object.freeze([
  Object.freeze({
    id: 'own-team-match-review',
    sport: 'soccer',
    mode: 'own',
    outSkill: 'soccer-ownteam',
    reportFamily: 'own-team-match-review',
    label: '自チーム映像レビュー',
    shortLabel: '自チーム分析',
    defaultForKinds: Object.freeze(['own', 'other']),
    keywords: Object.freeze(['自チーム分析', 'own-team-match-review']),
    maxVideos: 1,
    requiredIds: Object.freeze(['team']),
    fields: Object.freeze(['teamName', 'ownKit', 'opponentName', 'opponentKit']),
    requiresRevision: false,
    builtin: true
  }),
  Object.freeze({
    id: 'opponent-scouting-gameplan',
    sport: 'soccer',
    mode: 'opponent',
    outSkill: 'opponent-scouting-gameplan',
    reportFamily: 'opponent-scouting-gameplan',
    label: '対戦相手スカウティング',
    shortLabel: '敵チーム分析・スカウティング',
    defaultForKinds: Object.freeze(['enemy']),
    keywords: Object.freeze(['敵チーム分析', '相手チーム分析', '相手分析', 'スカウティング', 'opponent-scouting-gameplan']),
    maxVideos: 3,
    requiredIds: Object.freeze(['team', 'opponent']),
    fields: Object.freeze(['teamName', 'ownKit', 'opponentName', 'opponentKit']),
    requiresRevision: false,
    builtin: true
  }),
  Object.freeze({
    id: 'player-individual-analysis',
    sport: 'soccer',
    mode: 'player',
    outSkill: 'soccer-player',
    reportFamily: 'player-individual-analysis',
    label: '選手個人映像分析',
    shortLabel: '選手個人分析',
    defaultForKinds: Object.freeze(['individual']),
    keywords: Object.freeze(['選手個人分析', '選手分析', '個人分析', 'player-individual-analysis']),
    maxVideos: 1,
    requiredIds: Object.freeze(['team', 'player']),
    fields: Object.freeze(['teamName', 'ownKit', 'opponentName', 'opponentKit', 'playerName', 'playerKit']),
    requiresRevision: false,
    builtin: true
  }),
  Object.freeze({
    id: 'coach-training-review',
    sport: 'soccer',
    mode: 'coach',
    outSkill: 'coach-training-review',
    reportFamily: 'coach-training-review',
    label: 'コーチ練習映像レビュー',
    shortLabel: 'コーチ練習レビュー',
    defaultForKinds: Object.freeze([]),
    keywords: Object.freeze(['コーチ練習', '練習レビュー', 'トレーニングレビュー', 'coach-training-review']),
    maxVideos: 1,
    requiredIds: Object.freeze(['team']),
    fields: Object.freeze(['teamName', 'ownKit']),
    requiresRevision: false,
    builtin: true
  })
]);

export const LEGACY_SKILL_ALIASES = Object.freeze({
  'soccer-ownteam': 'own-team-match-review',
  'soccer-player': 'player-individual-analysis'
});

export function isValidVideoSkillId(value) {
  return typeof value === 'string' && SKILL_ID_RE.test(value);
}

function safeSubFile(skillDirReal, relPath) {
  if (typeof relPath !== 'string' || !relPath.trim() || isAbsolute(relPath)) return undefined;
  const trimmed = relPath.trim();
  if (trimmed.includes('\0') || trimmed.split(/[\\/]/).includes('..')) return undefined;
  const full = resolve(skillDirReal, trimmed);
  let st;
  try { st = lstatSync(full); } catch { return undefined; }
  if (st.isSymbolicLink() || !st.isFile()) return undefined;
  let real;
  try { real = realpathSync(full); } catch { return undefined; }
  const rel = relative(skillDirReal, real);
  if (!rel || rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return undefined;
  return real;
}

function cleanLabel(value, maxLen) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function parseCustomManifest(dirName, dirPath) {
  let dirStat;
  try { dirStat = lstatSync(dirPath); } catch { return null; }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return null;
  const manifestPath = join(dirPath, 'skill.json');
  let st;
  try { st = lstatSync(manifestPath); } catch { return null; }
  if (st.isSymbolicLink() || !st.isFile() || st.size <= 0 || st.size > MAX_MANIFEST_BYTES) return null;
  let raw;
  try { raw = JSON.parse(readFileSync(manifestPath, 'utf8')); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (raw.schema !== undefined && raw.schema !== VIDEO_SKILL_SCHEMA) return null;
  const id = raw.id;
  if (!isValidVideoSkillId(id) || id !== dirName) return null;
  const label = cleanLabel(raw.label, 80);
  if (!label) return null;
  const shortLabel = cleanLabel(raw.shortLabel || label, 60) || label;
  const sport = typeof raw.sport === 'string' && SPORT_RE.test(raw.sport) ? raw.sport : 'general';
  const mode = typeof raw.mode === 'string' && ALLOWED_MODES.has(raw.mode) ? raw.mode : 'custom';
  const maxVideos = Number.isInteger(raw.maxVideos) ? Math.max(1, Math.min(3, raw.maxVideos)) : 1;
  const fields = Array.isArray(raw.fields)
    ? [...new Set(raw.fields.filter(f => typeof f === 'string' && ALLOWED_FIELDS.has(f)))]
    : ['teamName', 'ownKit', 'opponentName', 'opponentKit'];
  const defaultForKinds = Array.isArray(raw.defaultForKinds)
    ? [...new Set(raw.defaultForKinds.filter(k => typeof k === 'string' && ALLOWED_KINDS.has(k)))]
    : [];
  const keywords = Array.isArray(raw.keywords)
    ? [...new Set([id, ...raw.keywords.map(k => cleanLabel(k, 48)).filter(Boolean)])].slice(0, 12)
    : [id, label];
  const requiredIds = mode === 'opponent' ? ['team', 'opponent'] : ['team'];
  const dirReal = realpathSync(dirPath);
  const promptFile = safeSubFile(dirReal, raw.promptFile);
  const schemaFile = safeSubFile(dirReal, raw.schemaFile);
  const templateFile = safeSubFile(dirReal, raw.templateFile);
  return Object.freeze({
    id,
    sport,
    mode,
    outSkill: id,
    reportFamily: id,
    label,
    shortLabel,
    defaultForKinds: Object.freeze(defaultForKinds),
    keywords: Object.freeze(keywords),
    maxVideos,
    requiredIds: Object.freeze(requiredIds),
    fields: Object.freeze(fields),
    requiresRevision: false,
    builtin: false,
    ...(promptFile ? { promptFile } : {}),
    ...(schemaFile ? { schemaFile } : {}),
    ...(templateFile ? { templateFile } : {})
  });
}

const customSkillCache = new Map();

export function discoverCustomVideoSkills(playgroundRoot) {
  if (typeof playgroundRoot !== 'string' || !playgroundRoot) return [];
  const skillsRoot = join(playgroundRoot, '.agents', 'skills');
  if (!existsSync(skillsRoot)) { customSkillCache.delete(playgroundRoot); return []; }
  let rootStat;
  try { rootStat = lstatSync(skillsRoot); } catch { return []; }
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return [];
  const builtinIds = new Set(BUILTIN_VIDEO_SKILLS.map(s => s.id));
  let entries = [];
  try { entries = readdirSync(skillsRoot).sort(); } catch { return []; }
  const sigParts = [String(rootStat.mtimeMs)];
  const candidateDirs = [];
  for (let i = 0; i < entries.length; i++) {
    const name = entries[i];
    if (!isValidVideoSkillId(name) || builtinIds.has(name)) continue;
    const dirPath = join(skillsRoot, name);
    try {
      const ds = lstatSync(dirPath);
      const ms = lstatSync(join(dirPath, 'skill.json'));
      sigParts.push(`${name}:${ds.mtimeMs}:${ms.mtimeMs}:${ms.size}:${ms.ino}`);
      candidateDirs.push([name, dirPath]);
    } catch { /* missing or unreadable manifest */ }
  }
  const sig = sigParts.join('|');
  const cached = customSkillCache.get(playgroundRoot);
  if (cached && cached.sig === sig) return cached.items;
  const found = [];
  for (let i = 0; i < candidateDirs.length; i++) {
    const [name, dirPath] = candidateDirs[i];
    const skill = parseCustomManifest(name, dirPath);
    if (skill) found.push(skill);
    if (found.length >= 32) break;
  }
  if (customSkillCache.size >= 16) customSkillCache.delete(customSkillCache.keys().next().value);
  customSkillCache.set(playgroundRoot, { sig, items: found });
  return found;
}

export function loadVideoSkillRegistry({ playgroundRoot } = {}) {
  const custom = discoverCustomVideoSkills(playgroundRoot);
  const skills = [...BUILTIN_VIDEO_SKILLS, ...custom];
  const byId = new Map();
  const byAnyId = new Map();
  const outSkillIds = new Set();
  const skillNamesMap = {};
  for (let i = 0; i < skills.length; i++) {
    const s = skills[i];
    byId.set(s.id, s);
    byAnyId.set(s.id, s);
    outSkillIds.add(s.outSkill);
    skillNamesMap[s.id] = s.label;
  }
  for (const [alias, targetId] of Object.entries(LEGACY_SKILL_ALIASES)) {
    const target = byId.get(targetId);
    if (target) byAnyId.set(alias, target);
  }

  function resolveSkill(id) {
    return typeof id === 'string' ? (byAnyId.get(id) ?? null) : null;
  }

  function defaultSkillForKind(gameKind) {
    for (let i = 0; i < skills.length; i++) {
      if (skills[i].defaultForKinds.includes(gameKind)) return skills[i];
    }
    return byId.get('own-team-match-review');
  }

  function detectSkill(text, gameKind) {
    const lower = typeof text === 'string' ? text.toLowerCase() : '';
    // Prefer custom/longer specific keywords before generic fallback terms.
    let best = null;
    let bestLen = 0;
    for (let i = 0; i < skills.length; i++) {
      const s = skills[i];
      for (let j = 0; j < s.keywords.length; j++) {
        const kw = s.keywords[j].toLowerCase();
        if (kw && lower.includes(kw) && kw.length > bestLen) {
          best = s;
          bestLen = kw.length;
        }
      }
    }
    return (best ?? defaultSkillForKind(gameKind)).id;
  }

  function matchesVideoRequest(text) {
    if (typeof text !== 'string' || !text.trim()) return false;
    const lower = text.toLowerCase();
    for (let i = 0; i < skills.length; i++) {
      const kws = skills[i].keywords;
      for (let j = 0; j < kws.length; j++) {
        if (kws[j] && lower.includes(kws[j].toLowerCase())) return true;
      }
    }
    const hasMedia = lower.includes('動画') || lower.includes('映像');
    const hasGoal = lower.includes('分析') || lower.includes('レポート') || lower.includes('review') || lower.includes('report');
    if (hasMedia && hasGoal) return true;
    return false;
  }

  function matchesVideoPromptTool(text) {
    if (matchesVideoRequest(text)) return true;
    if (typeof text !== 'string') return false;
    const lower = text.toLowerCase();
    for (let i = 0; i < GENERIC_VIDEO_TERMS.length; i++) {
      if (lower.includes(GENERIC_VIDEO_TERMS[i])) return true;
    }
    return false;
  }

  const publicSkills = skills.map(s => ({
    id: s.id,
    sport: s.sport,
    mode: s.mode,
    label: s.label,
    shortLabel: s.shortLabel,
    defaultForKinds: [...s.defaultForKinds],
    fields: [...s.fields],
    maxVideos: s.maxVideos,
    requiredIds: [...s.requiredIds],
    custom: !s.builtin
  }));

  // Single authoritative summary of what a skill manifest declares without leaking local paths (hermes-agent #174349).
  function describeManifest(id) {
    const s = resolveSkill(id);
    if (!s) return null;
    return Object.freeze({
      id: s.id,
      sport: s.sport,
      mode: s.mode,
      label: s.label,
      shortLabel: s.shortLabel,
      maxVideos: s.maxVideos,
      requiredIds: [...s.requiredIds],
      fields: [...s.fields],
      custom: !s.builtin,
      hasPromptFile: Boolean(s.promptFile),
      hasSchemaFile: Boolean(s.schemaFile),
      hasTemplateFile: Boolean(s.templateFile)
    });
  }

  return {
    skills,
    byId,
    outSkillIds,
    skillNamesMap,
    publicSkills,
    resolveSkill,
    describeManifest,
    defaultSkillForKind,
    detectSkill,
    matchesVideoRequest,
    matchesVideoPromptTool
  };
}
