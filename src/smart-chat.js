import { extractBlocks } from './text.js';
import { messageBodies, readOptions } from './chat.js';

const discordRows = 'li[id^="chat-messages-"], [data-list-item-id^="chat-messages"], [role="article"]';
function ownDiscord(el, prefs) {
  const row = el.closest(discordRows) || el.parentElement;
  if (row?.matches('[data-is-own-message="true"], [data-author-self="true"]')) return true;
  if (!prefs.discordName) return false;
  // Grouped messages often omit the author. Stop at the first actual author, never a reply preview.
  for (let at = row; at; at = at.previousElementSibling) {
    const name = at.querySelector('h3 [id^="message-username-"], h3 [class*="username"], [data-author-name]');
    const author = at.dataset.authorName || name?.dataset.authorName || name?.textContent?.trim();
    if (author) return author === prefs.discordName;
    if (at.querySelector('h3')) break;
  }
  return false;
}

// Identify speakers only from recognised message containers. An unknown AI role
// must never stand in for an assistant when the user requests just the reply.
export function speaker(el, site, prefs) {
  if (site.name === 'discord') return ownDiscord(el, prefs) ? 'mine' : 'reply';
  if (site.name === 'gemini') return el.closest('user-query') ? 'mine' : 'reply';
  if (site.name === 'claude') return el.closest('[data-testid="user-message"]') ? 'mine' : 'reply';
  const role = el.closest('[data-message-author-role]')?.dataset.messageAuthorRole;
  if (role) return role === 'user' ? 'mine' : role === 'assistant' ? 'reply' : null;
  const label = el.querySelector('[data-message-attribution]');
  const text = label?.dataset.messageAttribution || label?.textContent?.trim() || '';
  if (/^(assistant\b|ChatGPT\b)/i.test(text)) return 'reply';
  if (/^(user\b|you\b)/i.test(text)) return 'mine';
  return null;
}

export function conversation(doc, site, prefs) {
  const options = readOptions(site, prefs);
  const turns = [];
  for (const body of messageBodies(doc, site, options)) {
    const role = speaker(body.el, site, prefs);
    const container = body.el.closest('[data-message-author-role], [data-testid="assistant-message"], message-content, .font-claude-response') ?? body.el;
    const previous = turns.at(-1);
    if (previous && previous.role === role && (previous.container === container || (body.key && previous.key === body.key))) {
      previous.roots.push(body);
    } else turns.push({ container, role, roots: [body], key: body.key });
  }
  return { options, turns };
}

const busy = '[aria-busy="true"], [data-is-streaming="true"], [data-streaming="true"], .result-streaming, .streaming';
export function streaming(doc, turn) {
  return !!(turn?.container.closest(busy) || turn?.container.querySelector(busy) ||
    doc.querySelector('[data-testid="stop-button"], [data-testid="stop-response"], button[aria-label="Stop generating"], button[aria-label="Stop response"], button[aria-label="Stop streaming"]'));
}

export function chatScope(doc, site, prefs, mode = 'all') {
  const { options, turns } = conversation(doc, site, prefs);
  const eligible = turns.filter(turn => !prefs.skipOwn || turn.role !== 'mine');
  let selected = eligible;
  if (mode === 'unread') {
    if (site.name !== 'discord') return { error: 'Open a Discord conversation first.' };
    const last = turns.at(-1)?.container;
    const list = last?.closest('[data-list-id="chat-messages"], ol, [role="log"]');
    const marker = list?.querySelector('#---new-messages-bar, [data-is-unread-divider="true"], [role="separator"][aria-label*="unread" i], [class*="isUnread"][class*="divider"]');
    if (!marker || marker.closest('[hidden], [aria-hidden="true"]') || marker.checkVisibility?.({ visibilityProperty: true }) === false) {
      return { error: 'No unread marker found. Scroll to the New divider in Discord and try again.' };
    }
    selected = eligible.filter(t => list.contains(t.container) && (marker.compareDocumentPosition(t.container) & 4));
  } else if (mode === 'latest' || mode === 'auto') {
    const latest = site.name === 'discord' ? eligible.at(-1) : turns.at(-1);
    if (site.name !== 'discord' && (latest?.role !== 'reply' || streaming(doc, latest))) {
      return { error: 'No finished reply yet. Wait for the answer to finish and try again.' };
    }
    selected = latest ? [latest] : [];
  }
  const roots = selected.flatMap(t => t.roots);
  const blocks = extractBlocks(roots, options);
  if (mode !== 'all' && !blocks.length) return { error: 'No matching message text is visible. Check the chat filters.' };
  return { options, roots, blocks, site, chat: true, found: turns.length > 0 };
}

