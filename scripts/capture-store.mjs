// Capture the built pages with fictional reading material in a fresh, offline profile.
// Pass an output folder to review the images before replacing any listing assets.
import { readFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launchWithExtension, wait } from './smoke-kit.mjs';

const out = process.argv[2];
if (!out) throw new Error('Choose an output folder for review.');
mkdirSync(out, { recursive: true });
const run = await launchWithExtension('dist', { hosts: [] });
const logo = 'data:image/svg+xml;base64,' + readFileSync('icons/tellry.svg').toString('base64');
const art = async (name, width, height, html) => {
  const page = await run.browser.newPage();
  await page.setViewport({ width, height });
  await page.setContent(`<!doctype html><style>
    *{box-sizing:border-box}body{margin:0;background:radial-gradient(ellipse at 10% 0,#dcf1df,transparent 55%),#f7f5ef;color:#18241b;
    font-family:"Segoe UI",Arial,sans-serif;display:flex;align-items:center;justify-content:space-around;height:100vh}
    header{display:flex;align-items:center;gap:.33em;font-size:clamp(42px,6.1vw,78px);font-weight:670;letter-spacing:-.048em}
    header img{width:1.32em}h1{font-size:clamp(30px,4.25vw,60px);line-height:1.08;letter-spacing:-.04em;margin:.65em 0 .4em;color:#207142}
    p{font-size:clamp(17px,1.98vw,25px);color:#39483e;max-width:23em;line-height:1.5;margin:0}
    .panel{border-radius:17px;box-shadow:0 20px 55px #12342023;border:1px solid #18241b22}
    section{max-width:90%;padding:0 8px}article{margin:0 3vw}
    </style>` + html);
  await page.evaluate(async () => { await Promise.all(Array.from(document.images, img => img.decode())); });
  await page.screenshot({ path: join(out, 'tellry-' + name + '-' + width + 'x' + height + '.png') });
  await page.close();
};
const brand = '<header><img src="' + logo + '">Tellry</header>';
async function open(path, width = 1280, height = 800) {
  const page = await run.browser.newPage();
  await page.setViewport({ width, height });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await page.goto('chrome-extension://' + run.id + '/' + path);
  return page;
}

try {
  const reader = await open('reader.html?open');
  await reader.waitForSelector('#paste-open', { visible: true });
  await reader.evaluate(() => {
    document.querySelector('#paste-text').value = [
      '# A walk along the coast',
      'At low tide, the sea uncovers a path of flat stones. From the headland it looks like a pencil line drawn across the bay.',
      '## The old crossing',
      'For generations, islanders carried letters, baskets of apples and fresh bread along this route. On still mornings, the first sound on the shore was the rattle of a cart.',
      'Halfway across, a red post marks the deepest channel. The sea returns here first, long before the water reaches the steps by the harbour.',
      '## Above the tide',
      'The high path follows the cliff through patches of wild thyme. Look back from the gate and the whole crossing comes into view.',
    ].join('\n\n');
    document.querySelector('#paste-format').value = 'markdown';
    document.querySelector('#reader-paste').requestSubmit();
  });
  await reader.waitForSelector('#reader-keep', { visible: true });
  await reader.waitForSelector('#reader-article h2');
  await reader.screenshot({ path: join(out, 'tellry-reader-1280x800.png') });
  reader.once('dialog', dialog => dialog.accept());
  await reader.click('#reader-keep');
  await reader.waitForFunction(() => document.querySelector('#reader-status').textContent.includes('Saved on this device'));
  const panel = await open('sidepanel.html', 400, 720);
  await panel.click('#tab-recent');
  await panel.select('#sp-shelf', 'saved');
  await panel.waitForSelector('#sp-saved article', { visible: true });
  await panel.click('#sp-saved .sp-tools button:last-child');
  await panel.type('#sp-organize input', 'Weekend reading');
  await panel.keyboard.press('Enter');
  await panel.waitForFunction(() => document.querySelector('#sp-collection').options.length === 2);
  const shot = 'data:image/png;base64,' + await panel.screenshot({ encoding: 'base64' });
  await art('sidepanel', 1280, 800, `<article>${brand}<h1>Your reading,<br>in one place</h1><p>Organise saved reads into collections. Keep a document on this device to read it again offline.</p></article><img class="panel" src="${shot}">`);
  const settings = await open('options.html#listening');
  await settings.waitForSelector('#section-listening', { visible: true });
  await wait(700);
  await settings.click('#section-listening input[role="switch"]');
  await wait(350); // Let the switch animation settle.
  await settings.screenshot({ path: join(out, 'tellry-listening-1280x800.png') });
  if (process.env.TELLRY_SHOTS) {
    const popup = await open('popup.html', 360, 600);
    await wait(800);
    await popup.screenshot({ path: join(process.env.TELLRY_SHOTS, 'popup-check.png') });
    await settings.goto('chrome-extension://' + run.id + '/options.html#reading');
    await wait(400);
    await settings.screenshot({ path: join(process.env.TELLRY_SHOTS, 'reading-check.png') });
  }
  for (const [name, width, height] of [['promo', 440, 280], ['marquee', 1400, 560]]) {
    await art(name, width, height, `<section>${brand}<h1>Read articles aloud</h1><p>Follow the text as you listen.</p></section>`);
  }
} finally { await run.close(); }
