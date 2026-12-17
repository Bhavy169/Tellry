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

/**
 * The page's own text: { blocks (text.js extractBlocks), roots, options (how they were read: see
 * text.js isSkipped), site (chat.js, or null), chat (whether its messages were found) }.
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
  const root = findContentRoot(doc, articleOptions({ skipEditable: true, skipBoilerplate: true, includeIframes: true }, settings));
  const editing = doc.designMode === 'on' || !!composedClosest(root, EDITABLE);
  const options = articleOptions({ skipEditable: !editing, skipClipped: true, skipBoilerplate: true, includeIframes: true }, settings);
  return { blocks: extract(root, options), roots: [root], options, site: null, siteRule: null, chat: false };
}
