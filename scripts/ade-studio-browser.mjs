// Run against a scratch profile with synthetic Studio and Pi responses only.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { setup } from '../test-support/ade.mjs';
import { fixtureKey, reply } from '../test-support/ade-stream.mjs';
import { studioFixture } from '../test-support/ade-studio.mjs';

const root = process.env.ADE_BUILD_ROOT || fileURLToPath(new URL('../', import.meta.url));
const { startAde } = await import(pathToFileURL(resolve(root, 'src/ade/server.mjs')));
const binary = process.env.ADE_BROWSER_PATH || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/chromium',
  '/usr/bin/google-chrome', '/usr/bin/chromium-browser'
].find(existsSync);
const chrome = await chromium.launch({ executablePath: binary, headless: true,
  args: ['--disable-background-networking', '--disable-sync', '--no-first-run'] });
const tasks = [], errors = [];
const after = fn => tasks.unshift(fn);
const click = (area, name) => area.getByRole('button', { name, exact: typeof name === 'string' }).click();
const see = (area, value) => area.getByText(value, { exact: typeof value === 'string' }).first().waitFor();
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const clip = process.env.ADE_TEST_VIDEO;

async function shot(page, name) {
  const dir = process.env.ADE_SCREEN_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.mouse.move(1, 1);
  await page.screenshot({ path: join(dir, name + '.png'), animations: 'disabled' });
}
async function fit(page, width, height = 880) {
  await page.setViewportSize({ width, height });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const overflows = await page.locator('body,#tabs,#panel,#composer,#top,#sidebar,.sn-view,.sn-selection,.sn-compare,.sn-brand,#context').evaluateAll(
    els => els.filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 2).map(el => el.id || el.className));
  assert.deepEqual(overflows, [], 'overflow at width ' + width + ' in ' + overflows.join(', '));
  assert.doesNotMatch(await page.locator('#panel').innerText(), /\b(false|undefined|null)\b/);
}
async function open(options, width = 1440) {
  const host = await startAde({ env: { CLOUDSDK_CONFIG: join(options.profile, 'no-gcloud') }, ...options });
  after(() => host.close());
  const origin = new URL(host.url).origin;
  const page = await chrome.newPage({ viewport: { width, height: 900 }, locale: 'ja-JP' });
  page.setDefaultTimeout(30000);
  page.on('pageerror', err => errors.push(err.message));
  page.on('console', e => { if (e.type() === 'error' && !e.text().includes('Failed to load resource')) errors.push(e.text()); });
  await page.route('**/*', route => {
    const request = route.request();
    if (new URL(request.url()).origin !== origin) {
      errors.push('external browser request');
      return route.abort();
    }
    if (/PRIVATE_|synthetic-access|synthetic-refresh|\.mp4/i.test(request.postData() ?? '')) errors.push('unexpected private payload');
    return route.continue();
  });
  await page.goto(host.url);
  await page.locator('#shell').waitFor();
  assert.equal(page.url(), origin + '/');
  return page;
}

