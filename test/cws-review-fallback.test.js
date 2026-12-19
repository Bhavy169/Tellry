import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkReview } from '../scripts/cws-review-fallback.mjs';

const now = Date.parse('2026-12-19T12:00:00Z');
const monitor = { id: 123, path: '.github/workflows/cws-review-monitor.yml', state: 'active' };
const base = 'repos/jayjay181818/Tellry/actions/workflows/cws-review-monitor.yml';
const run = (minutes, extra) => ({
  workflow_id: monitor.id, head_branch: 'master', status: 'completed', conclusion: 'success',
  run_started_at: new Date(now - minutes * 60000).toISOString(), ...extra,
});
function fake({ workflow = monitor, runs = [], count = runs.length } = {}) {
  const calls = [];
  function gh(args) {
    calls.push(args);
    if (args[0] === 'api') {
      assert.deepEqual(args.slice(0, 3), ['api', '--hostname', 'github.com']);
      if (args[3] === base) return JSON.stringify(workflow);
      assert.equal(args[3], base + '/runs?branch=master&per_page=20');
      return JSON.stringify({ workflow_runs: runs, total_count: count });
    }
    assert.deepEqual(args, ['workflow', 'run', 'cws-review-monitor.yml', '--repo',
      'github.com/jayjay181818/Tellry', '--ref', 'master', '-f', 'dry_run=false']);
  }
  return { calls, check: (dispatch = true) => checkReview(gh, { now, dispatch }) };
}

test('monitor disabled after a decision stays disabled without even reading runs', () => {
  for (const state of ['disabled_manually', 'disabled_inactivity']) {
    const task = fake({ workflow: { ...monitor, state } });
    assert.equal(task.check(), 'disabled');
    assert.equal(task.calls.length, 1);
  }
});

test('queued, running and recent successful checks suppress fallback dispatch', () => {
  for (const status of ['queued', 'in_progress', 'waiting', 'requested']) {
    const task = fake({ runs: [run(2, { status, conclusion: null }), run(315)] });
    assert.equal(task.check(), 'busy');
    assert.equal(task.calls.length, 2);
  }
  for (const event of ['schedule', 'workflow_dispatch']) {
    const task = fake({ runs: [run(2, { conclusion: 'failure' }), run(54, { event })] });
    assert.equal(task.check(), 'recent');
    assert.equal(task.calls.length, 2);
  }
});

test('only explicit dispatch starts the review workflow once when overdue, failed or dry', () => {
  const yml = readFileSync(new URL('../.github/workflows/cws-review-monitor.yml', import.meta.url), 'utf8');
  assert.match(yml, /^run-name: .*inputs\.dry_run.*\(dry run\)/m);
  for (const runs of [[], [run(55)], [run(320)], [run(1, { conclusion: 'failure' })],
    [run(1, { display_title: 'Chrome Web Store review check (dry run)' }), run(120)]]) {
    const task = fake({ runs });
    assert.equal(task.check(false), 'due');
    assert.equal(task.calls.length, 2);
    assert.equal(task.check(), 'dispatched');
    assert.equal(task.calls.length, 5);
  }
});

test('API failures, incomplete history and unexpected workflow data never trigger a run', () => {
  assert.throws(() => checkReview(() => { throw Error('unavailable'); }, { now, dispatch: true }), /unavailable/);
  for (const input of [{ workflow: { ...monitor, state: 'unknown' } }, { workflow: { ...monitor, path: 'other' } },
    { count: 1 }, { runs: [run(60, { workflow_id: 124 })] }, { runs: [run(60, { head_branch: 'other' })] },
    { runs: [run(60, { run_started_at: null })] }, { runs: [run(60, { conclusion: null })] }]) {
    const task = fake(input);
    assert.throws(() => task.check());
    assert.ok(task.calls.every(args => args[0] === 'api'));
  }
});
