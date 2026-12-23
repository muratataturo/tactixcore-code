import { fileURLToPath } from 'node:url';
import { createHash, randomUUID } from 'node:crypto';
import {
  realpathSync, statSync, readFileSync, mkdirSync, writeFileSync, accessSync,
  constants, readdirSync, existsSync, openSync, closeSync
} from 'node:fs';
import { resolve, join, relative, sep, extname, dirname } from 'node:path';
import { spawn } from 'node:child_process';
import { profileDirectory } from './profile.mjs';
import { Trace } from './telemetry.mjs';
import { checkPlan } from './analysis-plan.mjs';
import { loadVideoSkillRegistry } from './video-skills.mjs';
import { loadSportProfileRegistry } from './sport-profiles.mjs';
import { artifactDigest, encodeReport } from './reports.mjs';
import { detectVertexAuth } from './ade/vertex-auth.mjs';

export const analysisSkills = {
  'soccer-ownteam': ['ownteam_analysis_adk', 'ownteam_analysis_adk.cli', 'ownanalysis'],
  'soccer-opponent': ['opponent_analysis_adk', 'opponent_analysis_adk.cli', 'enemyanalysis'],
  'soccer-player': ['focus_player_comment', 'focus_player_comment.cli', 'playeranalysis']
};

function inside(root, candidate, kind) {
  const path = realpathSync(resolve(root, candidate));
  const rel = relative(root, path);
  if (!rel || rel === '..' || rel.startsWith('..' + sep)) throw new Error('Path outside playground');
  const stat = statSync(path);
  if (kind === 'dir' ? !stat.isDirectory() : !stat.isFile()) throw new Error('Unexpected input type');
  return path;
}

const workspaceSkills = {
  'own-team-match-review': ['scripts/finalize_antigravity_review.py', 'templates/comprehensive_reference.html'],
  'opponent-scouting-gameplan': ['scripts/finalize_scouting_report.py', 'templates/scouting_cli_template.html']
};

function present(root, path, kind) {
  try { return inside(root, path, kind); }
  catch { return null; }
}

// Planning and offline diagnostics must look in the same places. Never run
// the workspace interpreter or source its environment to check availability.
export function adkResources(root, skill) {
  const [dir, module, family] = analysisSkills[skill];
  const engine = present(root, join('dataset_collector', dir), 'dir');
  const moduleFile = engine && present(root, join(engine, 'src', dir, 'cli.py'), 'file');
  const python = engine && ['.venv/bin/python', '../.venv/bin/python'].map(path => resolve(engine, path))
    .find(path => {
      try { accessSync(path, constants.X_OK); return statSync(path).isFile(); } catch { return false; }
    });
  const base = present(root, join('temp', family), 'dir');
  return { module, engine, moduleFile, python, base };
}

export function reviewResources(root, skill) {
  if (!Object.hasOwn(workspaceSkills, skill)) throw new Error('Unknown review skill');
  const local = readWorkspaceSkill(root, skill);
  const packaged = fileURLToPath(new URL('../runtime/' + skill + '/', import.meta.url));
  const [script, name] = workspaceSkills[skill];
  return {
    engine: local?.entrypoint ? local.engine : packaged,
    entrypoint: local?.entrypoint ?? inside(packaged, script, 'file'),
    template: local?.template ?? inside(packaged, name, 'file'),
    definition: local?.definition ?? fileURLToPath(new URL('../skills/' + skill + '/SKILL.md', import.meta.url)),
    local
  };
}

function reviewRevision({ local, definition, template }) {
  return {
    definition_source: local ? 'playground' : 'bundled', definition_sha256: fileSha256(definition),
    entrypoint_source: local?.entrypoint ? 'playground' : 'bundled',
    template_source: local?.template ? 'playground' : 'bundled', template_sha256: fileSha256(template)
  };
}

export function readWorkspaceSkill(playground, name) {
  if (!Object.hasOwn(workspaceSkills, name)) return null;
  const root = realpathSync(playground);
  const directory = join(root, '.agents', 'skills', name);
  const definition = join(directory, 'SKILL.md');
  if (!existsSync(definition)) return null;
  const engine = inside(root, directory, 'dir');
  if (engine !== directory) throw new Error('Unsafe workspace skill directory');
  const contract = join(engine, 'cli-contract.json');
  const [script, templateName] = workspaceSkills[name];
  const template = join(engine, templateName);
  let entrypoint = null;
  if (existsSync(contract)) {
    const { data } = loadJson(inside(engine, contract, 'file'));
    if (data?.schema !== name + '-cli/v1') throw new Error('Unsupported ' + name + ' CLI contract');
    entrypoint = inside(engine, script, 'file');
  }
  return {
    engine, definition: inside(engine, definition, 'file'), entrypoint,
    template: existsSync(template) ? inside(engine, template, 'file') : null
  };
}

function fileSha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

function ownReviewDigest(bundle, dataHash) {
  const layout = existsSync(join(bundle, 'report_layout.json')) ? 'report_layout.json' : 'report_template.html';
  const layoutHash = existsSync(join(bundle, layout)) ? fileSha256(inside(bundle, layout, 'file')) : null;
  const reportData = dataHash ?? loadJson(inside(bundle, 'report_data.json', 'file')).sha256;
  return createHash('sha256').update(JSON.stringify([reportData, layout, layoutHash])).digest('hex');
}

