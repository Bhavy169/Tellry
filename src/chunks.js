// Groups consecutive sentences into one speech request, so the voice keeps its intonation across
// sentences and there are fewer gaps between clips. Highlighting still moves sentence by sentence.

import { isRealtimeModel } from './settings.js';

export const CHUNK_MAX_SENTENCES = 4;
export const CHUNK_MAX_CHARS = 400;
export const CHUNK_LIMITS = { maxChars: CHUNK_MAX_CHARS, maxSentences: CHUNK_MAX_SENTENCES };
// OpenAI's Realtime models send their audio as they make it and carry intonation across a
// paragraph, so they get a whole paragraph per request. A paragraph over the limit is split at
// sentence ends into parts of about equal length (1,500 characters become two of about 750).
export const PARAGRAPH_LIMITS = { maxChars: 1000, maxSentences: Infinity, even: true };

/** The chunk limits for an engine's settings. */
export function chunkLimits(settings) {
  return settings?.engine === 'openai' && isRealtimeModel(settings.openai?.model || '') ? PARAGRAPH_LIMITS : CHUNK_LIMITS;
}

// A short table entry can share an utterance with its neighbours. Use only the
// sentences already extracted (and possibly cut to a selection), never row text.
// Keep prose, including cells containing several sentences, on its normal path.
function shortCell(sentences, i) {
  const s = sentences[i];
  if (s.text.length + (s.speechLabel?.length || 0) > 80 ||
      sentences[i - 1]?.blockIndex === s.blockIndex || sentences[i + 1]?.blockIndex === s.blockIndex) return null;
  return s.el?.closest?.('td,th');
}

function tableRowEnd(sentences, start) {
  let cell = shortCell(sentences, start);
  const row = cell?.parentElement;
  if (row?.tagName !== 'TR') return start;
  let end = start;
  while (end + 1 < sentences.length && end + 1 - start < CHUNK_MAX_SENTENCES) {
    const next = shortCell(sentences, end + 1);
    if (next?.parentElement !== row || next === cell || sentences[end + 1].root !== sentences[start].root) break;
    cell = next;
    end++;
  }
  return end;
}

/**
 * Index of the last sentence in the chunk starting at `start`.
 * `first`: the first chunk after starting or jumping is one sentence, so speech begins quickly.
 * `single`: one sentence per request (engines that don't report playback progress).
 * `tableRows`: group short cells from the requested cell, even at the start of a selection.
 * Otherwise the chunk ends where the regular chunk holding `start` ends (see chunkBounds), so the
 * clips after a jump are the same as before it and can come from the cache.
 */
export function chunkEnd(sentences, start, { first = false, single = false, limits = CHUNK_LIMITS, tableRows = false } = {}) {
  if (single) return start;
  if (tableRows) {
    const end = tableRowEnd(sentences, start);
    if (end > start) return end;
  }
  if (first) return start;
  return chunkBounds(sentences, start, limits)[1];
}

/**
 * [start, end] of the regular chunk holding sentence `index`: chunks are grouped from the start of
 * each block, so a sentence is always in the same one wherever reading started.
 */
export function chunkBounds(sentences, index, limits = CHUNK_LIMITS) {
  let start = index;
  while (start > 0 && !startsNewBlock(sentences, start)) start--;
  const part = limits.even ? evenLength(sentences, start, limits.maxChars) : Infinity;
  let offset = 0; // characters of the block before `start`, with the space that follows them
  for (;;) {
    // Each part aims to end at the next multiple of the even length, counted from the block's
    // start, so small differences don't add up into an extra part.
    const target = part === Infinity ? Infinity : part * (Math.round(offset / part) + 1) - offset;
    const end = greedyEnd(sentences, start, limits, target);
    if (end >= index) return [start, end];
    offset += chunkText(sentences, start, end).length + 1;
    start = end + 1;
  }
}

// The length that splits the block starting at `start` into equal parts no longer than `maxChars`.
function evenLength(sentences, start, maxChars) {
  let end = start;
  while (end + 1 < sentences.length && !startsNewBlock(sentences, end + 1)) end++;
  const total = chunkText(sentences, start, end).length;
  return total / Math.ceil(total / maxChars);
}

// Adds sentences while they fit the limits. With a `target` length, a sentence joins only if its
// middle falls within it, so the parts come out about equal.
function greedyEnd(sentences, start, { maxChars, maxSentences }, target = Infinity) {
  let end = start;
  let chars = sentences[start].text.length;
  while (
    end + 1 < sentences.length
    && end + 1 - start < maxSentences
    && !startsNewBlock(sentences, end + 1) // a heading, paragraph, list item… is its own clip
  ) {
    const next = 1 + sentences[end + 1].text.length;
    if (chars + next > maxChars || chars + next / 2 > target) break;
    end++;
    chars += next;
  }
  return end;
}

/** Whether sentence `index` begins a different block (heading, paragraph, list item…) from the one before. */
export function startsNewBlock(sentences, index) {
  return index > 0 && index < sentences.length && sentences[index].blockIndex !== sentences[index - 1].blockIndex;
}

// Use one boundary only. A wide row can require several clips, and the
// header and body of a single table may be in different row groups.
export function pauseBefore(sentences, index, settings) {
  if (index <= 0 || index >= sentences.length) return 0;
  if (!startsNewBlock(sentences, index)) return settings.sentencePauseMs;
  const cell = i => sentences[i].el?.closest?.('td,th');
  const a = cell(index - 1), b = cell(index);
  if (a && b && a !== b && sentences[index - 1].root === sentences[index].root) {
    const prev = a.parentElement, next = b.parentElement;
    if (prev?.tagName === 'TR' && next?.tagName === 'TR') {
      if (prev === next) return 0;
      const table = prev.closest('table');
      if (table && table === next.closest('table')) return settings.rowPauseMs;
    }
  }
  return settings.paragraphPauseMs;
}

export function chunkText(sentences, start, end) {
  return sentences.slice(start, end + 1).map((sentence) => sentence.text).join(' ');
}

/** Fraction (0–1) of the way through the chunk start..end at which sentence `index` ends. */
export function sentenceEndFraction(sentences, start, end, index) {
  const total = chunkText(sentences, start, end).length;
  return Math.min(1, (chunkText(sentences, start, index).length + 1) / total);
}

/**
 * The sentence being spoken `fraction` (0–1) of the way through the chunk start..end,
 * assuming speaking time is proportional to the number of characters.
 */
export function sentenceAtFraction(sentences, start, end, fraction) {
  const total = chunkText(sentences, start, end).length;
  const position = Math.min(Math.max(fraction, 0), 1) * total;
  let offset = 0;
  for (let index = start; index < end; index++) {
    offset += sentences[index].text.length + 1;
    if (position < offset) return index;
  }
  return end;
}

/**
 * Every clip of a reading list, in order, as reading it straight through makes them (no quick
 * start): [{ text, start, end, newBlock }], `newBlock` when the clip starts a new heading,
 * paragraph… For an export, which speaks them all and adds the pause a reader takes between blocks.
 */
export function readingClips(sentences, limits = CHUNK_LIMITS) {
  const clips = [];
  for (let start = 0; start < sentences.length;) {
    const end = chunkEnd(sentences, start, { limits });
    clips.push({ text: chunkText(sentences, start, end), start, end, newBlock: startsNewBlock(sentences, start) });
    start = end + 1;
  }
  return clips;
}
