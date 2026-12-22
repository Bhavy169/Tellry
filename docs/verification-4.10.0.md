# Tellry 4.10.0 verification

Tested on Windows with Chrome for Testing 155.0.8059.39 on 22 December 2026, on a 32-thread desktop with an NVIDIA graphics card. This version adds the Phonon voice engine to [4.9.0](verification-4.9.0.md). The manifest differs only in the version, and permissions are unchanged. No paid speech service was used.

## Reproduce

Run `npm test`, `npm run build`, `npm run test:browser` and `npm run site`. These two checks also download the real model (65 MB) from Hugging Face:

- `node scripts/smoke-local-model.mjs dist phonon` makes a sentence on the CPU.
- `node scripts/smoke-graphics-fallback.mjs dist phonon` offers a graphics card that refuses to start.

## What ships

`dist/phonon/` holds the unchanged worker, WebGPU code and WebAssembly from the `phonon-tts` 0.10.0 package, with its licences. The model and voices are data. They come from two Hugging Face repositories at pinned commits, and Tellry checks each file's size and SHA-256 before handing it to the engine. The engine's own downloader isn't used.

## Speed and memory

Seconds of speech made per second, after loading the model. Above 1× keeps ahead of playback at normal speed.

| Voice | Graphics card | CPU |
|---|---|---|
| Phonon 31M | 167–177× | 7.7× (three threads) |
| Kokoro | 23.5× | 0.9× (1.2–1.3× in the 4.9.0 test, with other text) |

A passage of about 200 seconds took 1 second on the graphics card and 26–27 seconds on the CPU. Loading from saved files took 2–3 seconds. Peak memory, with the same downloads in place, was 605 MB on the CPU and 818 MB on the graphics card. Other computers will differ, and slower ones were not tested.

## Speech

All 42 voices read a sentence on the graphics card, and the recordings were transcribed with a local copy of Whisper. Every one gave the right words, except that one character voice was heard as "He" for "She". A sentence with a date, a sum of money and a year was read the same way on both devices. Text with nothing to say, such as a lone dash or emoji, gives a short silence. Phonon reads English only.

## Using it

- With **Device** on **Auto** and on **CPU**, an article was read from a web page with **On-device only** on, then saved as an MP3 of 92–93 seconds that Chrome decoded.
- After one reading, the network was cut and the player restarted. Phonon still read on both settings. A voice that hadn't been used before couldn't, because its file wasn't saved yet.
- The model unloaded after its idle time, and the next sentence loaded it again.
- The settings page had no sideways scrolling at 1120 and 380 pixels wide.
- Updating from 4.7.0 and from 4.9.0 kept speech settings, the queue, saved documents, resume and a half-made audiobook.

## Graphics cards that fail

- A stand-in card that refused to start left Phonon on the CPU at once, and Settings said so.
- With a real card, destroying its device during a reading restarted the card. When that happened again, Phonon moved to the CPU. Every sentence was read.
- A card that returned silence was treated as failed, and the sentence was made again.

macOS, Linux, and AMD and Intel graphics cards were not tested.
