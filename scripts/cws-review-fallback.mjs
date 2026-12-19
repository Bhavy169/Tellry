// Optional local backstop for delayed GitHub schedules. No store credentials,
// publish workflow or AI polling. Only --dispatch can start a review check.
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const repo = 'jayjay181818/Tellry';
const file = 'cws-review-monitor.yml';
const endpoint = 'repos/' + repo + '/actions/workflows/' + file;
const minute = 60_000;

export function checkReview(gh, { dispatch = false, now = Date.now() } = {}) {
  const read = path => JSON.parse(gh(['api', '--hostname', 'github.com', path]));
  const workflow = read(endpoint);
  if (workflow.path !== '.github/workflows/' + file || !Number.isSafeInteger(workflow.id)) {
    throw Error('Unexpected workflow');
  }
  // A reported decision disables the monitor. Only the submission workflow
  // (or the maintainer) should ever enable it again.
  if (workflow.state?.startsWith('disabled_')) return 'disabled';
  if (workflow.state !== 'active') throw Error('Unknown workflow state');
  const { workflow_runs: runs, total_count: count } = read(endpoint + '/runs?branch=master&per_page=20');
  if (!Array.isArray(runs) || !Number.isSafeInteger(count) || runs.length !== Math.min(count, 20)) {
    throw Error('Incomplete workflow history');
  }
  for (const run of runs) {
    if (run.workflow_id !== workflow.id || run.head_branch !== 'master' || !run.status) throw Error('Unexpected run');
    if (run.status !== 'completed') return 'busy';
    if (!run.conclusion) throw Error('Missing result');
    const age = now - Date.parse(run.run_started_at ?? run.created_at);
    if (!Number.isFinite(age) || age < -minute) throw Error('Invalid run time');
    // Tick every 15 minutes. Allow a few minutes of clock and startup jitter
    // so a successful fallback normally covers the next three ticks.
    if (run.conclusion === 'success' && age < 55 * minute && !run.display_title?.endsWith('(dry run)')) return 'recent';
  }
  if (!dispatch) return 'due';
  gh(['workflow', 'run', file, '--repo', 'github.com/' + repo, '--ref', 'master', '-f', 'dry_run=false']);
  return 'dispatched';
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [, , mode, cli = 'gh'] = process.argv;
  if (mode !== undefined && mode !== '--dispatch') throw Error('Usage: node cws-review-fallback.mjs [--dispatch [gh-path]]');
  const gh = args => execFileSync(cli, args, {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000, windowsHide: true,
    env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
  });
  try {
    console.log(checkReview(gh, { dispatch: mode === '--dispatch' }));
  } catch {
    // Do not copy raw CLI errors, responses or credentials into scheduler logs.
    console.error('Review check failed. Verify the GitHub CLI sign-in, network and monitor history.');
    process.exitCode = 1;
  }
}
