// Exercise the packaged extension, in disposable Chrome profiles. Synthetic pages,
// intercepted downloads and loopback speech only. No store access or credentials.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Browser, install } from '@puppeteer/browsers';
import { PUPPETEER_REVISIONS } from 'puppeteer-core';
import { chromePath } from './smoke-kit.mjs';

const executable = process.argv.includes('--install')
  ? (await install({ browser: Browser.CHROME, buildId: PUPPETEER_REVISIONS.chrome,
      cacheDir: join(tmpdir(), 'tellry-chrome') })).executablePath
  : chromePath();
for (const name of ['isolation', 'local-playback', 'chat-highlighting', 'google-docs', 'reader-pdf', 'reading-tools', 'lesson', 'comments', 'export-drafts', 'draft-book', 'book-download', 'engine-access', 'offline', 'listening', 'library', 'reading-privacy']) {
  console.log(`\nTesting ${name}`);
  const result = spawnSync(process.execPath, [`scripts/smoke-${name}.mjs`, 'dist', ...(name === 'reading-privacy' ? ['--incognito'] : [])], {
    stdio: 'inherit', timeout: 180000, env: { ...process.env, CHROME_FOR_TESTING: executable },
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Browser test failed: ${name}`);
}
