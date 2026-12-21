import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join, sep } from 'node:path';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { digest, isDigest, planDigest, verifiedSchema } from './analysis-plan.mjs';
import { isValidVideoSkillId } from './video-skills.mjs';

export const reportsUsage = 'tactixcore-code reports verify --directory DIR [--expected-run-sha256 HEX]';
const runName = 'tactixcore-run.json';

class ReportError extends Error {}
function requireCheck(ok, code = 'INVALID_REPORT') {
  if (!ok) throw new ReportError(code);
}

// Only the metadata is buffered. Read each artifact through one open file
// handle and reject path changes or edits observed during the read.
async function measure(directory, name, metadata = false) {
  const parts = name.split(sep);
  requireCheck(!isAbsolute(name) && parts.every(part => part && part !== '.' && part !== '..' && !part.includes('\\')));
  let path = directory;
  for (const part of parts.slice(0, -1)) {
    path = join(path, part);
    requireCheck((await lstat(path)).isDirectory(), 'UNSAFE_REPORT_PATH');
  }
  path = join(path, parts.at(-1));
  requireCheck((await lstat(path)).isFile() && await realpath(path) === path, 'UNSAFE_REPORT_PATH');
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    requireCheck(stat.isFile() && stat.nlink === 1 && stat.size > 0 && (!metadata || stat.size <= 65536), 'INVALID_REPORT_FILE');
    const hash = createHash('sha256');
    const buffer = Buffer.allocUnsafe(Math.min(stat.size, 256 * 1024));
    for (let offset = 0; offset < stat.size;) {
      const start = metadata ? offset : 0;
      const { bytesRead } = await file.read(buffer, start, Math.min(buffer.length, stat.size - offset), offset);
      requireCheck(bytesRead > 0, 'REPORT_CHANGED');
      hash.update(buffer.subarray(start, start + bytesRead));
      offset += bytesRead;
    }
    const after = await lstat(path);
    requireCheck(['dev', 'ino', 'nlink', 'size', 'mtimeMs', 'ctimeMs'].every(key => stat[key] === after[key])
      && await realpath(path) === path, 'REPORT_CHANGED');
    return { hash: hash.digest('hex'), ...(metadata && { data: JSON.parse(buffer.toString('utf8')) }) };
  } finally { await file.close(); }
}

export async function artifactDigest(directory, name) {
  return (await measure(directory, name)).hash;
}

function manifestFor(run, runHash) {
  return {
    schema: 'tactixcore-code-report/v1', status: 'complete', team_id: run.team_id, match_id: run.match_id,
    outputs: [run.report, run.evidence, runName], run_sha256: runHash
  };
}

export function encodeReport(run) {
  const bytes = JSON.stringify(run, null, 2) + '\n';
  const runHash = digest(bytes);
  return { bytes, runHash, manifest: JSON.stringify(manifestFor(run, runHash)) + '\n' };
}

