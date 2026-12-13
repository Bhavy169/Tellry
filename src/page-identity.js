// Most fragments just scroll the page. Gmail uses its fragment to select the
// conversation, even when that changes without loading another document.
export const usesFragmentRoute = (url) => url.hostname === 'mail.google.com';

export function pageIdentity(address) {
  const url = typeof address === 'string' ? new URL(address) : address;
  const route = usesFragmentRoute(url) ? url.hash : '';
  return `${url.origin}${url.pathname}${url.search}${route}`;
}
