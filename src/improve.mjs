import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { bundledSkills, readBundledSkill } from './analysis-cli.mjs';

const rules = {
  missing_evidence: ['soccer-ownteam', '既存の結論ごとに、時刻付きの参照と集計対象を確かめる。欠けている場合は評価を保留する。'],
  opponent_scope_mismatch: ['soccer-opponent', '資料のチーム、年代、大会、シーズンを取得時と集約時に照合する。'],
  player_unconfirmed: ['soccer-player', '対象本人と強調トラックを場面ごとに分けて照合する。本人未確認の場面を保留する。'],
  stale_source: ['web-search', '公式資料の対象年度と取得時刻を確認し、要求と異なる年度の資料を保留する。'],
  inaccessible_source: ['web-fetch', '取得できた範囲を記録し、本文を取得できなかったページの判断を保留する。'],
  unsupported_evidence_review: [null, '自チーム、対戦相手、選手の分析に含まれる根拠を見直す。対象試合、時刻、分母、出典を確認し、判断できない項目を明示する。']
};
const hash = value => createHash('sha256').update(value).digest('hex');
const traceIdPattern = /^[0-9a-f]{32}$/;
export const candidateSchema = 'soccer-skill-candidate/v1';
export const improveUsage = [
  'tactixcore-code improve status [--playground PATH]',
  'tactixcore-code improve scan --observations FILE [--playground PATH]',
  'tactixcore-code improve export --candidate ID [--playground PATH]'
].join('\n  ');

export function collectCandidates(observations) {
  if (!Array.isArray(observations) || observations.length > 500) throw new Error('Invalid observations');
  const groups = new Map();
  for (const observation of observations) {
    if (typeof observation?.kind !== 'string' || !Object.hasOwn(rules, observation.kind)
      || typeof observation.trace_id !== 'string' || !traceIdPattern.test(observation.trace_id)
      || observation.reviewed !== true) throw new Error('Invalid reviewed observation');
    const [skill] = rules[observation.kind];
    if (observation.skill_id !== skill) throw new Error('Observation scope mismatch');
    if (!groups.has(observation.kind)) groups.set(observation.kind, new Set());
    groups.get(observation.kind).add(observation.trace_id);
  }
  return [...groups].flatMap(([kind, traceIds]) => {
    if (traceIds.size < 3) return [];
    const [skill, change] = rules[kind];
    const existing = skill !== null;
    const name = skill ?? 'soccer-evidence-review';
    const baseline = existing && bundledSkills.includes(name) ? readBundledSkill(name) : null;
    const baseHash = baseline ? hash(baseline) : null;
    const sources = [...traceIds].sort();
    const candidateId = hash(JSON.stringify({ kind, sources, baseHash }));
    const markdown = existing ? `${baseline.trimEnd()}\n\n${change}\n`
      : `---\nname: ${name}\ndescription: サッカー分析の根拠と対象範囲を点検する。\n---\n\n${change}\n`;
    return [{
      schema: 1, candidate_id: candidateId, skill: name, kind, mode: existing ? 'update' : 'new',
      baseline_sha256: baseHash, skill_sha256: hash(markdown), skill_markdown: markdown,
      source_trace_ids: sources, status: 'pending_independent_evaluation'
    }];
  });
}

function readJson(path, limit) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = fstatSync(fd);
    if (!before.isFile() || before.nlink !== 1 || before.size > limit) throw new Error('Invalid input');
    const bytes = Buffer.alloc(before.size + 1);
    let size = 0;
    while (size < bytes.length) {
      const n = readSync(fd, bytes, size, bytes.length - size, null);
      if (!n) break;
      size += n;
    }
    const after = fstatSync(fd);
    if (size !== before.size || after.size !== size || before.mtimeMs !== after.mtimeMs
      || before.ctimeMs !== after.ctimeMs) throw new Error('Input changed');
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)));
  } finally { closeSync(fd); }
}

// Rebuild from the distinct reviewed references and the currently installed Skill.
// A matching filename alone cannot prove the saved proposal is still current.
function loadCandidate(directory, id) {
  if (realpathSync(directory) !== directory) throw new Error('Unexpected proposal directory');
  const saved = readJson(join(directory, id + '.json'), 256 * 1024);
  if (typeof saved.kind !== 'string' || !Object.hasOwn(rules, saved.kind)
    || !Array.isArray(saved.source_trace_ids) || saved.source_trace_ids.length > 500) throw new Error('Invalid proposal');
  const [candidate] = collectCandidates(saved.source_trace_ids.map(trace_id => ({
    kind: saved.kind, skill_id: rules[saved.kind][0], trace_id, reviewed: true
  })));
  if (candidate?.candidate_id !== id || !isDeepStrictEqual(saved, candidate)) throw new Error('Stale proposal');
  return candidate;
}

