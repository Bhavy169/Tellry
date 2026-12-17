# Tellry 4.5.1 verification

Tested on Windows with Chrome for Testing 155, temporary profiles and synthetic text. No Chrome Web Store changes.

## Reproduce

1. Run `npm ci --ignore-scripts`, `npm test`, `npm run build` and `npm run site`. The extension build includes the package check. Set `CHROME_FOR_TESTING` to the browser executable.
2. Run `node scripts/bench-listening.mjs dist`. A sample run navigated 30,000 sentences (181 chapters, 30.3 hours of estimated speech) in 40 ms including setup. Node process RSS at the end was 96.6 MB. The unpacked extension was 93,398,463 bytes. Opening Settings to the voice comparison selector took 376 ms with 2.25 MB of JS heap at that point. These are single-run measurements, not peak memory or time to first speech.
3. Run `node scripts/smoke-export-ui.mjs dist`. The test substitutes a private Chrome directory for the native folder chooser. It makes two MP3s via a loopback speech server, checks file names, tags and size, then resumes with no new synthesis requests. Separate tests exercise a changed price, conflicting files and multilingual routing.
4. Run `node scripts/smoke-<name>.mjs dist` for each of `reading-tools`, `reader`, `playback-pause` and `player`. These cover OCR, Reader and ordinary playback. Check the website and privacy page at 390 and 1280 px.
5. Run `node scripts/verify-kitten2.mjs <temporary-directory> --download --mini` and then repeat with `--languages` instead of `--mini`. These download hash-checked voice data and run local synthesis. All 16 Mini languages produced audio. These checks do not grade accents or transcription accuracy.

## Release review

The manifest diff from 4.3.0 changes only the version. The package scan checks executable sources, permissions, CSP, dependencies and readability. Daily listening totals are opt-in. The custom folder and cover file are user-selected. No new remote speech provider is introduced. Review the [Chrome Web Store policies](https://developer.chrome.com/docs/webstore/program-policies/policies) and reconcile the live dashboard declarations and published privacy page before a future submission.

Long-session checks use accelerated timing. A continuous multi-hour browser soak, actual OS folder permission dialogs and paid provider billing were not tested. If an audiobook stops mid-chapter, recheck the quote before resuming. Only finished matching files can be skipped.
