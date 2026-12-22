// Turns the guide's Markdown (site/guide/*.md) into HTML, with no dependencies, since the website is
// published without installing any. It covers what the guide uses and what GitHub shows the same way:
//
//   # Title, ## and ### headings, paragraphs, - and 1. lists (nested, with anything inside them),
//   | tables |, ``` code blocks, > [!NOTE] call-outs, ![alt text](images/name.webp "Caption"),
//   **bold**, *italic*, `code`, <kbd>Alt</kbd>, [links](voices.md#section).
//
// *New in 4.9* on its own becomes a small label. Anything else is an error naming the file and line,
// so an edit made on GitHub can't quietly publish a broken page.

const CALLOUTS = { NOTE: 'Note', TIP: 'Tip', IMPORTANT: 'Important', WARNING: 'Careful' };

export const escapeHtml = (text) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** The id GitHub gives a heading, so a link to a section works there and on the website. */
export const slug = (text) => text.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').trim().replace(/\s/g, '-');

const plain = (html) => html.split('<').map((part, i) => (i ? part.slice(part.indexOf('>') + 1) : part)).join('').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

/**
 * Converts one page. `link(href, fail)` returns the address to use for a link, and
 * `image({ src, alt, caption }, fail)` the picture's HTML. Returns the page's `title` (its # heading),
 * `summary` (its first paragraph as text), `html` (without the title) and `sections` for the search:
 * [{ id, title, level, text }], the first with the title and what comes before any other heading.
 */
