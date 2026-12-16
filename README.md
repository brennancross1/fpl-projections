# fpl-projections

Projected FPL points for every player, refreshed automatically twice a day from the
Fantasy Football Pundit points predictor. My FPL tracker reads `projections.json`.

- `projections.json`: the latest numbers (one line per player: name | club | points for each gameweek)
- `scripts/update.mjs`: reads the Pundit page and rewrites `projections.json`
- `.github/workflows/update.yml`: runs the script on a schedule. You can also run it by hand from the Actions tab.
