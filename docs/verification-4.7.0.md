# Tellry 4.7.0 verification

Checked with Chrome for Testing 155 on Windows using disposable profiles, synthetic course material and a loopback speech server. The folder picker returned a browser-private test directory. No paid provider, private course, native folder dialog or third-party library was used.

## Reproduce

- Run `npm test`, `npm run build`, `npm run site` and `npm run test:browser`. All 1,871 unit tests passed. The document preferences test checks the sealed fields and the decoded choices directly. Short words can occur by chance in Base64.
- Run `node scripts/smoke-lesson.mjs dist` to check the packaged extension on a course page. Its preview keeps table labels, inline code, the visible transcript and embedded exercise. Both code block styles follow the reading setting. Invisible answers, hidden heading text and playback controls stay out. Changing an untouched chapter blocks the new quote, and closing the source tab leaves edits available to copy.
- Run `node scripts/smoke-export-ui.mjs dist`. The test edits the first chapter, checks the second, saves the M4B, checks metadata and refuses to overwrite it. It also checks 390 px layouts, MP3 resume, cost confirmation after editing and spending limits. Chrome decoded the AAC sample.
- Repeat with `TELLRY_NO_AAC=1` to exercise the MP3 fallback. Set `TELLRY_M4B_SAMPLE` to a different output path on each run to keep both samples.
- Inspect each file with `ffprobe -v error -show_chapters -show_streams -show_format sample.m4b` and decode it with `ffmpeg -v error -xerror -i sample.m4b -map 0:a -f null -`. Both samples decoded fully. Each had two contiguous named chapters, a book title, artist and attached PNG. Test audio consists of short synthetic sounds.
- Run `node scripts/smoke-book-restart.mjs dist` to close Chrome during the second request. The saved first clip survived. Editing a later paragraph still required duplicate-charge consent. Resuming the original repeated only the interrupted request after confirmation.

## Long audiobook

Run `node scripts/stress-audiobook.mjs` after building. It needs Chrome with AAC, FFmpeg, ffprobe and at least 2 GB of scratch space. The default sound is synthetic. For the measured runs, `TELLRY_BOOK_WAV` pointed to 51 seconds of offline Windows narration, repeated between chapter-specific tones. An optional chapter count, such as `node scripts/stress-audiobook.mjs 4`, makes a quick check.

The test bundles the production audio, checkpoint and book-writing modules into a loopback page. It substitutes the quote transport and voice, encodes every minute, then downloads the file into a temporary folder for inspection. Three runs each produced 256 contiguous chapters lasting 4 h 16 min 2.73 s in total. FFmpeg decoded each complete file. All titles matched, including Unicode. Ten out-of-order seeks per run verified the expected tone near both ends of five chapters, including the first, middle and last.

| Measurement | Result |
| --- | ---: |
| Final AAC M4B | 187,295,972 bytes |
| Encrypted clips retained before final save | 1,474,629,632 bytes |
| Largest temporary encoded chapter | 731,656 bytes |
| Median sampled peak JavaScript heap | 19.1 MB |
| Median sampled peak backing storage | 97.5 MB |
| Median time to encode, write and clean up | 52.6 s |

Memory samples came from Chrome's `Runtime.getHeapUsage` after each chapter release and after finalisation. They exclude other browser processes and can miss brief peaks. The time excludes voice synthesis, download and FFmpeg checks. File sizes exclude filesystem overhead. The test checks that no audio or checkpoint files remain in the temporary directories after success.

## Failure and recovery

- The long test limits only its disposable origin to 64 KiB above current usage after writing a request marker. Chrome refused the larger clip with `QuotaExceededError`. The marker survived, and saving the clip succeeded after restoring quota.
- Simulated output failures on append and close kept completed clips. Retry after a failed first append requested only the missing chapter. Retry after failed close used no new speech. A simulated external write left the other file intact. Native filesystem races remain untested.
- A changed chapter gets a new audio key. For potentially billed voices, an unresolved marker from another edit of that source chapter triggers a fresh warning even if the edits removed the uncertain passage. The original checkpoint stays available for resuming the original text.
