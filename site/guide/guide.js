// The guide's search and its folding list of pages. The pages work without this file.
const contents = document.querySelector('.contents');
const narrow = matchMedia('(max-width: 860px)');
narrow.addEventListener('change', () => { contents.open = !narrow.matches; });

const form = document.querySelector('.search');
const input = form.querySelector('input');
const results = form.querySelector('.results');
const list = results.querySelector('ul');
const found = results.querySelector('.found');
form.hidden = false;

let loading;
const sections = () => (loading ??= fetch('search.json').then((response) => {
  if (!response.ok) throw new Error(response.status);
  return response.json();
}).catch((error) => { loading = undefined; throw error; }));

const words = (text) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

// Every word typed has to start a word in the section, its heading or its page's name.
function score(section, typed) {
  let total = 0;
  const places = [[words(section.title), 12], [words(section.page), 5], [words(section.text), 1]];
  for (const term of typed) {
    let best = 0;
    for (const [all, worth] of places) {
      const hits = all.filter((word) => word.startsWith(term)).length;
      if (hits) best += worth * (all.includes(term) ? 1.5 : 1) + Math.min(hits, 5) * 0.2;
    }
    if (!best) return 0;
    total += best;
  }
  return total;
}

// Part of the section's text around the first word found, with the words found marked.
function excerpt(text, typed) {
  const span = document.createElement('span');
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])(?:${typed.join('|')})`, 'giu');
  const first = text.search(pattern);
  let from = Math.max(0, first - 50);
  if (from) from = text.indexOf(' ', from) + 1;
  let to = Math.min(text.length, from + 130);
  if (to < text.length) to = text.lastIndexOf(' ', to);
  const part = text.slice(from, to);
  let at = 0;
  if (from) span.append('… ');
  for (const match of part.matchAll(pattern)) {
    const mark = document.createElement('mark');
    mark.textContent = match[0];
    span.append(part.slice(at, match.index), mark);
    at = match.index + match[0].length;
  }
  span.append(part.slice(at), to < text.length ? ' …' : '');
  return span;
}

let asked = 0;
async function search() {
  const typed = words(input.value);
  const mine = ++asked;
  if (!typed.length) { results.hidden = true; return; }
  let all;
  try { all = await sections(); } catch {
    if (mine !== asked) return;
    list.replaceChildren();
    found.textContent = 'The search didn’t load. Check your connection and type again.';
    results.hidden = false;
    return;
  }
  if (mine !== asked) return;
  const matches = all.map((section) => ({ section, points: score(section, typed) })).filter((match) => match.points)
    .sort((a, b) => b.points - a.points).slice(0, 10);
  list.replaceChildren(...matches.map(({ section }) => {
    const item = document.createElement('li');
    const link = document.createElement('a');
    const name = document.createElement('strong');
    link.href = section.href;
    name.textContent = section.title === section.page ? section.title : `${section.title} · ${section.page}`;
    link.append(name, excerpt(section.text, typed));
    item.append(link);
    return item;
  }));
  found.textContent = matches.length ? `${matches.length} ${matches.length === 1 ? 'result' : 'results'}` : 'Nothing found. Try another word.';
  results.hidden = false;
}

const close = () => { results.hidden = true; };
input.addEventListener('focus', () => { sections().catch(() => {}); if (input.value) search(); });
input.addEventListener('input', search);
form.addEventListener('submit', (event) => { event.preventDefault(); list.querySelector('a')?.click(); });
list.addEventListener('click', close);
form.addEventListener('focusout', (event) => { if (event.relatedTarget && !form.contains(event.relatedTarget)) close(); });
document.addEventListener('pointerdown', (event) => { if (!form.contains(event.target)) close(); });
form.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') { close(); input.focus(); return; }
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  const stops = [input, ...list.querySelectorAll('a')];
  const to = stops[stops.indexOf(document.activeElement) + (event.key === 'ArrowDown' ? 1 : -1)];
  if (to) { event.preventDefault(); to.focus(); }
});
document.addEventListener('keydown', (event) => {
  if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey || event.target.closest('input, textarea, select, [contenteditable]')) return;
  event.preventDefault();
  input.focus();
});
