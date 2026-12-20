// End-to-end Playwright verification for ADE enhancements (v0.15 -> v0.23):
// - Broadcast Mode toggle
// - /todo task checklist add/toggle/delete
// - In-thread Find bar (Cmd/Ctrl+Shift+F) with case-sensitive (Aa) toggle & reset
// - Inline pasted secret detection & one-click redaction chip
// - Multi-file tab bar & Quick Open (Cmd/Ctrl+P)
// - Combined diff view & per-hunk partial approval checkboxes
// - Keyboard shortcuts dialog (?)
// - Repo Care starter pipeline in Analysis panel
// - Zero CSP violations, zero console errors, zero page errors
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';

const packageRoot = process.env.ADE_BUILD_ROOT || fileURLToPath(new URL('../', import.meta.url));
const { startAde } = await import(pathToFileURL(resolve(packageRoot, 'src/ade/server.mjs')));
const binary = process.env.ADE_BROWSER_PATH || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium-browser'
].find(existsSync);

const tempBase = realpathSync(mkdtempSync(join(tmpdir(), 'ade-e2e-enh-')));
const root = join(tempBase, 'club');
const profile = join(tempBase, 'profile');
mkdirSync(root, { recursive: true });
writeFileSync(join(root, 'alpha.mjs'), 'export const alpha = 1;\nexport const mid = 2;\nexport const end = 3;\n');
writeFileSync(join(root, 'beta.mjs'), 'export const beta = true;\n');
writeFileSync(join(root, 'notes.md'), '# Match Notes\n\nCheck https://example.comを確認してください。\n\n```ts /Users/demo/project/src/index.ts {1,3}\nexport const ok = true;\n```\n');

