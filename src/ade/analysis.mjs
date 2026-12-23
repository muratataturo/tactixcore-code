import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { planAnalysis, executeAnalysis } from '../analysis.mjs';
import { describePlan, digest } from '../analysis-plan.mjs';
import { verifyReport } from '../reports.mjs';
import { inspectPlayground } from '../doctor.mjs';
import { loadVideoSkillRegistry } from '../video-skills.mjs';
import { ensure, line, AdeError } from './errors.mjs';
import { allowedText } from './workspace.mjs';

function local(roots, input) {
  const list = Array.isArray(roots) ? roots : [roots];
  const raw = line(input, 4096);
  const resolved = isAbsolute(raw) ? realpathSync(raw) : realpathSync(resolve(list[0], raw));
  for (let i = 0; i < list.length; i++) {
    let base;
    try { base = realpathSync(list[i]); } catch { continue; }
    const rel = relative(base, resolved);
    if (rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)) return resolved;
  }
  ensure(false, 'OUTSIDE_PROJECT', '分析用の作業領域に含まれるファイルを指定してください。');
}

const manifests = ['soccer-ownteam', 'soccer-opponent', 'soccer-player'];
const vertexModels = ['gemini-4-neon', 'gemini-helium', 'gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-4-argon'];
const vertexThinking = ['low', 'medium', 'high'];

function inputs(form, registry) {
  const { skill, team, game, opponent, player, input, videos, bundle,
    runner, model, thinkingLevel, allowVertexMedia, teamName, ownKit,
    opponentName, opponentKit, playerName, playerKit, maxClips, clipsSpec, useAnnotations,
    rerenderFrom, seededAnnosJson } = form ?? {};
  const videoSkill = registry.byId.get(skill) ?? null;
  ensure(manifests.includes(skill) || Boolean(videoSkill));
  const spec = { skill, team: line(team, 80) };
  if (skill === 'soccer-opponent' || videoSkill?.mode === 'opponent') spec.opponent = line(opponent, 80);
  if (skill === 'soccer-player') spec.player = line(player, 80);
  if (videoSkill?.mode === 'player' && (videoSkill.requiredIds.includes('player') || player)) {
    ensure(player, 'BAD_INPUTS', '選手 ID を入力してください。背番号などを使ったローカルの識別子を指定できます。');
    spec.player = line(player, 80);
  }
  if (manifests.includes(skill)) {
    spec.game = line(game, 80);
    spec.input = line(input, 1024);
  } else {
    if (game) spec.game = line(game, 80);
    const maxV = videoSkill?.maxVideos ?? 1;
    ensure(Array.isArray(videos) && videos.length && videos.length <= maxV,
      'VIDEO_COUNT', '対象映像の数を確認してください。');
    spec.videos = videos.map(video => line(video, 2048));
    if (bundle) spec.bundle = line(bundle, 1024);
    if (runner === 'vertex') {
      ensure(allowVertexMedia === true, 'VERTEX_CONSENT', 'Vertex AI への映像送信を許可するチェックを入れてください。');
      spec.runner = 'vertex';
      spec.allowVertexMedia = true;
      spec.model = vertexModels.includes(model) ? model : 'gemini-4-neon';
      spec.thinkingLevel = vertexThinking.includes(thinkingLevel) ? thinkingLevel : 'low';
      if (teamName) spec.teamName = line(teamName, 80);
      if (ownKit) spec.ownKit = line(ownKit, 120);
      if (opponentName) spec.opponentName = line(opponentName, 80);
      if (opponentKit) spec.opponentKit = line(opponentKit, 120);
      if (playerName) spec.playerName = line(playerName, 80);
      if (playerKit) spec.playerKit = line(playerKit, 120);
      if (maxClips !== undefined) {
        const n = Number(maxClips);
        ensure(Number.isInteger(n) && n >= 4 && n <= 40, 'BAD_MAX_CLIPS', 'クリップ数は 4〜40 の範囲で指定してください。');
        spec.maxClips = n;
      }
      if (clipsSpec) spec.clipsSpec = line(clipsSpec, 1024);
      if (typeof useAnnotations === 'boolean') spec.useAnnotations = useAnnotations;
      if (rerenderFrom) spec.rerenderFrom = line(rerenderFrom, 1024);
      if (seededAnnosJson) spec.seededAnnosJson = line(seededAnnosJson, 1024);
    }
  }
  ensure(allowedText(JSON.stringify(spec)), 'PROTECTED', '入力に保護対象の文字列が含まれています。');
  return spec;
}

