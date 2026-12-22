import { cloudSession } from './cloud-tts.js';
import { cloudLocale, cloudVoices } from './google-catalog.js';
import { synthesize } from './engines.js';

const samples = {
  en: 'A clear voice makes a good story easy to follow.',
  hi: 'आज का दिन कुछ नया सीखने के लिए बहुत अच्छा है।',
  es: 'Una voz clara hace que sea fácil seguir una historia.',
  fr: 'Une voix claire rend le récit facile à suivre.',
  de: 'Eine klare Stimme macht eine Geschichte leicht verständlich.',
  ja: '今日は新しいことを学ぶのに良い日です。',
};

export function mountGoogle({ $, current, save, saveKey, languageChanged, credentialsChanged }) {
  const message = (text, error = false) => {
    $('#gc-msg').textContent = text;
    $('#gc-msg').classList.toggle('error', error);
  };
  const sample = $('#gc-sample'),
    audio = $('#gc-audio'),
    button = $('#gc-test');
  let edited = false,
    run = null,
    last = '';
  const reset = () => {
    run?.abort();
    run = null;
    if (audio.src) {
      audio.pause();
      URL.revokeObjectURL(audio.src);
      audio.removeAttribute('src');
    }
    audio.hidden = true;
    message('');
    button.textContent = 'Test voice';
  };
  const render = () => {
    const s = current(),
      g = s.googlecloud,
      locale = cloudLocale(g);
    if (last !== g.voice) {
      last = g.voice;
      reset();
      if (!edited) sample.value = samples[locale.split('-')[0]] || samples.en;
    }
    const voices = cloudVoices(g);
    const listed = voices.some((v) => v.value === g.voice);
    $('#gc-catalog').textContent = listed
      ? voices.length + (voices.length === 1 ? ' voice · ' : ' voices · ') + g.voice
      : 'Saved voice ' + g.voice + ' is missing from this list. Choose another voice if playback fails.';
    const kokoro = s.fallbacks?.length === 1 && s.fallbacks[0].engine === 'kokoro';
    $('#gc-backup').hidden = kokoro;
    $('#gc-backup-state').textContent = s.switchLanguages
      ? 'Multilingual reading overrides this voice. Turn off Switch voices by sentence in Reading.'
      : kokoro
        ? 'Backup is Kokoro. Check Offline voices before going offline.'
        : 'Manage backup voices in Fallbacks.';
  };
  async function authState() {
    const t = await cloudSession();
    $('#gc-end').hidden = !t;
    $('#gc-auth-state').textContent = t
      ? t.until > Date.now()
        ? 'OAuth active for ' + t.project + ' until ' + new Date(t.until).toLocaleTimeString() + ' at the latest.'
        : 'OAuth expired. Renew the token or end the session to use your API key.'
      : '';
  }
  $('#gc-language').oninput = (e) => languageChanged(e.target.value);
  sample.oninput = () => {
    edited = !!sample.value;
    reset();
  };
  $('#googlecloud-key').addEventListener('input', reset);
  $('#gc-use').onclick = async () => {
    const token = $('#gc-token').value.trim(),
      project = $('#gc-project').value.trim();
    reset();
    if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project) || !/^[A-Za-z0-9._~+\/-]+=*$/.test(token))
      return message('Enter a valid project ID and access token.', true);
    try {
      await chrome.storage.session.set({ googleCloudOAuth: { project, token, until: Date.now() + 55 * 60000 } });
      $('#gc-token').value = '';
      $('#gc-project').value = '';
      credentialsChanged();
      await authState();
    } catch {
      message('Could not start the OAuth session.', true);
    }
  };
  $('#gc-end').onclick = async () => {
    reset();
    await chrome.storage.session.remove('googleCloudOAuth');
    credentialsChanged();
    await authState();
  };
  $('#gc-backup').onclick = async () => {
    const s = current();
    if (s.fallbacks?.length && !confirm('Replace your existing fallback list with Kokoro Heart?')) return;
    s.fallbacks = [{ engine: 'kokoro', options: { voice: 'af_heart', device: 'auto' } }];
    try {
      await save();
      render();
    } catch {
      message('Could not save your fallback list.', true);
    }
  };
  button.onclick = async () => {
    if (run) return reset();
    reset();
    const text = sample.value.trim();
    if (!text) return message('Enter some sample text.', true);
    const task = new AbortController();
    run = task;
    button.textContent = 'Cancel test';
    message('Requesting audio from Google Cloud…');
    try {
      await saveKey();
      const s = current();
      if (s.engine !== 'googlecloud' || s.onDeviceOnly)
        return message('Select Google Cloud TTS with On-device only off.', true);
      const blob = await synthesize({ engine: 'googlecloud', googlecloud: { ...s.googlecloud } }, text, {
        signal: task.signal,
        singleAttempt: true,
      });
      if (task !== run) return;
      audio.src = URL.createObjectURL(blob);
      audio.hidden = false;
      message('Sample ready.');
      await audio.play().catch(() => {
        if (task === run) message('Press play to hear the sample.');
      });
    } catch (error) {
      if (task !== run) return;
      const help = {
        400: 'Check your credentials, voice and sample text.',
        401: 'Check your API key or renew OAuth.',
        403: 'Verify API enablement, key restrictions and project access. Try OAuth if required.',
        429: 'Quota or rate limit reached. Try later.',
      };
      message(
        error.status
          ? 'Google Cloud HTTP ' + error.status + '. ' + (help[error.status] || 'Try again later.')
          : error.code === 'missing-key'
            ? error.message
            : 'Check your connection, host permission and selected voice.',
        true,
      );
    } finally {
      if (task === run) {
        run = null;
        button.textContent = 'Test voice';
      }
    }
  };
  authState().catch(() => message('Cannot read session credentials.', true));
  render();
  return render;
}
