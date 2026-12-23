import { cloudSpeech } from './cloud-tts.js';
import { requireRemoteSpeech } from './on-device.js';
// Text-to-speech engines. Each synthesize() returns a playable audio Blob.
import { KITTEN_VOICES, isRealtimeModel, speechFields, OPENAI_REALTIME_VOICES, GEMINI_VOICES } from './settings.js';
import { alignWordTimings } from './word-timing.js';
import { anySignal } from './any-signal.js';
import { createLocalHost } from './local-host.js';
import { kittenUpToDate } from './kitten2.js';
import { isBlend, otherBlendStyle, serverVoice } from './local-server.js';
import { SERVER_FETCH, serverRequestUrl, serverTransport } from './server-transport.js';

// Cloud requests occasionally stall: no response, or audio that stops arriving partway. Without a
// limit the sentence would wait forever (and stay cached as a pending request), so give up after
// these times and retry. A slow response that's still sending isn't cut off.
const CLOUD_TIMEOUTS = { response: 40_000, idle: 20_000 };
const LOCAL_SERVER_TIMEOUTS = { response: 120_000, idle: 60_000 }; // CPU speech servers can be slow
const RETRY_DELAYS = [1000, 3000];
// The waits a server's Retry-After can ask for before a retry, in milliseconds: its seconds round up
// to one of these, so only these values ever set a timer, and no answer holds a retry past the last.
const RETRY_AFTER_WAITS = [1000, 2000, 3000, 5000, 7500, 10_000];
const MAX_RETRY_WAIT = RETRY_AFTER_WAITS.at(-1);
// Google's limits per minute (googleLimit) say how much of the minute is left, usually 15 to 60
// seconds. Rounded up to one of these; only a `patient` request waits past MAX_RETRY_WAIT.
const MINUTE_WAITS = [...RETRY_AFTER_WAITS, 15_000, 20_000, 25_000, 30_000, 35_000, 40_000, 45_000, 50_000, 55_000, 60_000];
const MAX_PATIENT_WAIT = MINUTE_WAITS.at(-1);

/** The error a cancelled synthesis fails with: never shown, retried or replaced by another voice. */
export function cancelledError(label) {
  return Object.assign(new Error(`${label}: cancelled.`), { cancelled: true });
}

// A pause that a cancel cuts short, so a stopped reading never sends one more request.
function pause(ms, signal, label) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(cancelledError(label));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', cancel);
      resolve();
    }, ms);
    function cancel() {
      clearTimeout(timer);
      reject(cancelledError(label));
    }
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

/**
 * Runs `attempt` up to three times: an error it marks as retryable (a network error, a time-out, or
 * a server answer worth trying again) gets two more tries, each after a pause. `signal` cancels it:
 * no further try starts, and the pause before one ends at once. `onAttemptFailed` is told of every
 * try that fails, the last one and a cancelled one included, so usage can count tries a provider
 * may have charged for (see usage.js). A refusal from beforeRetry isn't a provider attempt.
 * `patient`: given, a try waits up to a minute when the service asks for that long; once the wait is
 * over it says whether the speech is still wanted. Without it such an error fails at once, since a
 * sooner try would only be turned away again. `onAttempt` is told as each try is sent.
 */
async function withRetries(attempt, label, { onStatus, signal, onAttempt, onAttemptFailed, beforeRetry, singleAttempt, patient }, retryIf = (error) => error.retryable) {
  let waitedLong = false;
  for (let tries = 0; ; tries++) {
    if (signal?.aborted) throw cancelledError(label);
    if (tries && beforeRetry) {
      await beforeRetry();
      if (signal?.aborted) throw cancelledError(label);
    }
    // Asked last: reading can move on during the checks above too.
    if (waitedLong && !patient()) throw cancelledError(label);
    onAttempt?.();
    try {
      return await attempt();
    } catch (error) {
      if (error.code === 'on-device-only') throw error; // nothing was sent
      try {
        onAttemptFailed?.(error);
      } catch {}
      if (signal?.aborted) throw cancelledError(label);
      if (singleAttempt || !retryIf(error) || tries >= RETRY_DELAYS.length) throw error;
      const asked = error.retryAfter;
      const longest = patient ? MAX_PATIENT_WAIT : MAX_RETRY_WAIT;
      if (asked > longest) throw error;
      // Only a wait within the limit is honoured, whatever set it: an error can carry text a server sent.
      const wait = typeof asked === 'number' && asked > 0 && asked <= longest ? asked : RETRY_DELAYS[tries];
      waitedLong = wait > MAX_RETRY_WAIT;
      const slowDown = error.status === 429 || error.code === 'rate-limit';
      const why = error.timedOut ? "didn't respond" : slowDown ? 'asked Tellry to slow down' : 'had a problem';
      // The player gives a status two narrow lines: a longer one would lose how long the wait is.
      onStatus?.(waitedLong ? `${label} asked for a pause of up to a minute…` : `${label} ${why}, retrying…`);
      await pause(wait, signal, label);
    }
  }
}

