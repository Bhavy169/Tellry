// Measured listening time, not a count of sentences. The longer targets are
// opt-in per device because the model may run for longer and retain more WAVs.
export const AHEAD_MINUTES = [1, 5, 10, 15];
export const PAUSE_MS = [0, 100, 250, 500, 750, 1000, 1500, 2000];

export function playbackSettings(settings = {}) {
  const pause = (value, fallback) => PAUSE_MS.includes(value) ? value : fallback;
  return {
    readAheadMinutes: AHEAD_MINUTES.includes(settings.readAheadMinutes) ? settings.readAheadMinutes : 5,
    sentencePauseMs: pause(settings.sentencePauseMs, 0),
    paragraphPauseMs: pause(settings.paragraphPauseMs, 250),
    rowPauseMs: pause(settings.rowPauseMs, 250),
  };
}

// Give short cells room to reach longer targets without sending a whole book
// to the player. Both the reading tab and the service worker bound the list.
export function aheadWindow(settings) {
  const scale = Math.ceil(playbackSettings(settings).readAheadMinutes / 5);
  return { clips: 512 * scale, chars: 24000 * scale };
}
