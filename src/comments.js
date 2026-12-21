import { composedParent } from './text.js';

// The comments under an article, left out of what's read when Skip comments is on (Settings, Reading;
// reading-scope.js). Only a part of the page that's named as comments and holds some: where it isn't
// certain, they're read.

// "comments", "page-comments", "comments-area", "commentList", "wp-block-comments"… A single "comment"
// isn't enough: that's also one comment, or a comment in highlighted code.
const PLACE = '(?:(?:page|post|article|blog|entry|story|lesson|site|wp-block)[-_]?)*';
const PART = '[-_]?(?:area|section|container|wrapper|list|threads?)';
const NAME_RE = new RegExp(`^${PLACE}(?:comments(?:${PART})?|comment${PART})$`, 'i');
const LABEL_RE = /^(?:\d+\s+)?comments$/i;
// Each comment on a WordPress page, whatever its theme calls the list around them.
const WORDPRESS_RE = /(?:^|\s)comment\s(?:.*\s)?depth-\d+(?:\s|$)/;
const NEVER = /^(?:HTML|BODY|MAIN|H[1-6]|A|CODE|PRE)$/i;

// Sites where the comments are what people come for, besides those with their own rules (site-rules.js).
// Lemmy, Mbin and Bugzilla run on many addresses, so they're known by what they call their own page. (A
// Bugzilla bug's description is the first of its comments.)
const DISCUSSION_HOSTS = /(?:^|\.)(?:lobste\.rs|tildes\.net|slashdot\.org|metafilter\.com)$/i;
const DISCUSSION_PAGE = '#app.lemmy-site, body[data-controller~="mbin"], body.bz_bug';

/** Whether the page is on a discussion site, whose comments are always read. */
export const isDiscussion = (doc, location) => DISCUSSION_HOSTS.test(location?.hostname ?? '') || !!doc.querySelector(DISCUSSION_PAGE);

/** Whether `el` holds a page's comments, or is one of them. */
export function isCommentSection(el) {
  const id = el.getAttribute('id') ?? '';
  const names = el.getAttribute('class') ?? '';
  const label = el.getAttribute('aria-label') ?? '';
  if (!/comment/i.test(id + names + label) || NEVER.test(el.tagName)) return false;
  if (WORDPRESS_RE.test(names)) return true;
  if (!NAME_RE.test(id) && !LABEL_RE.test(label.trim()) && !names.split(/\s+/).some((name) => NAME_RE.test(name))) return false;
  // Around the article as well, it's the page's own wrapper.
  const title = el.ownerDocument.querySelector('h1');
  if (el.querySelector('main, [role="main"], [itemprop="articleBody"]') || (title && el.contains(title))) return false;
  // A chapter about comments in a manual has the same id, but no comments in it.
  return [...el.querySelectorAll('[class*="comment" i], [itemprop="comment" i]')].some((part) => !part.closest('pre, code'));
}

/** Whether `node` is in a page's comments. */
export function inComments(node) {
  for (let at = node; at; at = composedParent(at)) if (at.nodeType === 1 && isCommentSection(at)) return true;
  return false;
}
