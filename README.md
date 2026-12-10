# CORE Hub

A fan hub for CORE: Adapt, StableRonaldo, Lacy, Marlon, JasonTheWeen and Silky. It shows:

- who's live on Twitch or Kick,
- the newest long-form videos from every YouTube channel,
- every social link, in one place.

**No server and no API keys.** GitHub hosts the site for free (GitHub Pages). It also runs the updater every 10 minutes for free (GitHub Actions). The only account you need is GitHub.

```
config/members.json         ← the only file you normally edit
collector/collect.mjs       ← fetches videos + live status, writes site/data.json
site/                       ← the website (index.html, app.js, styles.css, assets/)
test/collector.test.mjs     ← tests that run before every deploy
.github/workflows/
  update.yml                ← every 10 min: test → collect → deploy
  keepalive.yml             ← monthly commit so GitHub never pauses the schedule
```

## One-time setup (about 5 minutes)

1. **Create a repo.** On github.com, click **New repository**. Name it (e.g. `core-hub`) and set it to **Public**. Public repos get free Pages and unlimited Actions minutes.
2. **Upload the files.** On the new repo page, click **uploading an existing file**. Drag in *everything inside* this folder, including the hidden `.github` folder, then click **Commit changes**.
   - On a Mac, press `Cmd+Shift+.` in Finder to see hidden folders.
   - Or with git: `git init && git add . && git commit -m "CORE hub" && git branch -M main && git remote add origin https://github.com/<you>/core-hub.git && git push -u origin main`
3. **Turn on Pages.** Go to repo **Settings → Pages → Build and deployment → Source** and choose **GitHub Actions**.
4. **Run it once.** Go to the **Actions** tab, click **Update CORE hub**, then **Run workflow**. After about 1 minute the site is live at `https://<you>.github.io/core-hub/`.
From then on, the site updates itself every ~10 minutes.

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
| Twitch live | [decapi.me](https://decapi.me), a free public Twitch helper | No |
| Kick live | Kick's public channel endpoint | No |
| YouTube live | Each channel's public `youtube.com/channel/<id>/live` page | No |
| Subscriber counts | Each channel's public `/live` page (already loaded for the live check) | No |
| Every CORE group video | The CORE channel's public long-form uploads page (`youtube.com/playlist?list=UULF…`) | No |

### How fast "live" shows up

| Platform | Checked by | Delay |
|---|---|---|
| Twitch, Kick | **Every visitor's browser**, every 45 seconds while the tab is open | about 1 minute |
| YouTube | The GitHub job, every ~10 minutes (browsers aren't allowed to read youtube.com) | about 10–20 minutes |

If a browser check fails (for example, a rate limit), the page quietly falls back to the status the GitHub job saved. Someone live on YouTube *and* Twitch/Kick shows up right away through the Twitch/Kick check, and the YouTube option joins the "pick a platform" popup on the next GitHub run.

### Trade-offs to know about

- **The live sources are unofficial.** decapi.me and Kick's endpoint are free and need no key, but either could change or rate-limit without notice. If that happens, the site shows "Status unavailable" instead of breaking.
  - **Twitch backup:** create a free app at dev.twitch.tv. Store its Client ID and Secret as **repo secrets**, never in the code. Switch the Twitch check to the official Helix API.
- **YouTube-only streams lag by about 10–20 minutes.** That check can only run in the GitHub job, which runs every 10 minutes at best and is sometimes late. Making it instant would need a small always-on helper (e.g. a free Cloudflare Worker) that the browser can call.
- **The CORE uploads page isn't an official API either.** RSS only lists the latest 15 videos, so older CORE videos come from that page, with rounded view counts and dates ("2 months ago"). If it can't be read, the site keeps the last good list and still adds new uploads from RSS.
- **YouTube's `/live` page isn't an official API.** If YouTube changes that page, the YouTube check reports "unknown" and the site falls back to Twitch/Kick status. It never shows someone as live by mistake.
- **Subscriber counts are YouTube's rounded numbers** (like "1.59M"), read from the same public channel pages the live check already loads, so they cost no extra requests and no API key. If a page can't be read, the last known count stays. If counts stop refreshing for 2+ days, the site labels them "as of" a date.
- **Profile pictures are local files,** so they won't change when a creator updates theirs. Swap the file in `site/assets/` when that happens.
- **Scheduled runs pause after 60 days without a commit.** GitHub does this on purpose; the keepalive workflow prevents it.

*Unofficial fan hub. Not affiliated with CORE or its members.*
