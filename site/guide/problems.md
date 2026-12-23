# Fix a problem

Find what's happening below. If it isn't here, [report it](#report-a-problem) and we'll look into it.

## Nothing happens when I press Read

- Reload the page, then try again. A page that was open while Tellry updated needs this.
- Browsers don't let extensions run on their own pages, such as `chrome://` addresses and the Chrome Web Store.
- For a PDF, choose **Open a PDF…** in the popup.

## The voice takes a long time to start

The first time you use a voice on your computer, Tellry downloads it. Later readings only need to load it, which takes a few seconds. To download ahead of time, see [Listen offline](offline.md#download-a-voice).

## The player says my voice couldn't start

If the voice runs on your computer, your graphics card may be busy or out of memory. Kokoro, Phonon and Supertonic switch to the CPU by themselves when **Device** is **Auto** in **Settings → Voices**. If you chose **WebGPU**, or have a version before 4.9, set **Device** to **CPU (WASM)** and press **Try again** on the page.

If it still won't start, open **Offline voices** on the same page and press **Check files**.

## Speech stops and starts

Your computer may be making speech more slowly than you're listening. Try these in order:

1. Turn the speed down.
2. Close other heavy tabs or apps.
3. Try a lighter voice, such as Phonon for English, or Kitten TTS or Piper for other languages.
4. For Kokoro, Phonon or Supertonic, change **Device** in **Settings → Voices** between CPU and WebGPU.

## It reads the wrong part of the page

Select the text you want, right-click and choose **Read selection aloud**. If it reads footnotes, table headings or code you don't want, look at [Article content](sound.md#choose-whats-read-in-an-article).

## It says a word wrong

[Add a pronunciation](sound.md#fix-a-pronunciation).

## Tellry can't read my saved API keys

Press **Try again** in **Settings → API keys**. If that doesn't work, choose **Reset saved keys…** and add your keys again. A reset removes every key Tellry saved, so make sure you can get new ones. Your other settings stay.

## A paid voice stopped working

Check these with the service: that you have credit, and that the key is still active. In Tellry, check whether you've reached your [monthly spending limit](keys-and-costs.md#set-a-monthly-spending-limit). A [backup voice](voices.md#set-backup-voices) keeps you listening in the meantime.

## Gemini asks Tellry to slow down

If you reach a per-minute limit while reading, leave the player open. Tellry waits up to a minute before trying again. For waits over 10 seconds it tries a [backup voice](voices.md#set-backup-voices) if one is ready. If a preview or **Save as audio** stops at this limit, wait a minute and try again.

If you reach the daily limit, use another voice or try again after [midnight Pacific time](https://aistudio.google.com/docs/rate-limits). If Tellry says “Gemini is out of credit”, check the project's balance, spending cap and access to the model in Google AI Studio.

## My settings disappeared

If you loaded Tellry from a folder and moved or renamed it, Chrome sees a new extension. Put the folder back where it was and load it again. See [Install and update](install.md#update-a-copy-you-loaded-yourself).

## A voice I downloaded isn't ready offline

Open **Settings → Voices → Offline voices**, pick the voice and press **Check files**. **Troubleshoot playback** in the same place checks your storage and connection. Clearing your browsing data can remove voices, so you may need to download it again.

## My Library won't open

Try the Chrome profile you saved it in first, because the Library is locked to it. If it still won't open, **Reset unreadable library…** in the side panel clears it, including offline copies. You can then restore a [Library backup](library.md#back-up-your-library).

## Report a problem

If the player shows an error, press **Copy details** first. The report has versions and the kind of error, and leaves out your keys, the page and its text.

Then open **Settings → Shortcuts & help → Send feedback or report an issue**, or [go straight to the form](https://github.com/jayjay181818/Tellry/issues/new/choose). Reports are public, so don't include keys or private text.
