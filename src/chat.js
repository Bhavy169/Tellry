// Chat sites: what's read on them is the conversation's messages, not the page around them (names,
// labels, buttons, the message being written). Each site's messages are found by its own markup,
// with no words of its interface (which change with the language), and each gets the key that names
// it on the page where the site gives one, so a message drawn again can be found again (content.js).
//
// A site whose markup isn't recognised (a new design, a conversation still loading) is read from
// its main region only, still without text being typed or visually hidden text (reading-scope.js).

import { inSkippedRegion } from './text.js';
import { MESSAGE_HOSTS } from './message-hosts.js';

const attr = (el, name) => el?.getAttribute(name) || null;
// The element `el` asks for if it holds any, else `el` itself.
const within = (el, selector) => {
  const found = [...el.querySelectorAll(selector)].filter((inner, _, all) => !all.some((other) => other !== inner && other.contains(inner)));
  return found.length ? found : [el];
};

const SITES = [
  {
    name: 'discord',
    hosts: MESSAGE_HOSTS.discord,
    // A message's text, keyed by its id. A reply shows part of the message it answers above it, in
    // the same markup: that's left out (it's read where it was written).
    bodies: (doc) => [...doc.querySelectorAll('[id^="message-content-"]')]
      .filter((el) => !el.parentElement?.closest('[id^="message-reply-context-"]'))
      .map((el) => ({ el, key: el.id })),
  },
  {
    name: 'chatgpt',
    hosts: MESSAGE_HOSTS.chatgpt,
    // The app: each message marked with its author's role (and an id); its reply's text in .markdown,
    // the visitor's in .whitespace-pre-wrap. A shared chat: one list item per message (with an id),
    // led by a clipped "… said:" heading and followed by its buttons, both left out.
    bodies(doc) {
      const messages = [...doc.querySelectorAll('[data-message-author-role]')];
      if (messages.length) {
        return messages.flatMap((message) => {
          const key = attr(message, 'data-message-id');
          const markdown = message.querySelector('.markdown') ? '.markdown' : '.whitespace-pre-wrap';
          return within(message, markdown).map((el) => ({ el, key }));
        });
      }
      return [...doc.querySelectorAll('[data-message-attribution]')]
        .map((label) => label.parentElement)
        .filter((item) => item?.tagName === 'LI')
        .map((el) => ({ el, key: el.id || null }));
    },
    exclude: '[data-message-attribution], [data-message-actions]',
  },
  {
    name: 'claude',
    hosts: MESSAGE_HOSTS.claude,
    // The visitor's messages, and each reply's text (.standard-markdown; a reply that uses tools has
    // several), keyed by the message id around them where there is one.
    bodies(doc) {
      const transcript = doc.querySelector('[data-testid="transcript-list"]') ?? doc;
      const bodies = [...transcript.querySelectorAll('[data-testid="user-message"]')];
      for (const reply of transcript.querySelectorAll('[data-testid="assistant-message"], .font-claude-response, .font-claude-message')) {
        bodies.push(...within(reply, '.standard-markdown'));
      }
      return bodies.map((el) => ({ el, key: attr(el.closest('[data-message-id]'), 'data-message-id') }));
    },
  },
  {
    name: 'gemini',
    hosts: MESSAGE_HOSTS.gemini,
    // Each turn: the visitor's query and the reply's text (message-content's .markdown), keyed by
    // their ids (the reply's own, or its turn's).
    bodies(doc) {
      const turn = (el, part) => {
        const id = attr(el.closest('share-turn-viewer[id], .conversation-container[id]'), 'id');
        return id ? `${id}/${part}` : null;
      };
      const bodies = [];
      for (const query of doc.querySelectorAll('user-query')) {
        const text = query.querySelector('.query-text') ?? query.querySelector('user-query-content') ?? query;
        bodies.push({ el: text, key: turn(query, 'query') });
      }
      for (const reply of doc.querySelectorAll('message-content')) {
        for (const el of within(reply, '.markdown')) bodies.push({ el, key: attr(reply, 'id') ?? turn(reply, 'reply') });
      }
      return bodies;
    },
  },
];

/** How a chat's text is read (text.js isSkipped): never a draft, a clipped copy or the site's labels. */
export function readOptions(site, prefs) {
  if (!prefs) return { skipEditable: true, skipClipped: true, exclude: site?.exclude ?? null };
  return {
    skipEditable: true, skipClipped: true,
    includeCode: !prefs.skipCode, includeCitations: !prefs.skipCitations,
    exclude: [
      site?.exclude,
      prefs.skipCode && 'pre, [data-code-block], .code-block, code-block, [class*="codeContainer"]',
      prefs.skipCitations && 'sup, [role="doc-noteref"], [data-citation], [data-testid*="citation"], .citation, .citation-container, citation-source, [data-source-index]',
      prefs.skipReasoning && '[data-message-type="reasoning"], [data-testid*="thinking"], [data-testid*="reasoning"], .thinking, .reasoning, model-thoughts, thinking-panel, [data-is-thinking="true"]',
    ].filter(Boolean).join(', ') || null,
  };
}

/** The chat site `location` is on (one of SITES), or null. */
export function chatSite(location) {
  const host = String(location?.hostname ?? '').toLowerCase();
  return SITES.find((site) => site.hosts.includes(host)) ?? null;
}

/**
 * The messages of the chat on the page, in reading order, as [{ el, key }]: the elements holding
 * their text, and keys naming them (null where the site gives none). Messages in hidden parts of the
 * page (behind a dialog, say, or a closed panel), and in a message being edited, are left out; so is
 * one inside another found.
 */
export function messageBodies(doc, site, options = readOptions(site)) {
  if (!site) return [];
  const seen = new Set();
  const cache = new Map();
  const bodies = site.bodies(doc).filter(({ el }) => {
    if (!el || seen.has(el)) return false;
    seen.add(el);
    return !inSkippedRegion(el, options, cache);
  });
  bodies.sort((a, b) => (a.el.compareDocumentPosition(b.el) & 4 /* FOLLOWING */ ? -1 : 1));
  const visible = new Set(bodies.map(body => body.el));
  return bodies.filter(({ el }) => {
    for (let parent = el.parentElement; parent; parent = parent.parentElement) {
      if (visible.has(parent)) return false;
    }
    return true;
  });
}
