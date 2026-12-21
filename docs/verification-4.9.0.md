# Tellry 4.9.0 verification

Tested on Windows with Chrome for Testing 155.0.8059.39 on 21 December 2026. The manifest differs from 4.8.0 only in the version. The tests use isolated profiles, synthetic documents and local speech. No paid speech service was used.

## Reproduce

Run `npm test`, `npm run build`, `npm run test:browser` and `npm run site`. The browser suite needs Chrome for Testing. The following additional playback check uses a downloaded model.

1. In a disposable profile, install Kitten TTS 2 Mini with English int8 weights and the Eleanor voice. Enable strict offline mode. Use 1× speed, a one-minute read-ahead target and 500 ms between table rows.
2. Select an HTML table with three columns and 36 data rows. Use a short header followed by build numbers, times and counts. Start reading the selection and pause during the first data row. Leave the side panel open.
3. Check that the ready time in the player and panel increases as audio is prepared. Only consecutive finished clips after the current clip count. The time can pass the target by the length of the final clip. The panel should update while paused without a reload.
4. Jump to the first cell of the tenth data row after it has been prepared. Confirm that playback starts there, the display reflects the new position and the buffer refills. Change the target to ten minutes during playback and check that generation continues without replaying the row.

## Observations

With all four model files checked against their pinned hashes, the one-minute target produced 12 complete rows and 62.65 seconds of audio. The jump nine rows forward took 28 and 31 ms in two runs, measured from the request to the player’s start event. The first uncached row took 5.5–6.0 seconds from the end of the header, including the configured pause. These timings depend on the device. A larger target helps once audio has been generated. It cannot guarantee continuous playback when the model runs slower than the voice.

The settings survived reloads at desktop and narrow widths. Checked the floating player between 320 and 984 CSS pixels wide. Unit tests cover speed changes during generation, cancellations, queue order, wide rows, split sentences, pause boundaries, stale jumps, and the three-clip limit for remote services. Only the one-minute target was filled with a real model. Longer targets use simulated clip durations in automated tests.
