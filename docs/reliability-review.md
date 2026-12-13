# Tellry 3.1 reliability checks

Run `npm test` for the regression suite and `npm run build` for the unpacked extension.
The table follows the review order. Each link points to a test that exercises the behaviour.

| # | Expected behaviour | Regression coverage |
| --- | --- | --- |
| 01 | The free-voice action changes the right site or default and requires confirmation of the advertised engine before retrying. | [Worker](../test/background.test.js), [player](../test/player-error.test.js) |
| 02 | A newly enabled limit applies to later paid requests, including prefetch. | [Spending](../test/spending.test.js), [Chrome](../scripts/smoke-spending.mjs) |
| 03 | A backup voice receives text only up to its chosen return point. | [Paragraphs](../test/player.test.js), [Kindle](../test/kindle-content.test.js) |
| 04 | Oversized sync edits remain pending. An older copy cannot erase the omitted server, its key or local pronunciation rules. | [Two-device sync](../test/pref-sync.test.js) |
| 05 | A finished selection stays out of the next page reading and MP3. Changing conversations expires the selection. | [Chats](../test/chat-reading.test.js), [selections](../test/selection.test.js) |
| 06 | Queue Start and completion belong to the requested page, even after a redirect or tab reuse. | [Worker](../test/queue-background.test.js), [queue](../test/reading-queue.test.js) |
| 07 | Gmail thread changes count as navigation. Ordinary article anchors preserve the reading position. | [Reader](../test/reader-doc.test.js), [recent pages](../test/sidepanel.test.js) |
| 08 | Cancelling while Start awaits permission or storage cannot dispatch that job. | [Export flow](../test/export-ui-flow.test.js) |
| 09 | A lost Start reply can be reconciled by job ID without making a second MP3. | [Export recovery](../test/export-ui-flow.test.js) |
| 10 | Stop, navigation and a newer Play all invalidate a late position lookup. | [Player](../test/player.test.js) |
| 11 | Changing a server's address or cost invalidates the terms shown for a preview. | [Preview requests](../test/preview-requests.test.js), [picker](../test/voice-picker-host.test.js) |
| 12 | Quoting, making an MP3 and quoting the rest use the same transformed text. | [Quotes](../test/export.test.js), [synthesis](../test/export-ui-flow.test.js) |
| 13 | A backup waiting to start respects Pause until the reader presses Play. | [Player](../test/player.test.js), [worker](../test/background.test.js) |
| 14 | Queue Pause survives a page finishing loading and the worker restarting. | [Queue](../test/reading-queue.test.js) |
| 15 | Expiry pauses at a clip boundary during a fade. A new timer supersedes the old alarm. | [Worker](../test/background.test.js), [Chrome](../scripts/smoke-playback-pause.mjs) |
| 16 | Resume reuses the paused clip only for the same effective voice and speech settings. | [Voice changes](../test/player.test.js), [pause and resume](../test/pause-between-clips.test.js) |
| 17 | Resume cancels active and pending previews. | [Worker](../test/background.test.js), [Chrome](../scripts/smoke-playback-pause.mjs) |
| 18 | A site-specific server supplies its own voices, credentials and preview settings. | [Popup](../test/popup.test.js), [chooser](../test/voice-chooser.test.js) |
| 19 | Removing synced keys takes effect after any earlier upload. | [Key sync](../test/key-sync.test.js) |
| 20 | Backup and restore enforce the same UTF-8 byte limit. Oversized files are refused before download. | [Backup](../test/backup.test.js), [settings](../test/backup-section.test.js) |
| 21 | A failed file URL can still be cleaned up. Delete verifies removal and offers a retry after failure. | [File cleanup](../test/export-writer.test.js), [Delete](../test/export-ui-flow.test.js) |
| 22 | An incognito reading leaves ordinary positions untouched through completion. | [Player](../test/player.test.js) |
| 23 | Concurrent saves and removals share a lock across tabs and the side panel. | [Positions](../test/positions.test.js), [worker](../test/background.test.js) |
| 24 | Google Docs' implicit and explicit first tabs share a place, while a second tab keeps its own. | [Google Docs](../test/google-docs-content.test.js) |
| 25 | Local file identity includes the whole retained text and block boundaries. Short, unambiguous legacy positions require a matching sentence and count. | [Document IDs](../test/reader-doc.test.js), [migration](../test/positions.test.js) |
| 26 | Offline OCR can fill pages with no text in a mixed PDF while retaining native text in order. | [PDF recognition](../test/pdf-ocr.test.js) |
| 27 | An EPUB chapter sharing a document with navigation survives filtering. | [Document formats](../test/doc-formats.test.js) |
| 28 | Tellry's own keyboard and button page turns keep Kindle reading, including early turns. | [Kindle](../test/kindle-content.test.js) |
| 29 | Ambiguous repeated sentences after a chat edit cause a pause. | [Rebinding](../test/rebind.test.js), [chat playback](../test/chat-reading.test.js) |
| 30 | Multi-sentence asides stay silent in Try it, reading and export while visible text retains its offsets. | [Rules](../test/speech-rules.test.js), [player](../test/player.test.js) |
| 31 | Invalid packages, modes and rollout values fail before any store request. | [Publishing helper](../test/cws-publish.test.js) |
| 32 | Recent offers Resume for the matching paused reading and Open page otherwise. The receiver checks the page again. | [Side panel](../test/sidepanel.test.js), [receiver](../test/positions.test.js) |
| 33 | The EPUB test waits for reader readiness with a deadline and checks the actual document. | [Document formats](../test/doc-formats.test.js) |

For the linked Chrome checks, set `CHROME_FOR_TESTING` to a Chrome for Testing executable
and run the script against `dist`, for example `node scripts/smoke-spending.mjs dist`.
These checks use temporary profiles and simulated speech. The sync tests use separate local
fixtures. The store tests replace network calls with controlled responses.

## Additional 3.1.1 review checks

- [Playback](../test/background.test.js) covers a system voice resuming, an immediate
  Pause after a worker restart and keeping private text out of the shared reader.
  [Selection retries](../test/selection.test.js) stay within the selected passage.
- [Queue control](../test/reading-queue.test.js) checks the current document before
  stopping it, handles redirects without a visible address and recognises the default
  Google Docs tab. [Reader tests](../test/word-highlight.test.js) cover changes during playback.
- [Spending](../test/spending.test.js) and [engine tests](../test/engines.test.js)
  cover permission to retry when the policy changes during a delay.
- [Sync](../test/pref-sync.test.js) protects a failed first server upload.
  [Backups](../test/backup.test.js) keep omitted site overrides.
  [Key removal](../test/backup-section.test.js) can be retried with sync off.
- [Export cleanup](../test/export-ui-flow.test.js) remains actionable after a lost
  reply or a reload. [Update checks](../test/update-check.test.js) distinguish requests
  started in the same millisecond. [Store tests](../test/cws-publish.test.js) reject
  mismatched package versions using simulated responses.
