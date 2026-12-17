// Both Settings and the offscreen document share extension-origin Web Storage.
// The offscreen document has chrome.runtime but no chrome.storage.
const KEY = 'tellry.ocrLanguage';
export const OCR_LANGUAGES = Object.freeze({
  eng: 'English',
  fra: 'French (Français)',
  deu: 'German (Deutsch)',
  spa: 'Spanish (Español)',
  ita: 'Italian (Italiano)',
  por: 'Portuguese (Português)',
  nld: 'Dutch (Nederlands)',
  jpn: 'Japanese (日本語)',
});

export function ocrLanguage(value) {
  return typeof value === 'string' && Object.hasOwn(OCR_LANGUAGES, value) ? value : 'eng';
}

export function ocrLocale(value) {
  return { eng: 'en', fra: 'fr', deu: 'de', spa: 'es', ita: 'it', por: 'pt', nld: 'nl', jpn: 'ja' }[ocrLanguage(value)];
}

export function readOcrLanguage(win = globalThis) {
  try {
    return ocrLanguage(win.localStorage.getItem(KEY));
  } catch {
    return 'eng';
  }
}

export function setUpOcrLanguage(select, status) {
  const win = select.ownerDocument.defaultView;
  for (const [code, name] of Object.entries(OCR_LANGUAGES)) {
    select.add(new win.Option(name, code));
  }
  select.value = readOcrLanguage(win);
  select.addEventListener('change', () => {
    try {
      win.localStorage.setItem(KEY, ocrLanguage(select.value));
      status.textContent = '';
    } catch {
      select.value = readOcrLanguage(win);
      status.textContent = 'Could not save the OCR language on this device.';
    }
  });
  win.addEventListener('storage', (event) => {
    if (event.key === KEY || event.key === null) select.value = readOcrLanguage(win);
  });
}