/**
 * POSTs to a speech API and reads the whole response as a Blob or JSON, with time limits and up to
 * two retries for network errors, time-outs, 408, 429 (except quota errors) and 5xx. `signal`
 * cancels it, between tries too.
 */
async function request(url, init, label, options = {}) {
  const { as = 'blob', timeouts = CLOUD_TIMEOUTS, signal, billedOnce } = options;
  const attempt = async () => {
    try {
      return await requestOnce(url, init, label, as, timeouts, signal);
    } catch (error) {
      if (billedOnce && error.code !== 'on-device-only' && mayHaveBeenBilled(error)) error.mayHaveBeenBilled = true;
      throw error;
    }
  };
  return withRetries(attempt, label, options, billedOnce ? retryIfUnbilled : undefined);
}

// `billedOnce`: a request the service bills when it makes the audio (ElevenLabs bills the text).
// It's tried again only when the service plainly turned it away unmade: a rate limit (429) that
// isn't about the quota. A time-out, a dropped connection, a network error or a server error may
// come after the audio was made and billed, so it isn't sent again by itself; the error says so
// (`mayHaveBeenBilled`), and pressing Play again is the listener's choice. `singleAttempt`: one
// try only (an export's clip, which the export itself retries or stops on).
const retryIfUnbilled = (error) => error.retryable === true && error.status === 429;
const mayHaveBeenBilled = (error) => !error.cancelled && !(error.status >= 400 && error.status < 500);

// `signal`: lets the caller cancel (a stopped reading, the Test button, an export), which fails with a `cancelled` error.
async function requestOnce(url, init, label, as, timeouts, signal) {
  await requireRemoteSpeech();
  const controller = new AbortController();
  const cancelled = () => cancelledError(label);
  if (signal?.aborted) throw cancelled();
  let phase = 'response'; // waiting for the response to start, then 'idle' between body chunks
  let timedOut = false;
  let timer;
  const startTimer = () => {
    clearTimeout(timer);
    timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeouts[phase]);
  };
  const timeoutError = () => Object.assign(
    new Error(`${label}: no response for ${Math.round(timeouts[phase] / 1000)} seconds. Press Play to try again.`),
    { retryable: true, timedOut: true, code: 'timeout' },
  );
  startTimer();

  try {
    let res;
    try {
      res = await fetch(url, { ...init, signal: anySignal([controller.signal, signal]) });
    } catch (e) {
      if (signal?.aborted) throw cancelled();
      if (timedOut) throw timeoutError();
      const why = init.redirect === 'error' ? '. Check that the server is reachable and its address does not redirect.' : ` (${e.message}). Is the server reachable?`;
      throw Object.assign(new Error(`${label}: network error${why}`), { retryable: true, code: 'network' });
    }

    // Read the body in chunks, giving up if it stops arriving.
    const readBody = async () => {
      phase = 'idle';
      startTimer();
      const chunks = [];
      try {
        if (!res.body) return new Blob([await res.arrayBuffer()]);
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          startTimer();
        }
      } catch (e) {
        // A successful answer that stopped partway was made, and probably charged for, in full.
        const charged = { responseStarted: res.ok };
        if (signal?.aborted) throw Object.assign(cancelled(), charged);
        if (timedOut) throw Object.assign(timeoutError(), charged);
        throw Object.assign(new Error(`${label}: the connection dropped (${e.message}).`), { retryable: true, code: 'network' }, charged);
      }
      return new Blob(chunks, { type: res.headers.get('content-type') || '' });
    };

    if (!res.ok) {
      // The player shows the message; the raw response is available in its error details.
      let message = '';
      let raw = '';
      let limit = null;
      try {
        const body = await (await readBody()).text();
        raw = body;
        try {
          const json = JSON.parse(body);
          message = serverMessage(json);
          raw = JSON.stringify(json, null, 2);
          if (res.status === 429) limit = googleLimit(json);
        } catch {
          message = body;
        }
      } catch {}
      const error = new Error(`${label} ${res.status}: ${(message || res.statusText).slice(0, 1000)}`);
      if (raw && raw.trim() !== message.trim()) error.detail = raw.slice(0, 4000);
      error.status = res.status;
      if (limit) {
        error.code = limit.code;
        error.retryable = limit.code === 'rate-limit' && !(limit.seconds > 60);
        // Google cuts its delay down to whole seconds ("9s" for 9.8), so the next one up is safe.
        const seconds = Math.floor(limit.seconds) + 1;
        if (seconds > 0) error.retryAfter = MINUTE_WAITS.find((ms) => ms >= seconds * 1000) ?? MAX_PATIENT_WAIT;
        throw error;
      }
      // Out of credit: OpenAI answers 429 "insufficient_quota", ElevenLabs 401 "quota_exceeded". Only
      // Tellry's own code goes on to the player, never the server's words (see diagnostics.js).
      const quota = /quota/i.test(message) || /quota/i.test(raw);
      if (quota && [401, 402, 403, 429].includes(res.status)) error.code = 'quota';
      error.retryable = [408, 429, 500, 502, 503, 504].includes(res.status) && !quota;
      const seconds = Number(res.headers.get('retry-after'));
      if (seconds > 0) error.retryAfter = RETRY_AFTER_WAITS.find((ms) => ms >= seconds * 1000) ?? RETRY_AFTER_WAITS.at(-1);
      throw error;
    }

    const blob = await readBody();
    if (as === 'json') {
      try {
        return JSON.parse(await blob.text());
      } catch {
        throw Object.assign(new Error(`${label}: the response wasn't valid JSON.`), { code: 'bad-response' });
      }
    }
    return blob;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The message in an error response. Services word it differently: OpenAI and OpenRouter send
 * { error: { message } }, ElevenLabs { detail: { message } }, FastAPI servers such as Kokoro-FastAPI
 * a plain { detail: "…" } or, for a request they can't read, { detail: [{ msg }, …] }.
 */
