# Tellry 4.8.0 verification

Tested the local source build on 20 December 2026 with Chrome for Testing 155.0.8059.39 on Windows. Browser tests used isolated profiles, synthetic documents and loopback speech. No paid speech service was used. The extension manifest differs from 4.7.0 only in its version.

## Editor and draft recovery

Run `npm test`, `npm run build`, `npm run test:browser` and `npm run site`. The browser suite includes `node scripts/smoke-export-drafts.mjs dist`. Set `TELLRY_DRAFT_SHOTS` to a local output directory to capture the [editor](export-editor.png), the narrow view and the saved edits.

- Checked case-sensitive search and replacement in one chapter. Replacing both occurrences across chapters took one Undo and Redo. A single replacement containing the search term advances past the inserted text. Unit tests cover literal punctuation, dollar signs, size limits and a replacement that would empty a chapter.
- Confirmed there was no draft before explicit saving. Ctrl+S wrote one encrypted record to extension IndexedDB. Inspected the raw record and local and sync settings for the edited phrase. The record contains a source fingerprint, revision and encrypted payload. Drafts are separate from preference and Library backups.
- Closed Chrome and reopened the same text. The original appeared first. Loading the draft was reversible. Applying required a new estimate and agreement before loopback speech received either edit. The source stayed unchanged.
- Changed the source and checked that Load draft was unavailable. Viewed the previous edits under Saved drafts on this device, confirmed deletion and verified removal from IndexedDB. Unit tests cover concurrent updates, storage failure, unreadable records and a record moved to the wrong source.
- Reviewed light and dark layouts at 1,220 and 390 CSS pixels. The test checks that the editor fits without horizontal scrolling.
- Declined Chrome’s real leave-page prompt in a disposable profile and declined the editor’s discard confirmation. Both kept the unsaved text. Undo back to the original or a completed save cleared the warning. Tests also cover delayed and failed saves, deletion of the saved copy, cancelling during permission and discarding already applied edits.

## Edited M4B recovery and storage

Run `node scripts/smoke-draft-book.mjs dist` after building, or use the browser suite. Repeat with `TELLRY_NO_AAC=1` for MP3 inside M4B. The test replaces the native folder picker with a real directory in the disposable Chrome profile. It makes no requests to paid services.

1. Replace a word across two chapters, explicitly save the draft, apply it and accept the cost warning. Simulate a drop in available Chrome storage before Start. The test verifies that no file was created and no speech was requested. Restore space, recheck and renew consent.
2. Shut down Chrome after writing the first chapter to the incomplete M4B. Restart with the same profile, load the edited draft and apply it. Two clips are reusable and two still require consent.
3. Shut down a second time after writing the final movie index but before closing the output. Restart, reload the same draft and finish from all four saved clips. Each clip reached the loopback server once across the three sessions. Both chapter markers survived, and temporary clips were removed. Chrome decoded the AAC result. The forced fallback test checks the container and request counts.

Both interruptions were between speech requests. The separate restart test interrupts a request in flight. That case can still incur a second charge if the user explicitly agrees to retry.

The Chrome estimate covers the extra recovery clips and the current encoded chapter. The M4B streams to the selected folder. Existing clips are already included in Chrome’s reported usage. Tests cover low space at review and at Start, stale responses and unavailable estimates. No space is reserved. The estimate cannot guarantee free space on the chosen drive or account for later writes by other applications.

## Upgrades and interrupted exports

Used the [4.7.0 release](https://github.com/jayjay181818/Tellry/releases/tag/v4.7.0) after checking the SHA-256 digest and GitHub build attestation. Unpack the ZIP into a separate folder and run the following from the source root.

```sh
node scripts/smoke-upgrade.mjs dist path/to/unpacked-4.7.0
node scripts/smoke-book-restart.mjs dist
node scripts/smoke-export-ui.mjs dist
```

The direct upgrade retained the finished first chapter, reused a saved clip in the second and required separate confirmation to retry an interrupted request. Settings, queued reading, encrypted reading position and offline Library text survived. The restart test also verified recovery of a newly saved clip. The export test passed both with AAC and with `TELLRY_NO_AAC=1` to force the MP3 fallback.

Tests mix a 4.7.0 floating-point clip with a new compact clip in the same chapter. They check replay, duration, actual encrypted file sizes and refusal of changed metadata. New clips use 16-bit samples with a per-clip scale to accommodate peaks. The original samples feed the first encoding. A resumed encoding uses the stored precision. The sample test covers the full signed 16-bit range, clipping risk, short blocks, silence and noise.

## Long audiobook

Ran `node scripts/stress-audiobook.mjs` with `TELLRY_BOOK_WAV` pointing to the same 51-second offline narration as the [4.7.0 test](verification-4.7.0.md#long-audiobook). The harness repeats it between chapter-specific tones, encodes 256 chapters and retains encrypted recovery clips until the file is complete. It requires Chrome with AAC, FFmpeg and ffprobe.

The finished M4B lasted 4 h 16 min 2.73 s. FFmpeg decoded the whole file. All chapter titles, start and end times and ten out-of-order seeks passed. The harness also checked the first minute of recovered samples, the pending marker after a quota failure, a successful subsequent write and cleanup after completion.

| Measurement | 4.7.0 baseline | 4.8.0 at 630e0cf | 4.8.0 optimized |
| --- | ---: | ---: | ---: |
| Encrypted clips before final save | 1,474,629,632 bytes | 388,127,828 bytes | 388,127,828 bytes |
| Largest temporary encoded chapter | 731,656 bytes | 731,656 bytes | 731,656 bytes |
| Finished AAC M4B | 187,295,972 bytes | 187,295,972 bytes | 187,295,972 bytes |
| Median encoding, writing and cleanup | 52.6 s | 77.8 s | 76.4 s |

The encrypted clips used 73.7% less space than 4.7.0 on this material. File sizes exclude filesystem overhead. Noisy samples can fall back to raw 16-bit storage, so the space estimate assumes that larger size.

The two 4.8.0 versions ran in alternating order with the same narration and replay check. Times in seconds were 83.696, 77.751 and 75.384 before optimization, then 78.763, 68.954 and 76.390 for the corresponding optimized runs. All six files passed full decoding and ten seeks each. The median improvement for the whole export was small compared with run-to-run variation. These times exclude synthesis, download and FFmpeg verification. The older 4.7.0 measurements predate the replay check.

For a separate Chrome timing of recovery compression alone, repeat the same 24 kHz narration to fill 1,440,000 mono samples, call `packClip` twelve times per batch and alternate the two versions. After one warm-up batch each, the three measured batches took 298, 298 and 299 ms at 630e0cf and 190, 186 and 182 ms with the optimized packer. The packed bytes matched. Unit tests compare every bit width and partial block length against independently constructed bytes.

Before a store submission, check the final tagged ZIP, published privacy notice and dashboard declarations against the [submission guide](../store-assets/STORE_SUBMISSION.md).
