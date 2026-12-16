# fpl-projections

Projected FPL points for every player (the official FPL site's expected points for the next
gameweek), refreshed automatically twice a day. My FPL tracker reads `projections.json`.

- `projections.json`: the latest numbers (one line per player: name | club | expected points)
- `scripts/update.mjs`: reads the official FPL data and rewrites `projections.json`
- `.github/workflows/update.yml`: runs the script on a schedule. You can also run it by hand from the Actions tab.

## Where the numbers come from

The job first reads the FPL Form predicted-points table (next six gameweeks, which takes the opponent into account).
Points are saved exactly as FPL Form lists them (they assume the player appears), together with the player's chance of appearing in the next match. If that page can't be read, or it doesn't line up
with the next gameweek, it falls back to the official FPL site's own expected points for the next gameweek only.
The run page shows a yellow warning when the fallback was used.