function insideAny(roots, candidate, kind) {
  if (typeof candidate !== 'string' || !candidate.trim()) throw new Error('Invalid input path');
  for (const base of roots) {
    let path;
    try {
      path = realpathSync(resolve(base, candidate));
    } catch {
      continue;
    }
    const rel = relative(base, path);
    if (!rel || rel === '..' || rel.startsWith('..' + sep)) continue;
    const stat = statSync(path);
    if (kind === 'dir' ? !stat.isDirectory() : !stat.isFile()) throw new Error('Unexpected input type');
    return path;
  }
  throw new Error('Path outside playground and studio-cache');
}

function resolveAllowedInputRoots(playgroundRoot, { env = process.env, studioCacheDir } = {}) {
  const roots = [playgroundRoot];
  const candidateCache = studioCacheDir || (env ? join(profileDirectory(env), 'studio-cache') : null);
  if (candidateCache && existsSync(candidateCache)) {
    try {
      const realCache = realpathSync(candidateCache);
      if (statSync(realCache).isDirectory() && !roots.includes(realCache)) {
        roots.push(realCache);
      }
    } catch { /* ignore inaccessible cache root */ }
  }
  return roots;
}

function label(value, maxLength = 200) {
  if (typeof value !== 'string' || !value.trim() || value.length > maxLength
    || value.startsWith('-') || /[\u0000-\u001f]/.test(value)) throw new Error('Invalid label');
  return value;
}

function id(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(value)) {
    throw new Error('Invalid ID');
  }
  return value;
}

function supportedReviewUrl(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port
    || !['app.veo.co', 'youtube.com', 'www.youtube.com', 'youtu.be'].includes(url.hostname)) {
    throw new Error('Use an HTTPS Veo or YouTube URL');
  }
  return url.href;
}

function matchingReviewBundle(root, parent, team, video, requested) {
  if (!existsSync(parent)) throw new Error('No audited own-team match review is available for this video');
  if (inside(root, parent, 'dir') !== parent) throw new Error('Unsafe report directory');
  const bundles = [];
  if (requested === undefined) {
    const entries = readdirSync(parent, { withFileTypes: true });
    for (let i = 0; i < entries.length; i++) if (entries[i].isDirectory()) bundles.push(join(parent, entries[i].name));
  } else bundles.push(inside(parent, resolve(root, label(requested, 4096)), 'dir'));
  const matches = [];
  for (const bundle of bundles) {
    const manifest = join(bundle, 'report_data.json');
    if (!existsSync(manifest)) continue;
    try {
      const { data, sha256 } = loadJson(inside(bundle, manifest, 'file'));
      if (data?.schema !== 'own-team-antigravity-full/v1' || data.team_id !== team) continue;
      if (!sourceMatchesReview(bundle, video, data.source)) continue;
      id(data.game_id);
      matches.push({ bundle, data, sha256 });
    } catch (error) {
      if (requested !== undefined) throw error;
    }
  }
  if (matches.length > 1) throw new Error('Multiple audited reviews match this video. Select one with --review-bundle');
  if (!matches.length) throw new Error('No audited own-team match review matches this team and video');
  return matches[0];
}

function sourceMatchesReview(bundle, video, source) {
  if (typeof source !== 'string') return false;
  const remote = /^https:\/\//i;
  if (remote.test(video)) {
    if (!remote.test(source)) return false;
    const recorded = new URL(supportedReviewUrl(source));
    const supplied = new URL(video);
    if (recorded.hostname === 'app.veo.co' && supplied.hostname === recorded.hostname) {
      recorded.pathname = recorded.pathname.replace(/\/$/, '');
      supplied.pathname = supplied.pathname.replace(/\/$/, '');
    }
    return recorded.href === supplied.href;
  }
  if (!remote.test(source)) return statSync(source).isFile() && realpathSync(source) === video;
  const media = join(bundle, 'source', 'match.mp4');
  if (!existsSync(media) || realpathSync(media) !== video) return false;
  return loadJson(inside(bundle, 'source/meta.json', 'file')).data?.input === source;
}

function directReviewInput(skill, team, root, reportParent, options) {
  if (skill !== 'soccer-ownteam' || (options.runner !== undefined && options.runner !== 'antigravity')) {
    throw new Error('--video is available for soccer-ownteam with Antigravity');
  }
  if (options.input !== undefined || options.game !== undefined) {
    throw new Error('Use --video alone or use --input with --game');
  }
  if (options.sample === true && options.reviewBundle !== undefined) {
    throw new Error('--sample and --review-bundle cannot be combined');
  }
  const source = label(options.video, 4096);
  let video;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) {
    video = supportedReviewUrl(source);
  } else {
    video = realpathSync(resolve(source));
    if (extname(video).toLowerCase() !== '.mp4' || !statSync(video).isFile()) {
      throw new Error('--video requires a regular MP4 file or a supported HTTPS URL');
    }
  }
  if (options.sample !== true) {
    const { bundle, data: audited, sha256: reviewSha256 } = matchingReviewBundle(root, reportParent, team, video, options.reviewBundle);
    const data = { schema: 1, skill, team_id: team, game_id: audited.game_id, video: audited.source, review_bundle: bundle };
    return { data, sha256: createHash('sha256').update(JSON.stringify(data)).digest('hex'), reviewSha256 };
  }
  if (options.allowAntigravityMedia !== true) {
    throw new Error('Pass --allow-antigravity-media to authorize sending sampled stills to Antigravity');
  }
  const data = {
    schema: 1, skill, team_id: team, game_id: 'match-' + randomUUID(),
    team_name: label(options.teamName ?? team),
    own_kit: label(options.ownKit ?? '自チームのユニフォーム指定なし'),
    allow_antigravity_media: true, video
  };
  return { data, sha256: createHash('sha256').update(JSON.stringify(data)).digest('hex') };
}