// Watch just the current tab. Never replay a transcript loaded on opening a chat.
// A new prompt, or an observed generation in progress, arms exactly one answer.
// Quiet time restarts only when the answer changes, not on unrelated page updates.
export function followReplies(doc, site, prefs, onReply, quiet = 1600) {
  const win = doc.defaultView;
  let route, last, armed, candidate, timer, scanTimer, baseline;
  function sample() {
    const { turns, options } = conversation(doc, site, prefs);
    const turn = turns.at(-1);
    const text = turn && extractBlocks(turn.roots, options).map(b => b.text).join('\n');
    return { role: turn?.role, key: turn?.key, node: turn?.container, text, busy: streaming(doc, turn) };
  }
  function reset() {
    clearTimeout(timer);
    candidate = null;
    route = win.location.href;
    last = sample();
    baseline = last.busy ? null : last;
    armed = !doc.hidden && (last.busy || last.role === 'mine');
  }
  function scan() {
    scanTimer = null;
    if (doc.hidden || route !== win.location.href) return reset();
    const curr = sample();
    if (!curr.role) return; // transient redraw
    const changed = curr.key !== last.key || curr.role !== last.role || curr.text !== last.text;
    // Fast answers can arrive in a single DOM update with their prompt. The
    // previous turn must still be present, so swapping a transcript isn't enough.
    const appended = last.node?.isConnected && last.node !== curr.node &&
      (last.node.compareDocumentPosition(curr.node) & 4) && (last.key !== curr.key || last.text !== curr.text);
    if (curr.role === 'mine' && changed || curr.busy && (changed || !last.busy) || appended) armed = true;
    last = curr;
    if (!armed) return;
    if (curr.role !== 'reply' || !curr.text || curr.busy ||
        (baseline?.role === 'reply' && baseline.key === curr.key && baseline.text === curr.text)) {
      clearTimeout(timer);
      candidate = null;
      return;
    }
    if (candidate && !changed) return;
    candidate = curr;
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (doc.hidden || route !== win.location.href) return reset();
      const now = sample();
      if (!candidate || now.busy || now.role !== 'reply' || now.key !== candidate.key || now.text !== candidate.text) {
        candidate = null;
        schedule();
        return;
      }
      armed = false;
      baseline = now;
      candidate = null;
      onReply(now);
    }, quiet);
  }
  function schedule() {
    if (!scanTimer) scanTimer = setTimeout(scan, 120);
  }
  reset();
  const observer = new win.MutationObserver(records => {
    // Chat apps continually update hover and focus styles. Only streaming
    // class changes warrant a scan of the conversation.
    if (records.some(r => r.attributeName !== 'class' ||
        r.target.matches('.result-streaming, .streaming') || /\bstreaming\b/.test(r.oldValue))) schedule();
  });
  observer.observe(doc.body, { childList: true, subtree: true, characterData: true, attributes: true,
    attributeOldValue: true, attributeFilter: ['data-is-streaming', 'data-streaming', 'aria-busy', 'class'] });
  doc.addEventListener('visibilitychange', reset);
  return () => {
    observer.disconnect();
    clearTimeout(timer);
    clearTimeout(scanTimer);
    doc.removeEventListener('visibilitychange', reset);
  };
}
