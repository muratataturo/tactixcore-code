// Optional end-to-end acceptance test. Use a local Chromium installation,
// a new browser context, throwaway repositories and synthetic provider events.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { fixtureAnalysis, setup } from '../test-support/ade.mjs';
import { fixtureKey, reply } from '../test-support/ade-stream.mjs';

const packageRoot = process.env.ADE_BUILD_ROOT || fileURLToPath(new URL('../', import.meta.url));
const { startAde } = await import(pathToFileURL(resolve(packageRoot, 'src/ade/server.mjs')));
const { example } = await import(pathToFileURL(resolve(packageRoot, 'src/ade/match.mjs')));
const binary = process.env.ADE_BROWSER_PATH || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium-browser'
].find(existsSync);
const browser = await chromium.launch({
  executablePath: binary, headless: true, args: ['--disable-background-networking', '--disable-sync', '--no-first-run']
});
const tasks = [], issues = [];
const after = fn => tasks.unshift(fn);
const click = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' }).click();
const visible = (page, selector, text) => page.locator(selector).filter({ hasText: text }).last().waitFor({ state: 'visible' });

async function open(url) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'ja-JP' });
  const origin = new URL(url).origin;
  page.setDefaultTimeout(12000);
  page.on('pageerror', error => issues.push(error.name + ' ' + error.message));
  page.on('console', event => { if (event.type() === 'error') issues.push(event.text()); });
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    issues.push('unexpected external request');
    return route.abort();
  });
  await page.goto(url);
  await page.locator('#shell').waitFor({ state: 'visible' });
  assert.equal(page.url(), origin + '/');
  assert.doesNotMatch(await page.locator('#top').innerText(), /null|undefined/);
  return page;
}

async function screenshot(page, name) {
  const dir = process.env.ADE_SCREEN_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.mouse.move(1, 1);
  await page.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' });
}

async function fits(page, width, height) {
  await page.setViewportSize({ width, height });
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const overflow = await page.locator('body,#sidebar,#top,#timeline,#composer,#tabs,#panel,#status').evaluateAll(items =>
    items.filter(el => el.clientWidth && el.scrollWidth - el.clientWidth > 2).map(el => el.id));
  assert.deepEqual(overflow, [], 'unexpected horizontal overflow at ' + width + ' in ' + overflow.join(', '));
}