async function connected() {
  const f = setup({ after });
  const requests = [];
  let slow = false;
  const media = clip ? readFileSync(clip) : undefined;
  const source = studioFixture(f.profile, { media, respond: async (name, args, data) => {
    if (slow && name === 'get_analysis_results') await wait(500);
    if (media && name === 'get_video_download_info') data.chunk_bytes = Math.ceil(media.length / 3);
    if (clip && name === 'get_transition_annotations' && data.items[0]) {
      Object.assign(data.items[0].segment, { start_sec: 1, end_sec: 2 });
    }
  } });
  const page = await open({ root: f.root, profile: f.profile, key: fixtureKey,
    fetchStudio: source.fetchStudio, fetchModel: async (_url, options) => {
      requests.push(options.body);
      return reply('登録された局面の内訳を確認しました。');
    } });
  const panel = page.locator('#panel'), dialog = page.locator('#dialog');
  await see(panel, 'みなとユナイテッド');
  await see(page.locator('#composer'), 'Pi Auto');
  await fit(page, 1440, 900);
  await shot(page, 'studio-teams');
  assert.doesNotMatch(await panel.innerText(), /PRIVATE_|synthetic-user/);
  const prompt = page.locator('#prompt');
  await prompt.fill('/dev 白波');
  await see(page.locator('#hint'), /Pi への送信なし/);
  await prompt.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.sn-team').length === 1);
  assert.match(await panel.innerText(), /白波FC/);
  assert.equal(await prompt.inputValue(), '');
  await prompt.fill('devのチーム一覧を見せて');
  await prompt.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('.sn-team').length === 5);
  assert.equal(requests.length, 0);
  assert.doesNotMatch(await page.locator('#messages').innerText(), /白波FC|チーム一覧を見せて/);
  await panel.getByLabel('チーム名・IDで検索').fill('白波');
  assert.equal(await panel.locator('.sn-team').count(), 1);
  await panel.getByLabel('チーム名・IDで検索').fill('');
  await panel.getByLabel('試合あり').check();
  assert.equal(await panel.locator('.sn-team').count(), 3);
  await panel.getByLabel('試合あり').uncheck();
  await click(panel, /海岸通りSC/);
  await see(panel, /閲覧できる試合がありません/);
  await click(panel, 'チーム一覧');
  await click(panel, /みなとユナイテッド/);
  await see(panel, /第6節/);
  await panel.getByLabel('映像あり').check();
  assert.equal(await panel.locator('.sn-game').count(), 5);
  await panel.getByLabel('映像あり').uncheck();
  const boxes = panel.locator('.sn-pick input');
  for (let i = 0; i < 6; i++) await boxes.nth(i).click();
  assert.equal(await boxes.nth(5).isChecked(), false);
  await page.locator('#toasts .toast').waitFor({ state: 'hidden' });
  await click(panel, '5試合を比較');
  await see(panel, '試合別の注釈数');
  assert.equal(await panel.locator('.sn-compare tbody tr:first-child td').nth(2).innerText(), '0');
  for (const w of [1180, 1081, 1024, 840, 761, 760, 390, 360, 320]) {
    await fit(page, w);
    if (w === 760) await click(page, '作業パネルを開く');
    await fit(page, w);
  }
  await shot(page, 'studio-mobile');
  await fit(page, 1440, 900);
  await click(panel, '試合一覧');
  await click(panel, '解除');
  await boxes.nth(0).check();
  await boxes.nth(1).check();
  await click(panel, '2試合を比較');
  await see(panel, '試合別の注釈数');
  await click(panel, '試合2');
  await see(panel, /game1/);
  await click(panel, '試合1');
  await click(panel, 'スレッドで開く');
  await see(dialog, /この端末の履歴/);
  await click(dialog, '集計を保存して開く');
  await see(page.locator('#messages'), 'みなとユナイテッド');
  await see(page.locator('#composer'), 'Pi Auto');
  await see(page.locator('#composer'), 'dev 集計を添付');
  assert.equal(requests.length, 0);
  await fit(page, 1440, 900);
  await shot(page, 'studio-comparison');
  await click(page, '局面の傾向を聞く');
  await click(page, '送信');
  await see(dialog, /今回送信する dev の集計/);
  assert.doesNotMatch(await dialog.innerText(), /みなと|アズール|PRIVATE_|north|game0|mp4/);
  await click(dialog, 'キャンセル');
  assert.equal(requests.length, 0);
  await click(page, '送信');
  await click(dialog, '送信する');
  await page.waitForFunction(() => !document.querySelector('#dialog').open);
  await see(page.locator('#messages'), /各試合の注釈の内訳から/);
  await page.waitForFunction(() => document.querySelector('#prompt').value === '');
  assert(!await page.locator('#messages .failure').count(), 'Studio turn failed during the Pi request');
  await see(page.locator('#messages'), /登録された局面の内訳を確認しました/);
  assert.equal(requests.length, 1);
  assert.match(requests[0], /studioAggregate/);
  assert.doesNotMatch(requests[0], /みなと|アズール|PRIVATE_|north|game0|mp4/);
  await click(page, 'dev 集計を添付');
  await see(page.locator('#composer'), 'dev 集計を追加');
  await click(panel, '映像');
  await see(panel, '前半.mp4');
  if (clip) {
    await panel.getByRole('button', { name: '映像と照合' }).first().click();
    await dialog.getByLabel('手元の動画ファイル').setInputFiles(clip);
    await dialog.locator('video').waitFor();
    await click(dialog, /^0:01/);
    await page.waitForFunction(() => Math.abs(document.querySelector('#dialog video').currentTime - 1) < 0.1);
    await click(dialog, '閉じる');
  }
  await click(panel, '分析履歴');
  await see(panel, 'ownteam');
  await click(panel, '注釈');
  await panel.getByLabel('全局面').selectOption({ label: 'ビルドアップ' });
  assert.ok(await panel.locator('.sn-event').count() > 0);
  await panel.locator('.sn-event').first().click();
  await see(dialog, /dev の転送枠/);
  assert(!source.calls.some(c => ['get_video_download_info', 'range'].includes(c.name)));
  if (clip) {
    await click(dialog, 'dev の映像を読み込む');
    await dialog.locator('video').waitFor();
    await page.waitForFunction(() => {
      const video = document.querySelector('#dialog video');
      return !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - 1) < 0.1;
    });
    assert.equal(source.calls.filter(c => c.name === 'get_video_download_info').length, 1);
    assert(new Set(source.calls.filter(c => c.name === 'range').map(c => c.range)).size > 1);
    await fit(page, 390);
    await shot(page, 'studio-player');
    await fit(page, 1440, 900);
    console.log('Passed on-demand dev video requests and annotation seek using fixture bytes.');
  }
  await click(dialog, '閉じる');
  // Test the video analysis modal and skill selector dropdown (v0.122.1 regression guard)
  if (await panel.getByRole('button', { name: /動画から.*分析/ }).count()) {
    await panel.getByRole('button', { name: /動画から.*分析/ }).first().click();
    await see(dialog, '動画から分析計画を作成');
    await dialog.getByLabel('分析スキル').selectOption('player-individual-analysis');
    await dialog.getByPlaceholder(/青10番/).waitFor({ state: 'visible' });
    await dialog.getByLabel('分析スキル').selectOption('coach-training-review');
    await dialog.getByLabel('分析スキル').selectOption('opponent-scouting-gameplan');
    await dialog.getByLabel('分析スキル').selectOption('own-team-match-review');
    await dialog.getByLabel('推論レベル').selectOption('high');
    await dialog.getByLabel('最大クリップ数').selectOption('24');
    await click(dialog, 'キャンセル');
    console.log('Passed video analysis modal skill selector and dropdown options.');
  }
  await click(panel, '分析条件に反映');
  assert.equal(await panel.getByLabel('チーム ID', { exact: true }).inputValue(), 'north');
  await see(panel, /Veo \/ YouTube リンクを貼り付けるか/);
  await panel.getByLabel('映像 URL または MP4', { exact: true }).waitFor({ state: 'visible' });
  await see(panel, 'MP4 / 動画ファイルを選択');
  await click(page.locator('#tabs'), 'チーム');
  await click(panel, '試合一覧');
  slow = true;
  await click(panel, /第6節/);
  await click(panel, '試合一覧に戻る');
  await click(panel, 'チーム一覧');
  await wait(600);
  await see(panel, 'チームを選択');
  source.logout();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await see(panel, 'dev に接続');
  assert.doesNotMatch(await panel.innerText(), /みなと/);
  await page.reload();
  await see(page.locator('#messages'), 'みなとユナイテッド');
  await see(panel, 'dev に接続');
  await page.close();
  console.log('Passed team and match filters, comparison, local media, snapshot, Pi consent, planning, stale requests and sign-out.');
}

