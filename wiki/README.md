# CORE Boys Wiki: weekly update

The tracker lives in the repo at `data/CORE_competition_tracker.xlsx` (outside `site/`, so it is not published on the website).

1. The tracker spreadsheet is filled in (other chat).
2. Send the .xlsx to Claude. Claude replaces `data/CORE_competition_tracker.xlsx` with it and runs `node wiki/build.mjs data/CORE_competition_tracker.xlsx`, which recomputes every number and checks it against the Standings tab.
3. If the numbers match (it refuses to write otherwise), `site/wiki-data.json` is updated. Review, then Commit and Sync.

Page: `site/wiki/` (index.html, wiki.css, wiki.js). Settings: `config/wiki.json` (guest order, Regular/Sidemen tags, avatars).
Main-site "New!" tag: `WIKI_NEW_TAG` in `site/app.js`.