function checkRecord(run) {
  const { schema, status, skill_version, run_id, trace_id, report, evidence, report_sha256, evidence_sha256,
    unverified, plan_sha256, ...fields } = run;
  const id = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(value);
  const { team_id, match_id, game_ids, skill_id, opponent_id, player_id, runner, coverage } = fields;
  const scouting = skill_id === 'opponent-scouting-gameplan';
  const customVertex = runner === 'vertex' && isValidVideoSkillId(skill_id)
    && !['soccer-ownteam', 'soccer-opponent', 'soccer-player', 'coach-training-review'].includes(skill_id);
  const revision = fields.skill_revision;
  if ((scouting && runner !== 'vertex') || coverage === 'comprehensive-review') {
    requireCheck(revision && Object.keys(revision).length === 5
      && [revision.definition_sha256, revision.template_sha256].every(isDigest)
      && [revision.definition_source, revision.template_source, revision.entrypoint_source]
        .every(value => ['bundled', 'playground'].includes(value)));
  } else requireCheck(revision === undefined);
  const planKeys = ['code_version', 'skill_id', 'team_id', 'match_id', 'game_ids', 'opponent_id', 'player_id',
    'runner', 'coverage', 'manifest_sha256', 'engine_entrypoint_sha256', 'skill_revision', 'bindings_sha256'];
  requireCheck(Object.keys(fields).every(key => planKeys.includes(key)));
  requireCheck(schema === 1 && status === 'completed' && skill_version === '1' && Array.isArray(unverified)
    && typeof run_id === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(run_id)
    && typeof trace_id === 'string' && /^[a-f0-9]{32}$/.test(trace_id)
    && typeof fields.code_version === 'string' && /^\d+\.\d+\.\d+$/.test(fields.code_version)
    && [fields.manifest_sha256, fields.engine_entrypoint_sha256, fields.bindings_sha256, report_sha256, evidence_sha256].every(isDigest));
  requireCheck(id(team_id) && id(match_id) && Array.isArray(game_ids) && game_ids.length > 0 && game_ids.length <= 3
    && game_ids.every(id) && new Set(game_ids).size === game_ids.length && (scouting || isDeepStrictEqual(game_ids, [match_id]))
    && (scouting || skill_id === 'soccer-opponent' ? id(opponent_id) : (customVertex ? (opponent_id === undefined || id(opponent_id)) : opponent_id === undefined))
    && (skill_id === 'soccer-player' ? id(player_id) : (customVertex ? (player_id === undefined || id(player_id)) : player_id === undefined)));
  // Limit reads to the native filenames for this adapter, even if a local
  // manifest and its checksum have both been rewritten.
  if (scouting || runner === 'antigravity' || runner === 'vertex') {
    requireCheck(scouting
      ? (runner === 'vertex'
        ? /^vertex-gemini-[a-z0-9.-]+-(?:minimal|low|medium|high)$/.test(coverage ?? '')
        : runner === 'workspace-skill' && coverage === 'opponent-scouting')
      : runner === 'vertex' ? (['soccer-ownteam', 'soccer-opponent', 'soccer-player', 'coach-training-review'].includes(skill_id) || isValidVideoSkillId(skill_id))
        && /^vertex-gemini-[a-z0-9.-]+-(?:minimal|low|medium|high)$/.test(coverage ?? '')
      : skill_id === 'soccer-ownteam' && ['sampled-video', 'comprehensive-review'].includes(coverage));
    requireCheck(report === join('engine', 'index.html') && evidence === join('engine', 'evidence.json'));
  } else {
    requireCheck(runner === undefined && coverage === undefined);
    if (skill_id === 'soccer-ownteam') {
      const base = join('engine', match_id + '_v001');
      requireCheck(report === join(base, 'report.html') && evidence === join(base, 'evidence.json'));
    } else if (skill_id === 'soccer-opponent') {
      requireCheck(['report.html', 'enemy-report.html'].some(name => report === join('engine', name))
        && evidence === join('engine', 'analysis.json'));
    } else {
      requireCheck(skill_id === 'soccer-player' && report === join('engine', 'index.html') && evidence === join('engine', 'manifest.json'));
    }
  }
  requireCheck(plan_sha256 === planDigest(fields), 'PLAN_DIGEST_MISMATCH');
}

export async function verifyReport(directory, expected) {
  const root = await realpath(directory);
  const { data: manifest } = await measure(root, 'manifest.json', true);
  requireCheck(manifest?.schema === 'tactixcore-code-report/v1', 'INVALID_MANIFEST');
  requireCheck(Object.hasOwn(manifest, 'run_sha256'), 'LEGACY_REPORT_MISSING_DIGESTS');
  const { hash, data: run } = await measure(root, runName, true);
  requireCheck(hash === manifest.run_sha256 && (expected === undefined || hash === expected), 'RUN_DIGEST_MISMATCH');
  checkRecord(run);
  requireCheck(isDeepStrictEqual(manifest, manifestFor(run, hash)), 'MANIFEST_MISMATCH');
  requireCheck(await artifactDigest(root, run.report) === run.report_sha256, 'REPORT_DIGEST_MISMATCH');
  requireCheck(await artifactDigest(root, run.evidence) === run.evidence_sha256, 'EVIDENCE_DIGEST_MISMATCH');
  return {
    schema: verifiedSchema, status: 'verified', pinned: expected !== undefined,
    code_version: run.code_version, skill_id: run.skill_id, run_id: run.run_id,
    plan_sha256: run.plan_sha256, run_sha256: hash, report_sha256: run.report_sha256, evidence_sha256: run.evidence_sha256
  };
}

export async function runReportsCommand(args, { out, err }) {
  let values;
  try {
    if (args[0] !== 'verify') throw new Error();
    const string = { type: 'string' };
    const parsed = parseArgs({ args: args.slice(1), tokens: true, options: { directory: string, 'expected-run-sha256': string } });
    values = parsed.values;
    if (!values.directory?.trim() || parsed.tokens.length !== Object.keys(values).length
      || (values['expected-run-sha256'] !== undefined && !isDigest(values['expected-run-sha256']))) throw new Error();
  } catch {
    err('Usage: ' + reportsUsage);
    return 2;
  }
  try {
    out(JSON.stringify(await verifyReport(values.directory, values['expected-run-sha256'])));
    return 0;
  } catch (error) {
    err('Report verification failed (' + (error instanceof ReportError ? error.message : 'UNREADABLE_REPORT') + ')');
    return 1;
  }
}