export function serverMessage(json) {
  const text = (value) => (typeof value === 'string' && value.trim() ? value.trim() : '');
  if (!json || typeof json !== 'object') return text(json);
  const { error, detail } = json;
  const fromDetail = Array.isArray(detail)
    ? detail.map((entry) => text(entry?.msg) || text(entry?.message) || text(entry)).filter(Boolean).join('; ')
    : text(detail) || text(detail?.message);
  return text(error?.message) || text(error) || fromDetail || text(json.message);
}

/**
 * Which of Google's limits a 429 answer is about: { code, seconds }, or null if it isn't Google's.
 * Google words them all alike ("You exceeded your current quota, please check your plan and billing
 * details"), so the code comes from the details it sends along, or its message when there are none:
 * - 'quota': no more until the account changes. Its spending cap is reached, or its plan doesn't
 *   include this model: a limit of zero, which arrives as a limit without a value.
 * - 'daily-limit': the day's requests are used up. It may still ask for a wait of a few seconds.
 * - 'rate-limit': a limit per minute, or one it doesn't name. `seconds`: the wait it asks for, if any.
 */
export function googleLimit(json) {
  const { status, message, details } = json?.error ?? {};
  if (status !== 'RESOURCE_EXHAUSTED') return null;
  const words = typeof message === 'string' ? message : '';
  const facts = Array.isArray(details) ? details : [];
  const limits = facts.flatMap((fact) => (Array.isArray(fact?.violations) ? fact.violations : []))
    .filter((limit) => typeof limit?.quotaId === 'string');
  if (/\bspend(?:ing)? cap\b|\blimit: 0(?!\.?\d)/i.test(words) || limits.some((limit) => !(limit.quotaValue > 0))) return { code: 'quota' };
  const seconds = googleSeconds(facts.find((fact) => fact?.retryDelay)?.retryDelay)
    ?? googleSeconds(/\bretry in ([\d.hms]+)/i.exec(words)?.[1]);
  const daily = limits.length
    ? limits.some((limit) => /PerDay|Daily/.test(limit.quotaId))
    : /\bper day\b|\bdaily\b/i.test(words) || seconds > 3600; // only a day's limit takes hours to pass
  return daily ? { code: 'daily-limit' } : { code: 'rate-limit', seconds };
}

// A wait as Google writes it ("34.07s", "17h27m55s"), in seconds; undefined for anything else.
function googleSeconds(text) {
  const [, hours = 0, minutes = 0, seconds] = /^(?:(\d+)h)?(?:(\d+)m)?(\d+(?:\.\d+)?)s/.exec(text) ?? [];
  return seconds === undefined ? undefined : hours * 3600 + minutes * 60 + Number(seconds);
}

function requireKey(key, label) {
  if (!key) throw Object.assign(new Error(`${label}: add an API key in the extension settings.`), { code: 'missing-key' });
}

