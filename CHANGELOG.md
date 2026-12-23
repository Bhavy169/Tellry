# Changelog

What changed in each version of Tellry, a fork of [Narro](https://github.com/swrdfish/Narro) (called Narro here up to 2.1.0). Versions up
to 1.3.1 are the original project's; see its releases for those. [FORK_CHANGES.md](FORK_CHANGES.md)
explains the fork's changes in more depth.

## 4.10.1 (unreleased)

- When Google asks Tellry to slow down a **Gemini** voice, Tellry waits up to a minute and then carries on reading. It used to stop and say "Gemini is out of credit". If you have a backup voice that can read at that moment, it takes over when the wait is longer than 10 seconds.
- Gemini's daily limit has its own message, which says when Google starts counting again. "Out of credit" is now only for an account that has run out, reached its spending cap or can't use the chosen model. Saved audio and voice previews explain both limits too.
- When any voice service limits how fast Tellry can ask for speech, the player says so instead of calling the service busy.
- **Settings → Voices** says that Google requires you to be 18 or over to use the Gemini API.
- OpenAI stops offering **gpt-4o-mini-tts** on 6 January 2027, and Tellry then uses gpt-realtime-2.1-mini, which costs more: about $0.024 a minute instead of $0.0144. If your voice uses the old model, the player now tells you, with the new price and any change of voice, until you close the note. **Settings → Voices** says so too.
- An API key you remove, replace or lock while Tellry is waiting to try a sentence again is no longer used for that sentence. Tellry asks again with the key you have now.
- A sentence you skip just as such a wait ends is no longer sent, so you don't pay for it. A sentence tried again after midnight counts towards the day and month it was last sent in.

## 4.10.0 (22 December 2026)

- Add **Phonon**, a fast English voice that runs in your browser. It has 42 voices: 30 US and UK voices and 12 storybook characters. Choose it in **Settings → Voices**. Kokoro is still the default.
- Phonon uses your graphics card when it can and the CPU otherwise. Both use the same 65 MB download, and each voice you use adds about 0.3 MB. It works offline after that.
- Phonon also works with **On-device only**, backup voices, **Compare voices** and **Save as audio**.

## 4.9.0 (22 December 2026)

- Downloaded voices use up to four CPU threads instead of one, so speech is ready sooner and playback waits less. In our tests on one PC, Kitten TTS 2 Mini went from slower than real time to about twice real time. The gain depends on the voice and your processor. No new permissions.
- The player and side panel show the listening time ready after the current clip at your chosen speed.
- Under **Settings → Reading**, prepare about 1, 5, 10 or 15 minutes of audio with a downloaded voice. The default is still 5 minutes. The buffer responds to speed changes while you listen.
- Set separate pauses between sentences, paragraphs and table rows. Short cells in a row still play together. Adding a sentence pause can increase the number of requests to a paid voice.
- Downloaded voices prioritise playback and the next few seconds of speech. After a gap, playback resumes as soon as the missing clip is ready.
- Make audiobooks in browsers that can't give Tellry a folder. Numbered MP3s come in one ZIP and an M4B is a single file, each with a **Save audiobook** button. An interrupted book can still reuse its finished clips. ([#79](https://github.com/jayjay181818/Tellry/issues/79))
- Leave out more text that a web page doesn't show, such as the answer in a closed callout or accordion. Open it first if you want it read. Icon names like "content_copy" and the "#" link beside a heading are left out too. ([#66](https://github.com/jayjay181818/Tellry/issues/66))
- Leave out the comments under an article. **Settings → Reading → Skip comments** is on from this version, for existing users too. Turn it off there to have comments read by default.
- **Save as audio** says when a page has comments, and lets you put them in or leave them out of one file without changing the setting.
- Only comments that a page marks clearly are skipped. Discussion sites such as Reddit, Hacker News, Stack Overflow, GitHub and Lemmy are still read in full. Select a comment to hear it, or choose **Read aloud from here** to carry on through the comments.
- Remove the stray "null" text from the details of a **One MP3** quote.
- Kokoro and Supertonic switch to the CPU when your graphics card won't start or stops while reading, instead of saying "Kokoro couldn't start". This applies when **Device** is **Auto**, the default. If you've chosen **WebGPU**, **Try again** now tries the graphics card afresh. Kokoro downloads its CPU version (92 MB) if you don't have it yet.
- The usage chart's scale no longer shows 90 seconds as "2 min" on days with little listening.
- The welcome page gives Kokoro's real download size and the keyboard shortcuts that work.

## 4.8.0 (21 December 2026)

- Downloaded voices read up to four short table cells together, with a natural pause between rows. You can still follow the highlight and jump to individual cells.
- Downloaded voices can prepare about five minutes of audio ahead at your listening speed. Jumps reuse finished audio when available. The buffer fills as your device generates speech.
- Add, change or delete individual keys in **Settings → API keys**. If Tellry can't read remembered keys, try again before resetting. A confirmed reset removes all saved keys from this browser profile and keeps your other settings.
- Find text in a chapter or across a book. Replace one match or all matches and undo or redo edits before applying them.
- Save an encrypted draft on this device. Reopen the same text and load it into the editor to review your changes and get a fresh estimate.
- Tellry warns before discarding unsaved edits. Saving stays optional.
- Check available temporary storage when reviewing an audiobook and again before starting. If Chrome reports too little space, you can free space and recheck without requesting speech.
- Use less disk space for unfinished audiobooks. New recovery clips use compressed 16-bit audio. Existing recovery clips and pending charge warnings still work.

## 4.7.0 (20 December 2026)

- Preview and edit the text of each chapter in **Save as audio**. Review the updated estimate before generating speech. Edits leave the source document unchanged.
- Save an audiobook as a single M4B with chapter markers, title, author and optional cover. Tellry shows whether the browser can encode AAC or will use MP3 audio.
- Reuse encrypted clips across chapters if the final M4B save is interrupted. Keep a copy of any edits to reproduce the same text after closing the export.

## 4.6.0 (18 December 2026)

- Resume a chapter after interruption, including a browser restart. Encrypted temporary audio stays on this device. Review the remaining cost, time and disk estimates. A possibly billed request needs separate confirmation to retry.
- Switch local languages sentence by sentence. Test pronunciations before saving, with optional English expansions for common titles, acronyms, dates and numbers.
- Reuse the loaded Kitten model when switching languages with the same weights.
- Handle separate media Play and Pause commands. Optionally pause when another tab becomes audible.
- Filter saved offline voices and check connectivity, storage and voice readiness in Settings.

## 4.5.1 (17 December 2026)

- Add a long-document benchmark and browser checks for narrow settings pages, tagged chapter files and resuming without duplicate requests.
- Keep speech rules consistent at chapter boundaries. Avoid retaining progress events for every completed audiobook track.

## 4.5.0 (unreleased)

- Smart rewind returns to a sentence boundary after a pause. Reassign in-page playback keys and compare two local voices on the same sample.
- Optionally track daily listening time on this device and check progress across your Library.
- Save Reader appearance alongside a document’s voice, speed and pronunciations.

## 4.4.0 (unreleased)

- Save a book as numbered MP3 chapters with title, author and optional cover art. Review a whole-book estimate before starting.
- Resume into the same folder to skip matching completed chapters. An incomplete chapter starts again and can incur charges again.
- Choose local multilingual voices separately for audio exports.

## 4.3.0 (unreleased)

- Choose what to hear in web articles. Add table headings to spoken values, skip notes and repeated headings, or include code and mathematical text.
- Improve PDF reading order for pages mixing full-width headings and columns. Keep more paragraph boundaries and join broken lines.
- Restore highlights when a dynamic article redraws during playback. Pause if the text has changed.

## 4.2.0 (unreleased)

- Switch voices by paragraph with optional on-device multilingual reading. Pick a Kitten TTS 2 Mini voice and pronunciation dictionary for each of 16 languages.
- Reader view keeps paragraph language tags. Offline OCR adds Italian, Portuguese, Dutch and Japanese.

## 4.1.0 (unreleased)

- Find chapters from headings and standalone chapter labels. Long readings without headings get numbered parts at paragraph breaks.
- See estimated time left in the current chapter and the whole reading in the side panel.
- Choose a single chapter in Save as audio for its own quote and numbered MP3.
- Optionally rewind about five seconds when returning to a saved reading.
- Remember a voice, speed and pronunciation rules for an individual document in Reader view.

## 4.0.1 (unreleased)

- Settings search puts an exact title first, including Reading speed.
- Scanned PDFs keep the language selected when OCR starts, even if you change the setting during a scan.
- Updated the version parser used to build the promotional video.

## 4.0.0 (16 December 2026)

- **Find a setting.** Press / in Settings, search by name or topic and press Enter to jump there. Arrow keys move through results.
- **Focus on the text.** Reader view can hide secondary controls while keeping playback and Exit focus mode available. Press Escape to return. A keyboard skip button goes straight to the article.
- **Reading profiles.** Apply Audiobook, Study, Research or Speed reading, or save up to 20 custom combinations on this device. Undo takes you back if the settings have not changed since.
- **Pronunciation dictionary.** Search, edit and reorder rules. Export them as JSON or preview an import before adding its entries.
- **Offline OCR in four languages.** Choose English, French, German or Spanish in Reading settings. Reader view can suggest a downloaded voice for the document language. It changes the default only when you ask.
- **Adjust a PDF in Reader view.** Repeated margins are hidden automatically when layout information is available. Change the reading order, optionally skip small-print footnotes, citations and references, or restore the original order.

- **Read two-column PDFs in order.** When a PDF places text across the page row by row, Tellry can now recognise aligned columns of prose and read down the left column before starting the right.

## 3.6.1 (15 December 2026)

- **Protect Library backups with a password.** Protection is on by default. You can still restore older plain JSON backups. Keep your password safe because Tellry cannot recover it.
- **Recover saved items.** A damaged position no longer blocks the rest of the Library. If the Library or queue cannot be unlocked, you can reset it separately after confirmation. Resetting the Library also deletes offline copies.
- **Keep the queue private.** Incognito windows cannot see or change the regular queue.
- **More reliable upgrades and seeking.** Tellry checks encrypted copies before replacing older data and combines rapid position updates while keeping the last passage.

### Also included from 3.6.0

- **Choose whether to remember pages.** The popup offers a choice before saving new listening history. Change it or clear all recent positions under Settings → Reading. Saved items and bookmarks stay in Library.
- **Private reading stays separate.** In Incognito, Tellry hides the title from media controls, leaves player placement temporary and turns off queue additions and audio exports.
- **Protected on this device.** Tellry encrypts recent positions, the queue, Library records and offline document copies. It upgrades older records in place.
- **Know where text goes.** Tellry asks before a backup system voice, cloud voice or custom server receives text for a reading, even if it is free. For online PDFs, use a direct HTTPS link or open a local copy.
- **Faster listening.** Long first passages can start while the next clip loads. The player skips unused waveform work, measures less during highlighting and saves progress without rewriting the whole Library.
- **Smaller download.** The PDF tools share their renderer and offline text recognition keeps all three CPU options without duplicate files.

### Also included from 3.5.0

- **Pick up a saved read.** Resume from the Library or open a bookmark directly. See progress and estimated time left at your last listening speed. Tellry checks the saved sentence before speaking and still needs access to a saved website.
- **Keep a document offline.** In Reader view, you can choose to keep the extracted text from a local file or paste on this device. Remove the copy at any time without losing bookmarks. For offline speech, use a downloaded voice.
- **Organise your library.** Group saved items into collections and search titles, bookmark names and notes. A separate library backup includes this information and reading progress. It excludes document text and leaves existing items alone when restored.

### Also included from 3.4.0

- **Find your place in a long read.** The side panel follows playback beyond the first 2,000 sentences. Search the loaded text or jump to a heading, EPUB chapter or PDF page. The sleep timer can pause at the next chapter break.
- **Listen at your pace.** See estimated elapsed time, time left and percentage read. Jump back or forward by about 10, 15 or 30 seconds.
- **Library** keeps your saved items and named bookmarks with optional notes on this device. Filter by favourite, unfinished or completed. Continue listening is still available inside Library.

### Also included from 3.3.0

- **Read latest reply** in ChatGPT, Claude and Gemini, or the latest message in Discord. Assign the shortcut in Chrome. On Discord, read from a visible New divider.
- **Chat settings** let you skip your messages, code blocks, citations and reasoning, or give each side its own English Kokoro voice. On supported AI sites you can opt into reading new replies automatically in the visible tab. Automatic reading and voice pairs use only in-browser voices.
- **Offline voices** show which packs are ready in the voice chooser. Check the download size, available space and guidance for your device, then use a downloaded voice directly. You can block automatic model downloads separately from restricting speech to this device.

### Also included from 3.2.0

- **Offline voices** in Settings → Voices lets you download voice files in advance, check them without a connection, repair damaged files and free up space. Tellry now warns when the browser cannot save a model during playback.
- **On-device only** keeps speech in this browser, including previews, site voices, backup voices and audio exports. It is off by default and stays on this device. Model downloads, opening online documents and optional settings sync still use the network.
- Pull requests now exercise playback, highlighting, document reading, OCR, server access and offline voice controls in Chrome.

### Also included from 3.1.2

- On supported chat and email sites, the popup explains when a voice or backup may send messages to a provider. The offline filter now lists only in-browser engines.
- Custom speech servers on other computers require HTTPS. HTTP still works on this computer through localhost or a loopback address.
- GitHub releases and Chrome Web Store submissions are separate. Store uploads require an explicit release tag.

## 3.1.1 (13 December 2026)

- **Chrome 147 or later is required.** PDF reading and offline OCR now use the modern
  PDF.js library. The PDF code ships unminified and no longer includes Internet Explorer workarounds.

- **Voices and spending.** Switching to a free voice respects the current site's settings. The
  picker shows the selected server and its cost, and checks both again before a preview. New
  clips check the latest spending limit. A backup chosen for one paragraph stops there.
- **Playback.** Pause and Stop take effect while Tellry loads a page, restores a position or
  starts a backup voice. Resuming stops previews and uses the voice you selected while paused.
  The sleep timer still pauses if a clip ends during the fade.
- **Queue and history.** The queue checks the page before reading. Gmail conversations keep
  separate places, and the side panel offers Resume for the matching paused reading. Incognito
  reading leaves ordinary history alone. Saved places also work more reliably across tabs,
  Google Docs and local files that share an opening passage.
- **Text and documents.** A finished selection stays out of later readings and exports.
  Tellry handles repeated chat sentences, multi-sentence asides, mixed text and scanned PDF
  pages, EPUB chapters with navigation links and keyboard page turns in Kindle.
- **Save as audio.** MP3s follow the same pronunciation and skip rules as playback.
  Cancelling during startup stops the pending job. Tellry can find an export after a lost
  reply and retry deleting an unfinished file.
- **Backups and sync.** Large backups use the same size check in both directions. Settings
  that exceed Chrome's sync quota stay on this computer and show as unsent. Removing synced
  keys also accounts for uploads already in progress.
- **Additional safeguards.** Retrying a failed selection stays within the selected text.
  Paid retries check the current limit again. If Tellry cannot confirm the policy, paid
  speech waits for a retry. Reader view stays off in Incognito so private text cannot
  replace a regular tab's document. Reading web pages in place is still available.
- **Recovery.** A failed first sync keeps local servers and their keys. You can retry
  removing synced keys after turning sync off, or deleting a temporary MP3 after reopening
  settings. Restoring a partial backup preserves omitted site voices.
- **Publishing.** The store helper checks the extension package, requested version and
  rollout settings before withdrawing an existing review.

## 3.1.0 (11 December 2026)

- **UI visual refresh across every surface**:
  - Refined shared surface tokens, borders, tactile shadows, `Geist` display headings, and cohesive green live-status indicators in both light and dark themes (keeping all six theme accent colours, WCAG 2.1 AA contrast, and `forced-colors` support).
  - Compacted the **toolbar popup** so every action, utility tool, reading queue, voice, speed, per-site bar, and sleep timer fits comfortably inside Chrome's 600 px popup height with zero scrolling — both idle and while reading — with zero layout shift.
  - Upgraded the **floating player** with a translucent frosted-glass surface, layered elevation, and a calmer tonal **Start from…** button so Play/Pause stays the unmistakable primary focal point.
  - Polished the **Side panel listening hub** (elevated Now Playing header, pill speed controls, subtle green **Following** indicator, smoother multi-line active transcript highlight, and elevated Continue Listening cards), **Settings** (sidebar hairline divider, elevated engine cards, cohesive green checkboxes and calmer row Delete controls under Listening), **Reader view** (frosted bar and dashed file dropzone), and **Welcome onboarding**.
- **Refreshed store assets & demo media**: Regenerated the silent demo video (`docs/demo.mp4`), posters, README screenshots, Open Graph preview, and Chrome Web Store artwork using the refreshed Tellry 3.1 UI.
- **Parser, OCR & document hardening**:
  - Inflates EPUB and DOCX ZIP entries through bounded backpressured 4 KB slices so oversized entries stop immediately before exceeding memory caps.
  - Bundled PDF.js's OpenJPEG and JBIG2 non-WASM decoder fallbacks (with licences) so JPEG 2000 and CCITT Group 4 scanned PDFs render reliably for offline OCR, and enforced canvas edge and pixel limits strictly before allocation.
  - Added PNG/JPEG header dimension probing and browser-side region cropping for high-DPI/8K screen OCR captures, single-use tab+URL-bound grants for screen-region OCR requests, and serialized Reader document session storage eviction.
  - Made Markdown link/image parsing linear-time, filtered Word hidden text (`w:vanish`) in DOCX files, preserved scientific/numeric superscripts (such as `10 m²`) in HTML and EPUB extraction, honoured UTF-16/UTF-8 BOMs for plain text files, added content-derived resume keys for pasted/local Reader documents, and fixed Google Docs canvas tile-budget accounting and repeated one-word sentence advancement.
- **Privacy, sync, speech rules & playback fixes**:
  - Kept per-site overrides local-only (never synced to Chrome sync) and gated backup restores that add paid or unknown-cost per-site voices behind explicit opt-in.
  - Stopped storing page sentence preview snippets in saved reading positions, suppressed position and session transcript persistence in Incognito tabs, and masked Incognito page titles as `"Private page"`.
  - Eliminated word-highlighting and progress drift when pronunciation or skip rules alter spoken text, and fixed whitespace handling next to closing quotes and apostrophes.
  - Added live speed controls and OCR source support in the Side panel, same-origin iframe `CSS.highlights` and injected styles, mid-fade sleep-timer renewal volume recovery, synchronous `chrome.sidePanel.open()` in Welcome onboarding, and protected an active reading tab's transcript/state from being overwritten by idle or pick-mode tabs.
- **Live multi-site extraction improvements**: Refined site rules and content filtering for cleaner reading across GitHub Issues/PRs, MDN, web.dev, Kubernetes docs, Ars Technica, DEV.to, TechCrunch, The Guardian, and Wikipedia references.

## 3.0.0 (10 December 2026)

- **Google Docs reading with in-editor highlighting**: Press **Read this document** while a Google Doc is open to hear it in the same tab without saving a file. Pause, resume, speed, and paragraph jumps work as usual, comments and list markers are skipped, and Google's download restrictions apply. Tellry now highlights the current sentence directly on the visible Docs canvas (using annotated SVG runs when present, or local offline OCR on the visible canvas tile with zero extra permissions) and scrolls smoothly with the editor. You can also follow along in the **Side panel** live transcript or open the document in **Reader view**.
- **Side panel listening hub**: Open Tellry's persistent Chrome side panel from the toolbar popup or the right-click menu (**Open Tellry side panel**). See Now Playing controls, follow a live clickable sentence transcript (click any sentence to jump straight there), manage your reading queue, and jump back into saved pages with **Continue listening**.
- **Broader website compatibility**: Reads text inside open Shadow DOM trees, slots, and same-origin iframes; adds site-aware rules for major newsrooms, Wikipedia, Substack, Medium, GitHub, Reddit, Notion, Gmail, Outlook, and documentation sites; automatically skips cookie banners, newsletter sign-up widgets, sticky headers, and share bars.
- **More file formats in Reader view**: Open local **EPUB**, **DOCX**, **Markdown**, **HTML**, and **plain text** files directly in Reader view (including drag-and-drop), or paste text or Markdown straight in with headings and structure preserved.
- **Offline OCR beyond Kindle**: Recognise text entirely on your computer with Tellry's bundled Tesseract engine (no network or CDN requests):
  - **Scanned PDFs**: PDFs without a text layer in Reader view offer local page-by-page OCR.
  - **Screen region OCR**: Choose **Read screen region (OCR)** from the popup or right-click menu, drag over any area of the tab, and hear it aloud or open it in Reader view.
  - **Image OCR**: Right-click any image on a page and choose **Read text in image**.
- **Listening controls** (**Settings → Listening**):
  - **Pronunciation & skip rules**: Replace words or acronyms before speech, optionally skip URLs, bracketed citations (`[1]`), or parentheticals, and preview changes live with **Try it** without altering the page.
  - **Sleep timer**: Pause or stop automatically after 5, 10, 15, 30, 45, or 60 minutes (with optional gentle fade-out and +5 min extend), or at the end of the current paragraph or page. Survives service-worker restarts.
  - **Per-site voice & speed overrides**: Save a custom speed or voice for individual sites from the popup or **Settings → Listening**, respecting host permissions, key locks, and spending limits.
  - **Global shortcuts**: Adds optional **Stop reading** and **Read selected text aloud** commands at `chrome://extensions/shortcuts`.
- **Accessibility, onboarding & performance**: WCAG 2.1 AA focus/contrast and Windows High Contrast (`forced-colors`) improvements across every surface, responsive 320 px floating player wrapping, dedicated Voice Previews controls in Settings, a Quick-start guide (**Settings → Shortcuts & help**), and explicit ONNX/Transformers session and tensor disposal when local voice models unload.
- **Reliability & security fixes**:
  - Pressing Play after pausing between paragraphs continues from the next clip instead of replaying the previous paragraph.
  - System voices (`chrome.tts`) clear Chrome's paused state before speaking a new sentence, preventing Play or jumping after a pause from stalling.
  - Closing or reloading a tab mid-synthesis no longer starts an extra un-stoppable (or billable) clip.
  - Raising your monthly spending limit mid-month resets warnings so each new limit gets its own 80% warning and limit-reached notice.
  - Chrome sync keeps non-syncable saved servers (such as addresses missing `http://`) instead of deleting them or spreading invalid edits to other computers, and backups report any left-out server.
  - Fixed an MV3 offscreen creation race when concurrent speech and OCR requests start together, and stopped paused tabs from reconnecting the MV3 keepalive port in an idle loop.

## 2.2.0 (7 December 2026)

- This fork is now **Tellry**, so it can be listed on the Chrome Web Store without being mistaken for the original Narro, which is listed there already. Updating a copy you already have keeps your settings, keys, usage and reading positions. A copy installed from the Chrome Web Store is a separate extension and starts empty: bring your data across with a backup and an API keys file (**Backups & sync**) and a usage file (**Usage & spend**). Release files are now `tellry-<version>.zip`.
- **Theme colour**: under **Display**, choose green, teal, blue, purple, pink or graphite for Tellry's buttons and switches, the player on the page, the reader view and the logo. The toolbar icon changes with it. Green is the default. The highlight colours for the sentence, paragraph and word are separate and stay as you set them. The colour is part of backups and of Chrome sync.
- **Usage & spend** can show what you used on all your computers. Download a usage file and merge it on another computer, which works in any Chromium browser, including ones without Chrome sync. Or turn on **Also sync usage** under **Backups & sync** to share counts through Chrome sync. Choose **All computers** or **This computer** to see either. Each computer's counts are kept apart and added up only for showing; the spending limit still counts each computer alone. Name this computer, and forget another, under **Other computers**.
- **API keys in Chrome sync**: put your keys in Chrome sync, encrypted on this computer with a passphrase of at least 12 characters, and take them on another computer with the same passphrase. Google holds only the encrypted copy. Nothing goes automatically: a key changed later is sent when you put the keys there again. Turning sync off and deleting the synced copy removes them too.
- Chrome sync only reaches copies of Tellry that share an extension ID: copies installed from the Chrome Web Store do, while copies loaded unpacked from different folders don't. Browsers without Google sync, such as Helium, keep synced data on the computer; use the usage and keys files there.
- Fixed: pressing Stop while the voice was getting ready could still send that sentence (possibly to a paid voice), and a stopped reading queue started its page once the page finished loading. Both now stay stopped.
- Fixed: on Chrome 116 to 123, cloud voices, the server test and voice lists failed before sending anything.
- Fixed: a saved server's key goes only to the address it's kept for, even if the server is changed while a sentence is being prepared.
- Fixed: turning sync off said this computer's usage was deleted from Chrome sync even when Chrome refused; it now says so and tries again. A usage copy dated in the future can no longer freeze another computer's counts. Deleting the synced copy also deletes every computer's usage and any keys put there.
- Hardened: only Tellry's own pages can drive its background audio page, player events and the reader view; Chrome sync storage is closed to page scripts.
- Downloaded backups, keys files and usage files are now named `tellry-…`. Files made before still import.
- The privacy policy now says that each cloud request carries that provider's key, that some system voices are online voices, that Kindle pages are captured as an image to recognise their text, and that PDFs are fetched with your cookies for their site.

## 2.1.0 (7 December 2026, experimental)

- Local servers: a name in square brackets or double quotes keeps its commas in the Voices list, so a blend for LocalAI and other servers built on the Kokoro library, such as `[af_heart,bf_emma]`, is one voice. `+` blends for Kokoro-FastAPI work as before.
- Each saved server has a **Voice blends** setting, shown once a blend is listed: send blends as written, joined with `+`, or joined with commas. Narro rewrites a blend written the other way and keeps its proportions.
- If a server turns a blend down, **Test server** offers to try the other way in one click, and sets **Voice blends** only if that works. The player says the server may write blends the other way and opens Voices in Settings. After an error 500, which a failing server gives too, a backup voice still reads on, and its card says what to check.
- Narro tells you when a new version is out. A copy loaded from a release zip or a build asks GitHub for the newest version number about once a day, when you open the popup or the settings page, though never on the day it's installed or updated. The popup shows a line and the settings page a notice, with what's new and how to update. **Not now** hides it until a newer version comes out. GitHub sees your IP address and browser, as any website does; Narro sends nothing else, not even its extension ID. Turn it off, or check at once, under **Updates** in **Shortcuts & help**. A copy installed from a store updates itself and never asks. Experimental releases aren't announced.
- **Send feedback or report an issue**, in **Shortcuts & help**, opens forms for a bug report or an idea, which ask for the details that help.

## 2.0.1 (5 December 2026)

- On Discord, ChatGPT, Claude and Gemini, automatic reading follows message text and skips unsent drafts, hidden copies and chat controls. Select text explicitly to read part of a draft.
- Sentence and word highlights follow the conversation when a site redraws a message. If the passage changes or disappears, Narro pauses so you can choose where to resume. Auto-scroll follows the text inside the message pane.

## 2.0.0 (3 December 2026)

- Follow each spoken word and choose colours for the word, sentence and paragraph. Use a reading ruler or dim the surrounding text. Word timing uses the voice's timing data where available and estimates it for other recorded speech.
- Open articles and text-based PDFs in reader view. Adjust the typeface, text size, line length and spacing. Atkinson Hyperlegible and OpenDyslexic are included. Open a PDF from a website or choose a file on your computer. Scans without a text layer and password-protected documents need a readable copy.
- Add pages to the reading queue, reorder them and play them in sequence. The queue stays on this device between browser sessions. You can grant site access for a skipped page and try it again.
- Choose **Save as audio…** in the popup to make an MP3. Review the quote before synthesis. Paid and unknown-cost voices ask for agreement. Each new clip is checked against the spending limit. If an export stops partway, you can save the finished portion and request a fresh quote for the rest.
- Backups and optional Chrome sync now include reading display preferences. Queue entries, documents, quotes and MP3s stay outside preference backups and sync.

## 1.9.0 (3 December 2026)

- The player names the fallback voice that is reading, including when fallback notices are turned off.
- **Usage & spend** in the settings counts the speech each voice made and how much you heard, by
  day and voice, with an estimated cost. Download the counts as CSV, or delete them. Previews a
  voice makes count too.
- Set a monthly spending limit. When it's reached, Narro can warn you, stop paid voices, or switch
  to a free fallback voice. Paid previews, prefetching and paid backup voices are held to the limit
  too, and a paid backup the limit would refuse is skipped rather than offered. Set to stop or
  switch, the limit holds back saved servers you haven't marked Free as well. If the limit can't
  be checked, nothing is sent to a paid voice, and the player says so with a way to retry.
- Set what a saved server costs: **Cost** in **Settings → Voices** is Unknown until you choose Free
  or Paid. Free holds only for the address it was set for; a changed address, whether edited, restored
  or synced, makes the server Unknown again. A server you add starts Unknown. The cost stays on this
  computer: backups and Chrome sync never carry it, and can't mark a server free.
- **Backups & sync**: download your preferences to a file and restore them, or keep them in step
  with Chrome sync. Saved servers go only when you choose. A restore leaves paid previews, asking
  before paid backups and your spending limit as they are unless you tick the box that lists those
  changes. Backup voices and anything that agrees to spend never sync.
- Export API keys to a file encrypted with a passphrase, and import them on another computer. A
  server's key goes only to a server at the address it was entered for.

## 1.8.0 (3 December 2026)

- Search voices from the popup, player or settings. Gemini's 30 built-in voices appear first,
  with Google's extended voice library available using your key. Filter by language and accent
  where the catalog provides them.
- Preview voices before choosing one. Free voices can preview automatically. Paid voices and
  local servers with unknown costs have separate opt-ins for automatic previews.
- Choose up to three fallback voices. When a voice fails, the player can continue at the same
  sentence and asks before using a paid or unknown-cost backup by default.
- Choose Kitten TTS 2 Nano in eight languages or Mini in 16. Both offer 4-bit and 8-bit weights.
  Mini reads Japanese using a dictionary bundled with the extension. Existing Nano 0.8 voices
  stay available. Non-English Piper voices use the multilingual phonemizer too.
- English in-browser voices now get their pronunciations from the same eSpeak NG as the other
  languages, whose exact source ships with each release. British English is unchanged. US English
  says the vowel in words like "four", "more" and "board" as in "horse", as current eSpeak NG does.
- English playback with Kokoro, Piper and Kitten Nano 0.8 works on Chrome 116 again. The old
  pronunciation library could leave these voices waiting for audio. Kitten TTS 2 also benefits
  when it encounters a word outside its dictionary.
- Pausing as audio starts or resumes keeps your place. Resuming uses the existing clip.
  Opening the popup during a seek shows the latest reading position.
- Pressing **Lock now** while a vault setting is being saved locks the keys when that save finishes.
- Supertonic and Piper preview the chosen language. The chooser names the Kitten model alongside
  its voice.

The extension is the `narro-1.8.0.zip` download. The separate
`narro-espeak-source-1.8.0.tar.gz` archive contains the source and build scripts for the bundled
pronunciation engine. Both downloads have SHA-256 checksums and GitHub build attestations.

## 1.7.0 (3 December 2026)

- If you change voices or switch saved servers while Chrome is asking for access, granting the
  earlier request no longer switches you back.
- The on-page player can be dragged or moved with the arrow keys from its handle. Pressing the
  handle opens **Position**, to put it at the bottom centre or in a corner, where it stays when the
  window changes size. Its place is saved immediately for each host name, including when you leave
  the page straight after a move. Double-click or Home forgets it for that site. It can be minimised to a play
  button that shows how much has been read.
- A position bar under the player is split into the page's paragraphs, for web pages, selections
  and Kindle. Clicking a part, or moving along it with the arrow keys and pressing Enter, reads from
  the start of that paragraph. Previous and next still step one sentence. The popup can jump to a
  paragraph too.
- When a voice fails, a card says what happened and offers what can be done: try again, open the
  settings, or switch to a free voice that runs on this computer. **Copy details** copies a short
  bug report of known facts only (Narro and Chrome versions, the engine, a listed model or voice,
  the kind of problem and HTTP status). It never includes keys, addresses, server messages, saved
  names or what you're reading.
- A new popup for reading: read the page or just the selection (with its word count and reading
  time), pause, stop, jump to the start of any paragraph, and change the voice, its model, the
  saved server and the speed. When something stops a voice (no key, locked keys, access Chrome
  hasn't given), the popup says so and offers the way out.
- A full settings page in a tab, with sections for Voices, Reading, API keys and Shortcuts & help.
  Voice engines are cards that say what each costs (from the chosen model's price, and for
  ElevenLabs its rate per 1,000 characters), whether it works offline and what it downloads; a
  local server's cost is shown as unknown. The arrow keys move between the cards and Space or Enter
  chooses one, so looking never asks Chrome for access. API keys lists every saved key, without
  showing it, with Delete. Feedback now goes to the fork's issues.

## 1.6.0 (3 December 2026)

- Pin the downloads for Kokoro, Supertonic, Piper and Kitten to specific revisions. Narro checks
  each file against its bundled SHA-256 before loading it, including previously cached files.
- Release the in-browser model after five idle minutes. The full settings page lets you change
  the delay or keep the model loaded. The next passage uses the cached model files.
- Add Eleven v4 and Eleven v4 Turbo. The picker shows their rates of $0.08 and $0.04 per
  1,000 characters alongside estimates per minute based on 1,000 characters of narration.
  Prices and scheduled changes wrap in the picker. Existing Turbo v2.5 selections move to Flash v2.5.
- The picker updates prices and removes retired models at local midnight or when settings reopen
  after sleep. It keeps the dropdown open and preserves edits in progress.
- Move provider and saved-server keys out of speech preferences. Keys can be remembered on this
  device, kept for one browser session, or encrypted with a passphrase.
- The project website directs readers to the fork's release ZIP and explains unpacked installation.
  The site no longer loads the original project's analytics.

## 1.5.0 (1 December 2026)

### Added

- **Local server: saved servers.** Save several servers, or the same server with different models,
  each with its own name, voice list and chosen voice, and switch between them from the popup's
  **Server** list. Set them up on the settings page with **Add server** and **Delete**.
- **Local server: servers on other computers.** The server can be on another computer on your
  network, or at an https:// address. Chrome asks once for access to its address.
- **Local server: Test server**, on the settings page. It checks the server answers, has it speak a
  sentence and plays it, or shows the server's own error, such as an unknown voice.

### Fixed

- Saved settings can no longer reach the built-in object prototypes (found by CodeQL), and a retry
  never waits more than 10 seconds, whatever a server asks for.
- Dependencies with security alerts updated: `puppeteer-core` 25, and `sharp` and `tar` overridden to
  fixed versions. None of them is part of the built extension.

### Changed

- Releases are built by GitHub from the repository's code, with a checksum file and a provenance
  attestation, and their notes come from this changelog.

## 1.4.0 (1 December 2026)

The first release of this fork.

### Added

- **Read just the selection.** Select text, then press **Read selection** in the toolbar popup (the
  main button changes when text is selected) or right-click → **Read selection aloud**. Narro reads
  exactly what's highlighted, even outside the main article, stops at its end, and leaves the
  page's saved position alone.
- **The 2026 speech models.** OpenAI's `gpt-realtime-2.1-mini` (the new default) and
  `gpt-realtime-2.1`, and Google's Gemini 3.8 Flash TTS and Flash-Lite TTS.
- **Cost per minute in the model picker**, with the date each later price starts.
- **Models retire on schedule.** A model past its shutdown date leaves the picker, and a saved choice
  moves to its replacement. `tts-1` and `tts-1-hd` move to `gpt-realtime-2.1-mini`, and
  `gpt-4o-mini-tts` goes on 6 January 2027.
- **Local server: your own voice names.** A Voices field takes the names your server accepts,
  separated by commas (a blend such as `af_bella+af_sky` counts as one), and Voice is now a dropdown
  of those and any the server reports. Model is a text box, so any model name can be entered.

### Changed

- **The Realtime models read a whole paragraph per request,** up to 1,000 characters, so a paragraph
  is spoken as one thought. Longer paragraphs are split at sentence ends into parts of about equal
  length. Other voices keep requests of up to four sentences or 400 characters.
- **New default voices:** Leda for Gemini 3.8 Flash TTS (the Gemini engine and OpenRouter), and marin
  for the OpenAI Realtime models. A voice you've already chosen is kept.
- **Local server:**
  - Voice and model lookups send the API key when one is set, and give up after 5 seconds.
  - Error messages show the server's own text, such as an unknown voice.
  - Editing the voice list or an API key no longer restarts the sentence being read.
- **Install from an unpacked build.** This fork isn't on the Chrome Web Store. See
  [Install](README.md#install).

### Fixed

- **OpenAI Realtime stopped after the first passage** with "Ephemeral token already used". Each
  session now gets its own temporary key, as OpenAI requires.
- **The popup's settings were off-centre and cut off on the right** when a long model name was
  chosen.
- **The build wrote broken paths on Windows.**

### Removed

- **OpenAI's GPT-Live models.** For reading aloud they were slower, dearer and less exact than the
  Realtime models. A saved GPT-Live choice moves to `gpt-realtime-2.1-mini`. See
  [FORK_CHANGES.md](FORK_CHANGES.md#gpt-live-not-offered).
