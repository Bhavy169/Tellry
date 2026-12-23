# Tellry 4.10.1 reviewer notes

## New in this version

- Only the version changed in the manifest since 4.10.0. The update adds no permissions or speech providers.
- In **Settings → Voices**, select Google Gemini to see the age requirement and link to Google's terms. The player can wait for a per-minute limit to pass. Daily limits and account credit problems have separate messages.
- Before 6 January 2027, selecting `gpt-4o-mini-tts` under OpenAI shows the upcoming model change and estimated cost in Settings. The player warns affected users when they read. Tellry remembers the retired model and dismissed notice in this browser profile.
- When retrying a sentence, Tellry checks for key changes and avoids reusing a key that was removed, replaced or locked. The local checks below need no API key or paid service.

## Other features to try

- **Phonon** is a new English voice that runs in the browser. Choose it in **Settings → Voices** and read a page. It downloads 65 MB of model data from Hugging Face the first time, then works offline. No account is needed.
- **Skip comments** is on in **Settings → Reading → Article content**. Read an article that has comments under it, and the reading ends before them. Turn the switch off and read it again to hear them.
- In **Settings → Reading → Read-ahead and pauses**, add a pause between sentences. While a downloaded voice reads, the player shows how much audio is ready.
- If Chrome's folder picker isn't available, **Make audiobook** produces one file with a **Save audiobook** button.
- If the graphics card won't start, Kokoro, Phonon and Supertonic use the CPU when **Device** is **Auto**. No setup is needed to review this.

## Local feature checks

- To check discard protection, change a word in the export editor, choose **Cancel** and decline the confirmation. The change should still be present. Undo back to the original text and cancel again. This time the editor should close without prompting.

- In Reader, paste the sample below as plain text. Use a downloaded local voice. In **Save as audio**, choose **Preview and edit text**. Open **Find and replace**, search for “river”, enter “lake” and choose **Replace all** with **All chapters** checked. Verify **Undo** and **Redo** affect both chapters.

  ```text
  Chapter one

  A path follows the river.

  Chapter two

  Two friends cross the river.
  ```

- Choose **Save draft**, close the export, then reopen the same text and chapter selection. In the editor, choose **Load draft** and **Apply and update cost**. Confirm the updated estimate and check the source still says “river”. Saved drafts remain encrypted in this Chrome profile until deleted or extension data is cleared.

- Choose **One M4B audiobook with chapter markers**. Enter a title and author, choose a dedicated folder and press **Make audiobook**. Check that the first chapter says “lake” and that both chapter markers work in a compatible player. Tellry shows the audio codec before you start. When AAC encoding is unavailable, the M4B uses MP3 audio, which some players cannot play. Under **Saved drafts on this device**, view the saved edits and delete the draft. Confirm the finished book remains in the folder.

- In Reading, open Voices and pronunciation by language. Try a sample using Listen locally. Under Voices, open Offline voices and Troubleshoot playback.
- Check the estimated folder and temporary space against the separate Chrome storage estimate. If Chrome reports too little space for temporary files, **Make audiobook** stays disabled. Choose **Check space again** after freeing space.
- To test recovery, save an edited draft and stop an audiobook after several clips. Reopen the same source, load and apply the draft, then choose the same voice and folder to see reusable clips. **Delete all audiobook progress** clears temporary encrypted audio and pending request markers. Saved drafts remain. No new permissions are requested.

- Under Voices, compare A and B with the same sample. Local models may download on first use. Under Reading, daily totals are optional and can be cleared separately from Library progress.
- Open a short text with two headings in Reader. Choose Save as audio and select numbered chapters. Choose a dedicated folder and review the estimate. Local multilingual speech uses Kitten Mini. Run again with the same settings and folder to skip completed chapters.
- Cover art and output stay local. Folder access comes from Chrome’s chooser. There is no new manifest permission. No sign-in or paid provider is required for these checks.

Tellry reads text aloud. No account, API key or paid service is needed for the main test.

1. In Chrome 147 or later, choose **Kokoro** on the welcome page. Open a public article in an ordinary HTTPS tab and select **Tellry → Read this page**. Allow time for the first model download from Hugging Face. Speech runs in the browser and works offline once the model is cached.
2. Check sentence highlighting, pause and resume. Open the side panel and click a sentence to seek. Stop, select a passage, then right-click and choose **Read selection aloud**.
3. Right-click the article, choose **Read screen region (OCR)** and drag over visible text. Tellry captures the visible tab, crops the region and recognises text locally. The selected voice reads the result. The screenshot stays on the device.
4. Choose **Add page to reading queue** from the context menu. Tellry requests site access as needed to read queued pages in the background. Opening a linked PDF in Reader view may also request access to its site.

5. In Reader view paste a short sample. Choose **Keep offline** and review the confirmation before saving. In the side panel choose **Library → Saved items**, then resume the sample. Under **Manage item**, remove the offline copy and then the item. This uses local extension storage and requires no site access. To test **Back up library**, save an item, choose a temporary password of at least 12 characters and download the file. Remove the test item and choose **Restore**. Enter the password and confirm the import. The backup excludes saved document text and API keys.

6. Choose **Remember** in the popup. Start an article and stop halfway through. Check **Library → Continue listening**, then clear history in **Settings → Reading**. Saved Library items should remain. Choosing **Keep off** prevents automatic saves.
7. In **Settings → Voices**, turn on **On-device only**. Use a downloaded voice to read the following sample offline in Reader view. “At dawn the tide turned. The little boats slipped past the pier into open water.”

## Optional features

- Press / in Settings and search for OCR. Change the language to match a sample image and try reading a screen region. The eight OCR language files ship with the extension.
- In Reading, apply Study and choose Undo. In Listening, add a pronunciation and check the text preview. In Reader view, choose Focus mode, then press Escape. A text PDF also offers layout controls when its layout fits in memory.

- In **Settings → Voices**, Chrome system voices marked **online** can send text to their provider. Cloud voices use the reviewer’s own key and may incur charges. Custom speech servers require HTTPS except on localhost or loopback. No credentials are supplied or needed for the steps above.
- To check the message notice without sending a message for speech, select **System voices** and open the popup on a supported webmail site such as `mail.google.com`. Look for the online voice notice above the Read button. No private message is needed.
- Online voices and configured servers receive the text to speak, including any email or chat text the user chooses. Voice previews use a fixed phrase or a sample recording and can make network requests even when free.
- Chrome sync is off by default. It can sync preferences, optionally saved servers and usage counts, and separately uploaded passphrase-encrypted keys. It excludes documents, transcripts, the queue and reading positions.

## How to verify the packaged code

- The modern PDF.js bundles are readable in `pdf-extract.js`, `pdf-ocr.js` the shared `pdf/shared-*.js` module and `pdf/pdf.worker.mjs`. Open an image-only PDF and choose **Run offline OCR** to exercise the renderer and the packaged Tesseract worker in `ocr/`.
- The extension includes the WebAssembly runtimes in `ort/`, `phonon/` and `ocr/`. The extension policy allows WebAssembly so those local files can run. No speech provider supplies JavaScript or WebAssembly.
- For the first Kokoro read, inspect `local-worker.js` in DevTools. Model data comes from pinned Hugging Face revisions and is checked against the bundled file sizes and SHA-256 digests. The speech engine runs in the extension. With the same voice cached, disconnect from the network and play another sentence on the open page.
- The permission to access arbitrary sites is optional. To check the scope, queue a page on a new host and inspect which site Chrome asks to allow.

[Privacy policy](https://jayjay181818.github.io/Tellry/privacy.html)
