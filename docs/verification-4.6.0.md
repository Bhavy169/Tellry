# Tellry 4.6.0 verification

These checks used Chrome for Testing 155 on Windows, disposable profiles and synthetic text. Voice provider tests used loopback servers and fake credentials. Model download checks used pinned public files. No live paid service was tested.

## Reproduce

Run `npm test`, `npm run build` and `npm run site`. Set `CHROME_FOR_TESTING` to the browser executable. Run each command from the repository root.

| Check | Command | Result |
| --- | --- | --- |
| Close and reopen Chrome during chapter generation | `node scripts/smoke-book-restart.mjs dist` | Chrome reused the first clip. Retrying the second required consent. Clearing progress removed the stored audio. |
| Other audio | `node scripts/smoke-player.mjs dist --other-audio` | A second tab started audio and Tellry paused. Chrome's default headless mute flag suppresses this signal, so this test disables output at the device level. |
| Pronunciation and downloads | `node scripts/smoke-listening-settings.mjs dist --audio --interrupt` | Tested a local sample before saving, cancelled a throttled download, retried and verified the saved pack. Checked 390 and 1280 px layouts. |
| Language changes | `node scripts/smoke-kitten-japanese.mjs dist --switch` | Mini spoke Japanese, German, English and Japanese again in the same worker without reloading the model weights. |
| Folder permissions | `node scripts/smoke-windows-folder.mjs dist` | A desktop test cancelled the Windows picker, then granted read/write access and verified a test file. Run from a folder Chrome permits under Documents. This exercises the native picker separately from the export UI, which uses a substitute folder in its automated tests. |
| Settings startup | `node scripts/bench-listening.mjs dist` | One run took 282 ms to show the comparison control, and another took 1,429 ms with `TELLRY_SLOW_CPU=1` (4× CPU slowdown). These are samples, not performance guarantees. |

The local worker unload test measured renderer private memory of 134 MiB before loading Kokoro, 642 MiB loaded and 187 MiB after unloading. The next sentence used a fresh worker. The separate Kitten language test measured about 130, 601 and 143 MiB, respectively.

The export, playback pause, player, Reader, local playback, spending, voice picker, backend, ElevenLabs, settings sections and local unload scripts passed. Media Session commands were exercised in tests. Physical headset controls were not tested. Language detection can be wrong on short or mixed sentences.

## Long playback

Run `node scripts/smoke-local-playback.mjs dist --soak` for two hours of real-time playback using ten-second clips. The harness counts speech requests, waits for each ended event and samples the offscreen JavaScript heap and backing storage every 30 clips. It does not measure the entire browser or a two-hour reading from a live site.

The 4.5.1 baseline and the initial integrated 4.6.0 build both completed the two-hour run with one request per clip. On 4.6.0, the offscreen JavaScript heap went from 3,445,880 bytes at clip 90 to 3,592,392 bytes at clip 690. Backing storage went from 9,797,641 to 9,797,646 bytes. The baseline recorded the test process memory, so its numbers cannot be compared directly. The long runs started before the final review fixes. The final unit suite passed all 1,843 tests.
