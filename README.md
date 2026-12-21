<div align="center">

<img src="icons/tellry.svg" width="88" height="88" alt="">

# Tellry

**Listen to web pages and documents with sentence highlighting.**

[Install](#install) · [Features](#features) · [Privacy](#privacy) · [Report an issue](https://github.com/jayjay181818/Tellry/issues/new/choose) · [Changelog](CHANGELOG.md) · [What this fork changes](FORK_CHANGES.md)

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

## Preview in the fork (4.9.0)

These changes are in the source build. Check the installed version before following these steps.

### Edit before exporting

Choose **Save as audio** in the popup, then **Preview and edit text**. Remove unwanted text or insert paragraph breaks. For a book, switch between chapters as you edit. The preview shows the extracted text before pronunciation rules. Chapter markers keep their original names. **Apply and update cost** recalculates the quote and clears any previous cost agreement.

Use **Find and replace** (Ctrl+F or ⌘F) to fix a name in the current chapter or across the book. The search treats punctuation literally. **Replace all** is one step in Undo and Redo. The original document stays unchanged. When you start, a cloud voice or your own speech server receives the text to speak, including your edits.

To keep edits across restarts, choose **Save draft** (Ctrl+S or ⌘S). Saving is optional. Tellry keeps one encrypted draft per source text and chapter selection in this Chrome profile. To resume, reopen the same text, select the same chapters and choose **Load draft**. Review the edits and apply them for a new quote. Undo history and cost approvals do not carry over.

Under **Saved drafts on this device**, you can copy edited text even if the original changed. Delete drafts there when you finish. They stay separate from sync, backups and temporary audio cleanup.

Tellry asks before you cancel unsaved changes, discard applied edits or close an export that still holds them. Chrome can also warn when you leave the settings tab. Save a draft before restarting Chrome. A crash or forced shutdown can bypass a warning.

![Chapter text editor for audio export](docs/export-editor.png)

### Make an audiobook

Open a document and choose **Save as audio** in the popup. Select **Numbered MP3s, one per chapter** or **One M4B audiobook with chapter markers**, enter the book title and author, and optionally pick a JPEG or PNG cover up to 2 MB. Choose a dedicated writable folder. A short document without chapters produces one track. Review the whole-book estimate, confirm any charges and press **Make audiobook**. Keep both tabs open.

An M4B uses the book title as its filename. Tellry prefers AAC. If your browser lacks an AAC encoder, it offers MP3 audio inside the M4B, which some players cannot read. Choose numbered MP3s if your player needs them. An M4B needs enough space to keep the encrypted clips for the whole book until the final file is saved. An interruption can leave an empty file that Tellry can reuse. Choose another title or folder if a nonempty M4B already exists.

New recovery clips use compressed 16-bit samples to save space. Uninterrupted exports use the original samples. A resumed book can reuse both the new clips and older full-precision clips.

**Disk** estimates the finished files and the extra temporary space Tellry needs. **Chrome** shows how much space the browser estimates is available for temporary files. Tellry checks again when you start. If the estimate is too low, free space and choose **Check space again**. Numbered MP3s can use less temporary space because each finished chapter releases its clips. Check your destination drive separately. If Chrome cannot report available space, Tellry displays a warning and lets you decide whether to proceed.

To resume, open the same source, load a saved draft or repeat any edits and choose the same folder, voice and metadata again. For numbered MP3s Tellry checks each track’s tags and length, skips matching tracks and stops on a conflicting nonempty file. It cannot detect every kind of audio corruption. For an unfinished chapter, Tellry reuses matching encrypted clips in this Chrome profile. Reopen the same source after a restart and choose the same folder again. Review the remaining price, time and space. A request interrupted before its audio was saved may already have been billed. Retrying it requires confirmation. Progress expires after seven inactive days. If a chapter’s temporary audio is damaged, choose **Delete progress for one chapter** after checking any charges. **Delete all audiobook progress** clears saved clips and retry warnings without deleting your finished files. Choose **Switch languages locally** to use your Kitten Mini preferences for this export independently of playback.

**If your browser can't open a folder**, Tellry makes one file instead: a ZIP of the numbered MP3s, or the M4B. Brave turns folder access off by default. The file is built in the browser's private storage, so it needs more temporary space. When it is ready, press **Save audiobook** under **Files**. It stays there after a restart until you delete it or seven days pass. Check that your download finished before deleting it. If a book stops early, reopen it with the same text, voice and details to reuse the finished clips. A ZIP can hold up to 4 GB, about 140 hours of audio. Choose M4B for anything longer.

![Single M4B export with author, cover and a free quote](docs/audiobook.png)

### Personalise listening

Under **Reading**, enable local language switching to use a separate Mini voice and name dictionary per language. Tellry uses language tags, then sentence detection with nearby text as a fallback. Very short sentences can be misidentified. Under **Voices and pronunciation by language**, type a sample and choose **Listen locally** before saving. English can optionally expand common titles, acronyms, dates like 2026-12-17 and numbers like 1,200.

Enable **Pause when another tab starts playing audio** to pause for music, videos or other tab sounds. Press Play to resume. Media keys depend on Chrome routing them to Tellry. Under **Voices → Offline voices**, filter saved downloads or open **Troubleshoot playback** to check storage, connectivity and verified voice packs without contacting a provider.


In **Voices**, compare two Kokoro or Supertonic voices on the same English passage. The default voice stays unchanged. In **Reading**, opt into daily listening totals, check Library progress or enable smart rewind. After ten seconds paused, regular article reading restarts the sentence. After a minute it goes back one more. Use **Shortcuts & help** to remap the in-page playback keys. In Reader, save appearance settings with a document’s speech preferences.

![Two in-browser voices in the comparison panel](docs/compare-voices.png)

## Features

### Voices

| | Engine | Notes |
|---|---|---|
| **Cloud** | OpenAI | `gpt-realtime-2.1-mini` and `gpt-realtime-2.1` (the current models, with style instructions); `gpt-4o-mini-tts` until OpenAI retires it on 6 January 2027 |
| | ElevenLabs | Eleven v4, v4 Turbo, v3, Multilingual v2 and Flash v2.5. The picker lists the voices available to your account. |
| | Google Gemini | The 30 built-in voices appear first. Use your Gemini key to browse Google's extended voice library. |
| | [OpenRouter](https://openrouter.ai) | One key for speech models from many providers |
| **In your browser** | Kokoro-82M | 8 voices in English |
| | Supertonic 2 | 10 voices in English, Spanish, French, Portuguese and Korean |
| | Piper | Popular [piper-voices](https://huggingface.co/rhasspy/piper-voices) in several languages |
| | Kitten TTS | Nano 0.8 has eight English voices. Kitten TTS 2 Nano supports eight languages and Mini supports 16, including Japanese. Set the model, language and weights in the voice chooser. |
| **Other** | Local server | An OpenAI-compatible `/v1/audio/speech` server such as [Kokoro-FastAPI](https://github.com/remsky/Kokoro-FastAPI). HTTPS is required except on localhost or loopback. |
| | System voices | Chrome can offer both local and online voices. |

Open the chooser from the toolbar popup, the player's voice button or **Settings → Voices**.
Search by name, language or accent. Available filters follow the voices listed for the engine.
Free previews can play automatically. Automatic previews for paid voices and servers with unknown
costs each have their own opt-in. A manual **Preview** on a paid voice can incur a charge.

In **Settings → Fallbacks**, add up to three backup voices in the order you want to try them.
If a voice fails, reading can continue at the same sentence. The player asks before sending
this reading to a backup system voice, speech server or cloud provider, including free ones.

### Keep speech on this device

In **Settings → Voices**, turn on **On-device only** to limit reading, previews, backups and
MP3 exports to Kokoro, Piper, Supertonic and Kitten. Tellry skips cloud, system and custom
server voices, including per-site choices. It temporarily uses Kokoro if your main voice is
unavailable. Switching the mode on leaves your saved choices intact. Switching it off during
reading pauses playback. Press Play when you're ready to use your saved voice again.

This switch stays on this device and is excluded from backups and sync. It cannot recall requests
already sent. Opening an online document, downloading a model, checking for updates and optional
settings sync can still use the network.

### Read a chat

Open Tellry in ChatGPT, Claude or Gemini and choose **Read latest reply**. On Discord, choose **Read latest message** or **Read unread messages**. Unread reading needs Discord's New divider and reads only messages loaded after it. Tellry cannot retrieve older messages that the site has removed from the page. You can assign the latest-message shortcut at `chrome://extensions/shortcuts`.

**Chat settings** apply to this site in this browser. Skip your own messages, code blocks, citations and reasoning independently. Discord may need your display name to identify your messages. Matching names can be ambiguous. The filters apply to normal reading, reader view and page exports. An explicit text selection still takes priority.

- **Read new replies automatically** is off by default and available on the three AI chat sites. Open Tellry on each visit, or grant access to that site for future visits. It watches the visible conversation while Tellry is idle, waits for generation indicators to clear and the text to settle, and skips replies received in the background. Unrecognised layouts or a long pause in streaming can affect detection. Turn it off in Chat settings. You can revoke site access in Chrome.
- Automatic reading uses an in-browser voice, with Kokoro if your chosen voice is remote. **Use different voices for each side** lets you pick two English Kokoro voices for conversation playback. Neither mode uses cloud backups. Manual reading without voice pairs, explicit selections, reader view and exports use your usual voice settings.

### Prepare voices for offline listening

Open **Settings → Voices → Offline voices**. Choose the voice or model you plan to use and
press **Download now**. Keep the tab open. Cancelling keeps completed files for a retry.
**Check files** rechecks saved files against their expected sizes and hashes without using
the network. **Ready offline** means the required files passed that check. Choose the matching
language and weights for Kitten 2, or the matching CPU or WebGPU version for Kokoro.
Choose **Use this voice** to switch to the downloaded pack. Downloading by itself leaves your voice unchanged. Chooser badges use the browser's cache inventory. Playback checks file integrity again.

**Strict offline** blocks automatic model downloads and repairs on this device. It still allows manual downloads. Turn on **On-device only** as well to block remote speech. Neither switch stops a download already in progress, or disconnects the whole extension. Available storage is an estimate. Connection warnings depend on what your browser reports.

The storage total counts model data, excluding browser overhead. Removing a voice preserves
files needed by other ready voices. **Remove all** clears the listed voice files together.
Already loaded models can keep playing until unloaded.

### What the in-browser voices need

Models work offline once Chrome has cached their files. If Chrome cannot write its cache, a voice
can finish reading online and need another download later. This can happen on Windows with a long
Chrome profile path. The memory figures below are peak measurements from Chrome's Task Manager.

Tellry unloads the model after five idle minutes. To change the delay, choose an in-browser voice
in the full settings page and use **Unload the voice model**. The downloaded files stay cached,
so the next passage can load the model again offline.

| Model | Download | Memory while reading |
|---|---|---|
| Kokoro-82M on CPU | 92.4 MB | about 700 MB |
| Kokoro-82M on WebGPU | 325.5 MB | about 1050 MB |
| Supertonic 2 on CPU | 262.9 MB | about 950 MB |
| Supertonic 2 on WebGPU | 262.9 MB | about 800 MB |
| Piper, medium-quality voice | 63.2–63.5 MB | about 800 MB |
| Piper, high-quality voice | 113.9–120.8 MB | about 800 MB |
| Kitten TTS Nano 0.8, CPU | 27.7 MB, all 8 voices | about 500 MB |
| Kitten TTS 2 Nano, CPU | 10.4–17.5 MB at 4-bit, 18.9–26.0 MB at 8-bit | Varies by language and device |
| Kitten TTS 2 Mini, CPU | 48.5–56.6 MB at 4-bit, 83.8–91.9 MB at 8-bit | Varies by language and device |

For Kitten TTS 2, each download covers the selected language and weights. The Mini's Japanese
dictionary comes with the extension. Existing Nano 0.8 selections keep their voice after upgrading.

Download sizes are the model files on Hugging Face. Memory was measured in Chromium on an M1 Pro,
reading a 12-paragraph article with the model already downloaded, and rounded to 50 MB; expect some
variation between machines. Most of it is the speech runtime the three engines share, which is why
a small Piper voice needs about as much as Kokoro. Kokoro and Supertonic use WebGPU when **Device** is
**Auto** and the browser supports it. Open **Settings → Voices** for the figures for your setup.

On the CPU, in-browser voices use half of the processor's logical cores, up to four threads. More
threads would help some voices and leave less of the computer for everything else.

### Reading

- **Find a setting.** Press `/` in Settings, type a topic and press Enter. Use the arrow keys to choose another result. Escape closes search.
- **Reading profiles.** Settings → Reading offers Audiobook, Study, Research and Speed reading. Apply a profile to change the speed, scrolling, highlights and skip rules together. Save up to 20 named profiles on this computer. Your voice and pronunciation dictionary stay the same. Undo restores the previous choices until you edit those settings or close the page.
- **Pronunciation dictionary.** In Settings → Listening, search either spelling, edit the rules and move them up or down. Rules run in order. Export all rules to JSON or review an import before appending it. The dictionary holds up to 200 rules.
- **Reader view.** Focus mode keeps the text and playback controls in view. Escape brings the toolbar back. When a document has no language tag, Tellry asks Chrome to identify the language from a short sample. A matching downloaded voice can be set as the default with one click.
- **PDF layout.** For PDFs with text, review the column order and skip repeated margins, small-print footnotes, bracketed citations or a reference section. These are estimates. Use Restore original if text goes missing. Applying changes stops playback and rebuilds the text for this view. Scans and very large layouts may have no layout controls.

- **Multilingual reading.** In Settings → Reading, enable switching and save a Kitten TTS 2 Mini voice and pronunciation dictionary per language. Tellry follows paragraph language tags, then checks the text locally and falls back to the document language for uncertain results. Unsupported languages use English. This mode overrides your usual playback voice and document voice, with no external speech fallback. Downloads can occur on first use unless Strict offline is enabled. Separate chat speakers and automatic replies keep their usual behaviour. Audio export has its own multilingual switch.
- **Article content.** In Settings → Reading, tell Tellry to speak row and column labels for simple HTML tables, skip marked footnotes and references, or skip repeated headings after the first occurrence. You can also include code blocks and readable formula text. These choices affect automatic web article reading, Reader view imports and page exports. Chat and PDF controls remain separate.
- **Table playback.** In-browser voices read up to four short cells from the same HTML table row together, with a pause between rows. This also works when you select part of a table. You can still follow the highlight and jump to individual cells. Long entries, automatic language switching and paragraph or chapter sleep timers keep the usual reading boundaries.
- **Read-ahead.** In **Settings → Reading → Read-ahead and pauses**, choose 1, 5 (default), 10 or 15 minutes for downloaded voices. The player and side panel show how much continuous audio is ready after the current clip at your speed. For example, **2:30 ready** means two and a half minutes of listening. A jump can reuse a finished clip. When you catch up, the next clips get priority over background work. Memory limits, short passages and changes of voice can shorten the buffer. Longer targets use more memory, CPU and battery. Cloud voices and custom servers keep their existing limits.
- **Pauses.** Choose how much silence to add between sentences, paragraphs and table rows during playback. The defaults are no extra sentence pause and 250 ms between paragraphs or rows. Breaks do not add together. A sentence pause makes shorter clips, which can increase requests to a paid service. Changing it takes effect as new clips start. Audio exports keep their own pacing.
- **Long readings.** Tellry recognises standalone chapter labels as well as headings. Long text without headings is split into roughly ten-minute parts at paragraph breaks. The side panel estimates time left in the chapter and document. In Save as audio, choose one chapter for a fresh quote and a numbered MP3. You can enable a five-second rewind when reopening a saved reading. System voices resume at a sentence boundary.
- **Document preferences.** In Reader view, save a voice, speed and pronunciation rules just for that document. These choices stay on this device and apply to playback in Reader view. Save as audio uses your regular voice and rules.
- **Side panel.** Open it from the popup or right-click menu. Click a sentence, find a phrase anywhere in the loaded reading or jump to a heading, EPUB chapter or PDF page. The transcript follows playback through long books. Time left and 10, 15 or 30 second jumps are estimates at your current speed. System voices jump to sentence boundaries.
- **Library.** Choose Save or add a named Bookmark during a full reading. Open Library → Saved items to see progress and estimated time left, group items into collections or search titles, bookmarks and notes. Choose Resume or a bookmark to reopen a saved read. If a page needs access or the passage has changed, check it and use the toolbar. Selections, screen captures and Kindle pages cannot be bookmarked.
- **Keep offline.** In Reader view you can choose to save the extracted text of a local document or paste in this Chrome profile. You can remove the copy under Manage item without losing bookmarks. Otherwise, reopen the file yourself or paste the same text with its original title. Your chosen voice still receives the text. Use a downloaded in-browser voice to listen offline.
- **Back up library.** The library holds up to 200 items and 500 bookmarks outside settings backups and sync. The separate backup includes titles, addresses, progress and notes. It excludes offline text and API keys. Password protection is on by default. Keep the password safe because Tellry cannot recover it. You can also choose plain JSON, which anyone with the file can read. Restore adds missing items only. Use a trusted file with up to 2 MiB of library data (up to 3 MiB for a protected file).
- **Recover a library.** An unreadable position affects only that item. Back up your notes before removing and re-saving it. If the whole library cannot be unlocked, try the original Chrome profile first. **Reset unreadable library** permanently removes the local library and offline copies after confirmation. You can then restore a backup and reopen the documents.
- **End of chapter.** The sleep timer pauses before the next heading, chapter or PDF page. Without a recognised break it pauses at the end of the loaded reading.
- **Follow words as they are spoken.** In Display, turn on word highlighting, choose colours, dim the surrounding text or add a reading ruler. Timing accuracy depends on the voice. Word highlighting, dimming and the ruler apply to page text; Kindle and Google Docs show a sentence highlight overlay on the page.
- **Theme colour.** In Display, choose green, teal, blue, purple, pink or graphite for Tellry's own controls, the player and the toolbar icon. The highlight colours are a separate choice.
- **Reader view, PDFs and local documents.** Choose **Open in reader view** from the popup to read web pages, text-based or scanned PDFs (with offline OCR), local **EPUB**, **DOCX**, **Markdown**, **HTML**, and **plain text** files (via file picker or drag-and-drop), or pasted text/Markdown. Adjust the font, size, spacing and line width under **Text**.
- **Chat and email.** On supported sites, Tellry looks for messages in the conversation. The popup can remind you when a voice may send messages to a provider. To hear only a passage, select it and choose **Read selection aloud**.
- **Offline OCR beyond Kindle.** Recognise text entirely on your computer from scanned PDFs, right-clicked images (**Read text in image**), or any drag-selected area of a tab (**Read screen region (OCR)**), with one-click handoff to Reader view.
- **Listening controls.** Under **Settings → Listening**, configure pronunciation and skip rules (with a live **Try it** preview; optionally skip URLs, citations, or parentheticals), a **sleep timer** (timed with optional gentle fade-out, end of paragraph, or end of page), and **per-site voice & speed overrides** from the popup or Settings.
- **Reading queue.** Use **Add to queue** in the popup to read several pages in order. Move or remove pages in the queue. It is saved on this computer.
- **Save an MP3.** Choose **Save as audio…** in the popup. Review the quote and press **Make the MP3**. A paid or unknown-cost voice requires your agreement. If the export stops after saving some clips, download that part and use **Quote the rest** to continue. System voices supply no audio file, and Kindle can only provide the page currently on screen. For MP3 export, use an article, Google Doc, or text-based document and a voice that returns audio.

- **Sentence highlighting**, without changing the page. The page scrolls to follow along.
- **Natural speech:** consecutive sentences are sent as one request, so the voice keeps its intonation. The first sentence is sent on its own, so speech starts quickly.
- **Play/pause, previous/next sentence**, and speed from 0.5× to 3× with pitch preserved.
- **Start anywhere:** Point and select capability. Select text and right-click → *Read aloud from here*.
- **Read just a selection:** Select text, then press *Read selection* in the toolbar popup or right-click → *Read selection aloud*. Tellry reads exactly what's highlighted, even outside the main article, and stops at its end.
- **Remember where I stopped** is optional. Turn it on or clear recent positions in Settings → Reading. Saved Library items keep their own progress. Automatic history skips reopening links with recognised access tokens.
- **Reading data** is encrypted on this device. The queue, Library and saved documents, bookmarks, notes and recent positions use a key in your Chrome profile. Anyone controlling the whole profile can still read them. Library backup files can use a separate password. Incognito readings hide titles and disable queue access, saved player positions and audio exports.
- **Online PDFs** need direct HTTPS links. Use the local file picker if the site redirects or requires an unsupported connection.
- **Jump to a paragraph** from the player's position bar or from the toolbar popup, even when another tab is in front. Previous and next still move by a sentence.
- **Move or minimise the player.** Click the move handle, or focus it and press Enter or Space, to choose the bottom centre or a corner. You can also drag the handle or move it with the arrow keys. Press Home or double-click the handle to forget this site's position. The player returns to your shared position from earlier versions, or to the bottom centre if you have none. The popup can also pause, resume and stop reading.
- **Kindle Cloud Reader:** reads book pages with on-device OCR and turns pages automatically ([details](#kindle-cloud-reader)).
- **Google Docs:** press **Read** on a document open in Docs to hear the document in place with in-editor canvas highlighting ([details](#google-docs)).

### Usage, spending and backups

- **Usage & spend** in the settings counts the speech each voice made and how much of it you heard,
  by day and voice, with a cost estimated from the prices Tellry ships. Previews a voice makes count
  too. Download the counts as CSV, or delete them.
- **A monthly spending limit**, off until you set one. When it's reached, Tellry can just warn you,
  stop paid voices, or switch to a free fallback voice. Reading, prefetching, paid backup voices and
  previews made by a paid voice all count towards it and stop with it. Set to stop or switch, it
  also holds back saved servers you haven't marked Free, as Tellry can't price them. If Tellry can't
  check the limit, it sends nothing to a paid voice. The figures are estimates from the prices in
  the extension; they can read low, never high.
- **What a saved server costs.** Tellry can't tell whether a server runs free on your own computer or
  is a paid service, so each saved server's **Cost** is yours to set in **Settings → Voices**:
  Unknown (the default), Free or Paid. Free holds only for the address it was set for. Change the
  address, here, in another tab, by a restore or through Chrome sync, and the server is Unknown
  again. A server you add starts Unknown, even as a copy of a free one.
- **Backups & sync**: download your preferences to a file and restore them on another computer, or
  keep them in step with Chrome sync, which is off until you turn it on. Saved servers go only when
  you choose. A restore never turns on paid previews, stops asking before a paid backup voice, or
  loosens your spending limit unless you tick the box that lists those changes. API keys go only
  encrypted with a passphrase you choose: in a separate file, or in Chrome sync when you put them
  there.
- **Usage on every computer**: download a usage file and merge it on your other computers, or turn
  on **Also sync usage**, and **Usage & spend** can show what you used on all of them. Each
  computer's counts are kept apart and added up only for showing. The spending limit still counts
  each computer alone.


## Install

Tellry 4.3.0 requires Chrome 147 or newer.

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
- **Model downloads.** The four in-browser engines fetch files at specific Hugging Face revisions. Tellry checks each file's size and SHA-256 against the values shipped with the extension before use, including files read from older caches.
- **Reading positions and queue.** For up to 200 pages, Tellry stores a page or book identifier, sentence fingerprint, position and time locally. Continue Listening can also include the page title, address and sentence count. The queue stores titles and addresses locally. You can remove entries in the side panel.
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

## Kindle Cloud Reader

Kindle Cloud Reader shows book pages as images rather than text, so on `read.amazon.com`, `.co.uk`, `.in`, `.de`, etc. Tellry runs
**OCR (text recognition) on the page you can see**, entirely on your computer, using Tesseract. It then reads the recognized text with your chosen voice.

- At the end of a page, Tellry presses Kindle's **Next page** button and keeps reading. It can turn the page slightly early, while the page's last sentence is still playing, so there's no pause. Both behaviours can be switched off in the settings.
- A sentence split across a page turn or a column break is spoken once, in full.
- Reading continues if the Kindle tab is hidden behind another window. If Kindle doesn't draw the next page while hidden, Tellry waits until the tab is visible again.
- Choose English, French, German, Spanish, Italian, Portuguese, Dutch or Japanese under Settings → Reading → Offline text recognition. All eight languages are included. Decorative fonts, very small text and illustrations reduce accuracy.

> Tellry is an independent project. It isn't affiliated with or endorsed by Amazon. Kindle is a
> trademark of Amazon.com, Inc. Tellry only reads pages you have open yourself, but automated use of
> Kindle Cloud Reader may be restricted by Amazon's terms. Check that your use complies with them.

## Google Docs

Docs draws a document on a canvas, so the page itself holds only Docs' menus. On a document open in
Docs, **Read** gets the document's text from Docs' own plain-text download, in that tab, as the
account signed in there, and reads that in place without saving a file.

- Play, pause, previous and next, the position bar, jumping to a paragraph and resuming where you
  stopped all work. Tellry skips list markers and comments it can recognise in the exported text.
- **In-editor canvas highlighting:** Tellry highlights the current sentence directly on the visible
  Google Docs canvas and scrolls smoothly with the editor (using Docs' annotated-canvas SVG runs
  when present, or local offline OCR on the visible canvas tile, requiring no extra permissions).
  You can also follow a live clickable sentence transcript in the **Side panel** or open the
  document in **Reader view** for full word highlighting.
- **Start from…** shows the document's paragraphs on the player's bar, and Tellry can't see text
  selected in Docs.
- A document you can't download, such as one whose owner turned downloading off, can't be read.
- If you open another tab of the document while it's being read, reading stops. Press Play to read
  the tab that's open.

## Model and voice lists

The **Model** dropdowns for OpenAI, ElevenLabs and Gemini, and the **Piper** voice list, come from
`src/models.json`. Each list maps an ID to the label shown in the dropdown:

```json
{ "openai": { "gpt-realtime-2.1-mini": "gpt-realtime-2.1-mini · newest, fast, lower cost" }, "piper": { "en_US-lessac-medium": "Lessac · US English, female" } }
```

The `local` section holds the download size and memory of each in-browser model, shown in voice settings:
per device (`wasm` for CPU, `webgpu`) for Kokoro and Supertonic, and per voice for Piper. A Piper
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
npm run site:preview   # preview the landing page (site/) at http://localhost:8000
```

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
  OFF --> LW["local-worker.js<br/>Kokoro, Supertonic, Piper, Kitten"]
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
