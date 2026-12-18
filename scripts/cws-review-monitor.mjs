// Watches a Chrome Web Store submission and opens a GitHub issue when the review ends.
// Run hourly by .github/workflows/cws-review-monitor.yml. It only reads the store: it never
// uploads, submits, publishes or cancels anything.
//
//   node scripts/cws-review-monitor.mjs check  --out notices.json
//     Reads the item's status (same credentials as cws-publish.mjs) and writes the notices.
//   node scripts/cws-review-monitor.mjs report --in notices.json [--dry-run]
//     Opens one issue per new notice, assigned to the repository owner. Needs GH_TOKEN, not the
//     store credentials. Issues carry a hidden marker, so a notice is never filed twice.
//
// The two steps run separately so the store credentials and the GitHub token never share a step.

import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { fetchStatus, getAccessToken, validateTarget } from './cws-publish.mjs';

export const ISSUE_LABEL = 'store-review';
export const MARKER_PREFIX = '<!-- cws-review-monitor:';
const DASHBOARD_URL = 'https://chrome.google.com/webstore/devconsole';

// Every ItemState in Chrome Web Store API v2 except ITEM_STATE_UNSPECIFIED.
const KNOWN_STATES = new Set([
  'PENDING_REVIEW',
  'STAGED',
  'PUBLISHED',
  'PUBLISHED_TO_TESTERS',
  'REJECTED',
  'CANCELLED',
]);
const VERSION_RE = /^\d{1,5}(\.\d{1,5}){0,3}$/;
const STATE_RE = /^[A-Z_]{1,40}$/;

/** Reduces one revision status to a checked state and version; anything odd becomes a safe label. */
export function describeRevision(revision) {
  if (revision === undefined || revision === null) return { present: false, state: 'NONE', version: null };
  const rawState = typeof revision.state === 'string' ? revision.state : '';
  const state = STATE_RE.test(rawState) ? rawState : 'UNREADABLE';
  const channels = Array.isArray(revision.distributionChannels) ? revision.distributionChannels : [];
  const versions = channels
    .map((channel) => (typeof channel?.crxVersion === 'string' ? channel.crxVersion : ''))
    .filter((v) => VERSION_RE.test(v));
  return { present: true, state, version: versions[0] ?? null };
}

const label = (rev) => (rev.present ? `${rev.state}${rev.version ? ` (${rev.version})` : ''}` : 'none');

/**
 * Decides what an hourly check should report.
 * Returns { pending, stop, notices: [{ key, title, body }], published, submitted }.
 * - pending: a submission is still waiting for review; nothing to say.
 * - stop: the review has ended and been reported, so hourly checks can stop.
 * Throws when the response has no revision at all: a missing status never counts as a decision.
 */
export function classifyStatus(status) {
  if (!status || typeof status !== 'object') throw new Error('Chrome Web Store returned no status.');
  const published = describeRevision(status.publishedItemRevisionStatus);
  const submitted = describeRevision(status.submittedItemRevisionStatus);
  if (!published.present && !submitted.present) {
    throw new Error('Chrome Web Store status has neither a published nor a submitted revision.');
  }

  const facts = [
    `- Live in the store: ${label(published)}`,
    `- Latest submission: ${label(submitted)}`,
  ];
  const notices = [];
  const notice = (key, title, lines) =>
    notices.push({ key, title, body: [...lines, '', ...facts, '', `[Developer dashboard](${DASHBOARD_URL})`].join('\n') });

  let pending = false;
  let decided = false;
  const ver = submitted.version ?? 'unknown version';
  const keyVer = submitted.version ?? 'unknown';

  if (submitted.present && KNOWN_STATES.has(submitted.state)) {
    switch (submitted.state) {
      case 'PENDING_REVIEW':
        pending = true;
        break;
      case 'REJECTED':
        decided = true;
        notice(`rejected-${keyVer}`, `Chrome Web Store rejected Tellry ${ver}`, [
          `Google rejected Tellry ${ver}. The reason is in Google's email and on the item's status page in the developer dashboard.`,
          'The live version is unchanged.',
        ]);
        break;
      case 'STAGED':
        decided = true;
        notice(`staged-${keyVer}`, `Chrome Web Store approved Tellry ${ver} (staged, not live yet)`, [
          `Google approved Tellry ${ver}. It is staged, so it is not live until you publish it from the developer dashboard.`,
        ]);
        break;
      case 'PUBLISHED':
      case 'PUBLISHED_TO_TESTERS':
        decided = true;
        notice(`live-${keyVer}`, `Chrome Web Store approved Tellry ${ver}`, [
          submitted.state === 'PUBLISHED'
            ? `Google approved Tellry ${ver} and it is published.`
            : `Google approved Tellry ${ver} for trusted testers only.`,
        ]);
        break;
      case 'CANCELLED':
        decided = true;
        notice(`cancelled-${keyVer}`, `Chrome Web Store submission of Tellry ${ver} was cancelled`, [
          `The submission of Tellry ${ver} was cancelled before a decision. The live version is unchanged.`,
        ]);
        break;
      default:
        break;
    }
  } else if (!submitted.present && published.state === 'PUBLISHED' && published.version) {
    // Google clears the submitted revision once a submission is published.
    decided = true;
    notice(`live-${published.version}`, `Tellry ${published.version} is live in the Chrome Web Store`, [
      `No submission is waiting for review, and Tellry ${published.version} is the published version.`,
      'If you were waiting on a review, it was approved and published.',
    ]);
  } else {
    notice(`unexpected-${submitted.state}-${published.state}`, 'Chrome Web Store review status needs a look', [
      'The store returned a status the monitor does not recognise, so it is not treating it as a decision.',
      'Hourly checks continue. Check the developer dashboard.',
    ]);
  }

  if (status.takenDown === true) {
    notice('taken-down', 'Chrome Web Store has taken Tellry down', [
      'Google has taken the item down for a policy violation. The details are in the developer dashboard.',
    ]);
  } else if (status.warned === true) {
    notice('policy-warning', 'Chrome Web Store policy warning for Tellry', [
      'Google has warned the item for a policy violation. It will be taken down if this is not resolved. The details are in the developer dashboard.',
    ]);
  }

  return { pending, stop: decided && !pending, notices, published, submitted };
}