export function renderMarkdown(source, { file = 'page.md', link = (href) => href, image } = {}) {
  const lines = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n').map((text, i) => ({ text: text.replace(/\t/g, '    '), n: i + 1 }));
  const failAt = (n) => (message) => { throw new Error(`${file}:${n}: ${message}`); };
  const ids = new Set();
  const sections = [];
  let title = '';
  let summary = '';

  function inline(text, n) {
    const fail = failAt(n);
    const kept = [];
    const keep = (html) => `\u0000${kept.push(html) - 1}\u0000`;
    let out = text.replace(/(`+)(.+?)\1/g, (_, ticks, code) => keep(`<code>${escapeHtml(code.trim())}</code>`));
    if (out.includes('`')) fail('A ` has no partner.');
    out = out.replace(/<kbd>([^<>]+)<\/kbd>/g, (_, key) => keep(`<kbd>${escapeHtml(key)}</kbd>`));
    if (/<\/?[a-z!]/i.test(out)) fail('HTML isn’t supported here, apart from <kbd>.');
    if (/!\[/.test(out)) fail('Put a picture in a paragraph of its own.');
    out = out.replace(/\[([^[\]]+)\]\(([^()\s]+)\)/g, (_, words, href) => {
      const to = link(href, fail);
      return keep(`<a href="${escapeHtml(to)}">`) + words + keep('</a>');
    });
    if (/\]\(|\]\[/.test(out)) fail('This link isn’t in the form [words](address).');
    out = escapeHtml(out)
      .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '<strong>$1</strong>')
      .replace(/(?<!\*)\*(New in \d+\.\d+)\*(?!\*)/g, '<span class="new">$1</span>')
      .replace(/(?<!\*)\*(?=\S)([^*]+?)(?<=\S)\*(?!\*)/g, '<em>$1</em>');
    if (out.includes('**')) fail('A ** has no partner.');
    return out.replace(/\u0000(\d+)\u0000/g, (_, i) => kept[i]);
  }

  const indentOf = (text) => text.length - text.trimStart().length;
  const bullet = (text) => /^(\s*)(?:([-])|(\d+)[.])(\s+)(?=\S)/.exec(text);
  const note = (html) => { if (sections.length) sections.at(-1).text += (sections.at(-1).text && ' ') + plain(html); };

  function blocks(rows, nested = false) {
    const html = [];
    let i = 0;
    while (i < rows.length) {
      const { text, n } = rows[i];
      const fail = failAt(n);
      if (!text.trim()) { i++; continue; }

      const fence = /^```(\w*)\s*$/.exec(text);
      if (fence) {
        const body = [];
        for (i++; i < rows.length && rows[i].text.trim() !== '```'; i++) body.push(rows[i].text);
        if (i === rows.length) fail('This code block isn’t closed with ```.');
        i++;
        html.push(`<pre><code>${escapeHtml(body.join('\n'))}</code></pre>`);
        note(escapeHtml(body.join(' ')));
        continue;
      }

      const heading = /^(#+)\s+(.+?)\s*#*$/.exec(text);
      if (heading) {
        const level = heading[1].length;
        if (nested) fail('A heading can’t be inside a list or a call-out.');
        if (level > 3) fail('Headings go down to ### only.');
        const words = inline(heading[2], n);
        const name = plain(words);
        if (level === 1) {
          if (title) fail('A page has one # heading, its title.');
          if (sections.length) fail('The # heading comes first.');
          title = name;
          sections.push({ id: '', title: name, level, text: '' });
        } else {
          if (!title) fail('A page starts with its title, a # heading.');
          if (level === 3 && !sections.some((s) => s.level === 2)) fail('A ### heading needs a ## heading above it.');
          const id = slug(name);
          if (!id || ids.has(id)) fail(`Two headings on this page are called “${name}”.`);
          ids.add(id);
          sections.push({ id, title: name, level, text: '' });
          html.push(`<h${level} id="${id}">${words}<a class="anchor" href="#${id}" aria-label="Link to “${escapeHtml(name)}”">#</a></h${level}>`);
        }
        i++;
        continue;
      }
      if (!title) fail('A page starts with its title, a # heading.');
      if (/^#/.test(text)) fail('Put a space after the # of a heading.');

      if (/^>/.test(text)) {
        const quoted = [];
        for (; i < rows.length && /^>/.test(rows[i].text); i++) quoted.push({ text: rows[i].text.replace(/^> ?/, ''), n: rows[i].n });
        const kind = /^\[!([A-Z]+)\]\s*$/.exec(quoted[0].text)?.[1];
        if (!CALLOUTS[kind]) fail(`A > block starts with ${Object.keys(CALLOUTS).map((k) => `[!${k}]`).join(', ')}.`);
        html.push(`<aside class="callout ${kind.toLowerCase()}"><p class="callout-title">${CALLOUTS[kind]}</p>${blocks(quoted.slice(1), true)}</aside>`);
        continue;
      }

      if (/^\|/.test(text)) {
        const table = [];
        for (; i < rows.length && /^\|/.test(rows[i].text); i++) table.push(rows[i]);
        const cells = (row) => {
          if (!/\|\s*$/.test(row.text)) failAt(row.n)('A table row ends with |.');
          return row.text.trim().slice(1, -1).split('|').map((cell) => cell.trim());
        };
        const head = cells(table[0]);
        if (!table[1] || !cells(table[1]).every((cell) => /^:?-{3,}:?$/.test(cell))) fail('A table needs a |---| line under its headings.');
        const body = table.slice(2).map((row) => {
          const all = cells(row);
          if (all.length !== head.length) failAt(row.n)(`This row has ${all.length} cells and the headings have ${head.length}.`);
          return `<tr>${all.map((cell, c) => (c ? `<td>${inline(cell, row.n)}</td>` : `<th scope="row">${inline(cell, row.n)}</th>`)).join('')}</tr>`;
        });
        const made = `<thead><tr>${head.map((cell) => `<th scope="col">${inline(cell, table[0].n)}</th>`).join('')}</tr></thead><tbody>${body.join('')}</tbody>`;
        html.push(`<div class="table" tabindex="0"><table>${made}</table></div>`);
        note(made.replace(/<\/t[hdr]>/g, ' '));
        continue;
      }

      const first = bullet(text);
      if (first) {
        const base = first[1].length;
        const ordered = !!first[3];
        if (ordered && first[3] !== '1') fail('A numbered list starts at 1.');
        const items = [];
        let loose = false;
        for (let blank = false; i < rows.length; i++) {
          const row = rows[i];
          if (!row.text.trim()) { blank = true; items.at(-1)?.push({ text: '', n: row.n }); continue; }
          const next = bullet(row.text);
          const indent = indentOf(row.text);
          if (next && indent === base) {
            if (!!next[3] !== ordered) break;
            if (blank) loose = true;
            items.push(Object.assign([{ text: row.text.slice(next[0].length), n: row.n }], { width: next[0].length }));
          } else if (indent >= items.at(-1).width) {
            if (blank && !next) loose = true;
            items.at(-1).push({ text: row.text.slice(items.at(-1).width), n: row.n });
          } else if (blank || indent < base) {
            break;
          } else {
            failAt(row.n)(`Indent this line by ${items.at(-1).width} spaces to keep it in the list, or leave an empty line before it.`);
          }
          blank = false;
        }
        const tag = ordered ? 'ol' : 'ul';
        html.push(`<${tag}>${items.map((item) => {
          const inner = blocks(item, true);
          return `<li>${loose ? inner : inner.replace(/^<p>([\s\S]*?)<\/p>/, '$1')}</li>`;
        }).join('')}</${tag}>`);
        continue;
      }
      if (indentOf(text)) fail('This line is indented but isn’t in a list.');
      if (/^(?:[*+]\s|\d+\)|={3,}$|-{3,}$|\*{3,}$|\[[^\]]+\]:)/.test(text)) fail('This Markdown isn’t supported. Use - for lists and 1. for steps.');

      const words = [];
      for (; i < rows.length; i++) {
        const row = rows[i].text;
        if (!row.trim() || /^(?:```|#|>|\|)/.test(row) || (words.length && bullet(row))) break;
        words.push(row.trim());
      }
      const paragraph = words.join(' ');
      if (/^!\[/.test(paragraph)) {
        const pictures = [];
        const rest = paragraph.replace(/!\[([^\]]*)\]\(([^()\s]+)(?:\s+"([^"]+)")?\)\s*/g, (_, alt, src, caption) => { pictures.push({ src, alt: alt.trim(), caption }); return ''; });
        if (rest) fail('A picture is written ![what it shows](images/name.webp "Caption"), with nothing else in its paragraph.');
        for (const { alt, src } of pictures) if (!alt) fail(`Describe the picture ${src} between the square brackets, for people who can’t see it.`);
        const figures = pictures.map(({ src, alt, caption }) => `<figure>${image ? image({ src, alt }, fail) : `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}">`}${caption ? `<figcaption>${inline(caption, n)}</figcaption>` : ''}</figure>`);
        for (const { caption } of pictures) if (caption) note(inline(caption, n));
        html.push(figures.length > 1 ? `<div class="figures">${figures.join('')}</div>` : figures[0]);
        continue;
      }
      const made = inline(paragraph, n);
      if (!nested && !summary) summary = plain(made);
      note(made);
      html.push(`<p>${made}</p>`);
    }
    return html.join('\n');
  }

  const html = blocks(lines);
  if (!title) failAt(1)('A page starts with its title, a # heading.');
  if (!summary) failAt(1)('A page needs a sentence under its title that says what it covers.');
  return { title, summary, html, sections: sections.map((s) => ({ ...s, text: s.text.replace(/\s+/g, ' ').trim() })) };
}
