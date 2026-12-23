import { parseArgs } from 'node:util';
import { readFileSync } from 'node:fs';
import { analysisSkills, executeAnalysis, readWorkspaceSkill, planAnalysis } from './analysis.mjs';
import { describePlan, planSchema } from './analysis-plan.mjs';

const help = [
  'Usage: tactixcore-code run own-team-match-review --team-id ID --video URL_OR_MP4',
  '       [--playground PATH] [--review-bundle DIR] [--sample --allow-antigravity-media] [--team-name NAME] [--own-kit DESCRIPTION] [--dry-run]',
  '       tactixcore-code run own-team-match-review --runner vertex --team-id ID --video URL_OR_MP4 --allow-vertex-media',
  '       [--model gemini-4-neon|gemini-helium] [--hybrid-verify-model MODEL] [--hybrid-merge-rule a|b] [--thinking-level low|medium|high] [--preprocess-mode horizon|proxy] [--horizon-crop W:H:X:Y] [--match-video MP4] [--max-clips 4..40] [--audit-concurrency N] [--opponent-name NAME] [--opponent-kit DESC] [--clips-dir DIR] [--clips-spec FILE] [--base-bundle DIR]',
  '       tactixcore-code run own-team-match-review --runner vertex --team-id ID --rerender-from DIR/report_data.json [--seeded-annos-json PATH] [--playground PATH]',
  '       tactixcore-code run opponent-scouting-gameplan --team-id ID --opponent ID --video SOURCE [--video SOURCE ...]',
  '       [--runner vertex --allow-vertex-media --model MODEL --thinking-level LEVEL --max-clips 4..40] [--playground PATH] [--review-bundle DIR] [--dry-run]',
  '       tactixcore-code run player-individual-analysis --runner vertex --team-id ID --player ID --video URL_OR_MP4 --allow-vertex-media',
  '       tactixcore-code run coach-training-review --runner vertex --team-id ID --video URL_OR_MP4 --allow-vertex-media [--roster-json FILE]',
  '       tactixcore-code run SKILL --playground PATH --team ID --game ID --input FILE [--opponent ID | --player ID] [--runner adk|antigravity|vertex] [--dry-run]',
  '       Use --expected-plan-sha256 HEX in place of --dry-run to require a reviewed plan.'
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
    const parsed = parseArgs({
      args, allowPositionals: true, tokens: true, options: {
        playground: { type: 'string' }, team: { type: 'string' }, game: { type: 'string' },
        'team-id': { type: 'string' }, video: { type: 'string', multiple: true }, sample: { type: 'boolean' },
        'review-bundle': { type: 'string' },
        'team-name': { type: 'string' }, 'own-kit': { type: 'string' }, 'allow-antigravity-media': { type: 'boolean' },
        'allow-vertex-media': { type: 'boolean' }, model: { type: 'string' }, 'thinking-level': { type: 'string' },
        'hybrid-verify-model': { type: 'string' }, 'hybrid-merge-rule': { type: 'string' },
        'opponent-name': { type: 'string' }, 'opponent-kit': { type: 'string' },
        'player-name': { type: 'string' }, 'player-kit': { type: 'string' },
        'roster-json': { type: 'string' }, 'highlight-url': { type: 'string' }, 'spatial-links-json': { type: 'string' },
        'no-auto-space-annos': { type: 'boolean' }, 'space-max-clips': { type: 'string' },
        'rerender-from': { type: 'string' }, 'seeded-annos-json': { type: 'string' }, 'max-clips': { type: 'string' },
        'clips-dir': { type: 'string' }, 'clips-spec': { type: 'string' }, 'base-bundle': { type: 'string' },
        'preprocess-mode': { type: 'string' }, 'horizon-crop': { type: 'string' }, 'match-video': { type: 'string' }, 'audit-concurrency': { type: 'string' },
        'vertex-project': { type: 'string' }, 'vertex-location': { type: 'string' }, 'vertex-account': { type: 'string' },
        input: { type: 'string' }, runner: { type: 'string' }, opponent: { type: 'string' }, player: { type: 'string' },
        'dry-run': { type: 'boolean' }, 'expected-plan-sha256': { type: 'string' },
        'otlp-endpoint': { type: 'string' }, help: { type: 'boolean' }
      }
    });
    ({ values, positionals } = parsed);
    const seen = new Set();
    for (let i = 0; i < parsed.tokens.length; i++) {
      const t = parsed.tokens[i];
      if (t.kind === 'option' && t.name !== 'video') {
        if (seen.has(t.name)) throw new Error('Repeated analysis option');
        seen.add(t.name);
      }
    }
    if (values['dry-run'] && values['expected-plan-sha256'] !== undefined) {
      throw new Error('Conflicting analysis options');
    }
  } catch {
    err(help);
    return 2;
  }
  if (values.help) {
    out(help);
    return 0;
  }
  const replay = values['rerender-from'] !== undefined;
  if (positionals.length !== 1 || (replay && (values.runner !== 'vertex' || !values['rerender-from'].trim()))
    || (!replay && values.input === undefined && values.video === undefined)) {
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
      opponentName: values['opponent-name'],
      opponentKit: values['opponent-kit'],
      playerName: values['player-name'],
      playerKit: values['player-kit'],
      rosterJson: values['roster-json'],
      highlightUrl: values['highlight-url'],
      spatialLinksJson: values['spatial-links-json'],
      noAutoSpaceAnnos: values['no-auto-space-annos'],
      spaceMaxClips: values['space-max-clips'],
      rerenderFrom: values['rerender-from'],
      seededAnnosJson: values['seeded-annos-json'],
      maxClips: values['max-clips'],
      clipsDir: values['clips-dir'],
      clipsSpec: values['clips-spec'],
      baseBundle: values['base-bundle'],
      preprocessMode: values['preprocess-mode'],
      horizonCrop: values['horizon-crop'],
      matchVideo: values['match-video'],
      auditConcurrency: values['audit-concurrency'],
      vertexProject: values['vertex-project'],
      vertexLocation: values['vertex-location'],
      vertexAccount: values['vertex-account'],
      model: values.model,
      hybridVerifyModel: values['hybrid-verify-model'],
      hybridMergeRule: values['hybrid-merge-rule'],
      thinkingLevel: values['thinking-level'],
      allowVertexMedia: values['allow-vertex-media'],
      reviewBundle: values['review-bundle'],
      allowAntigravityMedia: values['allow-antigravity-media'],
      playground: values.playground ?? env.TACTIXCORE_PLAYGROUND ?? (values.video !== undefined || replay ? process.cwd() : undefined)
    });
    if (values['dry-run']) {
      out(JSON.stringify({
        schema: planSchema, ...describePlan(plan), run_id: plan.runId, report_parent: plan.reportParent
      }));
      return 0;
    }
    if (values.video !== undefined) err(`Game ID: ${plan.game}`);
    return await executeAnalysis(plan, {
      env, out, err, expectedPlanSha256: values['expected-plan-sha256'],
      endpoint: values['otlp-endpoint'] ?? env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT
    });
  } catch (error) {
    const detail = error?.message ? ` (${error.message})` : '';
    err(`Analysis inputs are invalid or unavailable${detail}. Check the command options and input source.`);
    return 1;
  }
}
