# Tellry — Chrome Web Store submission copy

## Store listing

**Category:** Productivity (Accessibility is also a reasonable alternative)

**Short description**

Read the current webpage aloud with natural AI or on-device voices, with sentence highlighting and resume.

**Detailed description** (plain text; paste as is)

```text
Tellry reads aloud while you follow the highlighted sentence on the page. Click the toolbar icon and choose Read this page, or select a passage to hear just that part. Tellry remembers where you stopped so you can pick up later.

Follow along at your own pace

Use the small player to pause, change speed or jump to another paragraph. Open the side panel to see a live transcript and click a sentence to hear it. You can also highlight individual words, dim surrounding text or turn on a reading ruler.

Read your documents

Open an article or a document in Reader view and adjust the font, spacing and line length. Tellry can recognise text in scanned pages on your computer. You can also listen to an open Google Doc without saving a separate file.

Choose how you listen

Start with a voice that runs in your browser. After a one-time model download, it works offline and the text stays on your device. You don’t need a Tellry account.

If you prefer a cloud voice, connect your own provider with an API key. The provider receives the text it reads and may charge for speech. You can check estimated spending and set a monthly limit in settings.

Listen later

Add pages to your queue to hear them in order. Tellry asks for site access when needed. With a supported voice, you can also save an article as an MP3. Tellry shows an estimate or tells you when the cost is unknown before you start.

Tellry is free and open source. It is an independent fork of Narro by swrdfish.

Privacy policy: https://jayjay181818.github.io/Tellry/privacy.html
Source code and licences: https://github.com/jayjay181818/Tellry/releases
```

## Assets to upload

- `tellry-promo-440x280.png` — required small promo tile (440×280).
- `tellry-reading-1280x800.png` — product screenshot 1 (1280×800): reading with sentence highlighting and the floating player.
- `tellry-voices-1280x800.png` — product screenshot 2 (1280×800): toolbar popup and voice choices.
- `tellry-sidepanel-1280x800.png` — product screenshot 3 (1280×800): Side Panel listening hub with live clickable transcript, queue, and Continue Listening.
- `tellry-reader-1280x800.png` — product screenshot 4 (1280×800): Reader view with Atkinson Hyperlegible, OpenDyslexic, paper tints, and local document support.
- `tellry-listening-1280x800.png` — product screenshot 5 (1280×800): Settings → Listening with pronunciation and skip rules and live spoken-text preview.
- `tellry-marquee-1400x560.png` — marquee promo tile (1400×560).
- `../icons/icon-128.png` — store icon (128×128).

## Privacy tab

**Single purpose**

Text-to-speech for web content and documents: Tellry reads aloud the page, selection, Google Doc, PDF, local document, OCR region/image, or queued pages the user chooses, with sentence highlighting, side panel transcript, playback controls and optional export of that speech to MP3.

**Permission justifications**

