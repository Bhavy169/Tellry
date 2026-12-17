import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  ISSUE_LABEL,
  classifyStatus,
  describeRevision,
  markerFor,
  reportNotices,
} from '../scripts/cws-review-monitor.mjs';

const rev = (state, crxVersion) => ({
  state,
  distributionChannels: crxVersion ? [{ deployPercentage: 100, crxVersion }] : [],
});

test('a pending review is quiet and keeps checking', () => {
  const result = classifyStatus({
    publishedItemRevisionStatus: rev('PUBLISHED', '4.0.0'),
    submittedItemRevisionStatus: rev('PENDING_REVIEW', '4.5.1'),
  });
  assert.equal(result.pending, true);
  assert.equal(result.stop, false);
  assert.deepEqual(result.notices, []);
});

test('each review decision is reported once and stops the hourly check', () => {
  const cases = [
    ['REJECTED', 'rejected-4.5.1', /rejected/],
    ['STAGED', 'staged-4.5.1', /staged, not live/],
    ['PUBLISHED', 'live-4.5.1', /approved Tellry 4\.5\.1/],
    ['PUBLISHED_TO_TESTERS', 'live-4.5.1', /approved Tellry 4\.5\.1/],
    ['CANCELLED', 'cancelled-4.5.1', /cancelled/],
  ];
  for (const [state, key, title] of cases) {
    const result = classifyStatus({
      publishedItemRevisionStatus: rev('PUBLISHED', '4.0.0'),
      submittedItemRevisionStatus: rev(state, '4.5.1'),
    });
    assert.equal(result.pending, false, state);
    assert.equal(result.stop, true, state);
    assert.equal(result.notices.length, 1, state);
    assert.equal(result.notices[0].key, key, state);
    assert.match(result.notices[0].title, title, state);
    assert.match(result.notices[0].body, /Live in the store: PUBLISHED \(4\.0\.0\)/, state);
  }
});

test('approval that went straight live is reported from the published revision', () => {
  // Google clears the submitted revision once a submission is published.
  const result = classifyStatus({ publishedItemRevisionStatus: rev('PUBLISHED', '4.5.1') });
  assert.equal(result.stop, true);
  assert.equal(result.notices[0].key, 'live-4.5.1');
  assert.match(result.notices[0].title, /Tellry 4\.5\.1 is live/);
});

test('missing or unrecognised status is never treated as a decision', () => {
  assert.throws(() => classifyStatus(null), /no status/);
  assert.throws(() => classifyStatus({}), /neither a published nor a submitted revision/);
  assert.throws(() => classifyStatus({ lastAsyncUploadState: 'SUCCEEDED' }), /neither/);

  for (const status of [
    { publishedItemRevisionStatus: rev('PUBLISHED', '4.0.0'), submittedItemRevisionStatus: rev('ITEM_STATE_UNSPECIFIED', '4.5.1') },
    { publishedItemRevisionStatus: rev('PUBLISHED', '4.0.0'), submittedItemRevisionStatus: {} },
    { publishedItemRevisionStatus: rev('PUBLISHED') },
    { publishedItemRevisionStatus: rev('REJECTED', '4.0.0') },
  ]) {
    const result = classifyStatus(status);
    assert.equal(result.stop, false);
    assert.equal(result.pending, false);
    assert.equal(result.notices.length, 1);
    assert.match(result.notices[0].key, /^unexpected-/);
    assert.match(result.notices[0].body, /not treating it as a decision/);
  }
});

test('policy warnings and takedowns are reported even while a review is pending', () => {
  const warned = classifyStatus({
    publishedItemRevisionStatus: rev('PUBLISHED', '4.0.0'),
    submittedItemRevisionStatus: rev('PENDING_REVIEW', '4.5.1'),
    warned: true,
  });
  assert.equal(warned.pending, true);
  assert.equal(warned.stop, false);
  assert.deepEqual(warned.notices.map((n) => n.key), ['policy-warning']);

  const takenDown = classifyStatus({
    publishedItemRevisionStatus: rev('PUBLISHED', '4.0.0'),
    submittedItemRevisionStatus: rev('REJECTED', '4.5.1'),
    takenDown: true,
    warned: true,
  });
  assert.deepEqual(takenDown.notices.map((n) => n.key), ['rejected-4.5.1', 'taken-down']);
});