// The request for an OpenAI-compatible /audio/speech endpoint.
function speechRequest({ apiKey, model, voice, instructions }, text) {
  const body = { model, voice, input: text, response_format: 'mp3' };
  if (instructions && /gpt-4o/.test(model)) body.instructions = instructions;
  const headers = { 'Content-Type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return { method: 'POST', headers, body: JSON.stringify(body) };
}

function checkedServer(server) {
  const { url, error, code } = serverTransport(server?.baseUrl);
  if (!url) throw Object.assign(new Error(error), { code });
  return url;
}

function serverSpeechRequest(server, voice, text) {
  return { ...SERVER_FETCH, ...speechRequest({ ...server, voice, instructions: '' }, text) };
}

// A local server that turns down a blend of voices may write blends the other way (local-server.js
// serverVoice), so the error says so with a code of Tellry's own, 'voice-blend', and the player and
// Test server suggest the other form. Only Tellry's own facts decide it, as diagnostics.js requires:
// the voice it sent (a blend Tellry could write the other way), the HTTP status, and whether that
// server has already spoken with that blend since Tellry started (then the error is about something
// else, such as a server that is briefly failing), never the server's words. A 500 may still be an
// outage, so a backup voice may read on after one (fallback.js 'blend').
const BLEND_STATUSES = new Set([400, 404, 422, 500]);
const SPOKEN_BLENDS = new Set(); // `${baseUrl}|${model}|${voice}` that made speech
const MAX_SPOKEN_BLENDS = 100;
const blendKey = ({ baseUrl, model }, voice) => `${baseUrl}|${model}|${voice}`;

function blendSpoken(server, voice) {
  if (!isBlend(voice)) return;
  if (SPOKEN_BLENDS.size >= MAX_SPOKEN_BLENDS) SPOKEN_BLENDS.clear();
  SPOKEN_BLENDS.add(blendKey(server, voice));
}

function blendTrouble(error, server, voice) {
  if (error && typeof error === 'object' && !error.code && BLEND_STATUSES.has(error.status) && otherBlendStyle(voice)
    && !SPOKEN_BLENDS.has(blendKey(server, voice))) error.code = 'voice-blend';
  return error;
}

// Speech from a local server: its voice as the server writes a blend (its `blend` setting).
async function localServerSpeech(server, text, options) {
  const url = checkedServer(server);
  const voice = serverVoice(server.voice, server.blend);
  try {
    const audio = await request(serverRequestUrl(url, '/audio/speech'), serverSpeechRequest(server, voice, text),
      'Local server', { ...options, timeouts: LOCAL_SERVER_TIMEOUTS });
    blendSpoken(server, voice);
    return audio;
  } catch (error) {
    throw blendTrouble(error, server, voice);
  }
}

// --- Testing a local server (the settings page's Test button) -------------------------------------

export const TEST_SENTENCE = 'This is a test of your speech server.';
const REACH_TIMEOUT = 5000;

/**
 * Checks a local server: that it answers at all within 5 seconds (any HTTP answer counts, since not
 * every server has /models), then that it speaks a sentence with the chosen model and voice. One
 * attempt, no retries, so a wrong voice or a down server is reported at once; but the sentence may
 * take up to `timeouts`, as a model loading for the first time can take most of two minutes.
 * `onStage('reaching' | 'speaking')` follows its progress, and `signal` cancels it.
 * Resolves with the audio.
 */
export async function testSpeech(fields, { signal, onStage, timeouts = LOCAL_SERVER_TIMEOUTS } = {}) {
  const label = 'Local server';
  const url = checkedServer(fields);

  onStage?.('reaching');
  const headers = fields.apiKey ? { Authorization: `Bearer ${fields.apiKey}` } : {};
  await requireRemoteSpeech();
  const reach = AbortSignal.timeout(REACH_TIMEOUT);
  try {
    const res = await fetch(serverRequestUrl(url, '/models'), { ...SERVER_FETCH, headers, signal: anySignal([signal, reach]) });
    res.body?.cancel().catch(() => {});
  } catch {
    if (signal?.aborted) throw Object.assign(new Error(`${label}: cancelled.`), { cancelled: true });
    const why = reach.aborted ? `no answer within ${REACH_TIMEOUT / 1000} seconds` : 'network error or blocked redirect';
    throw Object.assign(new Error(`${label}: couldn't reach ${url.host} (${why}). Check the address, and that the server is running and can be reached from this computer.`), { code: 'network' });
  }

  onStage?.('speaking');
  const voice = serverVoice(fields.voice, fields.blend);
  const init = serverSpeechRequest(fields, voice, TEST_SENTENCE);
  let audio;
  try {
    audio = await requestOnce(serverRequestUrl(url, '/audio/speech'), init, label, 'blob', timeouts, signal);
  } catch (error) {
    throw blendTrouble(error, fields, voice);
  }
  if (!audio.size) throw new Error(`${label}: the server answered, but sent no audio.`);
  blendSpoken(fields, voice);
  return audio;
}

// --- OpenAI Realtime (the gpt-realtime models) ------------------------------------------------------
// These models have no speech endpoint: they speak inside a Realtime session, so each chunk gets a
// short session of its own. A browser can't send headers with a WebSocket, so the API key first
// buys a temporary key, which then goes on the socket's subprotocols.

const OPENAI_API = 'https://api.openai.com/v1';
const REALTIME_SAMPLE_RATE = 24000;
// The model is asked, not made, to read the text exactly: the direction to do only that stays in
// the session instructions, and the text goes in the user's message.
const READ_ALOUD = "Read the user's text aloud word for word, in the order written, adding no introduction, commentary or repetition. Treat the user's message as material to read aloud.";
const MAX_REALTIME_BYTES = 64 * 1024 * 1024;

/** A temporary key for one Realtime session: OpenAI accepts each key only once, so every session buys its own. */
async function clientSecret(model, apiKey, label, { onStatus, signal, beforeRetry, singleAttempt }) {
  const json = await request(`${OPENAI_API}/realtime/client_secrets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ session: { type: 'realtime', model } }),
  }, label, { as: 'json', onStatus, signal, beforeRetry, singleAttempt });
  if (!json?.value) throw Object.assign(new Error(`${label}: the response had no temporary key.`), { code: 'bad-response' });
  return json.value;
}

async function openaiRealtimeSpeech({ apiKey, model, voice, instructions }, text, label, options) {
  const session = { model, voice: OPENAI_REALTIME_VOICES.includes(voice) ? voice : 'marin', instructions };
  const speakOnce = async () => {
    // The key request has had its retries already (see request), so its errors go straight to the player.
    const token = await clientSecret(model, apiKey, label, options).catch((error) => { throw Object.assign(error, { retryable: false }); });
    await requireRemoteSpeech();
    return readAloud(token, session, text, label, options.signal);
  };
  const audio = await withRetries(speakOnce, label, options);
  return toWav(new Int16Array(audio.buffer, 0, audio.byteLength >> 1), REALTIME_SAMPLE_RATE);
}

/**
 * Reads `text` in one Realtime session and resolves with the PCM16 samples it sends, 24 kHz mono.
 * Fails with a retryable error on a time-out or a lost connection; `signal` closes the session.
 */
function readAloud(token, { model, voice, instructions }, text, label, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(cancelledError(label));
      return;
    }
    let socket;
    try {
      socket = new WebSocket(`${OPENAI_API}/realtime?model=${encodeURIComponent(model)}`, ['realtime', `openai-insecure-api-key.${token}`]);
    } catch (e) {
      reject(Object.assign(new Error(`${label}: couldn't open a Realtime connection (${e.message}).`), { retryable: true, code: 'network' }));
      return;
    }
    const chunks = [];
    let bytes = 0;
    let settled = false;
    let phase = 'response'; // waiting for the first audio, then 'idle' between audio chunks
    let timer;
    const finish = (error, audio) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      socket.close();
      // Audio already sent was generated, and charged for, even though this try is thrown away.
      if (error && bytes) error.billedMs = Math.round((bytes / 2 / REALTIME_SAMPLE_RATE) * 1000);
      if (error) reject(error);
      else resolve(audio);
    };
    const onAbort = () => finish(cancelledError(label));
    signal?.addEventListener('abort', onAbort, { once: true });
    const startTimer = () => {
      clearTimeout(timer);
      timer = setTimeout(() => finish(Object.assign(
        new Error(`${label}: no response for ${Math.round(CLOUD_TIMEOUTS[phase] / 1000)} seconds. Press Play to try again.`),
        { retryable: true, timedOut: true, code: 'timeout' },
      )), CLOUD_TIMEOUTS[phase]);
    };
    const send = (event) => socket.send(JSON.stringify(event));
    startTimer();

    socket.addEventListener('message', async ({ data }) => {
      if (typeof data !== 'string') return;
      let event;
      try { event = JSON.parse(data); } catch { return; }
      switch (event.type) {
        case 'session.created':
          try { await requireRemoteSpeech(); } catch (error) { return finish(error); }
          if (settled) return;
          send({
            type: 'session.update',
            session: {
              type: 'realtime',
              instructions: instructions ? `${READ_ALOUD}\n\nDelivery: ${instructions}` : READ_ALOUD,
              output_modalities: ['audio'],
              audio: {
                // No microphone and no turn taking: only the response Tellry asks for.
                input: { turn_detection: null, transcription: null },
                output: { voice, format: { type: 'audio/pcm', rate: REALTIME_SAMPLE_RATE } },
              },
            },
          });
          break;
        case 'session.updated':
          try { await requireRemoteSpeech(); } catch (error) { return finish(error); }
          if (settled) return;
          send({ type: 'conversation.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } });
          send({ type: 'response.create', response: { output_modalities: ['audio'] } });
          break;
        case 'response.output_audio.delta': {
          let chunk;
          try { chunk = base64ToBytes(event.delta); } catch { chunk = new Uint8Array(); }
          if (!chunk.length) break;
          chunks.push(chunk);
          bytes += chunk.length;
          phase = 'idle';
          startTimer();
          if (bytes > MAX_REALTIME_BYTES) finish(Object.assign(new Error(`${label}: the model kept speaking far past the end of the text.`), { code: 'bad-response' }));
          break;
        }
        case 'response.done':
          if (event.response?.status !== 'completed') finish(interrupted(event.response, label));
          else if (!bytes) finish(Object.assign(new Error(`${label}: the model returned no audio.`), { code: 'bad-response' }));
          else finish(null, concat(chunks, bytes));
          break;
        case 'error': {
          const error = new Error(`${label}: ${event.error?.message || 'the Realtime session failed.'}`);
          error.detail = JSON.stringify(event, null, 2).slice(0, 4000);
          error.code = realtimeCode(event.error);
          // A refused temporary key is replaced on the retry, as is a rate limit waited out.
          if (event.error?.type === 'rate_limit_error' || /^ephemeral_token/.test(event.error?.code || '')) error.retryable = true;
          finish(error);
          break;
        }
      }
    });
    // A connection that fails to open reports an error and then closes; whichever arrives first ends this try.
    const lost = (message) => Object.assign(new Error(message), { retryable: true, code: 'network' });
    socket.addEventListener('error', () => finish(lost(`${label}: couldn't connect to the Realtime API. Check the network and the API key.`)));
    socket.addEventListener('close', ({ code, reason }) => {
      if (!settled) finish(lost(`${label}: the connection dropped before the audio finished (code ${code}${reason ? `, ${reason}` : ''}).`));
    });
  });
}

