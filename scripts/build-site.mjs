// Builds the landing page (site/) into site-dist/, copying in the logo, icons and screenshots so
// they live in one place in the repository, and the guide (site/guide/) from its Markdown.
// Published to GitHub Pages by .github/workflows/pages.yml, which installs no packages first.
import { cpSync, mkdirSync, rmSync } from 'node:fs';
import { basename } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildGuide } from './build-guide.mjs';

const COPIED = [
  ['icons/tellry.svg', 'tellry.svg'],
  ['icons/icon-32.png', 'icon-32.png'],
  ['icons/icon-128.png', 'icon-128.png'],
  ['docs/audiobook.png', 'audiobook.png'],
  ['docs/compare-voices.png', 'compare-voices.png'],
  ['docs/popup.png', 'popup.png'],
  ['docs/social-preview.png', 'social-preview.png'],
  ['docs/demo.mp4', 'demo.mp4'],
  ['docs/demo-poster.jpg', 'demo-poster.jpg'],
];

/** Builds the whole website into `out`, replacing what's there. Returns how many pages the guide has. */
export function buildSite(out) {
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  cpSync('site', out, { recursive: true, filter: (from) => basename(from) !== 'guide' });
  for (const [from, to] of COPIED) cpSync(from, `${out}/${to}`);
  return buildGuide('site/guide', out);
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const pages = buildSite('site-dist');
  console.log(`Built the landing page and a guide of ${pages} pages into site-dist/`);
}
