// Builds the website's guide: site/guide/*.md into <out>/guide/*.html, plus what its search looks
// through (search.json). contents.json gives the order. Called by build-site.mjs.
//
// Everything a reader could trip over stops the build: a link to a page or section that isn't there,
// a picture that's missing or that nothing uses, a page left out of contents.json. File names are
// compared exactly, as the published site does, whatever the computer building it does.
import { cpSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { escapeHtml, renderMarkdown } from './guide-markdown.mjs';

const SITE = 'https://jayjay181818.github.io/Tellry/';
const REPOSITORY = 'https://github.com/jayjay181818/Tellry';

/** A .webp picture's size in pixels, from its header. */
export function webpSize(bytes) {
  const kind = bytes.toString('latin1', 12, 16);
  if (bytes.toString('latin1', 0, 4) !== 'RIFF' || bytes.toString('latin1', 8, 12) !== 'WEBP') return null;
  if (kind === 'VP8X') return { width: bytes.readUIntLE(24, 3) + 1, height: bytes.readUIntLE(27, 3) + 1 };
  if (kind === 'VP8 ') return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  if (kind === 'VP8L') { const bits = bytes.readUInt32LE(21); return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 }; }
  return null;
}

const address = (page) => (page === 'index' ? './' : `${page}.html`);

