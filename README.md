# fpl-projections

Projected FPL points for every player (the official FPL site's expected points for the next
gameweek), refreshed automatically twice a day. My FPL tracker reads `projections.json`.

- `projections.json`: the latest numbers (one line per player: name | club | expected points)
- `scripts/update.mjs`: reads the official FPL data and rewrites `projections.json`
- `.github/workflows/update.yml`: runs the script on a schedule. You can also run it by hand from the Actions tab.