export function analysisService(root, env, { keyAvailable, offline = false, start, vertexProject, vertexLocation, studioCacheDir } = {}) {
  const allowedInputRoots = studioCacheDir ? [root, studioCacheDir] : [root];
  function review(form) {
    const registry = loadVideoSkillRegistry({ playgroundRoot: root });
    const spec = inputs(form, registry);
    try {
      const rerenderFrom = spec.rerenderFrom && local(root, spec.rerenderFrom);
      const archived = rerenderFrom && existsSync(join(dirname(rerenderFrom), 'vertex_audit.json'));
      const videos = archived ? [] : spec.videos?.map(url => {
        if (!/^https:\/\//i.test(url)) return local(allowedInputRoots, url);
        const source = new URL(url);
        ensure(!source.username && !source.password, 'MEDIA_URL');
        return url;
      });
      // Project-relative options are resolved here. Only the existing Code
      // planner chooses the engine and constructs its argument array.
      const isVertex = spec.runner === 'vertex';
      const plan = planAnalysis(spec.skill === 'own-team-match-review' ? 'soccer-ownteam' : spec.skill, {
        playground: root, env, studioCacheDir, team: spec.team, game: spec.game, opponent: spec.opponent, player: spec.player,
        input: spec.input && local(root, spec.input), video: videos?.[0], videos,
        reviewBundle: !isVertex && spec.bundle ? local(root, spec.bundle) : undefined,
        ...(isVertex ? {
          runner: 'vertex',
          allowVertexMedia: true,
          model: spec.model,
          thinkingLevel: spec.thinkingLevel,
          teamName: spec.teamName,
          ownKit: spec.ownKit,
          opponentName: spec.opponentName,
          opponentKit: spec.opponentKit,
          playerName: spec.playerName,
          playerKit: spec.playerKit,
          maxClips: spec.maxClips,
          clipsSpec: spec.clipsSpec ? local(root, spec.clipsSpec) : undefined,
          rerenderFrom,
          seededAnnosJson: spec.seededAnnosJson ? local(root, spec.seededAnnosJson) : undefined,
          vertexProject,
          vertexLocation
        } : {})
      });
      const fields = describePlan(plan);
      // Preserve the generated match key through plan confirmation.
      if (isVertex && !spec.game) spec.game = fields.match_id;
      ensure(fields.plan_sha256, 'PLAN_REQUIRED', '監査済みの入力を選んでください。');
      return { plan, fields, spec };
    } catch (error) {
      if (error instanceof AdeError) throw error;
      throw new AdeError('BAD_INPUTS', spec.runner === 'vertex'
        ? 'Vertex AI 動画分析の条件または認証を確認してください（プロジェクト ID・映像 URL/MP4・送信同意が必要です）。'
        : '対象・入力ファイル・分析環境のいずれかが一致しません。映像分析には監査済みの素材が必要です。');
    }
  }
  async function execute(record, signal) {
    ensure(!offline, 'OFFLINE', 'オフラインでは外部の分析を起動できません。');
    const { plan, fields } = review(record.spec);
    ensure(fields.plan_sha256 === record.fields.plan_sha256, 'STALE_PLAN', '分析計画が変わりました。内容を再確認してください。', 409);
    return runPlan(plan, fields, signal);
  }
  async function runPlan(plan, fields, signal) {
    signal.throwIfAborted();
    let run;
    let errDetail = '';
    let loggedPath = '';
    const status = await executeAnalysis(plan, { env, signal, start, expectedPlanSha256: fields.plan_sha256,
      out: text => { run = JSON.parse(text); },
      err: text => {
        if (typeof text !== 'string') return;
        const logMatch = /Log:\s+(.+?)\s*$/m.exec(text);
        if (logMatch) loggedPath = logMatch[1].trim();
        const lines = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        for (let i = lines.length - 1; i >= 0; i--) {
          const lineText = lines[i];
          if (/^\[analysis\].*実行中/.test(lineText)) continue;
          const safe = lineText
            .replace(/https?:\/\/\S+/g, '<URL>')
            .replace(/ya29\.[A-Za-z0-9._-]+/g, '<TOKEN>')
            .replace(/\/Users\/[^/\s]+\//g, '~/')
            .slice(0, 420);
          if (allowedText(safe)) { errDetail = safe; break; }
        }
      } });
    signal.throwIfAborted();
    if (status !== 0 || run?.plan_sha256 !== fields.plan_sha256) {
      const failure = new AdeError('ANALYSIS_FAILED', errDetail
        ? '分析が完了しませんでした（' + errDetail + '）。'
        : '分析が完了しませんでした。入力、エンジン、実行環境を確認してください。');
      let canRerender = false;
      let rerenderDir;
      if (plan.runner === 'vertex' && loggedPath) {
        try {
          const engineDir = join(dirname(loggedPath), 'engine');
          const reportData = join(engineDir, 'report_data.json');
          if (existsSync(reportData)) {
            const safeEngine = local(root, engineDir);
            rerenderDir = relative(root, safeEngine);
            canRerender = true;
          }
        } catch { /* ignore invalid log dir */ }
      }
      failure.analysisRetry = { canRerender, ...(rerenderDir ? { rerenderDir } : {}) };
      throw failure;
    }
    const verified = await verifyReport(run.directory, run.run_sha256);
    ensure(verified.run_id === plan.runId && verified.plan_sha256 === fields.plan_sha256, 'UNVERIFIED');
    return { ...verified, directory: relative(root, local(root, run.directory)), report: run.report, evidence: run.evidence };
  }
  async function preview(report, part) {
    ensure(['report', 'evidence'].includes(part));
    try {
      const directory = local(root, report.directory);
      const result = await verifyReport(directory, report.run_sha256);
      const path = local(directory, report[part]);
      ensure(statSync(path).size <= 2 * 1024 * 1024, 'TOO_LARGE', '2 MiB を超える成果物は保存先で確認してください。');
      const bytes = readFileSync(path);
      ensure(digest(bytes) === result[part + '_sha256'], 'UNVERIFIED');
      return { part, text: bytes.toString('utf8'), verified: result, path };
    } catch (error) {
      if (error?.code === 'TOO_LARGE') throw error;
      throw new AdeError('UNVERIFIED', '保存時の記録と照合できません。変更された成果物は表示しません。', 409);
    }
  }
  // Read only the pinned run and evidence. Never accept paths, labels or model choices from the UI.
  function readPinnedRun(directory, verified) {
    const read = (name, hash) => {
      const path = local(directory, name);
      ensure(path === join(directory, name) && statSync(path).size <= 4 * 1024 * 1024, 'UNVERIFIED');
      const bytes = readFileSync(path);
      ensure(digest(bytes) === hash, 'UNVERIFIED');
      return JSON.parse(bytes.toString('utf8'));
    };
    const run = read('tactixcore-run.json', verified.run_sha256);
    return { run, read };
  }
  function replaySource({ run, read }, directory, verified) {
    if (run.runner !== 'vertex' || !['soccer-ownteam', 'opponent-scouting-gameplan'].includes(run.skill_id)) return null;
    const evidence = read(run.evidence, verified.evidence_sha256);
    if (evidence.schema !== 'vertex-review-evidence/v2' || evidence.runner !== 'vertex'
      || evidence.team_id !== run.team_id || evidence.game_id !== run.match_id
      || evidence.index_html_sha256 !== verified.report_sha256 || !evidence.report_data_sha256) return null;
    const data = join(directory, 'engine/report_data.json');
    const audit = join(directory, 'engine/vertex_audit.json');
    return { run, evidence, data, read, canReplay: existsSync(data) && existsSync(audit) };
  }
  async function rerender(report, signal) {
    let plan;
    try {
      const directory = local(root, report.directory);
      const verified = await verifyReport(directory, report.run_sha256);
      ensure(verified.pinned, 'UNVERIFIED');
      const { run, evidence, data, read, canReplay } = replaySource(readPinnedRun(directory, verified), directory, verified);
      ensure(canReplay, 'UNVERIFIED');
      read('engine/report_data.json', evidence.report_data_sha256);
      if (evidence.vertex_audit_sha256) read('engine/vertex_audit.json', evidence.vertex_audit_sha256);
      if (evidence.initial_annotations_sha256) read('engine/initial_annotations.json', evidence.initial_annotations_sha256);
      else if (evidence.vertex_audit_sha256) ensure(!existsSync(join(directory, 'engine/initial_annotations.json')), 'UNVERIFIED');
      const [, model, thinkingLevel] = /^vertex-(gemini-[a-z0-9.-]+)-(low|medium|high)$/.exec(run.coverage);
      const labels = evidence.review_labels || {};
      plan = planAnalysis(run.skill_id, {
        runner: 'vertex', playground: root, env, team: run.team_id, opponent: run.opponent_id, game: run.match_id,
        teamName: labels.team_name || '自チーム', opponentName: labels.opponent_name || '対戦相手',
        ownKit: labels.own_kit || undefined, opponentKit: labels.opponent_kit || undefined,
        model, thinkingLevel, rerenderFrom: data
      });
      ensure(plan.runner === 'vertex' && plan.args.includes('--rerender-from') && !plan.args.includes('--allow-vertex-media'), 'UNVERIFIED');
    } catch {
      throw new AdeError('UNVERIFIED', '元の分析データと保存時の記録を照合できません。再生成を中止しました。', 409);
    }
    return runPlan(plan, describePlan(plan), signal);
  }
  async function inspectArtifacts(report) {
    try {
      const directory = local(root, report.directory);
      const result = await verifyReport(directory, report.run_sha256);
      const pinned = readPinnedRun(directory, result);
      const entryPath = local(directory, pinned.run.report);
      const engineDir = dirname(entryPath);
      const entryFile = basename(entryPath);
      let replay;
      try { replay = replaySource(pinned, directory, result); } catch { /* old runs are still readable */ }
      const isHtml = /\.html?$/i.test(entryFile);
      const candidates = [entryFile, 'report_data.json', 'initial_annotations.json', 'vertex_audit.json', 'evidence.json'];
      const seen = new Set();
      const files = [];
      for (const name of candidates) {
        if (seen.has(name)) continue;
        seen.add(name);
        const full = join(engineDir, name);
        try {
          const st = statSync(full);
          if (st.isFile()) files.push({ name, size: st.size, isEntry: name === entryFile });
        } catch { /* optional artifact absent */ }
      }
      const countDir = (sub, re) => {
        try {
          return readdirSync(join(engineDir, sub)).filter(n => re.test(n)).length;
        } catch { return 0; }
      };
      const listSample = (sub, re, limit = 6) => {
        try {
          return readdirSync(join(engineDir, sub)).filter(n => re.test(n)).sort().slice(0, limit).map(n => sub + '/' + n);
        } catch { return []; }
      };
      // Ledger HTML is displayed as inert text. Interactive viewers belong to video reviews.
      const interactive = isHtml && result.pinned && ['vertex', 'antigravity', 'workspace-skill'].includes(pinned.run.runner);
      const has3dViewer = interactive && existsSync(join(engineDir, 'blender_3d/reconstruction/viewer/index.html'));
      const hasTacticalLab = interactive && existsSync(join(engineDir, 'tactical_lab/full.html'));
      let totalBytes = 0;
      for (const f of files) totalBytes += f.size;
      return {
        directory,
        engineDir,
        entryFile,
        canRerender: Boolean(replay?.canReplay && result.pinned),
        canDownloadBundle: Boolean(result.pinned && replay?.evidence.display_assets?.['index.html'] === result.report_sha256),
        legacyReplay: Boolean(replay && !replay.evidence.vertex_audit_sha256),
        quality: replay?.evidence.report_quality?.schema === 'vertex-report-quality/v1' ? replay.evidence.report_quality : null,
        isHtml,
        interactive,
        files,
        totalBytes,
        has3dViewer,
        hasTacticalLab,
        viewer3dPath: has3dViewer ? 'blender_3d/reconstruction/viewer/index.html' : null,
        tacticalLabPath: hasTacticalLab ? 'tactical_lab/full.html' : null,
        sampleThumbs: listSample('thumbs', /\.(?:jpg|jpeg|png|webp)$/i, 6),
        mediaCounts: {
          clips: countDir('clips', /\.mp4$/i),
          thumbs: countDir('thumbs', /\.(?:jpg|jpeg|png|webp)$/i)
        },
        reportMeta: {
          skill_id: result.skill_id,
          team_id: replay?.run.team_id,
          match_id: replay?.run.match_id,
          game_ids: replay?.run.game_ids,
          coverage: pinned.run.coverage,
          run_id: result.run_id
        },
        verified: result
      };
    } catch {
      throw new AdeError('UNVERIFIED', '保存時の記録と照合できません。変更された成果物は表示しません。', 409);
    }
  }
  return {
    diagnose: () => inspectPlayground(root, env, keyAvailable ? 'configured' : 'not_checked'),
    plan: form => {
      const { spec, fields } = review(form);
      return { spec, fields };
    },
    execute, preview, inspectArtifacts, rerender
  };
}
