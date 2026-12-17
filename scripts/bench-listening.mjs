// Synthetic long session, plus cold extension and settings measurements in an isolated profile.
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { chaptersOf } from '../src/chapters.js';
import { listeningTimes, chapterRemaining, timeJump } from '../src/listening.js';
import { launchWithExtension } from './smoke-kit.mjs';

const dist = process.argv[2] || 'dist';
const start = performance.now();
const sentences = Array.from({ length: 30000 }, (_, i) => ({
  text: 'The path follows the river until it reaches the village.', blockIndex: Math.floor(i / 3),
}));
const chapters = chaptersOf(sentences);
const times = listeningTimes(sentences);
assert.ok(times.at(-1) > 24 * 3600);
for (let i = 0; i < sentences.length; i++) {
  assert.ok(chapterRemaining(chapters, times, i, times[i], 1) > 0);
  assert.ok(timeJump(times, times[i], -10, 1).index <= i);
}
console.log('Simulated seconds, chapters, navigation ms, process RSS', times.at(-1), chapters.length,
  Math.round(performance.now() - start), process.memoryUsage().rss);
console.log('Unpacked bytes', readdirSync(dist, { recursive: true }).reduce((n, name) => {
  const entry = statSync(join(dist, name));
  return n + (entry.isFile() ? entry.size : 0);
}, 0));
const extension = await launchWithExtension(dist, { hosts: [] });
try {
  const page = await extension.browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.setViewport({ width: 1280, height: 980 });
  if (process.env.TELLRY_SLOW_CPU === '1') {
    await page.emulateCPUThrottling(4);
    console.log('Settings with 4x CPU slowdown');
  }
  const before = performance.now();
  await page.goto('chrome-extension://' + extension.id + '/options.html#voices');
  await page.waitForSelector('#compare-voices select', { visible: true });
  console.log(extension.version, 'Settings ready ms, JS heap bytes', Math.round(performance.now() - before), (await page.metrics()).JSHeapUsedSize);
  const card = await page.$('#compare-voices');
  await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
  if (process.argv[3]) await card.screenshot({ path: process.argv[3] });
  await page.setViewport({ width: 390, height: 840 });
  for (const tab of ['voices','reading','export']) {
    await page.click('#tab-' + tab);
    await page.waitForSelector('#section-' + tab, { visible: true });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), tab);
  }
  assert.deepEqual(errors, []);
} finally { await extension.close(); }
