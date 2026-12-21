import { matchReport } from './match.mjs';
import { ensure } from './errors.mjs';
import { digest } from '../analysis-plan.mjs';
import { BUILTIN_VIDEO_SKILLS } from '../video-skills.mjs';
import { loadSportProfileRegistry } from '../sport-profiles.mjs';

export const skillNames = {
  'soccer-ownteam': '自チーム分析', 'soccer-opponent': '対戦相手分析', 'soccer-player': '選手分析',
  ...Object.fromEntries(BUILTIN_VIDEO_SKILLS.map(s => [s.id, s.label]))
};

export function matchAnswer(match, half = 0, player, { registry } = {}) {
  const sportRegistry = registry ?? loadSportProfileRegistry();
  const profile = sportRegistry.resolve(match?.sport ?? 'soccer');
  ensure(match, 'NO_MATCH', 'シュート記録を読み込むか、サンプル試合を開いてください。');
  const shots = match.shots.filter(s => !player || s.player === player);
  ensure(shots.length, 'NO_PLAYER', '記録にある選手を指定してください。');
  const selected = half ? shots.filter(s => s.half === half) : shots;
  let best = selected[0];
  for (let i = 1; i < selected.length; i++) if (selected[i].xg > best.xg) best = selected[i];
  const text = matchReport({ ...match, shots }, half, player, { registry: sportRegistry });
  const first = { attempts: 0, xg: 0 }, second = { attempts: 0, xg: 0 };
  for (let i = 0; i < shots.length; i++) {
    const s = shots[i];
    const bucket = s.half === 1 ? first : second;
    bucket.attempts++;
    bucket.xg += s.xg;
  }
  const delta = Number((second.xg - first.xg).toFixed(2));
  const summary = !half && profile.periods.length === 2 && first.attempts && second.attempts
    ? '1本あたりの ' + profile.metricLabel + ' は' + profile.periods[0] + 'の **' + (first.xg / first.attempts).toFixed(2) + '** から' + profile.periods[1] + 'の **'
      + (second.xg / second.attempts).toFixed(2) + '** へ。合計 ' + profile.metricLabel + ' の差は '
      + (delta >= 0 ? '+' : '') + delta.toFixed(2) + ' です。' : '';
  return { text: [text, summary].filter(Boolean).join('\n\n'), focus: best?.id,
    half, player, matchHash: digest(JSON.stringify(match)), kind: 'shots' };
}

export function localReply(prompt, { match, workspace, analysis, progress }) {
  const [command, ...args] = prompt.split(/\s+/);
  if (command === '/doctor') {
    const { skills } = analysis.diagnose();
    progress('分析環境を確認', '5 経路');
    return { text: '### 分析環境の確認\n\n' + skills.map(s =>
      '- **' + skillNames[s.skill_id] + '**　' + (s.missing.length ? s.missing.join(' / ') + ' が不足' : '必要なファイルあり')).join('\n')
      + '\n\n認証や素材の有効性は実行前に確認してください。', kind: 'diagnosis' };
  }
  if (command === '/git' || command === '/status') {
    const git = workspace.status();
    progress('Git の状態を確認');
    let body = '';
    if (git) {
      for (let i = 0; i < git.files.length; i++) {
        const file = git.files[i];
        body += (i ? '\n' : '') + '- ' + file.code + (file.staged ? ' [staged]' : '') + '　' + file.path;
      }
    }
    return { text: !git ? 'このフォルダは Git リポジトリのルートではありません。'
      : '**' + git.branch + '**　' + (git.head?.slice(0, 8) ?? '初回コミット前') + '\n\n' +
      (body || '表示対象の変更はありません。'), kind: 'git' };
  }
  if (command === '/files') {
    const entries = workspace.list(args.join(' '));
    progress('フォルダを確認', args.join(' ') || '.');
    let body = '';
    for (let i = 0; i < entries.length; i++) {
      body += (i ? '\n' : '') + '- ' + entries[i].path + (entries[i].directory ? '/' : '');
    }
    return { kind: 'files', text: body || 'ファイルがありません。' };
  }
  if (command === '/match' || (match && !command.startsWith('/') && /xg|シュート|得点|前半|後半|チャンス/i.test(prompt))) {
    const half = command === '/match' ? Number(args[0] ?? 0) :
      prompt.includes('前半') === prompt.includes('後半') ? 0 : prompt.includes('前半') ? 1 : 2;
    ensure([0, 1, 2].includes(half), 'BAD_PERIOD', '/match 1 で前半、/match 2 で後半を選びます。');
    progress('シュート記録を集計', 'ローカル');
    const mentioned = [];
    if (match) {
      const seenPlayers = new Set();
      for (let i = 0; i < match.shots.length; i++) {
        const name = match.shots[i].player;
        if (!seenPlayers.has(name) && prompt.includes(name)) {
          seenPlayers.add(name);
          mentioned.push(name);
        }
      }
    }
    const player = command === '/match' ? args.slice(1).join(' ') : mentioned.length === 1 ? mentioned[0] : '';
    const registry = workspace?.root ? loadSportProfileRegistry({ playgroundRoot: workspace.root }) : undefined;
    return matchAnswer(match, half, player || undefined, { registry });
  }
  ensure(command === '/help', 'LOCAL_ONLY',
    'ローカルでは /help で使える操作を確認できます。自由な質問は Pi を選択してください。');
  return { text: '### ローカル操作\n\n- /doctor　5種類の分析環境を診断\n- /git（/status）　ブランチと変更を確認\n- /files　フォルダを確認\n- /match　シュートを集計（1 は前半、2 は後半）\n- /match 0 選手名　選手別に集計\n- /note メモ　このスレッドに保存\n- /todo タスク　チェックリストに追加\n- /thinking レベル　Pi の推論レベルを切替（auto / off / minimal / low / medium / high）\n- /compact　古い履歴を要約して圧縮\n- /dev チーム名　dev のチームを検索\n\nファイルの編集や変更案の確認は作業パネルで行えます。' };
}