function exportCandidate(candidate) {
  const { candidate_id, kind, skill, mode, baseline_sha256, skill_sha256, status } = candidate;
  return { schema: candidateSchema, candidate_id, kind, skill, mode, baseline_sha256, skill_sha256,
    evidence_count: candidate.source_trace_ids.length, status };
}

// Read-only views for the local ADE. Rebuild each proposal just as the CLI
// export does. Trace IDs and unverified JSON never leave the managed state.
export function reviewCandidates(root, id) {
  const state = join(root, '.local', 'autonomy');
  const directory = join(state, 'tactixcore-code-candidates');
  const result = { stopped: false, items: [], invalid: 0, truncated: false };
  if (!existsSync(state) && id === undefined) return result;
  if (realpathSync(state) !== state) throw new Error('Unexpected state');
  result.stopped = existsSync(join(state, 'STOP.json'));
  if (!existsSync(directory) && id === undefined) return result;
  if (realpathSync(directory) !== directory) throw new Error('Unexpected proposals');
  if (id !== undefined) {
    if (typeof id !== 'string' || !/^[a-f0-9]{64}$/.test(id)) throw new Error('Invalid proposal');
    const saved = loadCandidate(directory, id);
    return { summary: exportCandidate(saved), before: saved.baseline_sha256 ? readBundledSkill(saved.skill) : null,
      after: saved.skill_markdown };
  }
  const names = readdirSync(directory).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).sort();
  result.truncated = names.length > 100;
  for (const name of names.slice(0, 100)) {
    try { result.items.push(exportCandidate(loadCandidate(directory, name.slice(0, -5)))); }
    catch { result.invalid++; }
  }
  return result;
}

export function runImproveCommand(args, { env, out, err }) {
  const usage = 'Usage: ' + improveUsage;
  if (args.length === 1 && args[0] === '--help') { out(usage); return 0; }
  let values, positionals;
  try {
    const parsed = parseArgs({ args, allowPositionals: true, tokens: true,
      options: { playground: { type: 'string' }, observations: { type: 'string' }, candidate: { type: 'string' } } });
    ({ values, positionals } = parsed);
    let optCount = 0;
    for (let i = 0; i < parsed.tokens.length; i++) if (parsed.tokens[i].kind === 'option') optCount++;
    if (optCount !== Object.keys(values).length) throw new Error();
  } catch { err(usage); return 2; }
  const [action] = positionals;
  if (positionals.length !== 1 || !['status', 'scan', 'export'].includes(action)
    || (action === 'scan') !== (values.observations !== undefined) || values.observations === ''
    || (action === 'export') !== (values.candidate !== undefined)
    || (action === 'export' && !/^[0-9a-f]{64}$/.test(values.candidate))) {
    err(usage);
    return 2;
  }
  try {
    const root = realpathSync(values.playground ?? env.TACTIXCORE_PLAYGROUND);
    const state = join(root, '.local', 'autonomy');
    if (realpathSync(state) !== state) throw new Error('Unexpected managed state directory');
    const stopped = existsSync(join(state, 'STOP.json'));
    if (action === 'status') {
      out(JSON.stringify({ stopped, runner: 'playground autonomy.py', scheduled_by_this_cli: false }));
      return 0;
    }
    const directory = join(state, 'tactixcore-code-candidates');
    if (action === 'export') {
      out(JSON.stringify(exportCandidate(loadCandidate(directory, values.candidate))));
      return 0;
    }
    const candidates = collectCandidates(readJson(realpathSync(values.observations), 128 * 1024));
    if (candidates.length) {
      try { mkdirSync(directory, { mode: 0o700 }); }
      catch (cause) { if (cause.code !== 'EEXIST') throw cause; }
      if (realpathSync(directory) !== directory) throw new Error('Unexpected proposal directory');
      for (const candidate of candidates) {
        const file = join(directory, candidate.candidate_id + '.json');
        try {
          writeFileSync(file, JSON.stringify(candidate, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
        } catch (cause) {
          if (cause.code !== 'EEXIST') throw cause;
          loadCandidate(directory, candidate.candidate_id);
        }
      }
    }
    out(JSON.stringify({
      stopped, mode: 'scan_only',
      candidates: candidates.map(({ candidate_id, skill, status }) => ({ candidate_id, skill, status }))
    }));
    return 0;
  } catch {
    err(action === 'export' ? 'Candidate unavailable or out of date. Check the ID and rescan reviewed observations.'
      : 'Improvement scan failed. Check managed state, stored candidates and reviewed observations.');
    return 1;
  }
}