- `storage`: save voice and listening settings (including pronunciation/skip rules, sleep timer fade-out default, and local-only per-site speed/voice overrides by host name), locally stored API keys, playback state, session-only live transcript and active sleep timer, usage counts and up to 200 local reading positions (address, title, and sentence index only; suppressed in Incognito). `chrome.storage.sync` is used only after the user turns on Chrome sync: preferences (never per-site overrides), and, each only when chosen, usage counts and API keys encrypted with the user's passphrase.
- `alarms`: wake the service worker to pause reading when a user-set sleep timer expires, to retry a Chrome sync that failed, to send this computer's usage counts to Chrome sync at most every 15 minutes (only when chosen), to lock passphrase-protected API keys after the idle time the user sets, and to expire a saved MP3 cost quote after ten minutes.
- `activeTab`: access only the tab the user explicitly chooses to read, and take a screenshot of the visible tab (`tabs.captureVisibleTab`) only on user action — on Kindle Cloud Reader, or when the user invokes **Read screen region (OCR)** or **Read text in image** — so the text can be recognised on the device and the image discarded. On a Google Docs document, Tellry's script in that tab asks Docs for the open document's plain text (as Docs' own Download › Plain text) and reads same-origin canvas tiles locally for in-editor highlighting; no extra host permission is used for it.
- `scripting`: inject Tellry's reader, OCR region selector, and highlighting code into that user-selected tab, and into pages the user added to the reading queue.
- `offscreen`: play synthesized audio, run the on-device voice models, run bundled offline Tesseract OCR (Kindle pages, scanned PDFs, images, screen regions, and Google Docs canvas tiles), and encode MP3 exports in workers while the service worker is inactive.
- `tts`: offer Chrome's installed system voices.
- `contextMenus`: context-menu items to read the selection aloud, start reading from a point, open reader view, open Tellry's side panel, read text in a right-clicked image or drag-selected screen region (OCR), open a linked PDF, and add a page or link to the reading queue.
- `sidePanel`: display Tellry's persistent side panel listening hub (Now Playing controls, live clickable sentence transcript, reading queue, and Continue Listening for saved reading positions) when opened by the user from the popup or context menu.
- Optional host access: make speech requests only to the cloud voice provider selected by the user, or to a speech server at the address the user enters (on this computer or their own network). Optional access to other sites (`http://*/*`, `https://*/*`) is requested per site, only when the user adds a page to the reading queue that Tellry must open and read in the background, opens a PDF from a site in reader view, or points it at a server on their network. Each is requested only when the user chooses that engine or page. (On-device voice models download from Hugging Face, which needs no host permission.)

**Remote code**

Select **No, I am not using remote code**. All executable extension logic is packaged in the ZIP. Tellry downloads voice-model data from Hugging Face only after the user selects an on-device voice: ONNX weights and JSON or binary data, pinned by SHA-256 in model-pins.json and run by the bundled ONNX Runtime. No JavaScript or WebAssembly is downloaded. The GitHub update check (update-frame.html) is turned off whenever the manifest has an update_url, which every store install has.

**Data disclosure**

Tick three boxes: **Website content** (the page text Tellry reads, sent to a user-selected cloud speech provider when one is chosen), **Authentication information** (the user's own API key, sent only to that provider) and **Web history** (the addresses of up to 200 pages with a saved reading position, and of pages in the reading queue, kept on the computer only). The store's FAQ says data must be disclosed even when it is only stored or processed on the device. All are necessary for the read-aloud feature and never sold or used for anything else. Then tick the three certifications. Keep the dashboard disclosure consistent with the privacy policy. Personal communications is left unticked: a chat page read aloud at the user's request is treated as website content. API keys, reading positions and usage counts are stored locally; with Chrome sync on, preferences, and when chosen usage counts and passphrase-encrypted keys, go through the user's own Chrome sync. Tellry does not operate analytics, servers or an account service.

## Test instructions for reviewers

1. Install Tellry and open any ordinary article webpage.
2. Click the toolbar icon and choose **Read this page**. The default Kokoro voice may download its model on first use, then it reads and highlights the article.
3. Test with **System voices** for an immediate, network-free option.
4. Cloud providers require the reviewer's own API key; select an engine, grant the optional host permission prompt, enter a key, and click **Read this page**.
5. Select text, right-click, and choose **Read aloud from here** to test the context-menu flow.
6. Open **Side panel** from the popup (or right-click → **Open Tellry side panel**) while reading to verify the live clickable transcript, reading queue, and Continue Listening.
7. Open a public Google Doc and click **Read this document** in the popup to verify in-tab playback and on-canvas sentence highlighting without creating a file download.
8. Open **Reader view** from the popup and choose or drop a local EPUB, DOCX, Markdown, or PDF file (or paste text) to verify local parsing and playback.
9. Right-click a page and choose **Read screen region (OCR)** (or right-click an image → **Read text in image**) to test offline on-device OCR.
10. Open **Settings → Listening** to test pronunciation/skip rules (**Try it**), per-site speed/voice overrides, and sleep timer controls.
11. Right-click a page and choose **Add page to reading queue**, then play the queue from the popup: Chrome asks for access to that one site the first time.
12. Open a PDF link with **Open in reader view** from the context menu: Chrome asks for access to that site.
13. Kindle Cloud Reader support needs the reviewer's own Amazon account: open a book at read.amazon.com and press **Read this page**.

## Release checklist

- Upload `tellry-<version>.zip` from that version's GitHub release (https://github.com/jayjay181818/Tellry/releases), the file the release's checksum and attestation cover: check it with `gh attestation verify tellry-<version>.zip --repo jayjay181818/Tellry`. Upload it as it is, with no `key` in its manifest. (`npm run package` makes the same package from a checkout, but that copy isn't the one checked.)
- Publish the `site/` changes to GitHub Pages before submission so the privacy URL (https://jayjay181818.github.io/Tellry/privacy.html) is live.
- Confirm the package version and every listing claim match the uploaded ZIP.

## Automated Chrome Web Store updates (API v2)

Once the initial store item exists, every stable release can upload and submit to the Chrome Web Store hands-free via `.github/workflows/cws-publish.yml` and `scripts/cws-publish.mjs` (using the Chrome Web Store API v2 with Google Cloud Service Account auth, so credentials never expire like OAuth testing refresh tokens).

### One-time setup

Google's Chrome Web Store API cannot create a brand-new item from scratch; do these four steps once:

1. **Create the initial listing:** In the Chrome Web Store Developer Dashboard, upload `tellry-3.1.0.zip` (downloaded from https://github.com/jayjay181818/Tellry/releases/tag/v3.1.0), fill in the listing copy, screenshots, and Privacy tab above, and note your **Publisher ID** (from the dashboard Account page) and 32-character **Extension ID** (from the item URL).
2. **Create a Google Cloud Service Account:** In Google Cloud Console, enable the **Chrome Web Store API** (`chromewebstore.googleapis.com`), create a **Service Account** (no IAM roles needed), and create & download a JSON key for it.
3. **Link the Service Account to your publisher account:** In Chrome Web Store Developer Dashboard → **Account** → API access / Service Accounts, add that Service Account's email address as an authorized publisher.
4. **Save the three GitHub repository secrets** (then delete the local key file):

   ```bash
   gh secret set CWS_PUBLISHER_ID --repo jayjay181818/Tellry
   gh secret set CWS_EXTENSION_ID --repo jayjay181818/Tellry
   gh secret set CWS_SERVICE_ACCOUNT_JSON --repo jayjay181818/Tellry < service-account.json
   ```

   *(Legacy OAuth2 credentials `CWS_CLIENT_ID`, `CWS_CLIENT_SECRET`, and `CWS_REFRESH_TOKEN` are also supported as a fallback if you prefer OAuth over a Service Account.)*

### Hands-free publishing afterwards

- **Automatic on every release:** Pushing a stable `v*` tag runs `.github/workflows/release.yml`, which builds and attests `tellry-<version>.zip`, creates the GitHub Release, and calls `.github/workflows/cws-publish.yml` to verify both `SHA256SUMS.txt` and the GitHub build provenance attestation before uploading and submitting to Chrome Web Store (`DEFAULT_PUBLISH`). If CWS secrets are not set yet, the CWS job skips cleanly without failing the release.
- **On-demand via GitHub Actions:** Check live store status, upload a draft, publish an existing release tag, or run a staged percentage rollout anytime:

  ```bash
  gh workflow run cws-publish.yml --repo jayjay181818/Tellry -f mode=status
  gh workflow run cws-publish.yml --repo jayjay181818/Tellry -f tag=v3.1.0 -f mode=publish
  gh workflow run cws-publish.yml --repo jayjay181818/Tellry -f tag=v3.1.0 -f mode=upload-only
  ```

- **Local CLI:** Run `node scripts/cws-publish.mjs --help` for local dry-run, status, upload, cancel-pending, and publish options.
