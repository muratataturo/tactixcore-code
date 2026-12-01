import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { analysisSkills, executeAnalysis, readWorkspaceSkill, planAnalysis } from './analysis.mjs';

const help = [
  'Usage: tactixcore-code run own-team-match-review --team-id ID --video URL_OR_MP4',
  '       [--playground PATH] [--review-bundle DIR] [--sample --allow-antigravity-media] [--team-name NAME] [--own-kit DESCRIPTION] [--dry-run]',
  '       tactixcore-code run opponent-scouting-gameplan --team-id ID --opponent ID --video SOURCE [--video SOURCE ...]',
  '       [--playground PATH] [--review-bundle DIR] [--dry-run]',
  '       tactixcore-code run SKILL --playground PATH --team ID --game ID --input FILE [--runner adk|antigravity] [--dry-run]'
].join('\n');
const ownTeamSkill = 'own-team-match-review';
export const bundledSkills = [...Object.keys(analysisSkills), ownTeamSkill, 'opponent-scouting-gameplan', 'web-search', 'web-fetch'];
export function readBundledSkill(name) {
  if (!bundledSkills.includes(name)) throw new Error('Unknown bundled skill');
  return readFileSync(new URL(`../skills/${name}/SKILL.md`, import.meta.url), 'utf8');
}

export async function runAnalysisCommand(command, args, { env, out, err }) {
  if (command === 'skills') {
    if (args[0] === 'list' && args.length === 1) {
      out(bundledSkills.join('\n'));
      return 0;
    }
    if (args[0] === 'show' && bundledSkills.includes(args[1])) {
      try {
        const { values } = parseArgs({ args: args.slice(2), options: { playground: { type: 'string' } } });
        const workspace = values.playground ?? env.TACTIXCORE_PLAYGROUND ?? process.cwd();
        const local = readWorkspaceSkill(workspace, args[1]);
        out(local ? readFileSync(local.definition, 'utf8') : readBundledSkill(args[1]));
        return 0;
      } catch (error) {
        err(error.message);
        return 1;
      }
    }
    err('Usage: tactixcore-code skills list | show SKILL [--playground PATH]');
    return 2;
  }
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args, allowPositionals: true, options: {
        playground: { type: 'string' }, team: { type: 'string' }, game: { type: 'string' },
        'team-id': { type: 'string' }, video: { type: 'string', multiple: true }, sample: { type: 'boolean' },
        'review-bundle': { type: 'string' },
        'team-name': { type: 'string' }, 'own-kit': { type: 'string' }, 'allow-antigravity-media': { type: 'boolean' },
        input: { type: 'string' }, runner: { type: 'string' }, opponent: { type: 'string' }, player: { type: 'string' },
        'dry-run': { type: 'boolean' }, 'otlp-endpoint': { type: 'string' }, help: { type: 'boolean' }
      }
    }));
  } catch {
    err(help);
    return 2;
  }
  if (values.help) {
    out(help);
    return 0;
  }
  if (positionals.length !== 1 || (values.input === undefined && values.video === undefined)) {
    err(help);
    return 2;
  }
  try {
    if (values.team !== undefined && values['team-id'] !== undefined && values.team !== values['team-id']) {
      throw new Error('--team and --team-id must identify the same team');
    }
    const skill = positionals[0] === ownTeamSkill ? 'soccer-ownteam' : positionals[0];
    if (skill !== 'opponent-scouting-gameplan' && values.video?.length > 1) {
      throw new Error('Repeat --video only for opponent-scouting-gameplan');
    }
    const plan = planAnalysis(skill, {
      ...values,
      video: values.video?.[0],
      videos: values.video,
      env,
      team: values['team-id'] ?? values.team,
      teamName: values['team-name'],
      ownKit: values['own-kit'],
      reviewBundle: values['review-bundle'],
      allowAntigravityMedia: values['allow-antigravity-media'],
      playground: values.playground ?? env.TACTIXCORE_PLAYGROUND ?? (values.video !== undefined ? process.cwd() : undefined)
    });
    if (values['dry-run']) {
      out(JSON.stringify({
        skill_id: plan.skill, team_id: plan.team, game_ids: plan.gameIds ?? [plan.game],
        run_id: plan.runId, ...(plan.runner && { runner: plan.runner, coverage: plan.coverage }), manifest_sha256: plan.manifestSha256,
        engine_entrypoint_sha256: plan.engineEntrypointSha256, report_parent: plan.reportParent,
        ...(plan.skillRevision && { skill_revision: plan.skillRevision })
      }));
      return 0;
    }
    if (values.video !== undefined) err(`Game ID: ${plan.game}`);
    return await executeAnalysis(plan, {
      env, out, err, endpoint: values['otlp-endpoint'] ?? env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
    });
  } catch (error) {
    const detail = error?.message ? ` (${error.message})` : '';
    err(`Analysis inputs are invalid or unavailable${detail}. Check the command options and input source.`);
    return 1;
  }
}
