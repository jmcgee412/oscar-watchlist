# Oscar Watchlist 2027 — Android PWA (Version 4)

A lightweight, locally stored Oscar movie watchlist for Android, built with plain HTML, CSS and JavaScript. No account, Firebase, cloud database, paid API, or build step. Each phone has independent watched statuses and category rankings.

**Version 4 adds bulk movie-information sharing**. Share selected titles or all your movie metadata as one GZIP-compressed URL, preview the changes on another phone, and apply selected updates together. A shareable JSON snapshot file is available as a fallback. Single-film links from previous versions continue working.

## Contents

- `index.html` — application UI.
- `styles.css` — mobile-first dark design.
- `app.js` — local state, rankings, movie editor, individual and bulk sharing, imports, backups.
- `data.js` — original 28 user-supplied movies, used **only on first installation**.
- `manifest.webmanifest`, `sw.js`, `icons/` — Android installation and offline files.

## Update the existing GitHub Pages app (Version 3 → Version 4)

Repository: `https://github.com/jmcgee412/oscar-watchlist`

Published app: `https://jmcgee412.github.io/oscar-watchlist/`

Replace **these four files**, at the root of the existing `main` branch, and commit:

1. `app.js` — sharing/import implementation.
2. `index.html` — new *Share Watchlist Updates* button and JSON input.
3. `styles.css` — new bulk-share and review interface.
4. `sw.js` — offline cache version `oscar-watchlist-shell-v4`.

**Do not upload the folder as an additional nested directory.** `data.js`, `manifest.webmanifest`, `icons/` and the initial movie list are unchanged.

After GitHub Pages deploys, open the app online on **both phones**, then close and reopen it. A service-worker update may require another reopen. Both phones must be on Version 4 or later to *receive a bulk update link*. Do **not** uninstall the app or clear Chrome site data. Your existing local movie information is retained because `localStorage` still uses `oscar-watchlist-2027-v1`.

**Precaution:** Export a JSON backup from **Settings → Export JSON** on each phone before upgrading.

## Bulk sharing: entire movie-information snapshot

1. On the sender's phone, open Oscar Watchlist and tap **Share Watchlist Updates** under the viewing filters.
2. Keep **All movie information** selected.
3. Tap **Create Share Link**. The app compresses the movie metadata into a self-contained URL with `#batch=...`. The link is a **snapshot at the time of sharing**, not a live feed.
4. Tap **Share Link** for Android's native share sheet, or **Copy Link** to paste it into Messages.
5. The recipient opens the link on their phone. The app displays counts for **Updates / New movies / Current**. They can expand each changed movie to see **Current vs Incoming** values, uncheck individual changes, then tap **Apply N Changes** once.

The recipient's watched status, personal ranking orders, local movie IDs and other movies remain intact. New movies are **unwatched** and appended to the end of the applicable rankings. Movie metadata (title, year, IMDb rating, availability/details, synopsis, categories, nominee names) is shared. Movie deletions on the sender's phone do **not** delete titles on the recipient's phone.

## Bulk sharing: chosen movies only

1. Tap **Share Watchlist Updates** and choose **Selected movies**.
2. Check the desired titles; the UI displays a selection count and supports **Select all / Clear**.
3. Choose **Create Share Link** and **Share Link**. Recipient reviews only these movies, then approves changes.

This is useful for sending six newly updated movies without transferring the rest of the list.

## Sharing by JSON file (fallback)

If a link is too long for a messaging app, or compressed links aren't supported on the browser, choose **Share JSON File** on the share-ready screen. Where supported, Android offers a native file-sharing menu; otherwise the browser downloads a `.json` file that you can attach to a message.

The recipient opens **Settings → Import shared movie or snapshot → Import Updates JSON**, selects that file, reviews the exact same comparison interface, and confirms. **This is not the "Import JSON" backup restore command**: that separate option completely replaces local data. Always use *Import Updates JSON* for safely merging another person's movie-information snapshot.

## How long are the links?

For the **original, unchanged 28-movie dataset**, local testing found approximately **1,600–1,700 URL characters** for a compressed all-movie link; an uncompressed all-movie payload would be over 10,000 characters. This varies with additional movies and descriptions. The app warns about unusually long links and falls back to a JSON file if compressed links can't be created or exceed the app's safety limit. Messaging apps differ in long-link behavior, so test with the messaging app you actually use.

## Single movie sharing still works

Tap **Share** on a movie card to generate the original `#film=...` URL. The recipient can add it, compare/update an existing title, or see "already up to date". Older individual links remain compatible. If a link opens in another browser, paste it into **Settings → Import shared movie or snapshot → Preview Shared Data**.

## Important behavior and limitations

- All data remains in browser `localStorage`. **No automatic or continuous synchronization**; the receiver must open the link or JSON file and approve updates.
- **Older snapshot warning:** A link dated before the last bulk update applied on that phone is flagged. It's a caution, not a per-film conflict-resolution system. Old links can still reverse later changes if accepted; review incoming values carefully.
- Movies are matched by normalized title and compatible release year, as in Version 3. Renaming a movie significantly can result in a new movie rather than an update. Ambiguous movie matches are skipped and identified during bulk import.
- Sender movie data includes no watched statuses, personal ranks, or local IDs. The payload has a timestamp but no user authentication; recipients should approve changes only from senders they trust.
- For very large lists, compressed links may be impractical; use **Share JSON File** instead.
- Chrome on Android supports `CompressionStream`/`DecompressionStream`; other browsers may not. JSON-file sharing remains available even without the compression APIs.
- Keep the GitHub Pages URL/origin stable. Changing it or clearing browser site data can make the previous `localStorage` data inaccessible. Export backups before hosting migration.
- Updates preserve the original default movie dataset. The 28 movie titles, supplied IMDb ratings, and original availability descriptions are not refreshed automatically.
- YouTube trailers require connectivity; installed PWA content can work offline after caching.

## Test checklist

**Before testing:** Confirm Version 4 is loaded on both phones by opening Settings and looking for "Version 4" at the bottom.

1. On recipient phone, mark **The Odyssey** Watched, then move it in All Movies and Best Picture. Record the orders.
2. On sender phone, change the availability of six titles and save each one.
3. Tap **Share Watchlist Updates → All movie information → Create Share Link → Share Link**. Text it to the recipient.
4. Recipient opens the link. Verify it shows **6 updates**, **0 new movies**, and **22 current**, *assuming both started with the original 28 films and no other metadata edits*. Expand an item to inspect the changed fields, then tap **Apply 6 Changes**.
5. Verify The Odyssey is still Watched and the recipient's personal ranks are unchanged; verify six availability changes arrived.
6. Reopen the same link: it should show **0 updates** if no other edits were made.
7. Add a unique test movie on sender, mark it watched there, and share it as a **Selected movie**. Recipient should see an addition, which enters their own list as **Not Watched** at the bottom.
8. Use **Share JSON File** and test **Import Updates JSON** on the recipient (do not use the backup restore option).
9. Confirm older single-movie links still import normally.

## Local test

Serve the folder with `python -m http.server 8765`, then visit `http://localhost:8765/`. For actual PWA installation and inter-phone sharing, test on your published HTTPS URL.
