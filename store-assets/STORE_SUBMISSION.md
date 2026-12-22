# Tellry 4.10.0 — Chrome Web Store submission guide

Text for the next submission. 4.10.0 includes everything in 4.9.0, which was not submitted. Neither asks for new permissions. The manifest adds `cross_origin_embedder_policy` and `cross_origin_opener_policy`, which let on-device voices use more than one CPU thread. Check the final ZIP and dashboard declarations before submitting. The [reviewer notes](REVIEWER_NOTES.md) include a test that needs no account or paid service.

## Store listing

**Category:** Productivity (Accessibility is also a reasonable alternative)

**Short description**

Read the current webpage aloud with natural AI or on-device voices, with sentence highlighting and resume.

**Detailed description** (plain text for the listing)

```text
Tellry reads text aloud and highlights the current sentence on supported pages. Click the toolbar icon and choose Read this page, or select a passage to hear just that part. You can choose to remember where you stopped. Tellry saves recent titles, addresses and positions on this device. Turn this off or clear history in Reading settings.

Follow along at your own pace

Use the small player to pause, change speed or jump to another paragraph. Open the side panel to see a live transcript and click a sentence to hear it. You can also highlight individual words, dim surrounding text or turn on a reading ruler.

Comments under an article are skipped when the page marks them clearly. Turn this off in Reading settings to hear them.

Read your documents

Open an article or a document in Reader view and adjust the font, spacing and line length. Tellry can recognise text in scanned pages on your computer. You can also listen to an open Google Doc without saving a separate file.

Choose how you listen

The default voice runs in your browser. Once the model is cached, it can read offline. You don’t need a Tellry account. Phonon adds 42 more English voices that run in your browser, using your graphics card when it can. Downloaded voices prepare audio ahead of you, and you choose how far. You can also add pauses between sentences, paragraphs and table rows.

You can also use a system voice, connect a cloud provider with your own API key, or choose a speech server. Online voices and servers receive the text they speak, including any messages or recognised text you ask them to read. Cloud providers may charge for speech. You can check estimated spending and set a monthly limit in settings.

On supported chat sites you can turn on automatic reading of new replies with on-device voices. Tellry asks before sharing a reading with a system voice, cloud service or speech server as a backup, even if it is free.

Listen later

Save a page in your library and pick up where you left off. When you open a local document in Reader view, you can choose to keep its text on this device.

Add pages to your queue to hear them in order. Tellry asks for site access when needed.

Optional Chrome sync can share preferences between your devices. Saved servers and usage counts are separate choices. Library items stay on this device.

Make an audiobook

With a supported voice, save a single MP3, a numbered MP3 for each chapter or one M4B audiobook with chapter markers. Add a title, author and cover to your audiobook. Tellry uses AAC for M4B when available. Otherwise it tells you before you start that the book will use MP3 audio, which some players cannot play. If your browser can’t save into a folder, Tellry gives you the finished book as a single file.

Find and replace a name across chapters, undo or redo edits and review the new estimate. Your source stays unchanged. Tellry tells you if the cost is unknown. When you start, an online voice or speech server receives the text to speak, including your edits.

Choose Save draft to keep edits encrypted in this Chrome profile. Load the draft after reopening the same text and chapter selection. If you stop partway through a book, use the same voice and folder. Tellry reuses matching audio and warns if retrying a request could cost you twice. Delete saved drafts and temporary audio separately without deleting finished files.

Tellry is free and open source. It is an independent fork of Narro by swrdfish.

Privacy policy: https://jayjay181818.github.io/Tellry/privacy.html
Source code and licences: https://github.com/jayjay181818/Tellry/releases
```

## Assets to upload

- `tellry-promo-440x280.png` — optional small promo tile (440×280).
- `tellry-reading-1280x800.png` — product screenshot 1 (1280×800): reading with sentence highlighting and the floating player.
- `tellry-voices-1280x800.png` — product screenshot 2 (1280×800): toolbar popup and voice choices.
- `tellry-sidepanel-1280x800.png` — product screenshot 3 (1280×800): Library with saved items and collections.
- `tellry-reader-1280x800.png` — product screenshot 4 (1280×800): Reader view with Atkinson Hyperlegible, OpenDyslexic, paper tints, and local document support.
- `tellry-listening-1280x800.png` — product screenshot 5 (1280×800): Settings → Listening with pronunciation and skip rules and live spoken-text preview.
- `tellry-marquee-1400x560.png` — marquee promo tile (1400×560).
- `../icons/icon-128.png` — store icon (128×128).

## Privacy tab

**Single purpose**

Tellry reads web pages, selections and documents aloud. Highlighting, the transcript, playback controls, queue and optional MP3 or M4B export help users follow and revisit the same material. Users can correct the text for narration without changing the source.

**Permission justifications**

