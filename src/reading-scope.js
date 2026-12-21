// The text a page reads by itself, without a selection: for Play and the reading queue (and the
// clips fetched ahead of it), for an export and for reader view alike, so they never differ.
//
// On a chat site (chat.js), its messages. Elsewhere, the article (text.js findContentRoot). Never
// text being typed (a message or comment draft, however long) or visually hidden text (screen-
// reader copies and labels). Text in an editor is read when the reader says so, by selecting it, or
// when the page itself is the editor: in design mode, or with the whole page open for editing (an
// editor in part of the page, however large, is read by selecting its text).

import { articleOptions, articleBlocks } from './article-reading.js';
import { chatSite, messageBodies, readOptions } from './chat.js';
import { inComments, isCommentSection, isDiscussion } from './comments.js';
import { chatScope } from './smart-chat.js';
import { siteReadOptions, siteRoots, siteRule } from './site-rules.js';
import { composedClosest, EDITABLE, extractBlocks, findContentRoot } from './text.js';

const isShown = (el) => !el.closest('[hidden], [aria-hidden="true"]') && (!el.checkVisibility || el.checkVisibility({ visibilityProperty: true }));

// On a chat site whose messages weren't found (a conversation still loading, a page that isn't one,
// a design Tellry doesn't know yet): its main region's text (its article, if it holds one), if it has
// one; never the rest of the app (conversation lists and menus that aren't marked as navigation).
function chatFallback(doc) {
  const main = [...doc.querySelectorAll('main, [role="main"]')].find((el) => !el.closest(EDITABLE) && isShown(el));
  if (!main) return [];
  const root = findContentRoot(doc, { skipEditable: true });
  return [main.contains(root) ? root : main];
}

// With less text than this before its comments, a page is there for them: a link to talk about, or a
// thread whose first post is among them (a Forgejo issue), whatever stands beside or after it.
const LITTLE_TEXT = 300;
const lengthOf = (blocks) => blocks.reduce((sum, block) => sum + block.text.trim().length, 0);

const precedes = (a, b) => {
  const position = a.compareDocumentPosition(b);
  return !!(position & 4 /* FOLLOWING */) && !(position & 1 /* DISCONNECTED */);
};
// Whether `blocks`, read without `sections` of comments, hold an article for them to be about.
function hasArticle(blocks, sections) {
  const last = sections.reduce((a, b) => (precedes(a, b) ? b : a));
  return lengthOf(blocks.filter((block) => precedes(block.el, last))) >= LITTLE_TEXT;
}

// The article of a page Tellry has no rules for. The article is picked as if comments were read, so
// leaving them out can only take text away. Only where they were picked as the article themselves, being
// longer than it, is it picked again without them, and only another article will do, not the whole page.
function articleText(doc, settings, skipComments) {
  const pick = (skip) => findContentRoot(doc, articleOptions({ skipEditable: true, skipBoilerplate: true, includeIframes: true, ...skip }, settings));
  const read = (root, skip) => {
    const editing = doc.designMode === 'on' || !!composedClosest(root, EDITABLE);
    const options = articleOptions({ skipEditable: !editing, skipClipped: true, skipBoilerplate: true, includeIframes: true, ...skip }, settings);
    const blocks = articleBlocks(extractBlocks(root, options), settings);
    return { blocks, roots: [root], options, site: null, siteRule: null, chat: false };
  };
  const root = pick();
  if (skipComments) {
    const sections = [];
    const skip = { skipElement: (el) => isCommentSection(el) && !!sections.push(el) };
    let text = null;
    if (!inComments(root)) {
      text = read(root, skip);
      if (!sections.length) return text;
    }
    if (!text || !hasArticle(text.blocks, sections)) {
      const other = pick(skip);
      text = other === doc.body ? null : read(other, skip);
    }
    if (text && hasArticle(text.blocks, sections)) return { ...text, commentsSkipped: true };
  }
  return read(root);
}

/**
 * The comments on a page, for a choice about them: { characters (about how many), skipped (whether
 * `settings` leave them out) }, or null where there are none, or Skip comments has no say (a chat, a
 * discussion site, or a site with its own rules: site-rules.js).
 */
export function commentsOn(doc, location, settings) {
  if (chatSite(location) || siteRule(location, doc) || isDiscussion(doc, location)) return null;
  if (!automaticText(doc, location, null, { ...settings, skipComments: true }).commentsSkipped) return null;
  const { blocks } = automaticText(doc, location, null, { ...settings, skipComments: false });
  const characters = lengthOf(blocks.filter((block) => inComments(block.el)));
  return characters > 0 ? { characters, skipped: !!settings.skipComments } : null;
}

/**
 * The page's own text: { blocks (text.js extractBlocks), roots, options (how they were read: see
 * text.js isSkipped), site (chat.js, or null), chat (whether its messages were found),
 * commentsSkipped (whether the page's comments were left out; absent if not) }.
 */
export function automaticText(doc = document, location = doc.defaultView?.location, prefs, settings) {
  const site = chatSite(location);
  if (site) {
    if (prefs) {
      const scope = chatScope(doc, site, prefs);
      if (scope.found || prefs.skipOwn || prefs.separate) return scope;
    }
    const options = readOptions(site, prefs);
    const bodies = prefs ? [] : messageBodies(doc, site);
    const roots = bodies.length ? bodies : chatFallback(doc);
    return { blocks: extractBlocks(roots, options), roots, options, site, chat: bodies.length > 0 };
  }
  const extract = (roots, options) => articleBlocks(extractBlocks(roots, options), settings);
  const rule = siteRule(location, doc);
  if (rule) {
    const options = articleOptions(siteReadOptions(rule), settings);
    const picked = siteRoots(doc, rule, options);
    if (picked.length) {
      return { blocks: extract(picked, options), roots: picked, options, site: null, siteRule: rule, chat: false };
    }
    if (rule.strictRoots) {
      return { blocks: [], roots: [], options, site: null, siteRule: rule, chat: false };
    }
    const root = findContentRoot(doc, options);
    const editing = doc.designMode === 'on' || (options.skipEditable && !!composedClosest(root, EDITABLE));
    const fallbackOptions = editing ? { ...options, skipEditable: false } : options;
    return { blocks: extract(root, fallbackOptions), roots: [root], options: fallbackOptions, site: null, siteRule: rule, chat: false };
  }
  return articleText(doc, settings, !!settings?.skipComments && !isDiscussion(doc, location));
}