function loadJson(path, max = 4 * 1024 * 1024) {
  if (statSync(path).size > max) throw new Error('Input JSON is too large');
  const bytes = readFileSync(path);
  return { data: JSON.parse(bytes.toString('utf8')), sha256: createHash('sha256').update(bytes).digest('hex') };
}

function playerClips(data, inputRoots, scope) {
  const comments = insideAny(inputRoots, data.comments, 'file');
  const { data: source, sha256 } = loadJson(comments);
  if (source.team_id !== scope.team || source.game_id !== scope.game
    || source.video_id !== id(data.video_id) || data.player_id !== id(scope.player)) {
    throw new Error('Player input scope mismatch');
  }
  const selected = data.confirmed_annotation_ids;
  if (!Array.isArray(selected) || selected.length < 1 || selected.length > 12
    || selected.length !== new Set(selected.map(id)).size) throw new Error('Invalid reviewed annotation list');
  const human = source.annotations.filter(row => row.author_role === 'coach' && !row.source
    && typeof row.comment === 'string' && row.comment.trim()).sort((a, b) => Number(a.time ?? 0) - Number(b.time ?? 0));
  return {
    comments, sha256,
    indices: selected.map(annotationId => {
      let matchIdx = -1;
      let matchCount = 0;
      for (let i = 0; i < human.length; i++) {
        if (String(human[i].id) === annotationId) {
          matchIdx = i;
          matchCount++;
          if (matchCount > 1) break;
        }
      }
      if (matchCount !== 1 || !Number.isFinite(Number(human[matchIdx].time))) {
        throw new Error('Reviewed annotation has no unique timestamped source');
      }
      return matchIdx + 1;
    })
  };
}

function opponentVideoKey(source, root) {
  const video = label(source, 4096);
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(video)) {
    const url = new URL(supportedReviewUrl(video));
    if (url.hostname === 'app.veo.co') url.pathname = url.pathname.replace(/\/$/, '');
    return url.href;
  }
  const path = realpathSync(resolve(root, video));
  if (extname(path).toLowerCase() !== '.mp4' || !statSync(path).isFile()) {
    throw new Error('Opponent video must be a regular MP4 or supported HTTPS URL');
  }
  return path;
}

function planOpponentScouting(options) {
  const name = 'opponent-scouting-gameplan';
  if (options.input !== undefined || options.game !== undefined || options.runner !== undefined || options.sample !== undefined) {
    throw new Error('Use 1–3 --video options with opponent-scouting-gameplan');
  }
  const root = realpathSync(options.playground);
  const team = id(options.team);
  const opponent = id(options.opponent);
  const review = reviewResources(root, name);
  const { engine, entrypoint, template } = review;
  const sources = options.videos ?? [options.video];
  if (sources.length < 1 || sources.length > 3) throw new Error('Provide 1–3 --video options');
  const keys = new Set(sources.map(source => opponentVideoKey(source, process.cwd())));
  if (keys.size !== sources.length) throw new Error('Each --video must identify a different match');
  const reportParent = inside(root, 'temp/artifacts/runs/' + name, 'dir');
  if (reportParent !== join(root, 'temp', 'artifacts', 'runs', name)) throw new Error('Unsafe report directory');
  const bundles = [];
  if (options.reviewBundle === undefined) {
    const entries = readdirSync(reportParent, { withFileTypes: true });
    for (let i = 0; i < entries.length; i++) if (entries[i].isDirectory()) bundles.push(join(reportParent, entries[i].name));
  } else bundles.push(inside(reportParent, resolve(root, label(options.reviewBundle, 4096)), 'dir'));
  const matches = [];
  for (const bundle of bundles) {
    if (!existsSync(join(bundle, 'scouting_bundle.json'))) continue;
    try {
      const { data, sha256 } = loadJson(inside(bundle, 'scouting_bundle.json', 'file'));
      if (data?.schema !== 'opponent-scouting-bundle/v1' || data.team_id !== team || data.opponent_id !== opponent ||
          !Array.isArray(data.sources) || data.sources.length !== keys.size) continue;
      const registered = new Set(data.sources.map(row => opponentVideoKey(row.video, root)));
      if (registered.size !== keys.size || [...registered].some(key => !keys.has(key))) continue;
      const gameIds = data.sources.map(row => id(row.game_id));
      if (new Set(gameIds).size !== gameIds.length) throw new Error('Duplicate game ID in scouting bundle');
      matches.push({ bundle, sha256, game: id(data.game_id), gameIds });
    } catch (error) {
      if (options.reviewBundle !== undefined) throw error;
    }
  }
  if (!matches.length) throw new Error('No audited scouting bundle matches this team, opponent, and video set');
  if (matches.length > 1) throw new Error('Multiple scouting bundles match. Select one with --review-bundle');
  const { bundle, sha256, game, gameIds } = matches[0];
  const output = ':native-output:';
  return {
    skill: name, team, opponent, game, gameIds, root, runId: randomUUID(), engine, python: 'python3',
    runner: 'workspace-skill', reportParent, coverage: 'opponent-scouting',
    args: [entrypoint, '--review-bundle', bundle, '--bundle-sha256', sha256,
      '--reference-template', template, '--run-dir', output],
    artifact: join(output, 'index.html'), evidence: join(output, 'evidence.json'),
    manifestSha256: sha256, engineEntrypointSha256: fileSha256(entrypoint),
    skillRevision: reviewRevision(review)
  };
}

const ALLOWED_VERTEX_MODELS = ['gemini-4-neon', 'gemini-helium', 'gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-4-argon'];
const ALLOWED_THINKING_LEVELS = ['low', 'medium', 'high'];
const ALLOWED_PREPROCESS_MODES = ['horizon', 'proxy'];
const ALLOWED_HYBRID_RULES = ['a', 'b'];