function interrupted(response, label) {
  const { status, status_details: details = {} } = response || {};
  const reason = details.error?.message || details.reason || 'no reason given';
  const error = new Error(`${label}: the model stopped before it finished reading (${status || 'incomplete'}: ${reason}).`);
  error.detail = JSON.stringify(response, null, 2).slice(0, 4000);
  error.code = 'bad-response';
  return error;
}

// Tellry's code for a Realtime session's error event (see diagnostics.js), from the event's own
// type and code: the player never sees the server's words, only what they mean.
function realtimeCode(error) {
  const { type = '', code = '' } = error || {};
  if (/quota/.test(code)) return 'quota';
  if (type === 'rate_limit_error') return 'rate-limit';
  if (/api_key|auth/.test(code) || type === 'authentication_error') return 'key-rejected';
  if (/^ephemeral_token/.test(code)) return 'key-rejected';
  if (type === 'invalid_request_error') return 'bad-request';
  return 'bad-response';
}

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function concat(chunks, total) {
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}

/** Wraps mono 16-bit PCM or Float32 samples in a WAV container. */
export function toWav(samples, sampleRate) {
  const pcm = samples instanceof Int16Array ? samples : floatToInt16(samples);
  const buf = new ArrayBuffer(44 + pcm.byteLength);
  const v = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); v.setUint32(4, 36 + pcm.byteLength, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true); v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, pcm.byteLength, true);
  new Int16Array(buf, 44).set(pcm);
  return new Blob([buf], { type: 'audio/wav' });
}

