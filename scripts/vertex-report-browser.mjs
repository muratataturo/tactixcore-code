// Exercise the real report iframe, offline bundle and local replay without a provider.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { setup } from '../test-support/ade.mjs';
import { openReview } from '../test-support/vertex.mjs';

const root = process.env.ADE_BUILD_ROOT || fileURLToPath(new URL('../', import.meta.url));
const { startAde } = await import(pathToFileURL(resolve(root, 'src/ade/server.mjs')));
const chrome = process.env.ADE_BROWSER_PATH || [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/chromium', '/usr/bin/google-chrome', '/usr/bin/chromium-browser'
].find(existsSync);
const cleanup = [];
const f = setup({ after: fn => cleanup.unshift(fn) });
const errors = [];
try {
  const video = join(f.base, 'test.mp4');
  const thumb = join(f.base, 'test.jpg');
  execFileSync('ffmpeg', ['-nostdin', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=10:d=10',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video, '-frames:v', '1', thumb]);
  const { ade } = await openReview(f, { mp4: readFileSync(video), jpg: readFileSync(thumb) }, startAde);
  cleanup.unshift(() => ade.close());
  const browser = await chromium.launch({ executablePath: chrome, headless: true,
    args: ['--disable-background-networking', '--disable-sync', '--no-first-run'] });
  cleanup.unshift(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 }, locale: 'ja-JP' });
  page.setDefaultTimeout(8000);
  page.on('pageerror', e => errors.push(e.message));
  page.on('response', res => {
    if (res.url().includes('/report-artifact/') && res.status() >= 400) errors.push('Artifact HTTP ' + res.status());
  });
  const button = (area, name) => area.getByRole('button', { name, exact: true });
  await page.goto(ade.url);
  await button(page.locator('.result'), '成果物・GCS').click();
  await page.getByText('映像で確認できた範囲').waitFor();
  const downloading = page.waitForEvent('download');
  await page.getByRole('link', { name: '映像付きZIPを保存' }).click();
  const downloaded = await downloading;
  assert.equal(downloaded.suggestedFilename(), 'review.zip');
  const zip = join(f.base, 'review.zip');
  await downloaded.saveAs(zip);
  const offline = join(f.base, 'offline');
  execFileSync('python3', ['-m', 'zipfile', '-e', zip, offline]);
  await button(page, 'ADE内で表示').click();
  const iframe = page.frameLocator('.report-frame');
  async function verifyStudio(area) {
    await area.locator('#vv-edit').click();
    await area.locator('#studio [data-tool=watch]:focus').waitFor();
    const clip = area.locator('#studio-video');
    await area.locator('#studio-image:enabled').waitFor();
    assert.ok(await clip.evaluate(v => v.paused && !v.seeking && Math.abs(v.currentTime-2.5) < .05));
    assert.equal(await clip.getAttribute('src'), 'clips/c2.mp4');
    await area.locator('[data-tool=space]').click();
    await area.locator('#studio-canvas').click({ position: { x: 62, y: 50 } });
    await area.locator('#studio-undo').click();
    assert.ok(await area.locator('#studio-clear').isDisabled());
    await area.locator('#studio-canvas').click({ position: { x: 55, y: 74 } });
    const note = '<i>前に出る</i>';
    await area.locator('#studio-note').fill(note);
    await area.locator('#studio-save').click();
    const row = area.locator('.studio-record');
    await row.filter({ hasText: note }).waitFor();
    assert.equal(await row.locator('i').count(), 0);

    async function save(id) {
      const [file] = await Promise.all([page.waitForEvent('download'), area.locator('#studio-' + id).click()]);
      return { name: file.suggestedFilename(), path: await file.path() };
    }
    const image = await save('image');
    if (area === iframe) assert.equal(image.name, 'frame-2-2500.png');
    else assert.match(image.name, /^frame-2-2500(?:-overlay)?\.png$/);
    const bytes = readFileSync(image.path);
    assert.equal(bytes.toString('ascii', 1, 4), 'PNG');
    assert.deepEqual([bytes.readUInt32BE(16), bytes.readUInt32BE(20)], [320, 180]);
    const json = await save('export');
    assert.equal(json.name, 'clip-drawings.json');
    const saved = JSON.parse(readFileSync(json.path, 'utf8'));
    assert.deepEqual(Object.keys(saved), ['schema', 'source', 'records']);
    assert.match(saved.source, /^[a-f0-9]{64}$/);
    assert.equal(saved.records.length, 1);
    const [{ clip: index, ms, note: text, shapes }] = saved.records;
    assert.deepEqual([index, ms, text, shapes.map(s => s.kind)], [1, 2500, note, ['space']]);
    await row.locator('button').last().click();
    assert.equal(await row.count(), 0);
    const input = area.locator('#studio-file');
    await input.setInputFiles({ name: 'other.json', mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ ...saved, source: 'other' })) });
    await area.locator('#studio-message').filter({ hasText: '読み込めません' }).waitFor();
    assert.equal(await row.count(), 0);
    await input.setInputFiles(json.path);
    await row.waitFor();
    assert.equal(await area.locator('#studio-note').inputValue(), note);
    await area.locator('[data-side=queue]').click();
    await area.locator('.queue-item').first().click();
    await area.locator('#studio-image:enabled').waitFor();
    assert.equal(await clip.getAttribute('src'), 'clips/c1.mp4');
    assert.equal(await area.locator('#studio-note').inputValue(), '');
    await area.locator('[data-tab=home]').click();
    assert.equal(await clip.getAttribute('src'), null);
  }
  async function verify(area) {
    await area.locator('.report-lead .stats').waitFor();
    const keys = await area.locator('header .report-tabs [role=tab]').evaluateAll(items => items.map(b => b.dataset.tab));
    assert.deepEqual(keys, ['home', '3d', 'insights', 'analytics', 'positions', 'growth', 'patterns', 'actions', 'clips']);
    assert.equal(await area.locator('#panel-home .home-bento .home-card').count(), 2);
    assert.equal(await area.locator('#panel-home .hs-row').count(), 4);
    assert.deepEqual(await area.locator('.stats strong').allTextContents(), ['2本', '1本', '2場面', '0分20秒']);
    const print = area.locator('#print-report');
    if (area === iframe) {
      assert.ok(await print.isHidden());
    } else {
      await page.evaluate(() => { window.print = () => { document.body.dataset.printed = 'yes'; }; });
      await print.click();
      await page.locator('body[data-printed=yes]').waitFor();
      await page.emulateMedia({ media: 'print' });
      assert.equal(await page.locator('#panel-clips .clip-card:visible').count(), 2);
      assert.equal(await page.locator('#panel-insights .finding:visible').count(), 1);
      assert.ok(await page.locator('#panel-positions').isHidden());
      assert.ok(await page.locator('#panel-analytics .shot-row').isVisible());
      assert.ok(await page.locator('#studio').isHidden() && await print.isHidden());
      assert.ok(await page.locator('.media:visible img').evaluateAll(imgs => imgs.length && imgs.every(i => i.naturalWidth)));
      await page.emulateMedia({ media: 'screen' });
      assert.ok(await page.locator('#panel-clips').isHidden());
    }
    await area.locator('[data-tab=analytics]').click();
    const kick = area.locator('.shot-row .media');
    if (existsSync(join(offline, 'blender_3d/reconstruction/c1/kick.jpg'))) {
      assert.match(await kick.innerText(), /キック \+0\.5秒/);
      await kick.click();
      await area.locator('#vv-moment[aria-pressed=true]').waitFor();
      assert.ok(await area.locator('#vv-video').evaluate(el => el.paused && Math.abs(el.currentTime - .5) < .03));
      assert.ok(await area.locator('#vv-note').isHidden());
      assert.ok(await area.locator('#vv-next').isHidden());
      await area.locator('#vv-close').click();
    } else {
      assert.doesNotMatch(await kick.innerText(), /キック/);
    }
    await area.locator('[data-tab=home]').click();
    await area.locator('.briefing [data-finding-filter=strength]').click();
    await area.locator('[data-filter=strength][aria-pressed=true]').waitFor();
    await area.locator('[data-tab=home]').click();
    await area.locator('.hero .primary').click();
    await area.locator('#vv-video').evaluate(el => el.readyState >= 2 ? null :
      new Promise((done, fail) => { el.onloadeddata = () => done(); el.onerror = () => fail(new Error('video')); }));
    await area.locator('#vv-note').click();
    await area.locator('#overlay').waitFor();
    const state = await area.locator('#vv-video').evaluate(el => [el.paused, el.currentTime]);
    assert.ok(state[0] && Math.abs(state[1] - 2.5) < 0.08);
    if (area === iframe) {
      await button(page, 'パネルを広げる').click();
      await button(page, '通常幅に戻す').click();
      assert.equal(await area.locator('#overlay').isVisible(), true);
    }
    await verifyStudio(area);
    await area.locator('#panel-home [data-meeting]').click();
    await area.locator('#overlay').waitFor();
    assert.ok(await area.locator('#vv-video').evaluate(el => el.paused && Math.abs(el.currentTime - 2.5) < .08));
    assert.match(await area.locator('#practice').innerText(), /隣を確認[\s\S]*4回中3回/);
    assert.ok(await area.locator('#vv-moment').isHidden());
    await area.locator('#vv-wide').click();
    await area.locator('#vv.is-wide').waitFor();
    await area.locator('#vv-wide').click();
    await area.locator('#vv-spaces button').click();
    await area.locator('#vv-spaces [aria-pressed=true]').waitFor();
    assert.match(await area.locator('#vv-space-detail').innerText(), /中央 <i>左<\/i>/);
    await area.locator('#vv-3d').click();
    const viewer = area.frameLocator('#rep3d-iframe');
    await viewer.locator('#sc-title').filter({ hasText: '00:30' }).waitFor();
    await viewer.locator('#sc-zones .space[aria-pressed=true]').waitFor();
    const original = viewer.locator('#video');
    await viewer.locator('#annotation-ink').waitFor();
    assert.ok(await original.evaluate(el => el.paused && Math.abs(el.currentTime - 2.5) < .08));
    assert.equal(await viewer.locator('[data-cam]').count(), 6);
    await viewer.locator('[data-cam=shoulder]').click();
    await viewer.locator('#subject').selectOption({ index: 1 });
    await viewer.locator('#orbit').click();
    await viewer.locator('#orbit[aria-pressed=true]').waitFor();
    await viewer.locator('[data-cam=top]').click();
    await viewer.locator('#orbit[aria-pressed=false]').waitFor();
    await viewer.locator('#speed').selectOption('.5');
    await area.locator('#rep3d-iframe[data-interactive=true]').waitFor();
    assert.ok(await area.locator('#scene-next').isDisabled());
    await area.locator('#scene-prev').click();
    assert.ok(await area.locator('#scene-prev').isDisabled());
    await viewer.locator('#sc-title').filter({ hasText: '00:00' }).waitFor();
    assert.equal(await original.getAttribute('src'), '../../../clips/c1.mp4');
    assert.equal(await viewer.locator('#freeze').isVisible(), false);
    assert.equal(await viewer.locator('[data-cam=top]').getAttribute('aria-pressed'), 'true');
    await area.locator('#scene-next').click();
    await viewer.locator('#annotation-ink').waitFor();
    assert.equal(await original.evaluate(el => el.playbackRate), .5);
    await viewer.locator('#rewind').click();
    await viewer.locator('#annotation-ink').waitFor({ state: 'hidden' });
    await viewer.locator('#freeze').click();
    await viewer.locator('#annotation-ink').waitFor();
    await area.locator('[data-mode=lab]').click();
    const lab = area.frameLocator('#rep-lab-iframe');
    await lab.locator('#lab-zones .zone[aria-pressed=true]').click();
    await lab.locator('#lab-zones .zone[aria-pressed=false]').waitFor();
    const pitch = lab.locator('#pitch');
    const token = pitch.locator('[data-idx="0"] circle');
    await pitch.waitFor();
    await area.locator('.stage:not([hidden])[data-sn-loading=false]').waitFor();
    const total = await lab.locator('.kpi b').evaluateAll(nodes =>
      nodes.reduce((sum, el) => sum + parseInt(el.textContent, 10), 0));
    assert.equal(total, 100);
    assert.equal(await pitch.locator('polygon').count(), 4);
    await lab.locator('#tog-voronoi').click();
    assert.equal(await pitch.locator('polygon').count(), 0);
    await lab.locator('#tog-voronoi').click();
    await lab.locator('#tog-xt').click();
    await lab.locator('#xt-note').waitFor();
    await lab.locator('#tog-xt').click();
    const x = await token.getAttribute('cx');
    // A second contact must not move a player or release the first contact.
    await token.scrollIntoViewIfNeeded();
    const initialBox = await token.boundingBox();
    await page.mouse.move(initialBox.x + initialBox.width / 2, initialBox.y + initialBox.height / 2);
    await page.mouse.down();
    await pitch.dispatchEvent('pointermove', { pointerId: 900, isPrimary: false, clientX: 15, clientY: 15 });
    await pitch.dispatchEvent('pointercancel', { pointerId: 900, isPrimary: false });
    assert.equal(await token.getAttribute('cx'), x);
    await page.mouse.move(initialBox.x + initialBox.width * 2, initialBox.y + initialBox.height / 2);
    await page.mouse.up();
    assert.notEqual(await token.getAttribute('cx'), x);
    await lab.locator('#reset-pos').click();
    await token.dragTo(pitch, { targetPosition: { x: 72, y: 92 } });
    const edited = await token.getAttribute('cx');
    assert.notEqual(edited, x);
    await area.locator('#scene').selectOption('c1');
    await lab.locator('#sc-title').filter({ hasText: '00:00' }).waitFor();
    await lab.locator('.scene-item').filter({ hasText: '00:30' }).click();
    await area.locator('#scene option:checked[value=c2]').waitFor({ state: 'attached' });
    await lab.locator('#lab-zones .zone').click();
    await lab.locator('#preview-layout').click();
    await viewer.locator('#sc-title').filter({ hasText: '00:30' }).waitFor();
    await viewer.locator('#view-after[aria-pressed=true]').waitFor();
    await viewer.locator('#sc-zones .space[aria-pressed=true]').waitFor();
    const editInFrame = () => viewer.locator('#c').evaluate(async () => {
      await new Promise(ok => requestAnimationFrame(() => requestAnimationFrame(ok)));
      return [original.tokens[0], revision[0]].every(t => {
        const p = project(t.x, t.y);
        return p.x > 0 && p.x < width && p.y > 0 && p.y < height;
      });
    });
    assert.ok(await editInFrame());
    await viewer.locator('#view-before').click();
    await viewer.locator('#view-before[aria-pressed=true]').waitFor();
    assert.ok(await editInFrame());
    await viewer.locator('#view-after').click();
    await area.locator('[data-mode="lab"]').click();
    assert.equal(await token.getAttribute('cx'), edited);
    await lab.locator('#reset-pos').click();
    assert.equal(await token.getAttribute('cx'), x);
    await pitch.locator('[data-idx="0"]').press('ArrowRight');
    assert.equal(Number(await token.getAttribute('cx')), Number(x) + 1);
    await area.locator('#source-clip').click();
    await area.locator('#vv-title').filter({ hasText: '00:30' }).waitFor();
    await area.locator('#related-actions button').first().click();
    await area.locator('#action-0:focus').waitFor();
    const waiting = page.waitForEvent('download');
    await area.getByRole('link', { name: /練習シートを保存/ }).click();
    const sheet = await waiting;
    assert.equal(sheet.suggestedFilename(), 'practice-sheet.html');
    const sheetHtml = readFileSync(await sheet.path(), 'utf8');
    assert.match(sheetHtml, /4回中3回/);
    assert.doesNotMatch(sheetHtml, /<(?:video|script|iframe|img)\b|report_data\.json/i);
    const illustrated = join(offline, 'meeting-sheet.html');
    const link = area.locator('.meeting-save a');
    if (existsSync(illustrated)) {
      const html = readFileSync(illustrated, 'utf8');
      assert.ok(html.includes('data:image/jpeg;base64,') && !html.includes('<script'));
      if (area === iframe) {
        const [saved] = await Promise.all([page.waitForEvent('download'), link.click()]);
        assert.equal(saved.suggestedFilename(), 'meeting-sheet.html');
        assert.equal(readFileSync(await saved.path(), 'utf8'), html);
      } else {
        const [printPage] = await Promise.all([page.context().waitForEvent('page'), link.click()]);
        await printPage.locator('article img').waitFor();
        assert.ok(await printPage.locator('article img').evaluate(el => el.naturalWidth > 0));
        await printPage.close();
      }
    } else {
      assert.equal(await link.count(), 0);
    }
    await area.locator('[data-tab=home]').click();
    await area.locator('.shortcuts [data-jump-tab=clips]').click();
    const videos = area.locator('#pair-grid video');
    assert.equal(await videos.count(), 0);
    await area.locator('[data-tab=actions]').click();
    await area.locator('[data-compare-clips="c2 c1"]').click();
    await videos.last().waitFor();
    assert.ok(await area.locator('#pair-mark').isHidden());
    assert.ok(await area.locator('#pair-shot').isHidden());
    await area.locator('#studio').waitFor({ state: 'hidden' });
    assert.equal(await area.locator('#studio-video').getAttribute('src'), null);
    const options = area.locator('#pair-grid select');
    const ids = () => options.evaluateAll(nodes => nodes.map(el => el.value));
    assert.deepEqual(await ids(), ['c2', 'c1']);
    await options.first().selectOption('c1');
    assert.deepEqual(await ids(), ['c1', 'c2']);
    await area.locator('#pair-speed').selectOption('.5');
    await area.locator('#play-pair').click();
    await videos.evaluateAll(nodes => Promise.all(nodes.map(el => el.currentTime > 0 ? null :
      new Promise((done, fail) => {
        const timeout = setTimeout(() => fail(new Error('No paired playback')), 5000);
        el.addEventListener('timeupdate', function check() {
          if (el.currentTime <= 0) return;
          clearTimeout(timeout);
          el.removeEventListener('timeupdate', check);
          done();
        });
      }))));
    assert.ok(await videos.evaluateAll(nodes => nodes.length === 2 && nodes.every(el => !el.paused && el.playbackRate === .5)));
    await area.locator('#play-pair').click();
    assert.ok(await videos.evaluateAll(nodes => nodes.every(el => el.paused)));
    await area.locator('#reset-pair').click();
    assert.ok(await videos.evaluateAll(nodes => nodes.every(el => el.currentTime === 0)));
    await area.locator('[data-pair=c2]').click();
    assert.deepEqual(await ids(), ['c2', 'c1']);
    await area.locator('[data-tab=home]').click();
    assert.equal(await videos.count(), 0);
    assert.equal(await area.getByRole('tab').count(), 9);
    for (const tab of await area.getByRole('tab').all()) {
      await tab.click();
      assert.equal(await area.locator('html').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    }
  }
  await verify(iframe);
  await button(page.locator('.subnav'), '成果物・GCS').click();
  await button(page, '保存データで新版を作成').click();
  await button(page.locator('#dialog'), '新版を作成').click();
  await page.locator('.result').nth(1).waitFor();
  await page.getByText(/保存した分析結果から新版を作成しました/).first().waitFor();
  await button(page, '分析に戻る').click();
  const panel = page.locator('#panel');
  await panel.getByRole('button', { name: /^選手個人映像分析/ }).click();
  await panel.getByLabel('チーム ID', { exact: true }).fill('club');
  await panel.getByLabel('選手 ID', { exact: true }).fill('blue10');
  await panel.getByLabel('本人を識別できる特徴（任意）').fill('青の10番');
  const consent = panel.getByRole('checkbox', { name: /Vertex AI/ });
  await consent.check();
  await panel.getByLabel('映像 URL または MP4', { exact: true }).fill('source.mp4');
  assert.equal(await consent.isChecked(), false);
  await panel.getByLabel('クリップ数の上限', { exact: true }).fill('8');
  await consent.check();
  await button(panel, '実行計画を確認').click();
  const planned = page.locator('.plan-card').last();
  await planned.getByText('青の10番').waitFor();
  await planned.getByText(/最大 8 本/).waitFor();
  await page.setViewportSize({ width: 375, height: 890 });
  await page.goto(pathToFileURL(join(offline, 'index.html')).href);
  await verify(page);
  await page.reload();
  await page.locator('[data-tab=clips][aria-selected=true]').waitFor();
  assert.ok(await page.locator('#tab-clips').evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.left >= 0 && r.right <= innerWidth;
  }));
  const standalone = join(f.base, 'report-only.html');
  copyFileSync(join(offline, 'index.html'), standalone);
  await page.goto(pathToFileURL(standalone).href);
  await page.locator('.hero .media.unavailable').waitFor();
  await page.locator('.hero .primary').click();
  await page.locator('#media-error').filter({ hasText: '映像付きZIP' }).waitFor();
  assert.equal(await page.locator('#vv-note').isVisible(), false);
  await page.locator('#observation').waitFor();
  await page.locator('#vv-close').click();
  await page.locator('[data-tab="3d"]').click();
  const failed = page.locator('.stage[data-sn-loading=error] .sn-retry-btn');
  await failed.waitFor({ timeout: 14000 });
  for (const files of ['blender_3d', 'clips', 'thumbs']) {
    cpSync(join(offline, files), join(f.base, files), { recursive: true });
  }
  await failed.click();
  await page.frameLocator('#rep3d-iframe').locator('#annotation-ink').waitFor();
  await page.locator('.stage:not([hidden])[data-sn-loading=false]').waitFor();
  assert.deepEqual(errors, []);
  console.log('Vertex report browser checks passed (ADE + extracted ZIP, no Vertex requests)');
} finally {
  for (const done of cleanup) await done();
}