function planVertexReview(skill, options) {
  const root = realpathSync(options.playground);
  const registry = loadVideoSkillRegistry({ playgroundRoot: root });
  const spec = registry.resolveSkill(skill);
  if (!spec) {
    throw new Error(`Unsupported Vertex review skill: ${skill}`);
  }
  const mode = spec.mode;
  const rerenderFrom = options.rerenderFrom ? inside(root, options.rerenderFrom, 'file') : undefined;
  if (!rerenderFrom && options.allowVertexMedia !== true) {
    throw new Error('Pass --allow-vertex-media to authorize sending match clips to Vertex AI');
  }
  const team = id(options.team);
  const opponentId = mode === 'opponent' ? id(options.opponent) : undefined;
  const playerId = mode === 'player' && (spec.requiredIds.includes('player') || options.player) ? id(options.player) : undefined;
  const savedAudit = rerenderFrom && join(dirname(rerenderFrom), 'vertex_audit.json');
  const archive = savedAudit && existsSync(savedAudit) ? loadJson(inside(root, savedAudit, 'file')) : undefined;
  const sourceData = rerenderFrom && loadJson(rerenderFrom);
  if (archive && (archive.data?.schema !== 'vertex-review-audit/v2' || archive.data.mode !== mode
    || archive.data.report_data_sha256 !== sourceData.sha256)) {
    throw new Error('Saved report does not match the Vertex review audit');
  }
  const model = archive?.data.vertex?.model_requested ?? options.model ?? 'gemini-4-neon';
  if (!ALLOWED_VERTEX_MODELS.includes(model)) {
    throw new Error(`Unsupported Vertex model: ${model}`);
  }
  const thinkingLevel = archive?.data.vertex?.thinking_level ?? options.thinkingLevel ?? 'low';
  if (!ALLOWED_THINKING_LEVELS.includes(thinkingLevel)) {
    throw new Error(`Unsupported thinking level: ${thinkingLevel}`);
  }
  const preprocessMode = archive?.data.preprocess_mode ?? options.preprocessMode ?? 'horizon';
  if (!ALLOWED_PREPROCESS_MODES.includes(preprocessMode)) {
    throw new Error(`Unsupported preprocess mode: ${preprocessMode}`);
  }
  const hybridVerifyModel = options.hybridVerifyModel;
  if (hybridVerifyModel !== undefined && !ALLOWED_VERTEX_MODELS.includes(hybridVerifyModel)) {
    throw new Error(`Unsupported hybrid verify model: ${hybridVerifyModel}`);
  }
  const hybridMergeRule = options.hybridMergeRule ?? 'a';
  if (!ALLOWED_HYBRID_RULES.includes(hybridMergeRule)) {
    throw new Error(`Unsupported hybrid merge rule: ${hybridMergeRule}`);
  }
  const raw = options.videos?.length ? options.videos : options.video ? [options.video] : [];
  const videos = archive ? [] : raw.map(value => {
    const source = label(value, 4096);
    return /^[a-z][a-z0-9+.-]*:\/\//i.test(source) ? supportedReviewUrl(source) : realpathSync(resolve(source));
  });
  if (videos.length > (mode === 'opponent' ? 3 : 1) || new Set(videos).size !== videos.length) {
    throw new Error('Use distinct inputs, up to three for opponent scouting and one for other Vertex reviews');
  }
  if (videos.length > 1 && (options.clipsDir || options.clipsSpec || options.matchVideo)) {
    throw new Error('Explicit clip windows must refer to a single match');
  }
  const [video, ...additional] = videos;
  if (!video && !rerenderFrom) throw new Error('Vertex review requires --video');
  const game = options.game ? id(options.game) : ('match-' + randomUUID());
  const detectedVertex = (!rerenderFrom && !options.vertexProject && !options.env?.GOOGLE_CLOUD_PROJECT)
    ? detectVertexAuth(options.env ?? {}, { projectOverride: options.vertexProject, locationOverride: options.vertexLocation })
    : null;
  const projectRaw = options.vertexProject ?? options.env?.GOOGLE_CLOUD_PROJECT ?? detectedVertex?.project;
  if (!rerenderFrom && !projectRaw) {
    throw new Error('Pass --vertex-project or set GOOGLE_CLOUD_PROJECT when using --runner vertex');
  }
  const project = rerenderFrom ? undefined : label(projectRaw, 120);
  const location = label(options.vertexLocation ?? options.env?.GOOGLE_CLOUD_LOCATION ?? detectedVertex?.location ?? 'global', 60);
  const engine = fileURLToPath(new URL('../runtime/vertex-review/', import.meta.url));
  const entrypoint = inside(engine, 'scripts/vertex_review.py', 'file');
  const configuredPython = options.env?.TACTIXCORE_VERTEX_PYTHON;
  // execFile/spawn does not expand a literal ~/ saved in an ADE profile.
  const envPython = configuredPython?.startsWith('~/') && options.env.HOME
    ? join(options.env.HOME, configuredPython.slice(2)) : configuredPython;
  const profileVenvPython = options.env ? join(profileDirectory(options.env), 'vertex-venv', 'bin', 'python') : null;
  const pythonCandidates = [
    ...(envPython ? [envPython] : []),
    ...(profileVenvPython ? [profileVenvPython] : []),
    join(root, 'dataset_collector/ownteam_analysis_adk/.venv/bin/python'),
    join(root, 'dataset_collector/opponent_analysis_adk/.venv/bin/python'),
    'python3'
  ];
  const python = pythonCandidates.find(p => p === 'python3' || (() => { try { accessSync(p, constants.X_OK); return statSync(p).isFile(); } catch { return false; } })());
  let template = spec.templateFile;
  if (mode === 'own' || mode === 'opponent') {
    const override = join('.agents', 'skills', spec.id, 'templates', 'vertex_team_report.html');
    template = present(root, override, 'file') ?? inside(engine, 'templates/team_report.html', 'file');
  }
  const reportFamily = spec.reportFamily;
  const reportParent = join(root, 'temp', 'artifacts', 'runs', reportFamily);
  const output = ':native-output:';
  const args = [
    entrypoint,
    '--mode', mode,
    '--skill-id', spec.id,
    '--sport', spec.sport ?? 'soccer',
    '--team-id', team,
    '--team-name', label(options.teamName ?? '自チーム'),
    '--own-kit', label(options.ownKit ?? '自チームのユニフォーム指定なし'),
    '--opponent-name', label(options.opponentName ?? '対戦相手'),
    '--opponent-kit', label(options.opponentKit ?? '相手チームのユニフォーム指定なし'),
    '--game-id', game,
    ...(video ? ['--input', video] : []),
    ...additional.flatMap(path => ['--additional-input', path]),
    '--model', model,
    '--thinking-level', thinkingLevel,
    ...(rerenderFrom ? [] : ['--vertex-project', project, '--vertex-location', location, '--allow-vertex-media']),
    '--run-dir', output
  ];
  const sportRegistry = loadSportProfileRegistry({ playgroundRoot: root });
  const sportProfile = sportRegistry.byId.get(spec.sport ?? 'soccer');
  if (spec.promptFile) args.push('--prompt-file', spec.promptFile);
  if (spec.schemaFile) args.push('--schema-file', spec.schemaFile);
  if (template) args.push('--template-file', template);
  if (sportProfile?.profileFile) args.push('--sport-profile-file', sportProfile.profileFile);
  if (!rerenderFrom && options.vertexAccount) args.push('--vertex-account', label(options.vertexAccount, 120));
  if (options.playerName) args.push('--player-name', label(options.playerName, 120));
  if (options.playerKit) args.push('--player-kit', label(options.playerKit, 160));
  if (options.rosterJson) args.push('--roster-json', inside(root, options.rosterJson, 'file'));
  if (options.highlightUrl) args.push('--highlight-url', label(options.highlightUrl, 240));
  if (options.spatialLinksJson) args.push('--spatial-links-json', inside(root, options.spatialLinksJson, 'file'));
  if (options.noAutoSpaceAnnos === true) args.push('--no-auto-space-annos');
  if (options.spaceMaxClips !== undefined) args.push('--space-max-clips', String(Math.max(1, Number(options.spaceMaxClips))));
  if (options.clipsDir) args.push('--clips-dir', inside(root, options.clipsDir, 'dir'));
  const clipsSpec = !archive && options.clipsSpec ? inside(root, options.clipsSpec, 'file') : undefined;
  const selection = clipsSpec ? loadJson(clipsSpec) : undefined;
  if (selection) {
    if (!Array.isArray(selection.data) || !selection.data.length) throw new Error('Expected non-empty --clips-spec array');
    args.push('--clips-spec', clipsSpec);
  }
  const maxClips = options.maxClips !== undefined ? Number(options.maxClips) : undefined;
  if (maxClips !== undefined && (!Number.isInteger(maxClips) || maxClips < 4 || maxClips > 40)) {
    throw new Error('--max-clips must be an integer from 4 to 40');
  }
  if (maxClips !== undefined) args.push('--max-clips', String(maxClips));
  if (options.baseBundle) args.push('--base-bundle', inside(root, options.baseBundle, 'dir'));
  const savedAnnos = rerenderFrom && join(dirname(rerenderFrom), 'initial_annotations.json');
  const annos = options.seededAnnosJson || (savedAnnos && existsSync(savedAnnos) ? savedAnnos : undefined);
  const seededAnnosJson = annos ? inside(root, annos, 'file') : undefined;
  if (rerenderFrom && !archive && !video) throw new Error('Partial replay requires the original --video');
  if (rerenderFrom) {
    args.push('--rerender-from', rerenderFrom);
    if (!options.noAutoSpaceAnnos) args.push('--no-auto-space-annos');
  }
  if (seededAnnosJson) args.push('--seeded-annos-json', seededAnnosJson);
  args.push('--preprocess-mode', preprocessMode);
  if (hybridVerifyModel) {
    args.push('--hybrid-verify-model', hybridVerifyModel, '--hybrid-merge-rule', hybridMergeRule);
  }
  if (options.horizonCrop) args.push('--horizon-crop', label(options.horizonCrop, 60));
  if (options.matchVideo) args.push('--match-video', realpathSync(resolve(options.matchVideo)));
  if (options.auditConcurrency) args.push('--audit-concurrency', String(Math.max(1, Math.min(8, Number(options.auditConcurrency) || 4))));
  const manifestSha256 = createHash('sha256').update(JSON.stringify({
    schema: 'vertex-review-plan/v2', skill, skill_id: spec.id, sport: spec.sport, mode, team, opponentId, game, video, model, thinkingLevel, preprocessMode, project, location,
    ...(options.ownKit ? { ownKit: options.ownKit } : {}),
    ...(options.opponentName ? { opponentName: options.opponentName } : {}),
    ...(options.opponentKit ? { opponentKit: options.opponentKit } : {}),
    ...(maxClips !== undefined ? { maxClips } : {}),
    ...(selection ? { clipsSpecSha256: selection.sha256 } : {}),
    ...(template ? { templateSha256: fileSha256(template) } : {}),
    ...(['own', 'opponent'].includes(mode)
      ? {
        matchPrintSha256: fileSha256(inside(engine, 'templates/match_print.css', 'file')),
        meetingSheetSha256: fileSha256(inside(engine, 'templates/meeting_sheet.html', 'file')),
        practiceSheetSha256: fileSha256(inside(engine, 'templates/practice_sheet.html', 'file')),
        matchViewerSha256: ['html', 'css', 'js'].map(ext =>
          fileSha256(inside(engine, 'templates/match_viewer.' + ext, 'file'))),
        videoStudioSha256: ['html', 'css', 'js'].map(ext =>
          fileSha256(inside(engine, 'templates/video_studio.' + ext, 'file')))
      } : {}),
    ...(['own', 'opponent', 'player', 'coach'].includes(mode) ? {
      frameInkSha256: fileSha256(inside(engine, 'templates/frame_ink.js', 'file')),
      spatialViewerSha256: fileSha256(inside(engine, 'templates/spatial_viewer.html', 'file')),
      tacticalLabSha256: fileSha256(inside(engine, 'templates/tactical_lab.html', 'file'))
    } : {}),
    ...(rerenderFrom ? { rerenderFrom, dataSha256: sourceData.sha256,
      ...(archive ? { auditSha256: archive.sha256 } : {}) } : {}),
    ...(seededAnnosJson ? { seededAnnosJson, annotationsSha256: loadJson(seededAnnosJson).sha256 } : {}),
    ...(sportProfile?.profileFile ? { sportProfileSha256: fileSha256(sportProfile.profileFile) } : {})
  })).digest('hex');
  return {
    skill: spec.outSkill,
    team, opponent: opponentId, player: playerId, game, gameIds: [game], runId: randomUUID(), root, engine, python,
    runner: 'vertex', reportParent, coverage: `vertex-${model}-${thinkingLevel}`,
    args, artifact: join(output, 'index.html'), evidence: join(output, 'evidence.json'),
    manifestSha256, engineEntrypointSha256: fileSha256(entrypoint)
  };
}