export const markerFor = (key) => `${MARKER_PREFIX}${key} -->`;

/**
 * Files each notice that has no issue yet. `gh` runs the GitHub CLI and returns its stdout.
 * Returns the keys it filed (or would file, in a dry run).
 */
export function reportNotices(notices, { gh, owner, dryRun = false, log = console.log }) {
  if (notices.length === 0) return [];
  const existing = JSON.parse(
    gh(['issue', 'list', '--label', ISSUE_LABEL, '--state', 'all', '--limit', '200', '--json', 'body']) || '[]',
  );
  const bodies = existing.map((issue) => String(issue.body ?? ''));
  const filed = [];
  for (const { key, title, body } of notices) {
    const marker = markerFor(key);
    if (bodies.some((b) => b.includes(marker))) {
      log(`Already reported: ${title}`);
      continue;
    }
    filed.push(key);
    if (dryRun) {
      log(`Dry run, would open: ${title}`);
      continue;
    }
    const fullBody = `${body}\n\n_Opened by the hourly store review check._\n${marker}`;
    const args = ['issue', 'create', '--title', title, '--body', fullBody, '--label', ISSUE_LABEL];
    if (owner) args.push('--assignee', owner);
    log(`Opened: ${gh(args).trim()}`);
  }
  return filed;
}

function ensureLabel(gh) {
  try {
    gh(['label', 'create', ISSUE_LABEL, '--color', 'FBCA04', '--description', 'Chrome Web Store review results']);
  } catch {
    // Already exists; if creation truly failed, issue create reports it.
  }
}

function argValue(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : undefined;
}

function setOutput(name, value) {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value}\n`);
}

function summary(lines) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${lines.join('\n')}\n`);
}

async function runCheck(argv) {
  const out = argValue(argv, '--out');
  if (!out) throw new Error('check needs --out <file>');
  const target = validateTarget({ publisherId: process.env.CWS_PUBLISHER_ID, itemId: process.env.CWS_EXTENSION_ID });
  const accessToken = await getAccessToken({
    accessToken: process.env.CWS_ACCESS_TOKEN,
    serviceAccountJson: process.env.CWS_SERVICE_ACCOUNT_JSON,
    clientId: process.env.CWS_CLIENT_ID,
    clientSecret: process.env.CWS_CLIENT_SECRET,
    refreshToken: process.env.CWS_REFRESH_TOKEN,
  });
  const result = classifyStatus(await fetchStatus({ ...target, accessToken }));
  writeFileSync(out, JSON.stringify(result.notices));
  setOutput('pending', String(result.pending));
  setOutput('stop', String(result.stop));
  setOutput('notices', String(result.notices.length));
  const line = `Live: ${label(result.published)}. Latest submission: ${label(result.submitted)}.`;
  console.log(line);
  summary([
    '### Chrome Web Store review check',
    `- ${line}`,
    result.pending ? '- Still waiting for review.' : `- ${result.notices.length} notice(s) to report.`,
  ]);
}

function runReport(argv) {
  const input = argValue(argv, '--in');
  if (!input) throw new Error('report needs --in <file>');
  const dryRun = argv.includes('--dry-run');
  const notices = JSON.parse(readFileSync(input, 'utf8'));
  const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (!dryRun && notices.length > 0) ensureLabel(gh);
  const filed = reportNotices(notices, { gh, owner: process.env.GITHUB_REPOSITORY_OWNER, dryRun });
  summary([`- ${dryRun ? 'Dry run: would open' : 'Opened'} ${filed.length} issue(s).`]);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [command, ...rest] = process.argv.slice(2);
  try {
    if (command === 'check') await runCheck(rest);
    else if (command === 'report') runReport(rest);
    else throw new Error('Usage: node scripts/cws-review-monitor.mjs check --out file | report --in file [--dry-run]');
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}
