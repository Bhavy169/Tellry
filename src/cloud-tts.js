import { cloudLocale, splitVoice } from './google-catalog.js';
import { requireRemoteSpeech } from './on-device.js';

const endpoint = 'https://texttospeech.googleapis.com/v1';
const missing = (message) => Object.assign(new Error(message), { code: 'missing-key' });

// OAuth lives only in extension session storage. Do not silently switch to
// another billing project if a token expires during a reading.
export async function cloudSession() {
  if (!chrome.storage?.session) {
    const reply = await chrome.runtime.sendMessage({ target: 'background', type: 'google-cloud-session' });
    if (!reply?.checked) throw missing('Could not check Google Cloud authentication.');
    return reply.session;
  }
  return (await chrome.storage.session.get('googleCloudOAuth')).googleCloudOAuth || null;
}

export async function hasCloudSession() {
  try {
    return !!(await cloudSession())?.token;
  } catch {
    return false;
  }
}

export async function cloudHeaders(key) {
  await requireRemoteSpeech();
  const session = await cloudSession();
  if (session) {
    if (!session.token || !(session.until > Date.now()))
      throw missing('Renew OAuth or switch to the saved API key.');
    return { Authorization: 'Bearer ' + session.token, 'X-Goog-User-Project': session.project };
  }
  if (!key?.trim()) throw missing('Enter a Google Cloud API key or a temporary OAuth token.');
  return { 'X-Goog-Api-Key': key.trim() };
}

export async function cloudSpeech(s, input, options, request) {
  if (!s.model || splitVoice(s.voice)?.family.toLowerCase() !== s.model)
    throw new Error('Choose a voice for this language and model.');
  if (!input?.trim() || new TextEncoder().encode(input).length > 5000)
    throw new Error('Cloud TTS needs 1–5000 bytes of text.');
  const headers = await cloudHeaders(s.apiKey);
  const json = await request(
    endpoint + '/text:synthesize',
    {
      method: 'POST',
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({
        input: { text: input },
        voice: { languageCode: cloudLocale(s), name: s.voice },
        audioConfig: { audioEncoding: 'MP3' },
      }),
    },
    'Google Cloud TTS',
    { ...options, as: 'json', singleAttempt: true, billedOnce: true },
  );
  try {
    if (typeof json?.audioContent !== 'string') throw new Error();
    const data = Uint8Array.from(atob(json.audioContent), (c) => c.charCodeAt(0));
    if (
      data.length < 4 ||
      !((data[0] === 255 && (data[1] & 224) === 224) || (data[0] === 73 && data[1] === 68 && data[2] === 51))
    )
      throw new Error();
    return new Blob([data], { type: 'audio/mpeg' });
  } catch {
    throw Object.assign(new Error('Google Cloud TTS returned no valid MP3 audio.'), { code: 'bad-response' });
  }
}
