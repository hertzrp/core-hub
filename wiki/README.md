# CORE Boys Wiki: weekly update

1. The tracker spreadsheet is filled in (other chat).
2. Send the .xlsx to Claude. It runs `node wiki/build.mjs "<file>.xlsx"`, which recomputes every number and checks it against the Standings tab.
3. If the numbers match (it refuses to write otherwise), `site/wiki-data.json` is updated. Review, then Commit and Sync.

Page: `site/wiki/` (index.html, wiki.css, wiki.js). Settings: `config/wiki.json` (guest order, Regular/Sidemen tags, avatars).
Main-site "New!" tag: `WIKI_NEW_TAG` at the top of the filter section in `site/app.js`.
Preview only: `?reveal=many` keeps every revealed card open (remove before going live if not wanted).
