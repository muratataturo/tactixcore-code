import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { collectCandidates } from '../improve.mjs';
import { example } from './match.mjs';

const before = [
  'export function summarize(shots) {',
  '  const xg = shots.reduce((sum, s) => sum + s.xg, 0);',
  '  return {',
  '    shots: shots.length,',
  '    xg: xg.toFixed(2)',
  '  };',
  '}',
  ''
].join('\n');
const after = [
  'export function summarize(shots, half = 0) {',
  '  const selected = half === 0 ? shots',
  '    : shots.filter(s => {',
  '      const period = s.half ?? (s.minute > 45 ? 2 : 1);',
  '      return period === half;',
  '    });',
  '  const xg = selected.reduce((sum, s) => sum + s.xg, 0);',
  '  return {',
  '    shots: selected.length,',
  '    xg: xg.toFixed(2),',
  '    xgPerShot: selected.length',
  '      ? (xg / selected.length).toFixed(2)',
  '      : null',
  '  };',
  '}',
  ''
].join('\n');

export function createDemo(dir) {
  const root = join(dir, 'North FC');
  mkdirSync(root, { mode: 0o700 });
  writeFileSync(join(root, 'shots.json'), JSON.stringify(example, null, 2) + '\n');
  writeFileSync(join(root, 'notes.md'), '# 次の試合に向けて\n\n- 64分の決定機を映像で確認する\n');
  writeFileSync(join(root, 'README.md'), '# North FC\n\n架空のシュート記録です。実際の試合情報は含まれません。\n');
  const [proposal] = collectCandidates(['a', 'b', 'c'].map(value => ({
    kind: 'missing_evidence', skill_id: 'soccer-ownteam', trace_id: value.repeat(32), reviewed: true
  })));
  const dirPath = join(root, '.local', 'autonomy', 'tactixcore-code-candidates');
  mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  writeFileSync(join(dirPath, proposal.candidate_id + '.json'), JSON.stringify(proposal), { mode: 0o600 });
  const path = 'analysis.mjs';
  writeFileSync(join(root, path), before);
  return { root, demoEdit: { path, after } };
}