async function modes() {
  const f = setup({ after });
  const source = studioFixture(f.profile, { signedIn: false });
  const page = await open({ root: f.root, profile: f.profile, studio: 'dev', fetchStudio: source.fetchStudio }, 390);
  const panel = page.locator('#panel');
  await see(panel, 'dev に接続');
  source.authorize();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await see(panel, 'チームを選択');
  await fit(page, 390);
  await click(panel, /みなとユナイテッド/);
  await click(panel, /第6節/);
  await see(panel, '局面の内訳');
  await click(panel, 'スレッドで開く');
  await click(page.locator('#dialog'), '集計を保存して開く');
  await see(page.locator('#messages'), /dev の試合集計/);
  await see(page.locator('#composer'), 'ローカル');
  await fit(page, 320);
  await page.close();
  const g = setup({ after });
  const offline = await open({ root: g.root, profile: g.profile, offline: true });
  assert.equal(await offline.locator('#tabs').getByRole('button', { name: 'チーム' }).count(), 0);
  await offline.close();
  console.log('Passed mobile login recovery, Studio without a Pi key, and offline mode.');
}

try {
  await connected();
  await modes();
  assert.deepEqual(errors, []);
} catch (error) {
  for (const context of chrome.contexts()) {
    for (const page of context.pages()) await shot(page, 'studio-failure');
  }
  if (errors.length) console.error(errors);
  throw error;
} finally {
  for (const task of tasks) await task();
  await chrome.close();
}
