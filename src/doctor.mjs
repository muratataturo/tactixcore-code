import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { adkResources, analysisSkills, reviewResources } from './analysis.mjs';
import pkg from '../package.json' with { type: 'json' };

export const readinessSchema = 'soccer-code-readiness/v1';

function available(path, mode = constants.R_OK) {
  try {
    accessSync(path, mode);
    return statSync(path).isFile();
  } catch { return false; }
}

function writable(path) {
  try {
    accessSync(path, constants.W_OK | constants.X_OK);
    return statSync(path).isDirectory();
  } catch { return false; }
}

function inspectManifest(root, skill) {
  const { moduleFile, python, base } = adkResources(root, skill);
  const missing = [];
  if (!moduleFile || !available(moduleFile)) missing.push('adk_entrypoint');
  if (!python) missing.push('adk_python');
  if (!base || !writable(base)) missing.push('output_parent');
  return { skill_id: skill, input: 'manifest', missing };
}

function inspectReview(root, skill, python) {
  const missing = [];
  if (!python) missing.push('python3_on_path');
  let entrypoint = null;
  try {
    const assets = reviewResources(root, skill);
    if (![assets.definition, assets.entrypoint, assets.template].every(path => available(path))) throw new Error();
    entrypoint = assets.local?.entrypoint ? 'playground' : 'bundled';
  } catch { missing.push('review_skill'); }
  const parent = join(root, 'temp', 'artifacts', 'runs', skill);
  if (!writable(parent) || realpathSync(parent) !== parent) missing.push('review_parent');
  return { skill_id: skill, input: 'audited-video', entrypoint, missing };
}

// Inventory only. Opening a specific match, running Python and contacting
// providers are all deliberately outside this diagnostic.
export function inspectPlayground(path, env, keyStatus) {
  if (!path.trim()) throw new Error('Playground required');
  const root = realpathSync(path);
  if (!statSync(root).isDirectory()) throw new Error('Playground directory required');
  const python = (env.PATH ?? '').split(delimiter).some(dir =>
    isAbsolute(dir) && available(join(dir, 'python3'), constants.X_OK));
  const skills = [
    ...Object.keys(analysisSkills).map(skill => inspectManifest(root, skill)),
    ...['own-team-match-review', 'opponent-scouting-gameplan'].map(skill => inspectReview(root, skill, python))
  ];
  return {
    schema: readinessSchema, component: pkg.name, version: pkg.version, node: process.versions.node,
    openrouter: keyStatus, skills
  };
}
