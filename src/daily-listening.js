import { withLock } from './locks.js';

export const STATS = 'dailyListening';
export const CONSENT = 'listeningSince';

export function dayKey(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-');
}

// Change the epoch on clear, too, so pending reports cannot repopulate cleared days.
export function changeStats(storage, action) {
  return withLock(STATS, async () => {
    const since = (await storage.get(CONSENT))[CONSENT];
    const enabled = action === 'clear' ? !!since : action === 'enable';
    await storage.set({ [CONSENT]: enabled ? Math.max(Date.now(), (since || 0) + 1) : 0,
      ...(action === 'clear' && { [STATS]: {} }) });
  });
}

export function recordListening(storage, { since, start, end }, now = Date.now()) {
  if (!Number.isSafeInteger(since) || since <= 0 || !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) || end > now || end <= start || end - start > 90000) return;
  return withLock(STATS, async () => {
    const data = await storage.get([CONSENT, STATS]);
    if (data[CONSENT] !== since) return;
    const days = { ...data[STATS] };
    for (let at = Math.max(start, since); at < end;) {
      const date = new Date(at);
      const key = dayKey(date);
      const until = Math.min(end, date.setHours(24, 0, 0, 0));
      days[key] = (days[key] || 0) + until - at;
      at = until;
    }
    await storage.set({ [STATS]: Object.fromEntries(Object.keys(days).sort().slice(-30).map(k => [k, days[k]])) });
  });
}

export function librarySummary(items) {
  const complete = items.filter(item => item.completed).length;
  const started = items.filter(item => !item.completed && item.progress > 0);
  const percent = started.length ? Math.round(100 * started.reduce((n, item) => n + item.progress, 0) / started.length) : 0;
  return complete + ' of ' + items.length + ' Library items completed · ' + started.length + ' in progress' +
    (started.length ? ' (' + percent + '% average)' : '');
}