export function planAnalysis(skill, options) {
  if (options.runner === 'vertex') return planVertexReview(skill, options);
  if ((options.opponent !== undefined && !['soccer-opponent', 'opponent-scouting-gameplan'].includes(skill))
    || (options.player !== undefined && skill !== 'soccer-player')) {
    throw new Error('The selected analysis skill does not accept this opponent or player scope');
  }
  if (skill === 'opponent-scouting-gameplan' && [options.teamName, options.ownKit, options.allowAntigravityMedia].some(value => value !== undefined)) {
    throw new Error('Use own-team options only with own-team video review');
  }
  if (skill === 'opponent-scouting-gameplan') return planOpponentScouting(options);
  if (!Object.hasOwn(analysisSkills, skill)) throw new Error('Unknown analysis skill');
  const root = realpathSync(options.playground);
  const inputRoots = resolveAllowedInputRoots(root, { env: options.env, studioCacheDir: options.studioCacheDir });
  const team = id(options.team);
  const direct = options.video !== undefined;
  const reportParent = join(root, 'temp', 'artifacts', 'runs', 'own-team-match-review');
  if (!direct && (options.sample !== undefined || options.reviewBundle !== undefined)) {
    throw new Error('--sample and --review-bundle require --video');
  }
  if (!direct && [options.teamName, options.ownKit, options.allowAntigravityMedia].some(value => value !== undefined)) {
    throw new Error('--team-name, --own-kit, and --allow-antigravity-media require --video');
  }
  const { data, sha256, reviewSha256: directReviewSha256 } = direct
    ? directReviewInput(skill, team, root, reportParent, options)
    : loadJson(insideAny(inputRoots, options.input, 'file'));
  const game = direct ? data.game_id : id(options.game);
  if (data.schema !== 1 || data.team_id !== team || data.game_id !== game || data.skill !== skill) {
    throw new Error('Manifest scope mismatch');
  }
  if (direct || options.runner === 'antigravity') {
    if (skill !== 'soccer-ownteam') throw new Error('Antigravity is supported only for soccer-ownteam');
    const comprehensive = data.review_bundle !== undefined;
    if (!comprehensive && data.allow_antigravity_media !== true) {
      throw new Error('Set allow_antigravity_media to true for footage authorized to be sent to Antigravity');
    }
    const review = comprehensive ? reviewResources(root, 'own-team-match-review') : null;
    const engine = review?.engine ?? fileURLToPath(new URL('../runtime/own-team-match-review/', import.meta.url));
    let input = data.video;
    if (!direct) {
      const video = label(input, 2048);
      input = /^https:\/\//i.test(video) ? supportedReviewUrl(video) : insideAny(inputRoots, video, 'file');
    }
    const output = ':native-output:';
    const moduleFile = review?.entrypoint ?? inside(engine, 'scripts/antigravity_review.py', 'file');
    const bundle = comprehensive && inside(inside(root, reportParent, 'dir'), resolve(root, label(data.review_bundle, 4096)), 'dir');
    const args = comprehensive
      ? ['--review-bundle', bundle,
        '--team-id', team, '--game-id', game, '--source-ref', input, '--reference-template', review.template,
        ...(direct ? ['--require-reference-layout'] : [])]
      : ['--input', input, '--team-name', label(data.team_name), '--own-kit', label(data.own_kit),
        '--allow-antigravity-media'];
    return {
      skill, team, game, runId: randomUUID(), root, engine, python: 'python3',
      runner: 'antigravity', reportParent, coverage: comprehensive ? 'comprehensive-review' : 'sampled-video',
      args: [moduleFile, ...args, '--run-dir', output],
      artifact: join(output, 'index.html'), evidence: join(output, 'evidence.json'),
      manifestSha256: sha256, engineEntrypointSha256: fileSha256(moduleFile),
      ...(comprehensive && {
        reviewSha256: ownReviewDigest(bundle, directReviewSha256),
        skillRevision: reviewRevision(review)
      })
    };
  }
  if (options.runner !== undefined && options.runner !== 'adk') throw new Error('Unknown analysis runner');
  const { module, engine, moduleFile, python, base } = adkResources(root, skill);
  if (!moduleFile) throw new Error('Playground analysis module unavailable');
  if (!python) throw new Error('Playground Python environment unavailable');
  if (!base) throw new Error('Playground output directory unavailable');
  const runId = randomUUID();
  const output = ':native-output:';
  const args = ['-m', module];
  let artifact;
  let evidence;
  let reviewSha256;
  if (skill === 'soccer-ownteam') {
    const version = 'v001';
    args.push('--team-id', team, '--team-name', label(data.team_name), '--match-id', game,
      '--items', insideAny(inputRoots, data.items, 'dir'), '--videos', insideAny(inputRoots, data.videos, 'file'),
      '--detections', insideAny(inputRoots, data.detections, 'file'), '--keypoints', insideAny(inputRoots, data.keypoints, 'file'),
      '--output-root', output, '--keep-versions', '0', '--version', version);
    artifact = join(output, `${game}_${version}`, 'report.html');
    evidence = join(output, `${game}_${version}`, 'evidence.json');
  } else if (skill === 'soccer-opponent') {
    if (id(options.opponent) !== data.opponent_id
      || !['4-2-3-1', '4-4-2'].includes(data.formation)
      || !/^\d{4}-\d{2}-\d{2}$/.test(data.as_of)
      || !['opponent', 'other'].includes(data.video_annotated_team)) throw new Error('Invalid opponent scope');
    if (!Array.isArray(data.video_files) || data.video_files.length < 1 || data.video_files.length > 2) {
      throw new Error('Provide one or two scoped match videos');
    }
    args.push('run', '--own-team', label(data.team_name), '--opponent', label(data.opponent),
      '--competition', label(data.competition), '--as-of', data.as_of, '--game-id', game,
      '--video-items', insideAny(inputRoots, data.items, 'dir'), '--own-formation', data.formation,
      '--video-match-opponent', label(data.video_match_opponent),
      '--video-annotated-team', data.video_annotated_team,
      '--video-coverage-note', label(data.video_coverage_note),
      ...data.video_files.flatMap(path => ['--video-file', insideAny(inputRoots, path, 'file')]),
      '--output', output, '--keep-versions', '0');
    if (data.source_registry) args.push('--source-registry', insideAny(inputRoots, data.source_registry, 'file'));
    artifact = join(output, 'report.html');
    evidence = join(output, 'analysis.json');
  } else {
    const { comments, indices, sha256 } = playerClips(data, inputRoots, { team, game, player: options.player });
    reviewSha256 = sha256;
    args.push('run', '--video', insideAny(inputRoots, data.video, 'file'), '--comments', comments,
      '--tracks-dir', insideAny(inputRoots, data.tracks_dir, 'dir'), '--output', output,
      '--no-baseline', ...indices.flatMap(index => ['--clip', String(index)]));
    artifact = join(output, 'index.html');
    evidence = join(output, 'manifest.json');
  }
  return {
    skill, team, game, runId, root, engine, python, args, base, artifact, evidence,
    opponent: options.opponent, player: options.player, reviewSha256,
    reportParent: join(base, team, 'tactixcore-code', 'reports'),
    manifestSha256: sha256, engineEntrypointSha256: createHash('sha256').update(readFileSync(moduleFile)).digest('hex')
  };
}

