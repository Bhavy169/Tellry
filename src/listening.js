// Estimates are in seconds at 1x. Only the current clip has actual audio timing.
// Use a prefix sum so jumps and progress don't rescan an entire book on every tick.
export function listeningTimes(sentences) {
  const times = new Float64Array(sentences.length + 1);
  for (let i = 0; i < sentences.length; i++) {
    const units = sentences[i].text?.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu);
    times[i + 1] = times[i] + Math.max(1, units?.length || 0) * 60 / 165;
  }
  return times;
}

export function playbackTime(times, index, chunk, seconds) {
  const start = times[index], end = times[index + 1];
  if (!(chunk?.duration > 0) || !Number.isFinite(seconds)) return start;
  const clipStart = times[chunk.start], clipEnd = times[chunk.end + 1];
  return Math.max(start, Math.min(end, clipStart + (clipEnd - clipStart) * seconds / chunk.duration));
}

export function chapterRemaining(chapters, times, index, current, rate) {
  if (chapters.length < 2) return null;
  let low = 0, high = chapters.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if (chapters[mid].index <= index) low = mid + 1;
    else high = mid;
  }
  const end = chapters[low]?.index ?? times.length - 1;
  return Math.max(0, times[end] - current) / rate;
}

export function interruptionTarget(index, elapsed) {
  if (elapsed < 10000 || !Number.isFinite(elapsed)) return null;
  return Math.max(0, index - (elapsed >= 60000 ? 1 : 0));
}

export function resumeTarget(times, index, rate, sentenceOnly) {
  return positionAt(times, times[index], -5, rate, sentenceOnly);
}

export function timeJump(times, current, delta, rate, sentenceOnly = false) {
  if (![10, 15, 30].includes(Math.abs(delta)) || !(rate > 0) || times.length < 2) return null;
  return positionAt(times, current, delta, rate, sentenceOnly);
}

function positionAt(times, current, delta, rate, sentenceOnly) {
  const target = Math.max(0, current + delta * rate);
  let low = 0, high = times.length - 1;
  while (low + 1 < high) {
    const mid = (low + high) >>> 1;
    if (times[mid] <= target) low = mid;
    else high = mid;
  }
  const fraction = Math.min(0.98, (target - times[low]) / (times[high] - times[low]));
  if (sentenceOnly) {
    if (delta > 0 && times[low] <= current && high < times.length - 1) low++;
    return { index: low, fraction: 0 };
  }
  return { index: low, fraction };
}

// Literal, case-insensitive, paged search. No transcript or query is written to disk.
export function passages(sentences, query, from = 0) {
  const needle = String(query || '').trim().slice(0, 160).toLowerCase();
  const items = [];
  if (!needle || !Number.isInteger(from) || from < 0) return { items };
  for (let index = from; index < sentences.length; index++) {
    const text = sentences[index].text;
    const match = text.toLowerCase().indexOf(needle);
    if (match < 0) continue;
    if (items.length === 40) return { items, next: index };
    const start = Math.max(0, match - 45);
    const end = match + needle.length + 70;
    items.push({ index, title: (start ? '…' : '') + text.slice(start, end) + (end < text.length ? '…' : '') });
  }
  return { items };
}

export function chapterPage(chapters, from = 0) {
  if (!Number.isInteger(from) || from < 0) return { items: [] };
  const items = chapters.slice(from, from + 40);
  return { items, next: from + items.length < chapters.length ? from + items.length : undefined };
}

export function listeningClock(seconds) {
  const s = Math.max(0, Math.round(seconds));
  const two = n => String(n).padStart(2, '0');
  return (s >= 3600 ? Math.floor(s / 3600) + ':' + two(Math.floor(s / 60) % 60) : Math.floor(s / 60)) + ':' + two(s % 60);
}
