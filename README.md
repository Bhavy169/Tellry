<div align="center">

<img src="icons/tellry.svg" width="88" height="88" alt="">

# Tellry

**Listen to web pages and documents with sentence highlighting.**

[Guide](https://jayjay181818.github.io/Tellry/guide/) · [Install](#install) · [Features](#features) · [Privacy](#privacy) · [Report an issue](https://github.com/jayjay181818/Tellry/issues/new/choose) · [Changelog](CHANGELOG.md) · [What this fork changes](FORK_CHANGES.md)

[![Tests](https://github.com/jayjay181818/Tellry/actions/workflows/test.yml/badge.svg)](https://github.com/jayjay181818/Tellry/actions/workflows/test.yml) · [Licences and third-party notices](THIRD_PARTY_NOTICES.md)

</div>

> **Tellry is an independent fork of [Narro by swrdfish](https://github.com/swrdfish/Narro).** See [what changed and why](FORK_CHANGES.md) or [install Tellry](#install).

Tellry is a Chrome extension that reads the page you're on and highlights each sentence as it's
spoken. Use a cloud voice with your own API key, or a voice that runs entirely in your browser,
with no account and no server. It also supports Kindle Online Reader.

<p align="center">
  <a href="https://jayjay181818.github.io/Tellry/"><img src="docs/demo-readme.jpg" width="720" alt="Watch the demo (silent, with captions on screen): Tellry reads an article aloud and highlights each sentence"></a>
  <br>
  <sub>Watch a demo</sub>
</p>

<table>
  <tr>
    <td width="68%"><img src="docs/player.png" alt="Tellry reading an article: the current sentence is highlighted and a floating player sits at the bottom of the page"></td>
    <td width="32%"><img src="docs/popup.png" alt="Tellry's popup: what's being read, with pause, stop and a bar of paragraphs to jump between, then the read button, the voice and the speed"></td>
  </tr>
  <tr>
    <td align="center"><sub>Sentence highlighting and the floating player</sub></td>
    <td align="center"><sub>Reading controls in the toolbar popup</sub></td>
  </tr>
</table>

**The [Tellry guide](https://jayjay181818.github.io/Tellry/guide/) shows how to use everything, with pictures.** This page covers what Tellry is, how to install it, what happens to your data and how to work on the code.

## Features

| You can | In the guide |
|---|---|
| Hear any article, a selection, or everything from the sentence you click | [Read a page](https://jayjay181818.github.io/Tellry/guide/reading.html) |
| Follow along in the page or in a side panel, with sleep timers and a queue | [Read a page](https://jayjay181818.github.io/Tellry/guide/reading.html) |
| Use free voices that run in your browser, or cloud voices with your own key | [Choose a voice](https://jayjay181818.github.io/Tellry/guide/voices.html) |
| Listen without the internet, and keep all speech on your computer | [Listen offline](https://jayjay181818.github.io/Tellry/guide/offline.html) |
| Fix pronunciations, skip links or footnotes, and switch voices by language | [Change how it sounds](https://jayjay181818.github.io/Tellry/guide/sound.html) |
| Open PDF, EPUB, DOCX, Markdown, HTML and text files, and read scans with offline OCR | [Read documents](https://jayjay181818.github.io/Tellry/guide/documents.html) |
| Read Google Docs and Kindle Cloud Reader in place | [Google Docs and Kindle](https://jayjay181818.github.io/Tellry/guide/docs-and-kindle.html) |
| Hear the latest message in ChatGPT, Claude, Gemini or Discord | [Read chats](https://jayjay181818.github.io/Tellry/guide/chats.html) |
| Save an MP3 or an audiobook with chapters, after editing the text | [Save as audio](https://jayjay181818.github.io/Tellry/guide/save-audio.html), [Make an audiobook](https://jayjay181818.github.io/Tellry/guide/audiobooks.html) |
| See what paid voices cost and set a monthly limit | [Keys and costs](https://jayjay181818.github.io/Tellry/guide/keys-and-costs.html) |

The guide describes the latest release. Changes that aren't released yet are in the [changelog](CHANGELOG.md) under the version marked unreleased.

> Tellry is an independent project. It isn't affiliated with or endorsed by Amazon. Kindle is a
> trademark of Amazon.com, Inc. Tellry only reads pages you have open yourself, but automated use of
> Kindle Cloud Reader may be restricted by Amazon's terms. Check that your use complies with them.

### Voices

| | Engine | Notes |
|---|---|---|
| **Cloud** | OpenAI | `gpt-realtime-2.1-mini` and `gpt-realtime-2.1` (the current models, with style instructions); `gpt-4o-mini-tts` until OpenAI retires it on 6 January 2027 |
| | ElevenLabs | Eleven v4, v4 Turbo, v3, Multilingual v2 and Flash v2.5. The picker lists the voices available to your account. |
| | Google Gemini | The 30 built-in voices appear first. Use your Gemini key to browse Google's extended voice library. |
| | [OpenRouter](https://openrouter.ai) | One key for speech models from many providers |
| **In your browser** | Kokoro-82M | 8 voices in English |
| | Phonon 31M | 42 voices in English: 30 US and UK voices and 12 storybook characters |
| | Supertonic 2 | 10 voices in English, Spanish, French, Portuguese and Korean |
| | Piper | Popular [piper-voices](https://huggingface.co/rhasspy/piper-voices) in several languages |
| | Kitten TTS | Nano 0.8 has eight English voices. Kitten TTS 2 Nano supports eight languages and Mini supports 16, including Japanese. Set the model, language and weights in the voice chooser. |
| **Other** | Local server | An OpenAI-compatible `/v1/audio/speech` server such as [Kokoro-FastAPI](https://github.com/remsky/Kokoro-FastAPI). HTTPS is required except on localhost or loopback. |
| | System voices | Chrome can offer both local and online voices. |

### What the in-browser voices need

Models work offline once Chrome has cached their files. If Chrome cannot write its cache, a voice
can finish reading online and need another download later. This can happen on Windows with a long
Chrome profile path.

| Model | Download | Memory while reading |
|---|---|---|
| Kokoro-82M on CPU | 92.4 MB | about 700 MB |
| Kokoro-82M on WebGPU | 325.5 MB | about 1050 MB |
| Phonon 31M on CPU | 64.5 MB, and 0.3 MB for each voice you use | about 600 MB |
| Phonon 31M on WebGPU | the same files | about 800 MB |
| Supertonic 2 on CPU | 262.9 MB | about 950 MB |
| Supertonic 2 on WebGPU | 262.9 MB | about 800 MB |
| Piper, medium-quality voice | 63.2–63.5 MB | about 800 MB |
| Piper, high-quality voice | 113.9–120.8 MB | about 800 MB |
| Kitten TTS Nano 0.8, CPU | 27.7 MB, all 8 voices | about 500 MB |
| Kitten TTS 2 Nano, CPU | 10.4–17.5 MB at 4-bit, 18.9–26.0 MB at 8-bit | Varies by language and device |
| Kitten TTS 2 Mini, CPU | 48.5–56.6 MB at 4-bit, 83.8–91.9 MB at 8-bit | Varies by language and device |

Download sizes are the model files on Hugging Face. Memory is the peak in Chrome's Task Manager,
measured in Chromium on an M1 Pro reading a 12-paragraph article with the model already downloaded,
and rounded to 50 MB; expect some variation between machines. Phonon was measured on a Windows PC with
an NVIDIA graphics card instead, so its figures can't be compared closely with the others. Most of the
memory is the speech runtime. Phonon has its own and the other engines share one, which is why a small
Piper voice needs about as much as Kokoro.

Kokoro, Phonon and Supertonic use WebGPU when **Device** is **Auto** and the browser supports it, and
the CPU otherwise. On the CPU, Phonon uses up to three threads. The other voices use half of the
processor's logical cores, up to four threads. More threads would help some voices and leave less of
the computer for everything else.

## Install

Tellry requires Chrome 147 or newer.

Install [Tellry from the Chrome Web Store](https://chromewebstore.google.com/detail/oldghehkhfmajhkcldgidjecopckgjdl)
or load it as an unpacked extension using the steps below. Either download a release, which needs nothing else, or build it yourself. The voices
that run in your browser are downloaded by the extension itself, the first time you use them.

### 1a. Download a release

1. Download `tellry-<version>.zip` from the latest release on the
   [Releases page](https://github.com/jayjay181818/Tellry/releases).
2. Unzip it into a folder you'll keep, for example `Documents/Tellry`. That folder is the extension:
   the browser keeps reading from it.

A release marked **Pre-release** is experimental: it has the newest changes before they're
released for everyone, and may have problems the latest release doesn't.

Releases from 1.5.0 on are built by GitHub from this repository's code. To check a download, run
`gh attestation verify tellry-<version>.zip --repo jayjay181818/Tellry` with the
[GitHub CLI](https://cli.github.com), or compare its SHA-256 checksum with the release's
`SHA256SUMS.txt`.

Then load that folder, as in step 2.

### 1b. Or build the extension

You need [Node.js](https://nodejs.org) 24 or later and Git. Building takes about a minute, and most
of that is the first `npm ci` downloading the packages it builds from.

```sh
git clone https://github.com/jayjay181818/Tellry.git
cd Tellry
npm ci
npm run build
```

The first build also retrieves about 51 MB of pinned dictionary source archives from PyPI and
checks their hashes. Subsequent builds reuse the checked cache. The installed extension reads the
Japanese dictionary from its own files.

This creates a `dist` folder inside the `Tellry` folder. That folder is the extension. Load it where
it is: the browser keeps reading from that folder, and every rebuild replaces its contents.

### 2. Load it in the browser

1. Open the extensions page: `chrome://extensions` in Chrome, `edge://extensions` in Edge or
   `brave://extensions` in Brave.
2. Turn on **Developer mode** with the switch at the top right.
3. Choose **Load unpacked** and select the unzipped folder, or the `dist` folder if you built it.
4. Pin Tellry with the puzzle-piece icon, so it stays on the toolbar.
5. Open a page with text, click the Tellry icon, choose a voice engine, then **Read this page**.

Open **Settings → Shortcuts & help** to see the keyboard controls. Change Chrome shortcuts at `chrome://extensions/shortcuts`.

### Updating

An unpacked extension doesn't update itself. Tellry tells you when a new version is out: the
popup shows a line, and the settings page a notice with what's new and how to update. **Not now**
hides it until a newer version comes out. Under **Updates** in **Shortcuts & help** you can check
at once or turn the check off (see [Privacy](#privacy)). Experimental releases, marked
**Pre-release** on GitHub, aren't announced. See the [changelog](CHANGELOG.md) for what each
version changes.

- **From a release:** download the new zip and unzip it over the same folder, replacing its files.
- **From a build:** pull the changes and build again:

```sh
cd Tellry
git pull
npm ci
npm run build
```

Then open `chrome://extensions` and click the circular reload icon on Tellry's card. Settings
and remembered or passphrase-protected keys stay in your Chrome profile. Reloading clears keys
kept in session memory and locks passphrase-protected keys.
Keep the folder where it is, though. An unpacked extension is identified by its path, so moving or
renaming the folder makes the browser treat it as a different extension, without your settings.

Chrome may show a "Disable developer mode extensions" prompt when it starts. Choose **Cancel**
to keep Tellry loaded: it only works while developer mode is on.

## Privacy

- **Speech.** In-browser voices generate speech locally. Cloud providers, online system voices and custom servers receive the text they speak, including chats, emails, document text and OCR results. OpenRouter also forwards text to the model provider. This applies to speech prepared ahead of playback, queued pages, site-specific voices, backups and supported audio exports. For sensitive text, check your site and backup choices as well as your main voice.
- **Voice previews.** Tellry uses a fixed phrase or a recording. Free previews can still make network requests, including system voices Chrome marks “online”, ElevenLabs sample recordings and servers marked free. Tellry fetches sample recordings without your API key.
- **API keys.** In **Settings → API keys**, add, change or delete a key for each service or saved server. Keep keys on this device, keep them for the browser session, or protect them with a passphrase. Remember mode encrypts the keys together with a device key held by the extension. Anyone using the same unlocked Chrome profile can use a remembered voice. Passphrase mode requires the passphrase after a browser restart. Tellry uses each key only with its provider or server, including for authenticated voice lists, tests and speech requests.
- **Key recovery.** If remembered keys can't be read, choose **Try again** first. If access cannot be restored or you forgot a passphrase, resetting permanently removes all keys from this browser profile. Make sure you can re-enter or replace them before confirming. Your voices and other settings stay in place.
- **OCR and documents.** Tellry captures the visible tab for Kindle, image and screen-region OCR. It also recognises scanned PDFs and can use Google Docs canvas images for highlighting. Images stay on the device and are discarded after recognition. Reader view parses local files and pasted text locally. Web PDFs are fetched from the host site with its cookies. Tellry requests the open Google Doc’s plain text using the account signed in on that tab.
- **Side panel transcript & sleep timer.** The active reading's live sentence transcript and any running sleep timer stay in browser session memory (`chrome.storage.session`) only and clear when reading stops or Chrome closes. They are never included in backups or Chrome sync.
- **Model downloads.** The five in-browser engines fetch files at specific Hugging Face revisions. Tellry checks each file's size and SHA-256 against the values shipped with the extension before use, including files read from older caches.
- **Reading positions and queue.** For up to 200 pages, Tellry stores a page or book identifier, sentence fingerprint, position and time locally. Continue Listening can also include the page title, address and sentence count. The queue stores titles and addresses locally. You can remove entries in the side panel.
- **Reading data** is encrypted on this device. The queue, Library and saved documents, bookmarks, notes and recent positions use a key in your Chrome profile. Anyone controlling the whole profile can still read them. Library backup files can use a separate password. Incognito readings hide titles and disable queue access, saved player positions and audio exports.
- **Player placement.** Moving the player saves its position for that host name in local extension storage. Tellry keeps up to 100 such positions.
- **Usage counts**: for each day and voice, how much speech was made and heard and its estimated
  cost. They never include the text, the page or your voice settings, and they're never in a backup.
  They stay on this computer unless you share them: in a usage file you download, or through Chrome
  sync if you turn on **Also sync usage**, each with a name for the computer (Mac, Windows PC, or
  one you choose). Other computers' counts are kept apart from this computer's until you forget
  them.
- **Backups and Chrome sync.** A preference backup is a local file. Chrome sync is off by default. If enabled, it sends preferences such as voice names, speech instructions and pronunciation rules to Google. Saved server details and usage counts each require a separate choice. Saved server addresses omit usernames, passwords, query strings and fragments. Neither sync nor preference backups include reading or player positions, documents, the queue, transcripts or server cost labels. Sync also excludes per-site overrides, the active engine, backup voices, hardware choices, spending limits and permissions to spend. See the [data API](docs/data-api.md) for details.
- **API keys file.** Only when you ask for one, encrypted with your passphrase (PBKDF2 and AES-GCM).
  A saved server's key is imported only for a server at the address it was entered for.
- **API keys in Chrome sync.** Only when you put them there, each time, with sync on. They're
  encrypted on your computer first, exactly as a keys file is, with a passphrase of at least 12
  characters, so Chrome and Google hold only the encrypted copy. Another computer takes them with
  the same passphrase. A key changed later isn't sent until you put the keys in sync again.
  **Remove from Chrome sync**, or turning sync off and deleting the synced copy, removes them.
- **Error reports.** **Copy details** copies the report shown in the player. It includes the extension and browser versions, platform, engine and error category. Custom voice names, page content, URLs, keys and the server's response stay out of the copied report.
- **New versions.** A copy loaded unpacked (from a release zip or a build) asks GitHub for the
  newest release's version number about once a day, when you open the popup or the settings page,
  but not on the day it's installed or updated. GitHub sees your IP address and browser, as any
  website does. The request carries nothing else: no key, cookies or page address, and not Tellry's
  extension ID, which for an unpacked copy comes from the folder it's loaded from. It's sent from a
  sandboxed page, so Chrome names no extension as its origin. Tellry keeps, on this computer and never
  in a backup or in sync, when it last asked, the version that asked, the newest version found, and
  any version you put off with **Not now**. Turn it off with **Tell me when a new version is out** in
  **Shortcuts & help**, and nothing is asked unless you press **Check now**. A copy installed from a
  store updates itself and never asks.
- **Tellry has no analytics, accounts or speech servers of its own.** It does not sell data or use it for advertising. See the [privacy policy](https://jayjay181818.github.io/Tellry/privacy.html) for details.

## Model and voice lists

The **Model** dropdowns for OpenAI, ElevenLabs and Gemini, and the **Piper** voice list, come from
`src/models.json`. Each list maps an ID to the label shown in the dropdown:

```json
{ "openai": { "gpt-realtime-2.1-mini": "gpt-realtime-2.1-mini · newest, fast, lower cost" }, "piper": { "en_US-lessac-medium": "Lessac · US English, female" } }
```

The `local` section holds the download size and memory of each in-browser model, shown in voice settings:
per device (`wasm` for CPU, `webgpu`) for Kokoro, Phonon and Supertonic, and per voice for Piper. A Piper
voice added to the list needs an entry there too.

```json
{ "local": { "piper": { "en_US-lessac-medium": { "downloadMB": 63.2, "memoryMB": 800 } } } }
```

The `cost` section holds what each cloud model costs for a minute of speech, shown under the model in
the picker: the current price, then any later price with the date it starts. ElevenLabs bills the text
rather than the audio, so its prices also give `per1kCharacters`, the rate it bills per 1,000
characters. Its per-minute figure is ElevenLabs' own estimate, about 1,000 characters a minute, and
the picker shows the rate and that pace under it. Check the section against the providers' pricing
pages when you update the model lists.

```json
{ "cost": { "openai": { "gpt-realtime-2.1-mini": { "prices": [{ "perMinute": 0.024 }] } }, "elevenlabs": { "eleven_v4": { "prices": [{ "perMinute": 0.08, "per1kCharacters": 0.08 }], "estimated": true } } } }
```

A model that will shut down has its date in `SHUTS_DOWN` in `src/settings.js`. From that day the
picker leaves it out and a saved choice moves to the engine's default model.

- To make a permanent change, edit `src/models.json` and run `npm run build`.
- To make a quick change without rebuilding, edit `dist/models.json` and reload the extension. The next build overwrites this copy.

Use a direct HTTPS address for custom servers, including those on your home network. HTTP is allowed
only on this computer via `localhost`, `127.x.x.x` or `[::1]`. Redirects and addresses containing
usernames or passwords are rejected. Put any API key in the key field. If a saved HTTP address
points to another computer, change it to the server’s HTTPS endpoint before using it again.

A saved model that's missing from a list stays selectable. The local server's Model field takes any
name and suggests those from the server's `/v1/models`. Its Voice list has the names you type under
Voices, separated by commas, then any the server's `/v1/audio/voices` reports. Several servers, or
the same server with different models, can be saved and switched between with the **Server** list:
**Add server** copies the current one. **Test server**, on
the settings page, checks the server and plays a sample. To try the settings without a real server,
run `node scripts/mock-speech-server.mjs` and use `http://127.0.0.1:8880/v1`.

### Blends of voices on a local server

A blend of voices is one name in the Voices list, and servers write blends in one of two ways:

- [Kokoro-FastAPI](https://github.com/remsky/Kokoro-FastAPI) joins the voices with `+` and takes
  weights: `af_bella+af_sky`, or `af_bella(2)+af_sky` for twice as much of the first.
- Servers built on the Kokoro library, such as [LocalAI](https://localai.io), join them with commas
  and mix them evenly, so a voice named twice counts twice. Commas also separate the names in the
  Voices list, so put such a blend in square brackets or double quotes: `[af_bella,af_sky]` or
  `"af_bella,af_sky"`. The brackets or quotes aren't sent.

Once a blend is listed or chosen, **Voice blends** appears under Voice. Set it to how the server
joins voices, and Tellry rewrites a blend written the other way before sending it, keeping its
proportions (with commas, as closely as whole numbers allow): `af_bella(2)+af_sky` goes to LocalAI
as `af_bella,af_bella,af_sky`. Each saved server keeps its own setting. If a server turns a blend
down, **Test server** offers to try the other way and test again, and sets **Voice blends** only if
that works. The player's card says the server may write blends the other way and opens Voices in
Settings. A server's error 500 can also mean it's failing, so after one a backup voice still reads
on if you've set one, and its card says what to check. To try both kinds of server, run the mock
with `--blends comma` for LocalAI's way.

## Development

```sh
npm run watch          # rebuild the extension on changes
npm test               # test suite (Node's test runner + jsdom)
npm run test:browser   # after building, with CHROME_FOR_TESTING set or a cached Chrome for Testing
npm run site:preview   # preview the website and its guide (site/) at http://localhost:8000
```

The guide is Markdown in `site/guide/`, so you can edit a page on GitHub or here. `contents.json`
sets the order. The build stops at a broken link or a missing picture, and names the line. To
retake its pictures after changing a screen, run `node scripts/capture-guide.mjs`. When a version is
released, search `site/guide/` for the old and new version numbers (such as `4.8` and `4.9`): remove
the **New in** labels for what's now out, and update the notes that name a version.

The `scripts/smoke-*.mjs` files check the built extension in a real browser, for example
`node scripts/smoke-theme.mjs` after `npm run build`. They need
[Chrome for Testing](https://googlechromelabs.github.io/chrome-for-testing/): set
`CHROME_FOR_TESTING` to its executable.

After a rebuild, reload Tellry at `chrome://extensions`, then reload the tab you're testing on. See
[CONTRIBUTING.md](CONTRIBUTING.md) for guidelines.

### Releasing

1. Add a section for the new version to [CHANGELOG.md](CHANGELOG.md), headed `## <version> (<date>)`.
   For a version people should try before it becomes the usual download, head it
   `## <version> (<date>, experimental)`: the release is published as a pre-release, its notes
   say it's experimental, and GitHub keeps the previous release as the latest.
2. Commit that change first: `npm version` refuses to run with uncommitted changes.
3. Run `npm version <version>`. It updates `package.json` and `manifest.json`, commits, and tags
   `v<version>`.
4. Push the commit and the tag: `git push --follow-tags`.

Or through a pull request: on a `release/<version>` branch, run `npm version <version>
--no-git-tag-version`, edit the changelog, commit, and merge the pull request once its tests pass;
then tag the merge commit `v<version>` (`git tag -a v<version> -m "Tellry <version>"`) and push the tag.

The tag starts the Release workflow. It tests and packages the extension, then publishes the release
with the extension ZIP and a separate `tellry-espeak-source-<version>.tar.gz` containing the source
and build scripts for the engine under `dist/espeak/` (Tellry's only eSpeak NG, for English and the
other languages). The workflow rebuilds the engine and compares
both shipped files byte for byte. Each archive has a checksum in `SHA256SUMS.txt` and a provenance
attestation. Release notes come from the changelog. It stops if the tag, `package.json` and `manifest.json` disagree, or the changelog has no
section for the version. To check a release without publishing one, run the workflow by hand from
the Actions tab.

Chrome Web Store submission is a separate manual step. A GitHub release does not upload or submit
the extension to the store. Follow the [submission checklist](store-assets/STORE_SUBMISSION.md#manual-submission-checklist)
and include the [reviewer notes](store-assets/REVIEWER_NOTES.md).

After a submission through the Chrome Web Store workflow, the **Chrome Web Store review check**
workflow requests an hourly status check. It stays quiet while the review is pending. When
Google approves, stages, rejects or cancels the submission, it opens an issue labelled
`store-review` and assigned to the repository owner, then switches itself off until the next
submission. It only reads the store's status, and a failed read is never reported as a decision.
To check by hand, run it from the Actions tab. Manual runs are dry runs unless you untick
**dry run**.

[GitHub can delay scheduled runs](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule).
The maintainer of `jayjay181818/Tellry` can use a second timer on Windows. With Node.js and
an authenticated GitHub CLI installed, run `node scripts/cws-review-fallback.mjs` for a read-only
check. To install or refresh the timer, run `./scripts/install-review-fallback.ps1` in PowerShell 7.
Use `./scripts/install-review-fallback.ps1 -Remove` to unregister it.

While signed in and online, **Tellry - Chrome Web Store review fallback** checks GitHub every
15 minutes. If the monitor is active, no check is running or queued and there has been no
successful check in 55 minutes, it starts the same review workflow on `master` with reporting
enabled. Runs labelled **(dry run)** do not count. The task never enables a disabled monitor.
It uses a fixed copy in `%LOCALAPPDATA%\Tellry\ReviewMonitor` and your existing GitHub CLI
sign-in. No AI model or local store credentials are involved. GitHub's schedule continues while
the PC is offline. Check **Last Run Result** in Task Scheduler if the fallback stops working.

Found a bug or have an idea? Use **Settings → Shortcuts & help → Send feedback or report an issue**, or [open an issue on this fork](https://github.com/jayjay181818/Tellry/issues/new/choose).

### Architecture

Tellry is a Manifest V3 extension with no framework and no build-time code generation: plain ES
modules bundled by esbuild.

```mermaid
flowchart LR
  UI["Toolbar, side panel & settings<br/>(popup.html, sidepanel.html, options.html)"] -->|start, seek, pause, stop| BG
  KEYS["Shortcuts and<br/>context menu"] --> BG
  BG["background.js<br/>service worker"] <-->|sentences, playback events| CS
  subgraph TAB["The tab being read"]
    CS["content.js<br/>text, highlighting, player"]
  end
  BG <-->|speech requests, audio events| OFF["offscreen.js<br/>synthesizes and plays audio"]
  OFF --> LW["local-worker.js<br/>Kokoro, Phonon, Supertonic, Piper, Kitten"]
  OFF --> CLOUD[("Cloud speech APIs<br/>OpenAI, ElevenLabs, Gemini, OpenRouter")]
  OFF --> OCR["Tesseract OCR<br/>Kindle, scanned PDFs, images,<br/>screen regions, Docs canvas"]
```


**Design notes**

- Audio plays in an offscreen document, so a page's security policy can't block it, and cloud APIs are called from the extension's own origin.
- Each speech request carries a sequence number, so the page ignores events from requests it has already replaced.
- While reading, the page holds a connection to the background. Refreshing or closing the page stops playback.

## Licence

Tellry's own source files are released under the [MIT License](LICENSE), except
`src/phonemizer-port.js`, a port of GPL code, which is under the GPL, version 3 or later.

The built extension also includes third-party components under their own licences, including
**eSpeak NG (GPL-3.0-or-later)**, used for phonemes by Kokoro, Piper and Kitten TTS. Because
`dist/local-worker.js` combines GPL code with Tellry's, a built copy is redistributed under the GPL's
terms for those parts. See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for details, including the licences of models that
are downloaded at runtime.
