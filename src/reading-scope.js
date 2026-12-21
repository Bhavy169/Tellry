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

// With less text than this beside its comments, a page is there for them (a link to talk about).
const LITTLE_TEXT = 300;
const lengthOf = (blocks) => blocks.reduce((sum, block) => sum + block.text.trim().length, 0);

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
    let found = false;
    const skip = { skipElement: (el) => isCommentSection(el) && (found = true) };
    const within = inComments(root);
    let text = within ? null : read(root, skip);
    if (text && !found) return text;
    if (within || lengthOf(text.blocks) < LITTLE_TEXT) {
      const other = pick(skip);
      text = other === doc.body ? null : read(other, skip);
    }
    if (text && lengthOf(text.blocks) >= LITTLE_TEXT) return { ...text, commentsSkipped: true };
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
  const article = automaticText(doc, location, null, { ...settings, skipComments: true });
  if (!article.commentsSkipped) return null;
  const characters = lengthOf(automaticText(doc, location, null, { ...settings, skipComments: false }).blocks) - lengthOf(article.blocks);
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
