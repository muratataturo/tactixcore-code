import { createHash } from 'node:crypto';
import pkg from '../package.json' with { type: 'json' };

export const planSchema = 'soccer-analysis-plan/v1';
export const verifiedSchema = 'soccer-verified-report/v1';
export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export const isDigest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

// Hash a fixed projection. Each invocation has a fresh run ID and may reserve
// a different output generation, even for an identical analysis.
export function planDigest(fields) {
  if (fields.coverage === 'sampled-video') return null;
  return digest(JSON.stringify({ schema: planSchema, ...fields }));
}

export function describePlan(plan) {
  const fields = {
    code_version: pkg.version, skill_id: plan.skill, team_id: plan.team,
    match_id: plan.game, game_ids: plan.gameIds ?? [plan.game],
    ...(plan.opponent && { opponent_id: plan.opponent }),
    ...(plan.player && { player_id: plan.player }),
    ...(plan.runner && { runner: plan.runner, coverage: plan.coverage }),
    manifest_sha256: plan.manifestSha256, engine_entrypoint_sha256: plan.engineEntrypointSha256,
    ...(plan.skillRevision && { skill_revision: plan.skillRevision }),
    // Bind the selected working directory, engine, input paths and reviewed
    // metadata without printing private argv or the contents of a bundle.
    bindings_sha256: digest(JSON.stringify([plan.root, plan.engine, plan.python, plan.args, plan.reviewSha256]))
  };
  return { ...fields, plan_sha256: planDigest(fields) };
}

export function checkPlan(plan, expected) {
  const fields = describePlan(plan);
  if (expected !== undefined && (!isDigest(expected) || expected !== fields.plan_sha256)) {
    throw new Error('Analysis plan does not match. Review a new --dry-run before starting');
  }
  return fields;
}