- `storage` saves settings, usage counts, protected keys, Library metadata including collections, notes and bookmarks, and up to 200 optional reading positions. The encrypted queue and opt-in offline documents use extension IndexedDB. Reading state, the live transcript and sleep timer use session storage. Optional Chrome sync handles preferences and separately chosen data as described below.
- `alarms` wakes the worker for sleep timers, sync retries, optional usage sync, idle key locking and audio export quote expiry.
- `activeTab` grants temporary access to the chosen tab. For Kindle, image and screen-region OCR, Tellry captures the visible tab and processes the relevant area locally. In Google Docs it requests the open document’s plain text and uses local canvas data for highlighting.
- `scripting` injects the reader, OCR selector and highlighting into the selected tab or a queued page.
- `offscreen` supports audio playback, on-device speech, bundled OCR and audio encoding outside the service worker.
- `tts` offers Chrome system voices, including voices that run online.
- `contextMenus` provides reading, OCR, Reader view, queue and side panel actions.
- `sidePanel` shows playback controls, the live transcript, queue and saved positions beside the page.
- Optional host access lets Tellry contact a selected speech provider or custom server. The `http://*/*` and `https://*/*` patterns also cover sites users choose for automatic chat replies, background queue playback, reopening saved articles and fetching PDFs directly over HTTPS. Tellry requests access per site as needed. Custom speech servers require HTTPS except for localhost or loopback addresses. Model downloads from Hugging Face need no host grant.

**Remote code**

We recommend **No**. The ZIP contains the executable code, including WebAssembly, ONNX Runtime, the Phonon speech engine and OCR. In-browser voices fetch model data from Hugging Face and verify it against the bundled SHA-256 pins. Store installs skip the unpacked build’s GitHub version check.

**Data disclosure**

Review these six recommended categories against the package and [Chrome’s disclosure guidance](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq). Include data handled only on the device.

- **Website content** covers page and document text, selections, images captured for local OCR, recognised text, optional offline copies, edited narration and generated audio.
- **Personal communications** covers chats, emails and other messages a user asks Tellry to read, including via OCR.
- **Authentication information** covers API keys for the chosen providers and servers.
- **Personally identifiable information** covers the optional Discord name and device identifier or label for optional usage sharing.
- **Web history** covers saved page addresses and titles, queue entries, and host names for player placement and site preferences.
- **User activity** covers listening totals, optional usage sync and optional pause on tab audio.

In-browser speech and OCR run locally. Cloud voices, online system voices and custom servers receive speech text, including when used as backups. OpenRouter also forwards text to the model provider. OCR images stay local. Voice previews use sample material and may contact a provider.

Chrome sync is off by default. It can send preferences to Google, with saved server details and usage counts each optional. Keys require a separate, passphrase-encrypted upload. Reading positions, queue entries, transcripts and documents stay out of sync. Tellry has no analytics and does not sell data or use it for advertising.

Saved titles, URLs, progress, collections, bookmarks and notes stay local. Reader keeps extracted document text in IndexedDB only after confirmation. Optional Library backups use a separate password by default. Plain JSON requires confirmation. Both exclude offline text and API keys.

**Export data and retention**

- The open editor keeps unsaved edits in memory. Save draft encrypts the title, save time and changed chapters in this Chrome profile with a profile-local key. A text fingerprint and revision identify the draft. The user can view, copy and delete edits under Saved drafts on this device. Drafts remain until deleted or extension data is cleared. Applying edits creates a new quote, which can hold speech text in session storage for ten minutes. Starting an export sends speech text, including edits, to the selected cloud provider or server if one is used.
- Audiobook recovery uses encrypted clips, fingerprints and pending request markers in the current Chrome profile. Tellry clears temporary progress after verifying a numbered MP3 chapter or saving the complete M4B, or during cleanup after seven days of inactivity. **Delete all audiobook progress** clears saved clips and charge warnings. Drafts, quotes and temporary clips are excluded from preference backups and sync.
- When the browser can’t open a folder, the finished book waits in Tellry’s private browser storage, unencrypted, until the user deletes it under **Files** or seven days pass.
- Chrome's folder picker grants access to the chosen folder. Tellry checks matching numbered MP3s there before resuming. The user chooses the folder again on reopening. Finished files can include chapter names, title, author and cover art. Numbered MP3s also include a track fingerprint. Cover art stays local. Files remain until the user deletes them.

## Manual submission checklist

Publishing a GitHub release does not upload or submit anything to the Chrome Web Store.

1. Download `tellry-4.10.0.zip` and `SHA256SUMS.txt` from [GitHub Releases](https://github.com/jayjay181818/Tellry/releases). Compare the ZIP’s SHA-256 and run `gh attestation verify tellry-4.10.0.zip --repo jayjay181818/Tellry --signer-workflow jayjay181818/Tellry/.github/workflows/release.yml --source-ref refs/tags/v4.10.0`. Use the verified ZIP unchanged.
2. Check that the [public privacy policy](https://jayjay181818.github.io/Tellry/privacy.html) reflects the package. Review the listing, screenshots, permission justifications, disclosures and certifications together.
3. Upload the verified ZIP as a draft, include the [reviewer notes](REVIEWER_NOTES.md) and submit for review manually.

For a manual GitHub Actions run, the Chrome Web Store workflow defaults to `status`. Use the exact release tag for uploads. Choose `upload-only` to leave a draft. The `publish` and `staged` modes also submit for review.
