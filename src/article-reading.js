// Page reading only. Selections and chat speaker rules have their own scope.
const notes = '[role="doc-noteref"],[role="doc-footnote"],[role="doc-endnote"],[role="doc-endnotes"],[role="doc-bibliography"],[role="doc-biblioref"],.footnotes,.footnote,.endnotes,.references,.bibliography,#footnotes,#endnotes';
const formulas = 'mjx-container,.MathJax,.katex,[role="math"]';

export function articleOptions(options, settings) {
  if (!settings) return options;
  const excluded = [options.exclude, settings.skipNotes && notes, !settings.readMath && formulas,
    settings.readMath && 'annotation,annotation-xml'].filter(Boolean).join(',');
  return { ...options, includeCode: settings.readCodeBlocks || options.includeCode,
    includeMath: !!settings.readMath, ...(excluded && { exclude: excluded }) };
}

// Associate only cells that made it through the normal visibility and privacy
// filters. Do not look up textContent by id, or assume a rectangular grid
// when a span, nested table or missing header makes the mapping ambiguous.
function labelCells(blocks) {
  const tables = new Map();
  for (const block of blocks) {
    const cell = block.el?.closest?.('th,td');
    const table = cell?.closest('table');
    if (!table) continue;
    if (!tables.has(table)) tables.set(table, new Map());
    const cells = tables.get(table);
    if (!cells.has(cell)) cells.set(cell, []);
    cells.get(cell).push(block);
  }
  for (const [table, cells] of tables) {
    if (table.querySelector('table,[rowspan],[colspan]')) continue;
    const labels = new Map();
    const name = cell => cells.get(cell)?.map(b => b.text).join(' ').replace(/\s+/g, ' ').trim().slice(0, 90);
    for (const row of table.rows) {
      const entries = Array.from(row.cells);
      if (entries.every(cell => cell.tagName === 'TH')) {
        labels.clear();
        for (const cell of entries) if (cell.scope !== 'row') labels.set(cell.cellIndex, name(cell));
        continue;
      }
      const head = entries[0];
      const rowName = head?.tagName === 'TH' && head.scope !== 'col' ? name(head) : '';
      for (const cell of entries) {
        if (cell.tagName !== 'TD' || !cells.has(cell)) continue;
        const label = [rowName, labels.get(cell.cellIndex)].filter(Boolean).join(', ');
        if (label) cells.get(cell)[0].speechLabel = label;
      }
    }
  }
}

export function articleBlocks(blocks, settings) {
  if (settings?.skipRepeatedHeaders) {
    const keys = new Map(), counts = new Map();
    for (const block of blocks) {
      if (!block.el?.matches?.('h1,h2,h3,h4,h5,h6,header,[role="heading"]') || block.text.length > 120) continue;
      const key = block.text.replace(/\s+/g, ' ').trim().toLowerCase();
      keys.set(block, key);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    const seen = new Set();
    blocks = blocks.filter(block => {
      const key = keys.get(block);
      if (!key || counts.get(key) < 3) return true;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  if (settings?.tableLabels) labelCells(blocks);
  return blocks;
}
