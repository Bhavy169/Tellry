// Keep the saved address editable, even if it came from an older backup or Chrome sync.
// Check the actual destination again at request time, regardless of Chrome host access.
export const SERVER_GUIDANCE = 'Use a direct HTTPS address without a username or password. HTTP is allowed only on this computer (localhost, 127.x.x.x or [::1]).';

export function serverTransport(address) {
  let url;
  try {
    if (typeof address === 'string') url = new URL(address);
  } catch {}
  if (!url || !['https:', 'http:'].includes(url.protocol)) {
    return { code: 'server-address', error: 'Local server: enter an address starting with http:// or https://. ' + SERVER_GUIDANCE };
  }
  if (url.username || url.password) {
    return { code: 'server-address', error: 'Remove the username and password from the server address. Enter an API key in the key field if needed.' };
  }
  // URL canonicalizes IP literals. Match the entire hostname so names like 127.example
  // and localhost.example can't inherit the loopback exception.
  const host = url.hostname;
  if (url.protocol === 'http:' && host !== 'localhost' && host !== '[::1]' && !/^127(?:\.\d{1,3}){3}$/.test(host)) {
    return { code: 'server-address', error: SERVER_GUIDANCE };
  }
  return { url };
}

export function serverRefusal(settings, engine = settings?.engine) {
  if (engine !== 'localServer') return null;
  const result = serverTransport(settings?.localServer?.baseUrl);
  return result.error ? result : null;
}

// Append to the parsed path, never to a query, fragment or unchecked input string.
export function serverRequestUrl(url, path) {
  const target = new URL(url.href);
  target.pathname = target.pathname.replace(/\/+$/, '') + path;
  target.hash = '';
  return target.href;
}

// A redirect, including a 307/308, must never forward speech or credentials elsewhere.
export const SERVER_FETCH = Object.freeze({ redirect: 'error', credentials: 'omit' });