const instance = await startAde({ root, profile, env: {}, offline: true });
const browser = await chromium.launch({
  executablePath: binary,
  headless: true,
  args: ['--disable-background-networking', '--disable-sync', '--no-first-run']
});
const issues = [];

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 }, locale: 'ja-JP' });
  const origin = new URL(instance.url).origin;
  page.setDefaultTimeout(10000);
  page.on('pageerror', err => issues.push('pageerror: ' + err.message));
  page.on('console', event => { if (event.type() === 'error') issues.push('console: ' + event.text()); });
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin) return route.continue();
    issues.push('unexpected external request: ' + route.request().url());
    return route.abort();
  });

  await page.goto(instance.url);
  await page.locator('#shell').waitFor({ state: 'visible' });

  // 1. Broadcast Mode toggle & toast ARIA role (v0.32)
  await page.getByRole('button', { name: '画面共有マスク（Broadcast Mode）' }).click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.broadcast), 'on');
  assert.equal(await page.locator('#toasts .toast').getAttribute('role'), 'status');
  await page.getByRole('button', { name: '共有マスク ON' }).click();
  assert.equal(await page.evaluate(() => document.documentElement.dataset.broadcast), 'off');

  // 2. /todo task checklist add & toggle
  const prompt = page.locator('#prompt');
  await prompt.fill('/todo 64分の右SB確認');
  await prompt.press('Enter');
  await page.locator('.tasks-strip').waitFor({ state: 'visible' });
  assert.match(await page.locator('.tasks-strip').innerText(), /0 \/ 1/);
  await page.locator('.task-row input[type="checkbox"]').click();
  await page.waitForFunction(() => document.querySelector('.tasks-strip')?.innerText.includes('1 / 1'));

  // 3. Inline pasted secret detection & one-click redaction
  const fakeKey = 'sk-or-v1-' + 'z'.repeat(28);
  await prompt.fill('Inspect ' + fakeKey);
  const warnChip = page.locator('.chip.secret-warn');
  await warnChip.waitFor({ state: 'visible' });
  await warnChip.click();
  assert.equal(await prompt.inputValue(), 'Inspect [REDACTED_SECRET]');
  await prompt.fill('');

  // 4. Add a second note & test Find bar with case-sensitive (Aa) toggle
  await prompt.fill('/note AlphaMatch');
  await prompt.press('Enter');
  await page.locator('.note').filter({ hasText: 'AlphaMatch' }).waitFor({ state: 'visible' });
  await page.locator('#messages').click();
  await page.keyboard.press('Control+Shift+F');
  await page.locator('#find-bar').waitFor({ state: 'visible' });
  const findInput = page.locator('#find-bar input[type="search"]');
  await findInput.fill('alphamatch');
  await page.waitForFunction(() => document.querySelector('#find-bar .count')?.textContent === '1 / 1');
  await page.locator('#find-bar button', { hasText: 'Aa' }).click();
  await page.waitForFunction(() => document.querySelector('#find-bar .count')?.textContent === '0 件');
  await findInput.press('Escape');

  // 5. Keyboard shortcuts dialog (?)
  await page.locator('#messages').click();
  await page.keyboard.press('?');
  await page.locator('#dialog').waitFor({ state: 'visible' });
  assert.match(await page.locator('#dialog').innerText(), /Quick Open/);
  await page.keyboard.press('Escape');

  // 6. Quick Open (Ctrl+P) & Multi-file tab bar & CJK URL rendering
  await page.keyboard.press('Control+P');
  await page.locator('#dialog input[type="search"]').fill('alpha.mjs');
  await page.locator('#dialog button.choice', { hasText: 'alpha.mjs' }).click();
  await page.locator('.file-info', { hasText: 'alpha.mjs' }).waitFor({ state: 'visible' });

  await page.keyboard.press('Control+P');
  await page.locator('#dialog input[type="search"]').fill('notes.md');
  await page.locator('#dialog button.choice', { hasText: 'notes.md' }).click();
  await page.locator('.open-file-tabs .open-file-tab').first().waitFor({ state: 'visible' });
  assert.equal(await page.locator('.open-file-tabs .open-file-tab').count(), 2);
  // Check CJK bare URL was split so "を確認してください。" is NOT inside the URL code badge
  const refCode = await page.locator('.doc-scroll .reference code').innerText();
  assert.equal(refCode, 'https://example.com');
  // Check code fence path label (t3code #60127)
  const fenceFile = page.locator('.doc-scroll .fence-file');
  assert.equal(await fenceFile.innerText(), 'index.ts');
  assert.equal(await fenceFile.getAttribute('title'), '/Users/demo/project/src/index.ts');

  // 7. Create a 2-hunk edit proposal & verify per-hunk checkboxes + partial approve
  await page.locator('.open-file-tab', { hasText: 'alpha.mjs' }).locator('button').first().click();
  await page.locator('.file-info', { hasText: 'alpha.mjs' }).waitFor({ state: 'visible' });
  await page.getByRole('button', { name: '編集' }).click();
  const editor = page.locator('textarea.editor');
  await editor.fill('export const alpha = 100;\nexport const mid = 2;\nexport const end = 300;\n');
  await page.getByRole('button', { name: '差分を確認' }).click();
  await page.locator('.chunk-check').first().waitFor({ state: 'visible' });
  const checkCount = await page.locator('.chunk-check').count();
  assert.ok(checkCount >= 2, 'expected multiple hunk checkboxes');
  // Uncheck the last hunk (end = 3 -> 300) and apply partially
  await page.locator('.chunk-check').nth(checkCount - 1).uncheck();
  await page.locator('.chunk-check').nth(checkCount - 2).uncheck();
  await page.getByRole('button', { name: /選択箇所を反映/ }).click();
  await page.locator('.file-info', { hasText: '反映済み' }).waitFor({ state: 'visible' });
  assert.equal(readFileSync(join(root, 'alpha.mjs'), 'utf8'),
    'export const alpha = 100;\nexport const mid = 2;\nexport const end = 3;\n');

  // 8. Repo Care starter pipeline visible in Analysis tab
  await page.getByRole('button', { name: '分析', exact: true }).click();
  await page.locator('.pipeline-card', { hasText: 'Repo Care' }).waitFor({ state: 'visible' });

  // 8b. /compact keeps the active thread highlighted in the sidebar (hermes-agent #173093)
  for (let i = 1; i <= 6; i++) {
    await prompt.fill('/note compact-check-' + i + ' ' + 'a'.repeat(160));
    await prompt.press('Enter');
    await page.locator('.note').filter({ hasText: 'compact-check-' + i }).waitFor({ state: 'visible' });
  }
  await prompt.fill('/compact');
  await prompt.press('Enter');
  await page.locator('.compact-boundary[role="separator"]').filter({ hasText: '圧縮しました' }).waitFor({ state: 'visible' });
  await page.locator('.compact-boundary .compact-badge').filter({ hasText: '履歴圧縮境界' }).waitFor({ state: 'visible' });
  assert.equal(await page.locator('#threads .thread-item.current[aria-current="page"]').count(), 1);

  // 8c. Sidebar keyboard focus navigation (hermes-agent #173119)
  const firstThread = page.locator('#threads button.thread-item').first();
  await firstThread.focus();
  await firstThread.press('End');
  assert.ok(await page.evaluate(() => document.activeElement?.classList.contains('thread-item')));

  // 8d. @-mention keyboard navigation (ArrowDown / Escape) & focus restore (v0.31 / v0.32)
  await prompt.focus();
  await prompt.fill('@');
  await page.locator('#suggest.mention-list button.mention-item').first().waitFor({ state: 'visible' });
  await prompt.press('ArrowDown');
  const activeCount = await page.locator('#suggest.mention-list button.mention-item.active').count();
  assert.equal(activeCount, 1);
  await prompt.press('Escape');
  await page.waitForFunction(() => !document.querySelector('#suggest')?.classList.contains('mention-list'));
  await prompt.fill('');

  // 8e. Command Palette empty state message (v0.30) & dialog focus restore (v0.32)
  await prompt.focus();
  await page.keyboard.press('Control+K');
  await page.locator('#dialog input[type="search"]').fill('zzzz_no_match_9999');
  await page.locator('#dialog .palette-list p', { hasText: '一致する項目が見つかりません。' }).waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await page.locator('#dialog').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => document.activeElement?.id === 'prompt');

  // 8f. Bilingual Command Palette keywords & priority (pi #13398, v0.39)
  await page.keyboard.press('Control+K');
  await page.locator('#dialog input[type="search"]').fill('model');
  const topPalette = await page.locator('#dialog .palette-list button.choice').first().innerText();
  assert.match(topPalette, /エージェントを選択/);
  await page.keyboard.press('Escape');
  await page.locator('#dialog').waitFor({ state: 'hidden' });

  // 8g. filesPanel Escape clears non-empty filter (v0.43)
  await page.getByRole('button', { name: 'ファイル', exact: true }).click();
  if (await page.getByRole('button', { name: '一覧に戻る' }).isVisible()) {
    await page.getByRole('button', { name: '一覧に戻る' }).click();
  }
  const fileFilter = page.getByLabel('ファイルの絞り込み');
  await fileFilter.waitFor({ state: 'visible' });
  await fileFilter.fill('alpha');
  await fileFilter.press('Escape');
  assert.equal(await fileFilter.inputValue(), '');

  // 8h. Quick Open path:line jump (L2 badge), Ctrl+G Go to Line (L3 badge), and middle-click tab close (v0.97-v0.107)
  await page.keyboard.press('Control+P');
  await page.locator('#dialog input[type="search"]').fill('alpha.mjs:2');
  await page.locator('#dialog button.choice', { hasText: 'alpha.mjs:2' }).click();
  await page.locator('.file-info', { hasText: 'L2' }).waitFor({ state: 'visible' });
  await page.locator('#messages').click();
  await page.keyboard.press('Control+G');
  await page.locator('#dialog').waitFor({ state: 'visible' });
  await page.locator('#dialog input').fill('3');
  await page.getByRole('button', { name: '移動' }).click();
  await page.locator('.file-info', { hasText: 'L3' }).waitFor({ state: 'visible' });
  await page.locator('.open-file-tab[data-path="notes.md"]').click({ button: 'middle' });
  await page.waitForFunction(() => document.querySelectorAll('.open-file-tab').length === 0);

  // 8i. Unified <-> Split diff toggle, inline word-diff highlights, and Cmd+K diff toggle (v0.93/v0.101)
  await page.getByRole('button', { name: '変更', exact: true }).click();
  await page.locator('.file-item', { hasText: 'alpha.mjs' }).first().click();
  await page.locator('.diff-scroll').waitFor({ state: 'visible' });
  assert.ok(await page.locator('.diff-word-add, .diff-word-del').count() >= 1, 'expected inline word-diff highlights');
  await page.getByRole('button', { name: '差分レイアウトを切替' }).click();
  await page.locator('.diff-scroll.diff-split').waitFor({ state: 'visible' });
  assert.ok(await page.locator('.diff-split .diff-word-add, .diff-split .diff-word-del').count() >= 1, 'expected split inline word-diff highlights');
  await page.keyboard.press('Control+K');
  await page.locator('#dialog input[type="search"]').fill('並列');
  await page.locator('#dialog button.choice', { hasText: '差分表示を切替' }).first().click();
  await page.waitForFunction(() => !document.querySelector('.diff-scroll.diff-split'));

  // 8j. Cmd+K exposes archive/restore & Go to Line (v0.105/v0.107) and /thinking validation works offline (v0.103)
  await page.keyboard.press('Control+K');
  await page.locator('#dialog input[type="search"]').fill('アーカイブ');
  await page.locator('#dialog button.choice', { hasText: '現在のスレッドをアーカイブ' }).waitFor({ state: 'visible' });
  await page.keyboard.press('Escape');
  await prompt.fill('/thinking invalid');
  await prompt.press('Enter');
  await page.locator('#toasts .toast.warn').filter({ hasText: '指定できる推論レベル' }).waitFor({ state: 'visible' });

  // 9. Zero CSP / console / page errors
  assert.deepEqual(issues, [], 'unexpected browser errors: ' + issues.join(' | '));
  console.log('Passed all v0.15-v0.110 enhancement E2E flows (Broadcast, Toast Role, /todo, Secret Redact, Find Aa, Shortcuts, Quick Open path:line, Ctrl+G Go to Line, Middle-Click Tab Close, Unified/Split Diff & Inline Highlights, CJK URL, Fence Path Label, Partial Hunk Approve, Repo Care, /compact highlight, Sidebar Keyboard Nav, @mention Kbd, Palette Empty/Bilingual/Diff/Archive/Escape & Focus Restore, /thinking, Files Escape) with zero CSP/console errors.');
} finally {
  await browser.close();
  await instance.close();
  rmSync(tempBase, { recursive: true, force: true });
}