function startEngine(plan, env, traceparent, signal) {
  const allowed = ['PATH', 'HOME', 'LANG', 'TMPDIR'];
  if (!plan.runner || (plan.runner === 'vertex' && !plan.args.includes('--rerender-from'))) {
    allowed.push('CLOUDSDK_CONFIG', 'GOOGLE_APPLICATION_CREDENTIALS', 'GOOGLE_CLOUD_PROJECT',
      'GOOGLE_CLOUD_LOCATION', ...(plan.runner ? [] : ['GEMINI_API_KEY', 'GOOGLE_API_KEY', 'YOUTUBE_API_KEY']));
  }
  const engineEnv = {};
  for (let i = 0; i < allowed.length; i++) {
    const name = allowed[i];
    if (env[name]) engineEnv[name] = env[name];
  }
  const pythonpath = [join(plan.engine, 'src'), plan.engine, join(plan.root, 'dataset_collector', 'common', 'src')].join(':');
  return new Promise((done, fail) => {
    const startedAt = Date.now();
    const logFd = plan.logPath ? openSync(plan.logPath, 'w', 0o600) : null;
    let logClosed = false;
    const closeLog = () => {
      if (logFd !== null && !logClosed) {
        logClosed = true;
        try { closeSync(logFd); } catch { /* ignore */ }
      }
    };
    const child = spawn(plan.python, plan.args, {
      cwd: plan.root, windowsHide: true, stdio: logFd !== null ? ['ignore', logFd, logFd] : 'ignore', signal, env: {
        ...engineEnv, ...(plan.runner ? {} : { PYTHONPATH: pythonpath }), TRACEPARENT: traceparent, PYTHONDONTWRITEBYTECODE: '1'
      }
    });
    const heartbeat = process.stderr?.isTTY ? setInterval(() => {
      const elapsed = Math.round((Date.now() - startedAt) / 1000);
      process.stderr.write(`\r\x1b[2K[analysis] ${plan.skill} 実行中... (${elapsed}s経過)`);
    }, 5_000) : null;
    heartbeat?.unref?.();
    const clear = () => {
      closeLog();
      if (heartbeat) {
        clearInterval(heartbeat);
        if (process.stderr?.isTTY) process.stderr.write('\r\x1b[2K');
      }
    };
    let settled = false;
    child.once('error', error => { if (settled) return; settled = true; clear(); fail(error); });
    child.once('close', code => { if (settled) return; settled = true; clear(); done(code); });
  });
}

