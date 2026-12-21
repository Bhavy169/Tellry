// Check the packaged export path on synthetic course material with no network voice.
import assert from 'node:assert/strict';
import { launchWithExtension, openSettings, startServer, tabIdOf } from './smoke-kit.mjs';

const server = await startServer({
  '/lesson': { body: `<!doctype html><html lang="en"><title>Loops</title><main><article>
    <h1>Loops<span hidden>Hidden heading</span></h1>
    <p>Use <code>repeat</code> to run a step twice.</p>
    <p style="opacity:0">Ghost duplicate.</p>
    <div style="content-visibility:hidden">Hidden answer.</div>
    <details><summary>Exercise</summary><p>Closed solution.</p></details>
    <table><tr><th>Level</th><th>Count<span style="opacity:0">Sort descending</span></th></tr>
    <tr><th scope="row">Easy</th><td>Two.</td></tr></table>
    <pre><code>print(42)</code><button>Copy</button></pre>
    <code style="display:block">run_example()</code>
    <video controls>Fallback video text.</video>
    <iframe width="500" height="300" src="/player"></iframe>
    <iframe width="500" height="300" src="/exercise"></iframe>
    <div style="display:grid;grid-template-rows:0fr"><div style="overflow:hidden"><h3>Unseen callout.<span
      style="position:absolute;width:1px;height:1px;overflow:hidden">Unseen label.</span></h3><p>Unseen answer.</p></div></div>
    <div style="max-height:0;overflow:hidden"><p>Unseen accordion.</p></div>
    <p>Signals <span style="display:inline-block;width:0;overflow:hidden;white-space:nowrap">Unseen menu</span>connect
      <span style="position:absolute;left:-9999px">Unseen aside</span>two <span style="font-size:0">Unseen size</span>nodes.</p>
    <p>Save<i class="material-icons">content_copy</i> the scene.</p>
    <div style="display:grid;grid-template-rows:1fr"><div style="overflow:hidden"><p>Open callout.</p></div></div>
    <p style="font-size:0"><span style="font-size:16px">Reset size.</span></p>
    <p style="background:linear-gradient(red,blue);background-clip:text;color:transparent">Gradient text.</p>
    <div style="position:relative;height:0;padding-bottom:20%;overflow:hidden"><p style="position:absolute;top:0">Shaped box.</p></div>
    <div style="position:relative;height:40px"><div style="height:0;overflow:hidden"><p style="position:absolute;top:0">Placed from outside.</p></div></div>
    <div style="position:relative;height:40px;overflow:hidden"><p style="position:absolute;left:-1200px">Waiting slide.</p></div>
    <div style="position:relative"><div style="height:0;overflow:hidden"><p>Unseen note.</p><b
      style="position:absolute;width:1px;overflow:hidden">Unseen icon</b><b aria-hidden="true" style="position:absolute">Unseen badge</b></div></div>
    <section style="content-visibility:auto;overflow:hidden;margin-top:9000px"><div style="overflow:hidden"><p>Far below.</p></div></section>
    <section style="content-visibility:auto"><div style="overflow:hidden"><p>Farther below.</p></div></section>
    <section style="content-visibility:auto"><div style="overflow:hidden"><div style="overflow:hidden"><p>Farthest below.</p></div></div></section>
    <h2>Review<a href="#review">#</a><button>Copy link</button></h2>
    <p style="opacity:0.3">End of lesson.</p>
    </article></main></html>` },
  '/player': { body: '<video controls></video><div role="button">Replay video</div><div role="slider">Position 0:00</div><p>Video transcript.</p>' },
  '/exercise': { body: '<p>Practice in the sandbox.</p>' },
});
let chrome;
try {
  chrome = await launchWithExtension(process.argv[2] || 'dist');
  const settings = await openSettings(chrome.browser, chrome.id, { engine: 'kokoro', tableLabels: true }, { query: '#export' });
  const page = await chrome.browser.newPage();
  await page.goto(server.origin + '/lesson');
  const tabId = await tabIdOf(settings, page.url());
  for (const readCodeBlocks of [false, true]) {
    const preview = await settings.evaluate(async (tabId, readCodeBlocks) => {
      const { settings } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...settings, readCodeBlocks } });
      const result = await chrome.runtime.sendMessage({ type: 'export-quote', tabId, preview: true });
      if (!result.preview) throw new Error(result.error || 'No preview');
      await chrome.runtime.sendMessage({ type: 'export-dismiss', quoteId: result.quote.id });
      return result.preview;
    }, tabId, readCodeBlocks);
    assert.deepEqual(preview.map(p => p.title), ['Loops', 'Review']);
    const text = preview.map(p => p.text).join('\n');
    console.log({ readCodeBlocks, text });
    for (const line of ['Use repeat to run a step twice.', 'Exercise', 'Easy, Count: Two.', 'Video transcript.',
      'Practice in the sandbox.', 'Signals connect two nodes.', 'Save the scene.', 'Open callout.', 'Reset size.', 'Gradient text.',
      'Shaped box.', 'Placed from outside.', 'Waiting slide.', 'Far below.', 'Farther below.', 'Farthest below.', 'End of lesson.']) assert.ok(text.includes(line), line);
    assert.doesNotMatch(text, /Ghost|Hidden|Unseen|content_copy|#|Closed|Sort descending|Copy|Fallback|Replay video|Position/);
    for (const code of ['print(42)', 'run_example()']) assert.equal(text.includes(code), readCodeBlocks, code);
  }
  await settings.bringToFront();
  await settings.evaluate(tabId => chrome.storage.session.set({ exportRequest: { tabId, title: 'Loops' } }), tabId);
  const click = async selector => {
    await settings.waitForSelector(selector, { visible: true });
    await settings.$eval(selector, el => el.click());
  };
  await click('#export-edit');
  await settings.$eval('#edit-text', el => {
    el.value = 'My lesson draft.';
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.$eval('article > p:last-child', el => { el.textContent = 'New conclusion.'; });
  await click('#edit-apply');
  await settings.waitForFunction(() => document.querySelector('#export-problem').textContent.includes('page changed'));
  assert.ok(await settings.$eval('#export-start', el => el.hidden));
  await click('#export-edit');
  assert.equal(await settings.$eval('#edit-text', el => el.value), 'My lesson draft.');
  await page.close();
  await click('#edit-apply');
  await settings.waitForFunction(() => document.querySelector('#export-problem').textContent.includes('available to copy'));
  assert.ok(await settings.$eval('#export-start', el => el.hidden));
  await click('#export-edit');
  assert.equal(await settings.$eval('#edit-text', el => el.value), 'My lesson draft.');
  assert.equal(server.speech.length, 0);
  console.log('Course preview, chapter titles and draft recovery passed.');
} finally {
  await chrome?.close();
  await server.close();
}