async function demo() {
  const f = setup({ after });
  const cli = resolve(packageRoot, 'bin/tactixcore-code.mjs');
  const child = spawn(process.execPath, [cli, 'ade', '--demo', '--no-open'], {
    cwd: f.root, env: { HOME: f.root, TMPDIR: f.base, PATH: process.env.PATH }, stdio: ['ignore', 'pipe', 'pipe']
  });
  const exit = once(child, 'exit');
  after(async () => { if (child.exitCode === null) child.kill(); await exit; });
  const lines = createInterface({ input: child.stdout });
  const [line] = await Promise.race([once(lines, 'line'), exit.then(() => [null])]);
  assert(line?.startsWith('TactixCore Code ADE'));
  const page = await open(line.split(' ').at(-1));
  await visible(page, '.prose table', '1.29');
  await visible(page, '.stats', '1.86');
  assert.equal(await page.locator('.dot').count(), 12);
  await screenshot(page, 'ade');
  const panel = page.locator('#panel');
  await click(page, /前後半の集計を実装/);
  await visible(page, '.diff-scroll', 'xgPerShot');
  await screenshot(page, 'ade-code');
  await click(panel, '構文チェック');
  await visible(page, '#messages', '構文チェック に合格');
  // Hold back one thread switch to exercise quick consecutive actions.
  const lag = async route => {
    if (route.request().postDataJSON().git) await new Promise(resolve => setTimeout(resolve, 300));
    await route.fallback();
  };
  await page.route('**/api/state', lag);
  await click(page, /シュートと決定機の分析/);
  await click(page, 'スレッドを比較');
  await page.getByLabel('比較するスレッド').selectOption({ label: '次の試合の確認事項' });
  await page.unroute('**/api/state', lag);
  await visible(page, '#top', 'シュートと決定機の分析');
  await visible(page, '.compared', 'ラストパス');
  await click(panel, 'この発言を引用');
  assert.match(await page.locator('#prompt').inputValue(), /ラストパス/);
  await page.locator('#prompt').fill('');
  await click(panel, '入れ替え');
  await visible(page, '#top', '次の試合');
  await visible(page, '.compared', '1.86');
  await click(panel, '入れ替え');
  await visible(page, '#top', 'シュートと決定機');
  await click(page, 'ピッチ');
  await visible(page, '.stats', '1.86');
  if (process.env.ADE_TEST_VIDEO) {
    const file = readFileSync(process.env.ADE_TEST_VIDEO);
    const observed = [];
    const receive = request => { if (request.method() === 'POST') observed.push(request.postData() || ''); };
    page.on('request', receive);
    await page.getByLabel('手元の試合映像').setInputFiles({ name: 'private-video-fixture.mp4', mimeType: 'video/mp4', buffer: file });
    await page.waitForFunction(() => document.querySelector('video')?.readyState >= 1);
    await page.locator('video').evaluate(player => { player.currentTime = 1.25; });
    await click(panel, '時刻を記録');
    await click(panel, '次のシュート');
    await click(panel, '前のシュート');
    await page.waitForFunction(() => Math.abs(document.querySelector('video')?.currentTime - 1.25) < 0.01);
    await click(panel, 'JSON を作成');
    await click(page.locator('#dialog'), '差分を確認');
    await visible(page, '.diff-scroll', '"videoSeconds": 1.25');
    page.off('request', receive);
    assert(observed.every(body => !body.includes('private-video-fixture') && !body.includes(file.toString('base64'))));
    await click(panel, '却下');
    await visible(page, '.file-info', '却下済み');
    await click(page, 'ピッチ');
    await click(page, '映像を閉じる');
    await page.locator('#dialog button[type=submit]').click();
    await page.locator('video').waitFor({ state: 'detached' });
    console.log('Passed local video playback, event marks and timestamp-only JSON proposal.');
  }
  await click(panel, '後半');
  await visible(page, '.stats', '1.29');
  await page.getByLabel('選手で絞り込む').selectOption('田中');
  await visible(page, '.stats', '0.69');
  await click(panel, 'xG 推移');
  await visible(page, '.trend', '累積 xG');
  await page.locator('.trend .dot').first().click();
  await visible(page, '.selection', '58′');
  await click(panel, 'ピッチに戻す');
  await visible(page, '.selection', '58′');
  await click(panel, '次のシュート');
  await visible(page, '.selection', '64′');
  await click(panel, '集計する');
  await visible(page, '.prose', '0.69');
  await click(panel, 'この場面を引用');
  assert.match(await page.locator('#prompt').inputValue(), /\/note .*[\s\S]*64分 田中/);
  await page.locator('#prompt').press('Enter');
  await visible(page, '.note', '田中');
  await page.getByRole('button', { name: 'レポートを作成' }).last().click();
  await visible(page, '.diff-scroll', '0.69');
  await click(panel, '反映する');
  await visible(page, '.file-info', '反映済み');
  await click(panel, '変更一覧に戻る');
  await click(page, 'Skill の改善候補');
  await click(panel, /soccer-ownteam/);
  await visible(page, '.diff-scroll', '集計対象');
  await click(page, '設定');
  await click(page, 'ダーク表示にする');
  await page.keyboard.press('Escape');
  await click(page, /^ピッチ$/);
  await page.getByLabel('選手で絞り込む').selectOption('');
  await click(panel, '全体');
  for (const w of [1180, 1081, 1024, 768, 760, 390, 360, 320]) await fits(page, w, 800);
  await click(page, '作業パネルを開く');
  await fits(page, 320, 750);
  await fits(page, 390, 844);
  await screenshot(page, 'ade-mobile');
  await click(page, 'パネルを閉じる');
  await page.keyboard.press('Control+k');
  const search = page.getByRole('searchbox');
  await search.fill('次の試合');
  await search.evaluate(input => {
    const key = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    Object.defineProperty(key, 'keyCode', { value: 229 });
    input.dispatchEvent(key);
  });
  assert.ok(await search.isVisible(), 'IME confirmation must leave the palette open');
  await page.keyboard.press('Enter');
  await visible(page, '.note', 'ラストパス');
  await page.reload();
  await visible(page, '.note', 'ラストパス');
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  await page.close();
  child.kill();
  assert.equal((await exit)[0], 0);
  console.log('Passed demo, thread comparison, linked shot filters, xG curve, report approval, Skill review, dark and mobile layouts, palette and reload.');
}

