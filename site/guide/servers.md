# Use your own server

Tellry can use any server that offers OpenAI's speech address, `/v1/audio/speech`. [Kokoro-FastAPI](https://github.com/remsky/Kokoro-FastAPI) and [LocalAI](https://localai.io) are two.

## Add a server

1. Open **Settings → Voices** and choose **Your server**.
2. Fill in the **Base URL**, for example `http://localhost:8880/v1`.
3. Add the model and voice names your server uses, and a key if it needs one.
4. Press **Test server** to check it and hear a sample.
5. Set **Cost** to Free or Paid.

A server on another computer needs an `https://` address. Plain `http://` only works for one on the same computer. Put a key in the key box, not in the address.

**Cost** matters because Tellry can't tell. While it's Unknown, Tellry asks before using the server as a backup, and a spending limit can hold it back.

Press **Add server** to save another one, or the same one with a different model.

## Blend voices

Some servers can mix voices. Type a blend as one name in the **Voices** list:

- Kokoro-FastAPI: `af_bella+af_sky`, or `af_bella(2)+af_sky` for more of the first voice.
- LocalAI and others built on the Kokoro library: `[af_bella,af_sky]`, with the brackets.

If a blend doesn't work, set **Voice blends** to how your server joins them, or press **Test server** and let Tellry try the other way.

There's more about models and lists [in the README](https://github.com/jayjay181818/Tellry#model-and-voice-lists).
