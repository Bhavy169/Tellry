# Tellry 4.9.0 verification

Tested on Windows with Chrome for Testing 155.0.8059.39 on 21 and 22 December 2026. The manifest differs from 4.8.0 in the version and the two cross-origin isolation keys described under [CPU threads](#cpu-threads). Permissions are unchanged. The tests use isolated profiles, synthetic documents and local speech. No paid speech service was used.

## Reproduce

Run `npm test`, `npm run build`, `npm run test:browser` and `npm run site`. The browser suite needs Chrome for Testing. The following additional playback check uses a downloaded model.

1. In a disposable profile, install Kitten TTS 2 Mini with English int8 weights and the Eleanor voice. Enable strict offline mode. Use 1× speed, a one-minute read-ahead target and 500 ms between table rows.
2. Select an HTML table with three columns and 36 data rows. Use a short header followed by build numbers, times and counts. Start reading the selection and pause during the first data row. Leave the side panel open.
3. Check that the ready time in the player and panel increases as audio is prepared. Only consecutive finished clips after the current clip count. The time can pass the target by the length of the final clip. The panel should update while paused without a reload.
4. Jump to the first cell of the tenth data row after it has been prepared. Confirm that playback starts there, the display reflects the new position and the buffer refills. Change the target to ten minutes during playback and check that generation continues without replaying the row.

## Observations

These timings were taken with one CPU thread, before the change under [CPU threads](#cpu-threads). With all four model files checked against their pinned hashes, the one-minute target produced 12 complete rows and 62.65 seconds of audio. The jump nine rows forward took 28 and 31 ms in two runs, measured from the request to the player’s start event. The first uncached row took 5.5–6.0 seconds from the end of the header, including the configured pause. These timings depend on the device. A larger target helps once audio has been generated. It cannot guarantee continuous playback when the model runs slower than the voice.

The settings survived reloads at desktop and narrow widths. Checked the floating player between 320 and 984 CSS pixels wide. Unit tests cover speed changes during generation, cancellations, queue order, wide rows, split sentences, pause boundaries, stale jumps, and the three-clip limit for remote services. Only the one-minute target was filled with a real model. Longer targets use simulated clip durations in automated tests.

## CPU threads

ONNX Runtime runs WebAssembly voices on one thread unless the page is cross-origin isolated. Earlier versions never asked for isolation, so every CPU voice used one thread. `cross_origin_embedder_policy: require-corp` and `cross_origin_opener_policy: same-origin` turn it on. The runtime then uses half of the logical cores, up to four. The package check fails if either key is removed, and `scripts/smoke-isolation.mjs` checks each extension page, the offscreen player and the voice worker.

Seconds of speech made per second on a 32-thread Windows desktop. One sentence, two runs each, after loading the model. Above 1× keeps ahead of playback at normal speed.

| Voice, on the CPU | One thread | Two threads | Four threads |
|---|---|---|---|
| Kitten TTS 2 Mini, int8 | 0.64–0.72× | 0.96–1.14× | 2.00–2.12× |
| Kokoro | 0.73–0.75× | 0.75–0.76× | 1.22–1.27× |
| Kitten TTS Nano 0.8 | 2.8–2.9× | 2.5× | 4.1–4.2× |
| Supertonic 2 | 3.9–4.2× | 5.9–6.1× | 13.4–13.7× |
| Piper, medium quality | 6.5–7.0× | 8.9–9.5× | 16.5–17.4× |

Two threads is what a computer with three or four logical cores would use. It was set by overriding the reported core count on the same desktop, so a real one will be slower. Two threads did not help Kokoro, and Kitten Nano was about a tenth slower than with one. Eight threads raised Kitten Mini to 2.8–2.9× and left Kokoro unchanged, so the runtime's limit of four was kept. Browser memory for Kitten Mini and Kokoro, sampled just after reading, was no higher with four threads than with one.

An eight-row, 24-cell table of unique text read through the player with Kitten Mini at 1× had 24.4 seconds of silence between its nine clips with one thread, and 3.1 seconds with four. After the first gap of 1.2 seconds, each was 278–289 ms, including the 250 ms row pause.

Isolation can block some content from other sites, so these were checked in the isolated build: image and scanned-PDF text recognition, PDFs and speech from servers that send no CORS or resource policy headers, the sandboxed update check, model downloads, audio export and Incognito. Kokoro and Supertonic also produced speech through WebGPU, using Chrome's software adapter. That confirms they work, not how fast they are on a graphics card.

## Graphics cards that won't start

A desktop whose graphics memory was full gave "Kokoro couldn't start". Chrome had offered the card, but ONNX Runtime couldn't create a device on it (`E_OUTOFMEMORY`), and a failed start isn't retried within the same worker. The card is now started before a model is downloaded for it. After a failure, the unanswered sentences move to a new worker for one more try, and then **Auto** uses the CPU until the worker is next unloaded.

`scripts/smoke-graphics-fallback.mjs` gives the real worker a stand-in card that refuses to start. The build before this change shows the reported error. This one reads from the CPU and downloads only the CPU model. It fetches 92 MB from Hugging Face, so it isn't part of the browser suite. A second stand-in, lost while the model was loading, also ended on the CPU.

On Chrome's software WebGPU adapter, Kokoro read a sentence, restarted the card when its device was destroyed, and moved to the CPU when that happened again. A physical graphics card failing in use wasn't tested.

## Comments under an article

**Skip comments** is on by default, for existing users too. It leaves out a part of the page only when its name says it holds comments and it contains some. `scripts/smoke-comments.mjs` checks the switch, the choice for one file in Save as audio, an audiobook with the comments put back, and reading aloud. Unit tests cover the discussion sites that are always read in full, and pages with little text besides their comments. Comments with no recognisable name, or in a frame from another site, aren't detected.

## Audiobooks without folder access

Issue [#79](https://github.com/jayjay181818/Tellry/issues/79) reports that choosing a folder fails at once in Brave, which turns the folder picker off by default. Tellry called the picker without checking that it exists. It now builds one file in private browser storage and offers it as a download.

`scripts/smoke-book-download.mjs` runs this in Chrome for Testing, with the picker removed and then with a picker that refuses. It closes Chrome during the second chapter and checks that the unfinished file is cleared and the first chapter isn't requested again. The finished ZIP is still listed after a restart, downloads with both chapters intact and playable, and is scheduled for deletion after seven days. The M4B downloads with its chapter markers. The ZIP also opened in PowerShell, File Explorer, tar and Python. Unit tests cover the 4 GB limit, low space, cancelling, and two pages open at once.

The same export was then run in Brave 1.101.67 on Windows, with its settings unchanged and a new profile. Its `showDirectoryPicker` is undefined. A ZIP and an M4B were each made, saved and checked. Brave always reports 2 GB of storage but accepted 2.3 GB, so Tellry shows free space as unknown there instead of refusing books over about ten hours.

The report came from Brave Origin in a Linux Flatpak, which was not tested. No ZIP near the 4 GB limit was made.

## Text a page doesn't show

Issue [#66](https://github.com/jayjay181818/Tellry/issues/66) asked for a text editor because text that wasn't visible on lesson pages was sent to the voice. 4.7.0 added the editor. The unseen text was still being read. On a public lesson page of the site named in the report, Tellry read the contents of every closed callout. The site closes them by setting a zero height, which `checkVisibility()` doesn't count as hidden.

Text is now left out when its box has no height or width and cuts off what doesn't fit, when it is positioned at least 5,000 pixels before the start of the page, and when its font size is zero. Icon font names and the "#" or "¶" link beside a heading are left out as well. This applies to playback, highlighting, selections and saved audio.

Six public pages from that site were compared before and after. Five were unchanged, including three whose folded answers were already left out. The sixth lost about 6,400 characters, all from closed callouts and one collapsed comment. Fifteen other public pages, including Wikipedia, MDN, GitHub, BBC News and GOV.UK, gave the same text apart from three GitHub table headings that take up no space on screen. `scripts/smoke-lesson.mjs` checks each rule in Chrome, along with text that must stay: an open callout, a gradient heading, a box shaped by its padding, a waiting carousel slide, text that sets its own size or position inside a box that has none, and sections that Chrome hasn't laid out yet.

Chrome postpones laying out sections marked `content-visibility: auto` until they are near the view, and can report no height for the boxes inside them. Nothing there is treated as folded, so a closed callout in such a section is still read until the page is scrolled near it. Transparent text is still read, because gradient headings and the text layers over scanned pages use it. Labels that are visible, such as the language name above a code block, are also still read. The reporter's paid lessons weren't available to test.