async function project() {
  const f = setup({ after });
  fixtureAnalysis(f);
  f.git('init', '-q', '-b', 'main');
  const old = 'export const period = 1;\n\n// Match clock\nexport const minute = 35;\n';
  const accepted = 'export const period = 2;\n\n// Match clock\nexport const minute = 64;\n';
  const path = 'match.mjs';
  const file = f.write(path, old);
  f.write('match.test.mjs', 'import test from "node:test"; test("simple match", () => {});');
  f.write('README.md', '# 開発メモ\n\n<img src="https://example.invalid/private">\n\n![a](https://example.invalid/blocked)');
  f.write('shots.json', JSON.stringify(example));
  f.git('add', 'README.md', path, 'match.test.mjs', 'shots.json');
  f.git('commit', '-qm', 'Synthetic fixture');
  const requests = [];
  const queue = [
    { name: 'workspace_read', params: { path } }, { name: 'propose_file', params: { path, content: accepted } },
    '変更案を確認してください。', '確認しました。'
  ];
  const server = await startAde({ root: f.root, profile: f.profile, env: {}, matchPath: 'shots.json',
    allowTests: true, key: fixtureKey, fetchModel: async (_url, init) => {
      requests.push(JSON.parse(init.body));
      return reply(queue.shift());
    },
    analysisStart: async ({ artifact, evidence }) => {
      mkdirSync(dirname(artifact), { recursive: true });
      writeFileSync(artifact, '<html><body><h2>試合の要点</h2><p>後半の得点</p>' +
        '<img src="https://example.invalid/private"><script>window.unexpected=true</script>' +
        '<iframe src="https://example.invalid/hidden"></iframe></body></html>');
      writeFileSync(evidence, '{"verified_fixture":true}');
      return 0;
    }
  });
  after(() => server.close());
  const page = await open(server.url);
  const panel = page.locator('#panel');
  const dialog = page.locator('#dialog');
  const prompt = page.locator('#prompt');
  await visible(page, '.stats', '1.86');
  const split = page.locator('#split');
  const width = await split.getAttribute('aria-valuenow');
  await split.press('ArrowLeft');
  assert.notEqual(await split.getAttribute('aria-valuenow'), width);
  await click(page, '分析');
  await click(panel, /^自チーム分析/);
  await page.getByLabel('チーム ID').fill('club');
  await page.getByLabel('試合 ID').fill('match1');
  await page.getByLabel('台帳のパス').fill('input.json');
  await click(panel, '実行計画を確認');
  await click(page, '分析を実行');
  await click(dialog, '照合して実行');
  await visible(page, '.result', '照合済み');
  await click(page.locator('.result'), 'レポート');
  await visible(page, '.report', '後半の得点');
  assert.equal(await page.locator('.report script,.report img,.report iframe').count(), 0);
  await click(panel, '根拠');
  await visible(page, '.doc-scroll', 'verified_fixture');
  await click(panel, '内容を引用');
  assert.match(await prompt.inputValue(), /verified_fixture/);
  assert.equal(requests.length, 0);
  await prompt.fill('');
  await click(page, 'ファイル');
  await click(panel, /^README.md/);
  await visible(page, '.prose', '開発メモ');
  assert.equal(await panel.locator('img,iframe,script').count(), 0);
  await click(panel, '一覧に戻る');
  await click(panel, /^match\.mjs/);
  await panel.locator('.file-source').evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node.querySelector('.syntax-comment'));
    document.getSelection().removeAllRanges();
    document.getSelection().addRange(range);
  });
  await click(panel, '選択行を引用');
  assert.match(await prompt.inputValue(), /match\.mjs#L3/);
  await prompt.fill('');
  await click(panel, '編集');
  await page.getByLabel('ファイルを編集').fill(accepted);
  await page.getByLabel('ファイルを編集').press('Control+s');
  await visible(page, '.diff-scroll', 'period = 2');
  await click(panel, '次の変更箇所');
  await visible(page, '.hunks', '2 / 2');
  await click(panel, '構文チェック');
  await visible(page, '#messages', '構文チェック に合格');
  assert.equal(readFileSync(file, 'utf8'), old);
  await click(panel, '反映する');
  await visible(page, '.file-info', '反映済み');
  assert.equal(readFileSync(file, 'utf8'), accepted);
  await click(panel, '反映を戻す');
  await visible(page, '.file-info', '取消済み');
  assert.equal(readFileSync(file, 'utf8'), old);
  console.log('Passed planning, approval, inert report and Markdown views, evidence, syntax check and undo.');

  await page.getByRole('button', { name: '開発に引き継ぐ' }).first().click();
  await click(dialog, /^専用の Git 作業ツリー/);
  await visible(page, '#top', '分岐');
  await visible(page, '#status', 'ade/');
  await page.waitForFunction(() => document.querySelector('#prompt').value.includes('1.86'));
  assert.equal(requests.length, 0);
  await page.getByLabel('操作範囲').selectOption('propose');
  await click(page, '送信');
  await click(dialog, '送信する');
  await visible(page, '.proposal', 'match.mjs');
  assert.equal(requests.length, 3);
  assert.match(JSON.stringify(requests[0]), /1\.86/);
  assert.doesNotMatch(JSON.stringify(requests), /verified_fixture/);
  await page.locator('.proposal').last().click();
  await visible(page, '.diff-scroll', 'period = 2');
  await screenshot(page, 'ade-development');
  await click(panel, '反映する');
  await visible(page, '.file-info', '反映済み');
  assert.equal(readFileSync(file, 'utf8'), old);
  await click(page, 'プロジェクトのテスト');
  await click(dialog, 'テストを実行');
  await visible(page, '#messages', 'テスト に合格');
  await click(panel, '変更一覧に戻る');
  await click(panel, /^M\s*match\.mjs/);
  await visible(page, '.file-info', 'HEAD → 作業ファイル');
  await visible(page, '.diff-scroll', 'period = 2');
  await click(panel, '差分を引用');
  assert.match(await prompt.inputValue(), /period = 2/);
  await click(page, 'ファイル');
  await click(panel, /^match\.mjs/);
  await click(panel, '会話に添付');
  await page.getByLabel('操作範囲').selectOption('ask');
  await click(page, '送信');
  await click(dialog, '送信する');
  await visible(page, '.prose', '確認しました。');
  assert.equal(requests.length, 4);
  assert.match(JSON.stringify(requests[3].messages.at(-1)), /contents/);
  await click(page, 'スレッドの操作');
  await click(dialog, /名前を変更/);
  await dialog.locator('input').fill('選手分析の検証');
  await click(dialog, '保存');
  await visible(page, '#top', '選手分析の検証');
  await click(page, 'スレッドの操作');
  await click(dialog, '上部に固定');
  await visible(page, '#threads .thread-item:first-of-type', '選手分析の検証');
  await page.reload();
  await visible(page, '#top', '選手分析の検証');
  await click(page, 'スレッドの操作');
  await click(dialog, 'アーカイブ');
  await visible(page, '#top', 'シュート分析');
  await click(page, 'アーカイブ');
  await click(page.locator('#threads'), /選手分析の検証/);
  await click(page, 'このスレッドを復元する');
  await page.locator('#compose').waitFor({ state: 'visible' });
  await visible(page, '#top', '選手分析の検証');
  assert.equal(readFileSync(file, 'utf8'), old);
  await page.close();
  console.log('Passed worktree handoff, simulated Pi tools, file approval, node --test, Git diff, attachment, pin, archive and restore.');
}

try {
  await demo();
  await project();
  assert.deepEqual(issues.map(text => text.replace(/#[\w-]{32,}/g, '#…')), []);
} finally {
  await browser.close();
  for (const task of tasks) await task();
}
