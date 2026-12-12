import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const iconDir = path.join(root, 'public/icons');
const sources = [
  ['tools', await fs.readFile(path.join(iconDir, 'tools.svg'), 'utf8')],
  ['tools-off', await fs.readFile(path.join(iconDir, 'tools-off.svg'), 'utf8')],
];
const browser = await chromium.launch({
  ...(process.env.BROWSER_BIN ? { executablePath: process.env.BROWSER_BIN } : {}),
  headless: true,
});

try {
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  for (const [name, svg] of sources) {
    for (const size of [16, 24, 32, 48, 128]) {
      const encoded = await page.evaluate(
        async ({ svg, size }) => {
          const image = new Image();
          image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
          await image.decode();
          const canvas = document.createElement('canvas');
          canvas.width = size;
          canvas.height = size;
          const context = canvas.getContext('2d');
          context.drawImage(image, 0, 0, size, size);
          return canvas.toDataURL('image/png').split(',')[1];
        },
        { svg, size },
      );
      await fs.writeFile(path.join(iconDir, `${name}${size}.png`), Buffer.from(encoded, 'base64'));
    }
  }
  const banner = await page.evaluate(async (svg) => {
    const image = new Image();
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = 700;
    canvas.height = 200;
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 20, 36, 128, 128);
    context.fillStyle = '#1b2330';
    context.font = '600 38px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    context.fillText('Ajax Interceptor', 176, 95);
    context.fillStyle = '#646d7c';
    context.font = '400 24px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
    context.fillText('Tools', 178, 133);
    return canvas.toDataURL('image/png').split(',')[1];
  }, sources[0][1]);
  await fs.writeFile(path.join(iconDir, 'ajax-tools.png'), Buffer.from(banner, 'base64'));
  console.log('Generated active and disabled icons at 16, 24, 32, 48, 128px and the README wordmark.');
} finally {
  await browser.close();
}