export function buildGuide(source, out) {
  const files = readdirSync(source);
  const pictures = files.includes('images') ? readdirSync(join(source, 'images')) : [];
  const contents = JSON.parse(readFileSync(join(source, 'contents.json'), 'utf8'));
  const order = contents.flatMap((group) => group.pages);
  const problems = [];
  for (const file of files.filter((name) => name.endsWith('.md'))) if (!order.includes(file.slice(0, -3))) problems.push(`${file} isn’t in contents.json.`);
  for (const page of order) if (!files.includes(`${page}.md`)) problems.push(`contents.json lists ${page}, but there’s no ${page}.md.`);
  if (new Set(order).size !== order.length) problems.push('contents.json lists a page twice.');
  if (problems.length) throw new Error(`site/guide: ${problems.join(' ')}`);

  const links = [];
  const used = new Set();
  const pages = new Map(order.map((page) => {
    const file = `${page}.md`;
    let shown = 0;
    const link = (href, fail) => {
      if (href.startsWith(SITE)) return `../${href.slice(SITE.length)}`;
      if (/^https:\/\//.test(href)) return href;
      const local = href && /^(?:([\w-]+)\.md)?(?:#([^#]+))?$/.exec(href);
      if (!local) fail(`Link to a page as name.md, a section as name.md#section, or a full https:// address, not “${href}”.`);
      const to = local[1] || page;
      links.push({ to, id: local[2], fail });
      return (local[1] ? address(to) : '') + (local[2] ? `#${local[2]}` : '');
    };
    const image = ({ src, alt }, fail) => {
      const name = /^images\/([\w-]+\.webp)$/.exec(src)?.[1];
      if (!name) fail(`Pictures are .webp files in site/guide/images, written images/name.webp, not “${src}”.`);
      if (!pictures.includes(name)) fail(`There’s no picture images/${name}.`);
      const size = webpSize(readFileSync(join(source, 'images', name)));
      if (!size) fail(`images/${name} isn’t a .webp picture.`);
      used.add(name);
      // Captured at twice their size, so they stay sharp.
      return `<a href="${src}"><img src="${src}" alt="${escapeHtml(alt)}" width="${Math.round(size.width / 2)}" height="${Math.round(size.height / 2)}"${shown++ ? ' loading="lazy"' : ''}></a>`; // the first is often in view at once
    };
    return [page, renderMarkdown(readFileSync(join(source, file), 'utf8'), { file: `site/guide/${file}`, link, image })];
  }));
  for (const { to, id, fail } of links) {
    if (!pages.has(to)) fail(`There’s no page ${to}.md.`);
    if (id && !pages.get(to).sections.some((section) => section.id === id)) fail(`${to}.md has no section #${id}.`);
  }
  const unused = pictures.filter((name) => !used.has(name));
  if (unused.length) throw new Error(`site/guide/images: no page shows ${unused.join(', ')}.`);

  const name = (page) => (page === 'index' ? 'Start here' : pages.get(page).title);
  const menu = (current) => contents.map(({ title, pages: group }) => `<section><h2>${escapeHtml(title)}</h2><ul>${group.map((page) => {
    if (page !== current) return `<li><a href="${address(page)}">${escapeHtml(name(page))}</a></li>`;
    const inside = pages.get(page).sections.filter((section) => section.level === 2);
    return `<li><a href="${address(page)}" aria-current="page">${escapeHtml(name(page))}</a>${inside.length ? `<ul>${inside.map((s) => `<li><a href="#${s.id}">${escapeHtml(s.title)}</a></li>`).join('')}</ul>` : ''}</li>`;
  }).join('')}</ul></section>`).join('\n');

  const target = join(out, 'guide');
  mkdirSync(join(target, 'images'), { recursive: true });
  for (const file of ['guide.css', 'guide.js']) cpSync(join(source, file), join(target, file));
  for (const picture of pictures) cpSync(join(source, 'images', picture), join(target, 'images', picture));
  order.forEach((page, i) => {
    const step = (to, words, rel) => (to ? `<a rel="${rel}" href="${address(to)}"><span>${words}</span>${escapeHtml(name(to))}</a>` : '<span></span>');
    writeFileSync(join(target, `${page}.html`), layout({
      ...pages.get(page), page, menu: menu(page), previous: step(order[i - 1], 'Previous', 'prev'), next: step(order[i + 1], 'Next', 'next'),
    }));
  });
  writeFileSync(join(target, 'search.json'), JSON.stringify(order.flatMap((page) => pages.get(page).sections.map((section) => ({
    page: name(page), title: section.id ? section.title : name(page), href: address(page) + (section.id && `#${section.id}`), text: section.text,
  })))));
  return order.length;
}

const layout = ({ title, summary, html, page, menu, previous, next }) => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${page === 'index' ? 'Tellry guide' : `${escapeHtml(title)} · Tellry guide`}</title>
  <meta name="description" content="${escapeHtml(summary)}">
  <meta name="theme-color" content="#1a1917">
  <link rel="canonical" href="${SITE}guide/${page === 'index' ? '' : `${page}.html`}">
  <link rel="icon" href="../tellry.svg" type="image/svg+xml">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link href="https://fonts.googleapis.com/css2?family=Lato:ital,wght@0,400;0,700;1,400&family=Montserrat:wght@600;700&display=swap" rel="stylesheet">
  <link rel="stylesheet" href="../style.css">
  <link rel="stylesheet" href="guide.css">
  <script src="guide.js" defer></script>
</head>
<body class="guide-page">
  <a class="skip" href="#main">Skip to content</a>
  <header class="top">
    <a class="brand" href="../" aria-label="Tellry home"><img src="../tellry.svg" width="28" height="28" alt=""><span>Tellry</span></a>
    <nav aria-label="Site"><a href="../">Home</a><a class="keep" href="./" aria-current="true">Guide</a><a href="../privacy.html">Privacy</a><a href="${REPOSITORY}">Source code</a></nav>
  </header>
  <div class="guide">
    <div class="side">
      <form class="search" role="search" hidden>
        <label for="search">Search the guide</label>
        <input id="search" type="search" autocomplete="off" spellcheck="false" placeholder="Pronunciation, PDF, cost…" aria-controls="results">
        <div class="results" id="results" hidden><p class="found" role="status"></p><ul></ul></div>
      </form>
      <details class="contents" open>
        <summary>All pages</summary>
        <nav aria-label="Guide">${menu}</nav>
      </details>
      <script>if (matchMedia('(max-width: 860px)').matches) document.querySelector('.contents').open = false;</script>
    </div>
    <main id="main">
      <article>
        <h1>${escapeHtml(title)}</h1>
${html}
      </article>
      <nav class="turn" aria-label="Previous and next page">${previous}${next}</nav>
      <p class="edit">Something wrong or missing? <a href="${REPOSITORY}/edit/master/site/guide/${page}.md">Edit this page on GitHub</a> or <a href="${REPOSITORY}/issues/new/choose">tell us</a>.</p>
    </main>
  </div>
  <footer class="bottom">
    <a class="brand small" href="../"><img src="../tellry.svg" width="20" height="20" alt=""><span>Tellry</span></a>
    <nav aria-label="Project links"><a href="${REPOSITORY}/releases">Releases</a><a href="${REPOSITORY}">Source code</a><a href="${REPOSITORY}/issues">Report an issue</a><a href="../privacy.html">Privacy policy</a></nav>
  </footer>
</body>
</html>
`;
