# CORE Hub

A fan hub for CORE: Adapt, StableRonaldo, Lacy, Marlon, JasonTheWeen and Silky. It shows:

- who's live on Twitch or Kick,
- the newest long-form videos from every YouTube channel,
- every social link, in one place.

**One API key, kept on the server.** GitHub hosts the site for free (GitHub Pages). A small always-on server (the
Oracle server, see `server/README.md`) keeps live status fresh (Twitch to about 10-40 seconds, Kick and YouTube to about
a minute) and everything else to about 3 minutes. The only key is a free Twitch app's Client ID and Secret, which live
in a private file on that server and never in this repository (without them, Twitch falls back to a slower public
helper). Everything else uses public pages and feeds that need no account. GitHub Actions still builds a backup copy of
the data, which the site uses if that server is down.

```
config/members.json         ← the only file you normally edit
collector/collect.mjs       ← fetches videos + live status, writes site/data.json
server/                     ← the always-on live + data server (see server/README.md)
HANDOFF.md                  ← current state and rules, for a new session
site/                       ← the website (index.html, app.js, styles.css, assets/)
test/collector.test.mjs     ← tests that run before every deploy
.github/workflows/
  update.yml                ← on push + schedule: test → collect → deploy (backup copy)
  keepalive.yml             ← monthly commit so GitHub never pauses the schedule
```

## One-time setup (about 5 minutes)

1. **Create a repo.** On github.com, click **New repository**. Name it (e.g. `core-hub`) and set it to **Public**. Public repos get free Pages and unlimited Actions minutes.
2. **Upload the files.** On the new repo page, click **uploading an existing file**. Drag in *everything inside* this folder, including the hidden `.github` folder, then click **Commit changes**.
   - On a Mac, press `Cmd+Shift+.` in Finder to see hidden folders.
   - Or with git: `git init && git add . && git commit -m "CORE hub" && git branch -M main && git remote add origin https://github.com/<you>/core-hub.git && git push -u origin main`
3. **Turn on Pages.** Go to repo **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
4. **Run it once.** Go to the **Actions** tab, click **Update CORE hub**, then **Run workflow**. After about 1 minute the site is live at `https://<you>.github.io/core-hub/`.
From then on, GitHub keeps a backup copy of the data up to date (it can lag, because GitHub throttles scheduled runs). The server in `server/` provides the fast updates.

**Custom domain (optional).** Add it under **Settings → Pages → Custom domain**, then point a CNAME record at `<you>.github.io`.

## Everyday changes

Everything lives in `config/members.json`. Edit it on github.com with the pencil icon and commit. The site redeploys in about a minute.

| To… | Do this |
|---|---|
| Subscriber counts | Automatic: every update reads each channel's rounded count from its public YouTube page. The `subs` in the config is only a starting value used if a count can't be read. |
| Add a YouTube channel | Add `{ "id": "UC…", "handle": "@name", "name": "…", "role": "…", "subs": 0 }` to that member's `channels`. The channel ID is in the page source of the channel, as `"channelId":"UC…"`. |
| Add or fix a social link | Edit that member's `socials` list. Only `https://` links are shown. |
| Change a profile picture | Replace the file in `site/assets/` and keep the same name. Square images, 200×200 or larger, look best. |
| Change the inactive cutoff | `site.inactiveAfterDays` (default 150 ≈ 5 months) |

A channel with no upload in that many days drops to the bottom of the list with an **Inactive** tag. This happens automatically.

## Running it on your own computer

You need Node 20 or newer.

```bash
node collector/collect.mjs              # fetches live data → site/data.json
cd site && python3 -m http.server 8000  # open http://localhost:8000
node --test test/collector.test.mjs     # run the tests
```

## How it stays stable

- **Bad data never replaces good data.** Each run starts from the last published `data.json`. If a feed fails or comes back empty, that channel keeps its previous videos.
- **Live status gets a grace period.** If a live check fails, the last known status holds for 15 minutes. After that it shows "Status unavailable" rather than guessing.
- **Every deploy is tested first.** If the tests fail, nothing is deployed and the current site stays up.
- **The page refreshes itself** every 60 seconds and shows "Updated X ago" in the footer. Light and dark mode follow the visitor's system setting. A visitor's toggle choice is remembered.

## Where the data comes from

| Data | Source | Account needed |
|---|---|---|
| Videos, views, upload dates | YouTube's public RSS feed, long-form uploads only (`UULF…` playlist, so no Shorts) | No |
| Twitch live | Twitch's official API, asked by the server (falls back to [decapi.me](https://decapi.me), a free public Twitch helper) | A free Twitch app key, kept on the server only |
| Kick live | Kick's public channel endpoint | No |
| YouTube live | Each channel's public `youtube.com/channel/<id>/live` page | No |
| Subscriber counts | Each channel's public `/live` page (already loaded for the live check) | No |
| Video lengths | Each channel's public uploads page, read once per new video and then remembered | No |
| Every CORE group video | The CORE channel's public long-form uploads page (`youtube.com/playlist?list=UULF…`) | No |

### How fast things update

| What | Updated by | Delay |
|---|---|---|
| Who is live | The server (`/live.json`): Twitch every 10 seconds, Kick every 30, YouTube every 60 | Twitch about 10-40 seconds, others about 1 minute |
| Videos, thumbnails, subscriber and view counts | The server, every 3 minutes (`/data.json`) | about 3-5 minutes |
| Backup copy | GitHub Actions (on every push, plus a schedule GitHub may delay for hours) | varies |

The page reads both copies and shows the newer one. If the server is unreachable, live status falls back to
asking Twitch and Kick from the visitor's browser, and everything else to the GitHub copy.

### Trade-offs to know about

- **Twitch uses the official API; Kick and YouTube do not.** Kick's endpoint and YouTube's pages are free and need no key, but could change or rate-limit without notice. If that happens, the site shows "Status unavailable" instead of breaking.
  - **Twitch keys:** the server needs a free Twitch app's Client ID and Secret. They live only in a file on the server (`/etc/corelive.env`, see `server/README.md`), never in the repository. Without them the server uses decapi.me, which can lag several minutes.
- **The server is one machine.** If it is down, the site keeps working from the GitHub copy (slower updates). Check `/health` on the server's address to see when each job last ran.
- **The CORE uploads page isn't an official API either.** RSS only lists the latest 15 videos, so older CORE videos come from that page, with rounded view counts and dates ("2 months ago"). If it can't be read, the site keeps the last good list and still adds new uploads from RSS.
- **YouTube's `/live` page isn't an official API.** If YouTube changes that page, the YouTube check reports "unknown" and the site falls back to Twitch/Kick status. It never shows someone as live by mistake.
- **Subscriber counts are YouTube's rounded numbers** (like "1.59M"), read from the same public channel pages the live check already loads, so they cost no extra requests and no API key. If a page can't be read, the last known count stays. If counts stop refreshing for 2+ days, the site labels them "as of" a date.
- **Profile pictures are local files,** so they won't change when a creator updates theirs. Swap the file in `site/assets/` when that happens.
- **Scheduled runs pause after 60 days without a commit.** GitHub does this on purpose; the keepalive workflow prevents it.

## License

Copyright (c) 2026 the repository owner (GitHub: hertzrp), all rights reserved (see `LICENSE`). Third-party names, logos and images
are listed in `NOTICE.md`. The code is public so it can be read, not reused without permission.

*Unofficial fan hub. Not affiliated with CORE or its members.*