function allocateGeneration(plan) {
  if (plan.runner) {
    let current = plan.root;
    for (const component of relative(plan.root, plan.reportParent).split(sep)) {
      current = join(current, component);
      try { mkdirSync(current, { mode: 0o700 }); }
      catch (cause) { if (cause.code !== 'EEXIST') throw cause; }
      if (inside(plan.root, current, 'dir') !== current) throw new Error('Unsafe output directory');
    }
    const directory = join(current, `code-${plan.team}-${plan.game}-${plan.runId}`);
    mkdirSync(directory, { mode: 0o700 });
    return directory;
  }
  for (const directory of [join(plan.base, plan.team), join(plan.base, plan.team, 'tactixcore-code'), plan.reportParent]) {
    try { mkdirSync(directory, { mode: 0o700 }); }
    catch (cause) { if (cause.code !== 'EEXIST') throw cause; }
    if (inside(plan.base, directory, 'dir') !== directory) throw new Error('Unsafe output directory');
  }
  let last = 0;
  const prefix = plan.game + '_v';
  for (const name of readdirSync(plan.reportParent)) {
    if (!name.startsWith(prefix)) continue;
    const version = name.slice(prefix.length);
    if (/^\d{3,8}(?:\.zip)?$/.test(version)) last = Math.max(last, Number(version.replace(/\.zip$/, '')));
  }
  for (let version = last + 1; version < last + 100; version++) {
    const path = join(plan.reportParent, prefix + String(version).padStart(3, '0'));
    try {
      mkdirSync(path, { mode: 0o700 });
      return path;
    } catch (cause) { if (cause.code !== 'EEXIST') throw cause; }
  }
  throw new Error('Unable to reserve output generation');
}

