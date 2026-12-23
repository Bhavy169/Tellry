// The player's note about a voice model its provider is retiring (settings.js SHUTS_DOWN): a saved
// choice moves on to another model by itself that day, which can cost more. Said as a reading with it
// starts, until the reader closes the note: before the day, or after it for someone not told in time.

import { DEFAULT_SETTINGS, ENGINES, SHUTS_DOWN, isShutDown, openaiVoicesFor } from './settings.js';
import { longDate, money, priceInForce } from './cost.js';

/** In chrome.storage.local: the models whose note was read and closed. */
export const MODEL_NOTICES_KEY = 'modelNotices';

/**
 * The note for reading with `voice` (settings as they're read with), or null: { model, title, body,
 * actions } for player.js showNotice. `models`: models.json.
 */
export function modelNotice(voice, { models, today = new Date() } = {}) {
  const engine = voice?.engine;
  if (!Object.hasOwn(SHUTS_DOWN, engine ?? '')) return null;
  const dates = SHUTS_DOWN[engine];
  const using = voice[engine]?.model;
  const next = DEFAULT_SETTINGS[engine]?.model;
  // Once it has shut down the settings name the new model, and the old one as retired (bringUpToDate).
  const model = [using, using === next && voice.retiredModels?.[engine]].find((id) => typeof id === 'string' && Object.hasOwn(dates, id));
  if (!model) return null;
  const gone = isShutDown(engine, model, today);
  const day = longDate(dates[model]);
  const name = ENGINES[engine].label;
  const cost = (id) => priceInForce(models?.cost?.[engine]?.[id], today).perMinute;
  const said = [gone
    ? `${name} retired ${model} on ${day}, so Tellry now uses ${next} instead.`
    : `${model} stops working on ${day}. Tellry will then use ${next} instead.`];
  if (cost(model) && cost(next) && cost(model) !== cost(next)) {
    said.push(`The new model costs about ${money(cost(next))} a minute, compared with about ${money(cost(model))} ${gone ? 'before' : 'now'}.`);
  }
  const { voice: speaker } = voice[engine];
  if (!gone && engine === 'openai' && speaker && !openaiVoicesFor(next).includes(speaker)) {
    const { voice: other } = DEFAULT_SETTINGS.openai;
    said.push(`Your voice changes too, from ${capital(speaker)} to ${capital(other)}.`);
  }
  return {
    model,
    title: gone ? `Your ${name} voice model has changed` : `${name} is retiring your voice model`,
    body: said.join(' '),
    actions: [{ action: 'ok', label: 'OK' }, { action: 'voice-settings', label: 'Choose another voice' }],
  };
}

const capital = (text) => text.charAt(0).toUpperCase() + text.slice(1);
