# Comic Boxes

### 👉 [Open Comic Boxes](https://whoismjanyway.github.io/comicboxes/)

**https://whoismjanyway.github.io/comicboxes/**

A simple comic reader for **iPhone, iPad and Android**. Keep your comics in boxes, like a comic
shop's long boxes, with boxes inside boxes, and read them with pinch-to-zoom. Works offline.

- **Add whole folders:** subfolders become boxes inside boxes.
- **Formats:** CBZ, CBR, CB7, CBT, PDF, EPUB, ZIP and folders of pictures. Even 1 GB files work on a phone.
- **Books:** EPUB, MOBI, FB2 and TXT, with your choice of font, text size, line spacing, margins,
  alignment and page color (white, sepia, gray, black), page by page or scrolling.
- **Reader:** pinch and double-tap zoom, swipe or tap to turn pages, two-page view on tablets, Manga mode,
  panel-by-panel reading and enlarged speech balloons.
- **Black or white theme**, a Keep reading row, and a Settings page to arrange everything.
- **Send boxes or issues to another device** on the same Wi-Fi by typing a short code or scanning a QR code.
- **Backups** of your whole library in one file, so a new phone or a deleted app doesn't lose your comics.
- Your comics stay on your device. Nothing is uploaded.

## Put it on your phone

1. Open the link above on your phone.
2. **iPhone / iPad:** in Safari tap **Share → Add to Home Screen**.
   **Android:** in Chrome tap **⋮ → Add to home screen** (or **Install app**).
3. Open it once from the new icon while on Wi-Fi so it saves itself for offline use.
   **Settings → Offline use** shows a green dot when it's ready.

Add your comics from **inside** the home-screen app: on iPhone, the app and Safari keep separate libraries.

> **To update, never delete the icon.** Deleting it deletes your comics. Use
> **Settings → Check for updates** instead, and make a backup now and then
> (**Settings → Keep your comics safe → Back up**).

## More

The full guide covers adding comics, folders and very large files, the reader, settings,
building a real iOS/Android app, and publishing: **[comic-boxes/README.md](comic-boxes/README.md)**.

The app's files are in [`comic-boxes/www`](comic-boxes/www). Every change pushed to `main`
is published automatically by [`.github/workflows/pages.yml`](.github/workflows/pages.yml), once
the tests in [`tests`](tests) pass. To run them yourself: `cd tests`, `npm install`,
`npx playwright install chromium webkit`, then `npm test`.