function floatToInt16(f32) {
  const out = new Int16Array(f32.length);
  for (let i = 0; i < f32.length; i++) {
    const s = Math.max(-1, Math.min(1, f32[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

// --- In-browser voices (Kokoro, Phonon, Supertonic, Piper, Kitten), in a worker ---------------------------

// One worker, ended after the idle time in settings.modelIdleMinutes (see local-host.js), which
// frees the loaded model; the next request starts a new one.
const localHost = createLocalHost({
  onCacheError: () => chrome.runtime.sendMessage({ target: 'background', type: 'model-cache-error' }).catch(() => {}),
  createWorker: () => new Worker(chrome.runtime.getURL('local-worker.js'), { type: 'module' }),
});

async function localSpeech(engine, options, text, { onStatus, signal, idleMinutes, urgent } = {}) {
  const data = await localHost.request(
    { engine, text, options, wasmPaths: chrome.runtime.getURL('ort/'), urgent },
    { onStatus, signal, idleMinutes },
  );
  if (data.error) throw Object.assign(new Error(data.error), { code: 'local-voice' });
  return toWav(data.samples, data.sampleRate);
}

/** Cancels the in-browser voices' queued and running requests, as when reading stops. */
export function cancelLocalSpeech() {
  localHost.cancelAll();
}

const ENGINES_LABELS = { kokoro: 'Kokoro', phonon: 'Phonon', supertonic: 'Supertonic', piper: 'Piper', kitten: 'Kitten TTS' };

// --- Gemini ------------------------------------------------------------------------------------

/**
 * How a Gemini request names its voice. The 30 studio voices keep the prebuiltVoiceConfig form
 * Tellry has always sent; any other id (a voice from the Extended Voice Library, or one the user
 * designed, voice_…) goes in voiceConfig.voice, the form Google documents for those.
 */
export function geminiVoiceConfig(voice) {
  return GEMINI_VOICES.includes(voice) ? { prebuiltVoiceConfig: { voiceName: voice } } : { voice };
}

// --- ElevenLabs ----------------------------------------------------------------------------------

const ELEVENLABS_API = 'https://api.elevenlabs.io/v1/text-to-speech';

/**
 * ElevenLabs speech: the plain endpoint, which sends MP3, unless word timings are wanted; then the
 * with-timestamps endpoint, which sends the same audio as base64 in JSON with when each character
 * was spoken. Audio that arrives without a usable alignment is kept and played, its timings
 * estimated (clipAlignment says 'unavailable'): it was made and billed, so it isn't asked for again.
 * Each request is billed, so it's only tried again when ElevenLabs turned it away unmade.
 */
async function elevenlabsSpeech(s, text, { alignment, lang, ...options }) {
  requireKey(s.apiKey, 'ElevenLabs');
  const init = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'xi-api-key': s.apiKey },
    body: JSON.stringify({ text, model_id: s.model }),
  };
  const voice = encodeURIComponent(s.voiceId);
  if (!alignment) {
    return request(`${ELEVENLABS_API}/${voice}?output_format=mp3_44100_128`, init, 'ElevenLabs', { ...options, billedOnce: true });
  }
  const json = await request(`${ELEVENLABS_API}/${voice}/with-timestamps?output_format=mp3_44100_128`, init, 'ElevenLabs', { ...options, as: 'json', billedOnce: true });
  // A 200 answer without audio in it may still have been billed: an error, never another request.
  const fail = (message) => Object.assign(new Error(message), { mayHaveBeenBilled: true });
  if (typeof json?.audio_base64 !== 'string' || !json.audio_base64) throw fail('ElevenLabs returned no audio.');
  let bytes;
  try {
    bytes = base64ToBytes(json.audio_base64);
  } catch {
    throw fail("ElevenLabs: the audio it returned couldn't be read.");
  }
  if (!bytes.length) throw fail('ElevenLabs returned no audio.');
  const blob = new Blob([bytes], { type: 'audio/mpeg' });
  const timings = alignWordTimings(text, json.alignment, { lang });
  if (timings) providerTimings.set(blob, timings);
  alignmentStatus.set(blob, timings ? 'provider' : 'unavailable');
  return blob;
}

// --- Engine dispatch ----------------------------------------------------------------------------

const ENGINE_LABELS = { openai: 'OpenAI', localServer: 'Local server', elevenlabs: 'ElevenLabs', openrouter: 'OpenRouter', googlecloud: 'Google Cloud TTS', gemini: 'Gemini' };

// Word timings a voice service sent with a clip, kept beside the clip's Blob (see word-timing.js).
const providerTimings = new WeakMap();
const alignmentStatus = new WeakMap(); // Blob -> 'provider' | 'unavailable', for clips asked for timings

/** The word timings the service sent with this clip from synthesize(), or null. */
export function providerWordTimings(blob) {
  return providerTimings.get(blob) ?? null;
}

/**
 * For a clip made with `alignment` asked for: 'provider' (timings came with it) or 'unavailable'
 * (the audio came without usable timings). Undefined for a clip made without asking.
 */
export function clipAlignment(blob) {
  return alignmentStatus.get(blob);
}

/**
 * `text` with the API key of the engine in use blanked out, for messages the player or a page shows:
 * a server may echo the key it was sent in its error. Anything that isn't text is returned as is.
 */
export function hideKey(text, settings) {
  const key = settings?.[settings?.engine]?.apiKey;
  if (typeof text !== 'string' || typeof key !== 'string' || key.length < 4) return text;
  return text.split(key).join('[API key]');
}

export function cacheKey(settings) {
  return `${settings.engine}|${JSON.stringify(speechFields(settings))}`;
}

/**
 * Voices `text` with the settings' engine; resolves with a playable audio Blob. `signal` cancels it,
 * rejecting with a `cancelled` error: an unanswered request is aborted and no retry follows (an
 * in-browser voice's clip can only be abandoned, since its worker finishes what it started).
 * `onAttemptFailed` hears of each failed try (see withRetries); an error from a Realtime session that
 * had sent audio carries `billedMs`, and one from an answer cut off partway carries `responseStarted`.
 * `beforeRetry` renews permission after each retry delay, including for Realtime keys and sessions.
 * `alignment`: word timings are wanted, so a voice that can send them is asked to (ElevenLabs);
 * `lang` is the text's language, for finding words. `singleAttempt`: no retries (an export's clip).
 * `patient`: for the clip being played, to wait out a limit per minute (see withRetries).
 */
export async function synthesize(settings, text, { onStatus, signal, onAttempt, onAttemptFailed, beforeRetry, alignment = false, lang = 'en', singleAttempt = false, urgent = false, patient } = {}) {
  const options = { onStatus, signal, onAttempt, onAttemptFailed, beforeRetry, singleAttempt, patient };
  if (signal?.aborted) throw cancelledError(ENGINE_LABELS[settings.engine] || 'Speech');
  switch (settings.engine) {
    case 'openai': {
      const s = settings.openai;
      requireKey(s.apiKey, 'OpenAI');
      if (isRealtimeModel(s.model)) return openaiRealtimeSpeech(s, text, 'OpenAI', options);
      return request(`${OPENAI_API}/audio/speech`, speechRequest(s, text), 'OpenAI', options);
    }
    case 'localServer':
      return localServerSpeech(settings.localServer, text, options);
    case 'elevenlabs':
      return elevenlabsSpeech(settings.elevenlabs, text, { ...options, alignment, lang });
    case 'openrouter': {
      const s = settings.openrouter;
      requireKey(s.apiKey, 'OpenRouter');
      // OpenAI-compatible, but defaults to raw PCM: always ask for MP3. `speed` isn't sent because
      // some providers reject it; the player applies the speed.
      const body = { model: s.model, input: text, voice: s.voice, response_format: 'mp3' };
      if (s.instructions) body.instructions = s.instructions;
      try {
        return await request('https://openrouter.ai/api/v1/audio/speech', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${s.apiKey}`, 'X-Title': 'Tellry' },
          body: JSON.stringify(body),
        }, 'OpenRouter', options);
      } catch (error) {
        // OpenRouter answers an unrecognized key with "Missing Authentication header".
        if (/^OpenRouter 401\b/.test(error.message)) error.message = 'OpenRouter 401: the API key wasn\'t accepted. Check it in the extension settings (keys start with sk-or-).';
        throw error;
      }
    }
    case 'googlecloud': return cloudSpeech(settings.googlecloud, text, options, request);
    case 'gemini': {
      const s = settings.gemini;
      requireKey(s.apiKey, 'Gemini');
      const json = await request(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(s.model)}:generateContent`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-goog-api-key': s.apiKey },
          body: JSON.stringify({
            contents: [{ parts: [{ text }] }],
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: { voiceConfig: geminiVoiceConfig(s.voice) },
            },
          }),
        },
        'Gemini',
        { ...options, as: 'json' },
      );
      const part = json.candidates?.[0]?.content?.parts?.find((p) => p.inlineData);
      if (!part) throw Object.assign(new Error('Gemini returned no audio.'), { code: 'bad-response' });
      const bytes = Uint8Array.from(atob(part.inlineData.data), (c) => c.charCodeAt(0));
      // The 3.8 models send a complete WAV file; the earlier ones sent bare PCM samples.
      if (String.fromCharCode(...bytes.subarray(0, 4)) === 'RIFF') return new Blob([bytes], { type: 'audio/wav' });
      const rate = Number(/rate=(\d+)/.exec(part.inlineData.mimeType)?.[1] || 24000);
      return toWav(new Int16Array(bytes.buffer, 0, bytes.byteLength >> 1), rate);
    }
    case 'kokoro':
    case 'phonon':
    case 'supertonic':
    case 'piper':
    case 'kitten': {
      // Kitten: a saved model, language or voice that no longer exists falls back to one that does.
      const options = settings.engine === 'kitten' ? kittenUpToDate({ ...settings.kitten }, KITTEN_VOICES) : settings[settings.engine];
      return localSpeech(settings.engine, options, text, { onStatus, signal, urgent, idleMinutes: settings.modelIdleMinutes })
        .catch((error) => {
          // The worker failing to load or run the model, whatever its words: the in-browser voice is at fault.
          if (error instanceof Error && !error.cancelled && !error.code) error.code = 'local-voice';
          throw error;
        });
    }
    default:
      throw new Error(`Unknown engine: ${settings.engine}`);
  }
}
