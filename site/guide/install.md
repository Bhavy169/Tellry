# Install and update

Get Tellry from the Chrome Web Store, or load it yourself from a download. It needs Chrome 147 or newer.

## From the Chrome Web Store

1. Open [Tellry in the Chrome Web Store](https://chromewebstore.google.com/detail/oldghehkhfmajhkcldgidjecopckgjdl).
2. Choose **Add to Chrome** and confirm.
3. Click the puzzle-piece icon in the toolbar and pin Tellry.

Chrome keeps this copy up to date by itself. This is the easiest way to use Tellry.

## From a download

Use this to get a release before the store has it, or in a browser where you load extensions yourself.

1. Download `tellry-<version>.zip` from the [latest release](https://github.com/jayjay181818/Tellry/releases/latest).
2. Unzip it into a folder you'll keep, such as `Documents/Tellry`. The browser keeps reading from this folder, so don't move or delete it.
3. Open `chrome://extensions`. In Edge it's `edge://extensions`, and in Brave `brave://extensions`.
4. Turn on **Developer mode** at the top right.
5. Choose **Load unpacked** and select the folder.
6. Click the puzzle-piece icon in the toolbar and pin Tellry.

Chrome may show a message about developer mode extensions when it starts. Choose **Cancel** to keep Tellry.

> [!NOTE]
> A release marked **Pre-release** has changes that are still being tried out.

## Update a copy you loaded yourself

Tellry tells you in the popup and in Settings when a new version is out.

1. Download the new zip.
2. Unzip it over the same folder and replace the files.
3. Open `chrome://extensions` and click the circular reload icon on Tellry's card.

Your settings stay, and so do your API keys if you chose **Remember** or **Passphrase**. Keys kept **Until the browser closes** are cleared.

> [!WARNING]
> Keep using the same folder. If you move or rename it, Chrome treats it as a different extension and your settings don't come along. [Back up your preferences](backups.md) first if you have to move it.

To check for updates at once, or turn the daily check off, open **Settings → Shortcuts & help → Updates**.

## Build it yourself

To run the newest code, follow [the build steps in the README](https://github.com/jayjay181818/Tellry#install).
