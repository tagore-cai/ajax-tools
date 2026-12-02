import { chromium } from 'playwright';
import path from 'node:path'; import fs from 'node:fs'; import os from 'node:os';
const EXT = path.resolve('.output/chrome-mv3');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ph2-'));
const ctx = await chromium.launchPersistentContext(dir, {
  executablePath: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser', headless: true,
  args: ['--no-first-run', `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--enable-unsafe-extension-debugging'],
});
const worker = ctx.serviceWorkers()[0] ?? await ctx.waitForEvent('serviceworker', { timeout: 15000 });
const id = new URL(worker.url()).host;
const page = await ctx.newPage();
page.on('dialog', d => { console.log('[dialog]', d.type(), d.message().slice(0, 60)); d.dismiss().catch(()=>{}); });
page.on('pageerror', e => console.log('[err]', String(e).slice(0, 120)));
await page.setViewportSize({ width: 1200, height: 800 });
await page.goto(`chrome-extension://${id}/main.html`, { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(1000);
const mk = (paths) => ({ log: { version: '1.2', entries: paths.map(p => ({ request: { method: 'GET', url: `https://a.com${p}` }, response: { status: 200, content: { mimeType: 'application/json', text: '{"x":1}' } } })) } });
const f1 = path.join(dir, '1.har'); fs.writeFileSync(f1, JSON.stringify(mk(['/api/one'])));
const f2 = path.join(dir, '2.har'); fs.writeFileSync(f2, JSON.stringify(mk(['/api/two', '/api/three'])));

async function importHar(file, chooseExisting) {
  await page.locator('.ajax-tools-action-primary .n-button').first().click();
  await page.waitForTimeout(350);
  await page.getByText('导入 HAR', { exact: true }).click();
  await page.waitForTimeout(400);
  await page.locator('.at-har-drop input[type=file]').setInputFiles(file);
  await page.waitForSelector('.at-har-table tbody tr', { timeout: 6000 });
  if (chooseExisting) {
    await page.locator('.at-har-target .n-base-selection').click();
    await page.waitForTimeout(300);
    const opts = await page.locator('.n-base-select-option').allInnerTexts();
    console.log('选项:', opts);
    await page.locator('.n-base-select-option').nth(1).click();
    await page.waitForTimeout(200);
    console.log('选中后显示:', await page.locator('.at-har-target .n-base-selection-input__content').innerText().catch(()=>'?'));
  }
  const btn = page.getByRole('button', { name: /导入选中/ });
  console.log('导入按钮 disabled?', await btn.isDisabled());
  await btn.click();
  await page.waitForTimeout(700);
  const groups = await page.evaluate(async () => (await chrome.storage.local.get('ajaxDataList')).ajaxDataList.map(g => [g.summaryText, g.interfaceList.length]));
  console.log('分组:', JSON.stringify(groups));
}
await importHar(f1, false);
await importHar(f2, true);
await ctx.close(); fs.rmSync(dir, { recursive: true, force: true });
