// node scripts/bench-playback.mjs [baseline revision]
// In-memory bundles, disposable headless Chrome, synthetic pages and audio only.
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import puppeteer from 'puppeteer-core';
import { chromePath } from './smoke-kit.mjs';

async function bundle(file, revision) {
  const contents = revision && execFileSync('git', ['show', revision + ':src/' + file], { encoding: 'utf8' });
  const result = await build({
    ...(revision ? { stdin: { contents, resolveDir: process.cwd() + '/src' } } : { entryPoints: ['src/' + file] }),
    bundle: true, write: false, format: 'iife', globalName: 'bench', target: 'chrome116',
  });
  return result.outputFiles[0].text;
}

function follow() {
  const pane = document.createElement('div');
  pane.style.cssText = 'overflow-y:auto;height:400px;padding-top:0;margin-top:100px;width:600px';
  pane.innerHTML = '<p style="margin-top:100px">' + 'sample '.repeat(1000) + '</p>';
  document.body.append(pane);
  const el = pane.firstChild;
  const sentence = document.createRange();
  sentence.selectNodeContents(el);
  const word = document.createRange();
  const reads = { sentence: 0, pane: 0 };
  for (const [name, node] of Object.entries({ sentence, pane })) {
    const rect = node.getBoundingClientRect.bind(node);
    node.getBoundingClientRect = () => { reads[name]++; return rect(); };
  }
  const times = [];
  for (let round = 0; round < 7; round++) {
    reads.sentence = reads.pane = 0;
    const start = performance.now();
    for (let i = 0; i < 1000; i++) {
      const at = (i % 100) * 7;
      word.setStart(el.firstChild, at);
      word.setEnd(el.firstChild, at + 6);
      bench.keepInView(word, el, { sentence });
    }
    times.push(performance.now() - start);
  }
  return { ...reads, medianMsPer1000: times.sort((a, b) => a - b)[3], scrollTop: pane.scrollTop };
}

function setup(delay, seconds, mode) {
  const stats = { delay, seconds, mode, checks: 0, requests: [], madeMs: [], renders: 0, bars: [] };
  const render = OfflineAudioContext.prototype.startRendering;
  OfflineAudioContext.prototype.startRendering = function () {
    stats.renders++;
    return render.call(this);
  };
  const wav = (duration) => {
    const count = duration * 8000;
    const bytes = new Uint8Array(44 + count);
    bytes.set(new TextEncoder().encode('RIFF    WAVEfmt '));
    bytes.set(new TextEncoder().encode('data'), 36);
    const view = new DataView(bytes.buffer);
    for (const [at, value] of [[4, count + 36], [16, 16], [24, 8000], [28, 8000], [40, count]]) view.setUint32(at, value, true);
    for (const [at, value] of [[20, 1], [22, 1], [32, 1], [34, 8]]) view.setUint16(at, value, true);
    for (let i = 0; i < count; i++) bytes[44 + i] = 128 + Math.round(Math.sin(i * 0.2) * 80);
    return bytes;
  };
  globalThis.fetch = async (url, init) => {
    if (url === 'icons/icon-128.png') return new Response();
    const text = JSON.parse(init.body).input;
    stats.requests.push(text);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        init.signal.removeEventListener('abort', abort);
        resolve();
      }, delay);
      function abort() {
        clearTimeout(timer);
        stats.aborted = text;
        reject(init.signal.reason);
      }
      init.signal.addEventListener('abort', abort, { once: true });
      if (mode === 'cancel' && text === 'second') setTimeout(() => {
        receive({ target: 'offscreen', cmd: 'stop' }, { id: 'test' }, () => {});
        setTimeout(() => finish(stats), delay + 50);
      }, 20);
    });
    return new Response(wav(text === 'first' ? seconds : 5), { headers: { 'Content-Type': 'audio/wav' } });
  };
  let receive, start, ended, finish, fail;
  const settings = { engine: 'openai', openai: { model: 'gpt-4o-mini-tts', voice: 'nova', apiKey: 'synthetic' }, rate: 1 };
  const speak = (seq, text, prefetch) => receive({ target: 'offscreen', cmd: 'speak', tabId: 1, seq, settings, text, prefetch }, { id: 'test' }, () => {});
  globalThis.chrome.runtime = {
    id: 'test', onMessage: { addListener(fn) { receive = fn; } },
    async sendMessage(msg) {
      if (msg.type === 'budget-check') {
        stats.checks++;
        return { allow: mode !== 'limit' || stats.checks === 1, whenReached: 'stop' };
      }
      if (msg.type === 'usage-record' && msg.record.ok) stats.madeMs.push(msg.record.ms);
      if (msg.event === 'error') fail(new Error(msg.message));
      if (msg.event === 'levels') stats.bars.push(msg.levels.data.reduce((sum, n) => (Math.imul(sum, 31) + n) >>> 0, 0));
      if (msg.event === 'started' && msg.seq === 1) {
        stats.firstMs = Math.round(performance.now() - start);
        if (mode === 'limit') setTimeout(() => finish(stats), delay + 50);
      }
      if (msg.event === 'ended' && msg.seq === 1) {
        ended = performance.now();
        speak(2, 'second', ['third', 'fourth']);
      }
      if (msg.event === 'started' && msg.seq === 2) {
        stats.gapMs = Math.round(performance.now() - ended);
        setTimeout(() => finish(stats), 150);
      }
      return { ok: true };
    },
  };
  globalThis.run = () => new Promise((resolve, reject) => {
    finish = resolve;
    fail = reject;
    setTimeout(() => reject(new Error('Playback timeout')), 15000);
    start = performance.now();
    speak(1, 'first', ['second', 'third', 'fourth']);
  });
}

const browser = await puppeteer.launch({
  executablePath: chromePath(), headless: true,
  args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND'],
});
try {
  console.log(await browser.version());
  for (const revision of process.argv[2] ? [process.argv[2], null] : [null]) {
    const layout = await browser.newPage();
    await layout.addScriptTag({ content: await bundle('follow-scroll.js', revision) });
    console.log(revision ?? 'working', await layout.evaluate(follow));
    await layout.close();
    const player = await bundle('offscreen.js', revision);
    for (const [delay, seconds, mode] of [
      [80, 5, 'play'], [900, 5, 'play'], [900, 0.5, 'play'],
      [80, 5, 'cancel'], [900, 5, 'cancel'], [80, 5, 'limit'], [900, 5, 'limit'],
    ]) {
      const page = await browser.newPage();
      await page.evaluate(setup, delay, seconds, mode);
      await page.addScriptTag({ content: player });
      console.log(revision ?? 'working', await page.evaluate(() => run()));
      await page.close();
    }
  }
} finally {
  await browser.close();
}