test('values from the store are checked before they reach an issue title', () => {
  const odd = describeRevision({
    state: 'PUBLISHED"; rm -rf /',
    distributionChannels: [{ crxVersion: '$(curl evil)' }, { crxVersion: '4.5.1' }],
  });
  assert.deepEqual(odd, { present: true, state: 'UNREADABLE', version: '4.5.1' });
  assert.equal(describeRevision({ state: 'REJECTED', distributionChannels: [{ crxVersion: '`x`' }] }).version, null);

  const result = classifyStatus({ submittedItemRevisionStatus: rev('REJECTED', '1.2.3\n@someone') });
  assert.equal(result.notices[0].key, 'rejected-unknown');
  assert.doesNotMatch(result.notices[0].body, /@someone/);
});

function fakeGh(existingBodies = []) {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    if (args[0] === 'issue' && args[1] === 'list') return JSON.stringify(existingBodies.map((body) => ({ body })));
    if (args[0] === 'issue' && args[1] === 'create') return 'https://github.com/example/repo/issues/9\n';
    throw new Error(`unexpected gh call: ${args.join(' ')}`);
  };
  return { gh, calls };
}

const notice = (key) => ({ key, title: `Title ${key}`, body: `Body ${key}` });

test('reportNotices opens one labelled, assigned issue per new notice', () => {
  const { gh, calls } = fakeGh();
  const filed = reportNotices([notice('rejected-4.5.1')], { gh, owner: 'repo-owner', log: () => {} });
  assert.deepEqual(filed, ['rejected-4.5.1']);
  const create = calls.find((c) => c[1] === 'create');
  assert.ok(create);
  assert.equal(create[create.indexOf('--label') + 1], ISSUE_LABEL);
  assert.equal(create[create.indexOf('--assignee') + 1], 'repo-owner');
  assert.ok(create[create.indexOf('--body') + 1].endsWith(markerFor('rejected-4.5.1')));
});

test('reportNotices never files the same notice twice, including closed issues', () => {
  const { gh, calls } = fakeGh([`old text\n${markerFor('live-4.5.1')}`]);
  const filed = reportNotices([notice('live-4.5.1'), notice('policy-warning')], { gh, owner: 'o', log: () => {} });
  assert.deepEqual(filed, ['policy-warning']);
  assert.equal(calls.filter((c) => c[1] === 'create').length, 1);
  const list = calls.find((c) => c[1] === 'list');
  assert.equal(list[list.indexOf('--state') + 1], 'all');
});

test('reportNotices dry run opens nothing, and no notices means no GitHub calls', () => {
  const dry = fakeGh();
  assert.deepEqual(reportNotices([notice('staged-4.5.1')], { gh: dry.gh, dryRun: true, log: () => {} }), ['staged-4.5.1']);
  assert.equal(dry.calls.filter((c) => c[1] === 'create').length, 0);

  const none = fakeGh();
  assert.deepEqual(reportNotices([], { gh: none.gh, log: () => {} }), []);
  assert.equal(none.calls.length, 0);
});

test('the review check workflow is read-only and keeps secrets out of the GitHub steps', () => {
  const yml = readFileSync(new URL('../.github/workflows/cws-review-monitor.yml', import.meta.url), 'utf8');
  assert.match(yml, /cron: '17 \* \* \* \*'/);
  // Never the publishing script, never an upload mode, never reachable from a pull request.
  assert.doesNotMatch(yml, /cws-publish\.mjs|--mode |pull_request/);
  assert.match(yml, /group: chrome-web-store-review-check/);
  const steps = yml.split(/\n\s+- name: /);
  const statusStep = steps.find((s) => s.startsWith('Read review status'));
  const reportSteps = steps.filter((s) => s.startsWith('Report') || s.startsWith('Stop'));
  assert.match(statusStep, /CWS_SERVICE_ACCOUNT_JSON/);
  assert.doesNotMatch(statusStep, /GH_TOKEN/);
  assert.equal(reportSteps.length, 2);
  for (const step of reportSteps) assert.doesNotMatch(step, /secrets\./);

  const publish = readFileSync(new URL('../.github/workflows/cws-publish.yml', import.meta.url), 'utf8');
  const restart = publish.slice(publish.indexOf('start-review-check:'));
  assert.match(restart, /gh workflow enable cws-review-monitor\.yml/);
  assert.match(restart, /inputs\.mode == 'publish' \|\| inputs\.mode == 'staged'/);
  assert.doesNotMatch(restart, /secrets\./);
});