export async function executeAnalysis(plan, {
  env, endpoint, out, err, expectedPlanSha256, start = startEngine, signal, trace = new Trace(endpoint), parent
}) {
  const fields = checkPlan(plan, expectedPlanSha256);
  const root = parent ?? trace.start('tactixcore.analysis', { fields: { 'tactixcore.skill.id': plan.skill } });
  const tool = trace.start(`execute_tool ${plan.skill}`, { parent: root, fields: {
    'gen_ai.operation.name': 'execute_tool', 'gen_ai.tool.name': plan.skill
  } });
  let error;
  try {
    const output = allocateGeneration(plan);
    const native = join(output, 'engine');
    const logPath = join(output, 'engine.log');
    const outputIndex = plan.args.lastIndexOf(':native-output:');
    const args = [...plan.args];
    args[outputIndex] = native;
    plan = { ...plan, output, args, logPath,
      artifact: join(native, relative(':native-output:', plan.artifact)),
      evidence: join(native, relative(':native-output:', plan.evidence))
    };
    const code = await start(plan, env, tool.traceparent, signal);
    if (code !== 0) throw new Error(`Engine process failed (exit code ${code})`);
    // Some opponent profiles publish the native enemy-report.html name.
    let report = plan.artifact;
    if (plan.skill === 'soccer-opponent') {
      const evaluation = loadJson(inside(native, 'evaluation.json', 'file')).data;
      if (evaluation.status !== 'accepted') throw new Error('Opponent quality gate did not accept the result');
      try { inside(native, report, 'file'); } catch { report = join(native, 'enemy-report.html'); }
    }
    const reportName = relative(plan.output, report);
    const evidenceName = relative(plan.output, plan.evidence);
    const result = {
      schema: 1, status: 'completed', skill_version: '1', ...fields, run_id: plan.runId, trace_id: trace.traceId,
      report: reportName, report_sha256: await artifactDigest(plan.output, reportName),
      evidence: evidenceName, evidence_sha256: await artifactDigest(plan.output, evidenceName),
      unverified: plan.runner === 'antigravity' ? ['Tactical interpretations need coach verification']
        : plan.runner === 'vertex' ? ['Sampled clips and interpretations need coach review. Standalone 3D and Tactical Lab placements are illustrative.']
        : plan.skill === 'soccer-player' ? ['Engine-selected track identity needs coach verification'] : []
    };
    const { bytes, manifest, runHash } = encodeReport(result);
    writeFileSync(join(plan.output, 'tactixcore-run.json'), bytes, { mode: 0o600, flag: 'wx' });
    writeFileSync(join(plan.output, 'manifest.json'), manifest, { mode: 0o600, flag: 'wx' });
    out(JSON.stringify({ ...result, run_sha256: runHash, directory: plan.output }));
    return 0;
  } catch (cause) {
    error = 'analysis_failed';
    const detail = cause?.message ? ` (${cause.message})` : '';
    const logHint = plan.logPath ? ` Log: ${plan.logPath}` : '';
    err(`Analysis failed or did not produce a verified report${detail}. Run ID: ${plan.runId}.${logHint}`);
    return 1;
  } finally {
    tool.end({}, error);
    if (!parent) {
      root.end({}, error);
      if (!await trace.flush()) err('OTLP trace export failed.');
    }
  }
}
