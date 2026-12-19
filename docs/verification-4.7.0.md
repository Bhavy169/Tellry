# Tellry 4.7.0 verification

Checked with Chrome for Testing 155 on Windows, disposable browser profiles, synthetic documents and a loopback speech server. The folder picker returned a browser-private test directory. No paid provider, private course material, native folder dialog, Jellyfin server or Apple Books installation was involved.

## Reproduce

- Run `npm test`, `npm run build` and `npm run site`. All 1,861 tests passed, including a simulated failure on the last M4B write. Reopening the book recovered both chapters without a new speech request.
- Run `node scripts/smoke-export-ui.mjs dist`. The test edits the first chapter, checks the second, saves the M4B, checks metadata and refuses to overwrite it. It also checks 390 px layouts, MP3 resume, cost confirmation after editing and spending limits. Chrome decoded the AAC sample.
- Repeat with `TELLRY_NO_AAC=1` to exercise the MP3 fallback. Set `TELLRY_M4B_SAMPLE` to a different output path on each run to keep both samples.
- Inspect each file with `ffprobe -v error -show_chapters -show_streams -show_format sample.m4b` and decode it with `ffmpeg -v error -xerror -i sample.m4b -map 0:a -f null -`. Both samples decoded fully. Each had two contiguous named chapters, a book title, artist and attached PNG. Test audio consists of short synthetic sounds.
- Run `node scripts/smoke-book-restart.mjs dist` for the shared checkpoint path. Chrome recovered the first clip after restart. Retrying the interrupted second request required consent.

The 256-chapter test checks the generated text track in memory. A full-length audiobook and playback across third-party libraries remain untested.
