# Keys and costs

Tellry is free. The voices that run on your computer are free too. OpenAI, ElevenLabs, Google Gemini and OpenRouter charge you directly, through an API key from their website.

## Add a key

For Gemini, you must be 18 or over. Check [Google's terms](https://aistudio.google.com/docs/terms) before you make a key.

1. Make a key on the service's website.
2. Open **Settings → API keys** and press **Add** beside the service.
3. Paste the key and press **Save key**.
4. Choose the service in **Settings → Voices**.

![The API keys page with three ways to keep keys and a list of services, each with an Add button](images/api-keys.webp "You can change or delete each key here. Deleting it from Tellry doesn't cancel it with the service.")

## Choose how keys are kept

| Choice | What happens |
|---|---|
| **Remember** | Keys stay on this computer. Anyone using your Chrome profile can use them. |
| **Until the browser closes** | You enter them again each time. |
| **Passphrase** | They're locked until you type your passphrase. |

Tellry can't recover a forgotten passphrase. You would have to reset and add your keys again.

If you delete, replace or lock a key while the player waits to retry a sentence, Tellry won't use the old key again. This can't cancel a request the service has already received.

## OpenAI voices on 6 January 2027

Check **Settings → Voices → OpenAI**. If you use `gpt-4o-mini-tts`, [OpenAI retires your model](https://developers.openai.com/api/docs/deprecations) on 6 January 2027.

Tellry then switches to `gpt-realtime-2.1-mini`. Tellry estimates the cost will rise from $0.0144 to $0.024 a minute. Your voice changes too if the new model doesn't offer it.

The player shows a notice when you start reading with the affected model. Press **Choose another voice** to switch, or **OK** to dismiss the notice on this device. You can [pick a free voice](voices.md#pick-an-engine) at any time.

## See what you've used

**Settings → Usage & spend** counts the speech made and heard for each voice, and works out the cost from published prices. It's an estimate, so trust the service's own bill.

![A usage summary with estimated spend, time generated, time heard and a chart by day](images/usage.webp "Usage is counted on your computer. It never includes what was read.")

To see several computers together, press **Download usage file** and merge it on the others, or turn on **Also sync usage** in [Backups & sync](backups.md#keep-computers-in-step).

## Set a monthly spending limit

![A limit a month, what to do when it's reached and when to warn](images/spending-limit.webp "There's no limit until you set one.")

When you reach the limit, Tellry can warn you, stop paid voices or switch to a free backup voice. Set a limit with the service as well, because Tellry's limit only counts this computer.

## Avoid a surprise

- Paid voices don't play samples by themselves unless you turn that on.
- Tellry asks before it uses a paid backup voice.
- **Save as audio** always shows the price first.
- Text is prepared a little ahead, so stopping early can still cost a few sentences you didn't hear.
