// Reads Fantasy Football Pundit's points predictor page and saves projections.json.
// Runs on GitHub (see .github/workflows/update.yml). If anything looks wrong it stops
// without touching the existing file, so the last good numbers stay in place.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';

const PAGE = 'https://www.fantasyfootballpundit.com/fpl-points-predictor/';
const OUT = 'projections.json';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

async function getHtml() {
  if (process.env.SOURCE_FILE) return readFileSync(process.env.SOURCE_FILE, 'utf8'); // for testing
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(PAGE, { headers: { 'user-agent': UA, accept: 'text/html,application/xhtml+xml' } });
      if (!res.ok) {
        const body = (await res.text()).replace(/\s+/g, ' ').slice(0, 160);
        throw new Error('HTTP ' + res.status + ' from the Pundit page: ' + body);
      }
      return await res.text();
    } catch (e) {
      lastErr = e;
      await new Promise(r => setTimeout(r, 4000 * attempt));
    }
  }
  throw new Error('Could not load the Pundit page: ' + lastErr.message);
}

function parseRecords(text) {
  const recs = [];
  const seen = new Set();
  const re = /\{\\?"gw\\?":\d+,[^{}]*\}/g;
  let m;
  while ((m = re.exec(text))) {
    let o;
    try { o = JSON.parse(m[0].replace(/\\"/g, '"')); } catch { continue; }
    if (!o || o.web_name === undefined || o.predicted_points_start === undefined) continue;
    const key = o.player_code + '|' + o.gw + '|' + o.opponent_abbr;   // the page repeats records
    if (seen.has(key)) continue;
    seen.add(key);
    recs.push(o);
  }
  return recs;
}

try {
const html = await getHtml();
const recs = parseRecords(html);
if (!recs.length) throw new Error('No player records found on the page; leaving ' + OUT + ' unchanged.');

const players = {};
for (const r of recs) {
  const v = parseFloat(r.predicted_points_start);
  if (isNaN(v)) continue;
  const p = players[r.player_code] || (players[r.player_code] = { n: r.web_name, t: String(r.team_abbr || '').toUpperCase(), v: {} });
  p.v[r.gw] = (p.v[r.gw] || 0) + v;      // double gameweeks add up
}
const list = Object.values(players);
const counts = {};
list.forEach(p => Object.keys(p.v).forEach(g => { counts[g] = (counts[g] || 0) + 1; }));
const gws = Object.keys(counts).map(Number).filter(g => counts[g] >= 100).sort((a, b) => a - b);
if (list.length < 250 || !gws.length) {
  throw new Error('Page looked incomplete (' + list.length + ' players, ' + gws.length + ' gameweeks); leaving ' + OUT + ' unchanged.');
}

const data = list
  .sort((a, b) => a.t.localeCompare(b.t) || a.n.localeCompare(b.n))
  .map(p => p.n + '|' + p.t + '|' + gws.map(g => (p.v[g] === undefined ? '' : Math.round(p.v[g] * 10) / 10)).join(','))
  .join('\n');

const out = { asOf: new Date().toISOString(), source: PAGE, gws, data };
writeFileSync(OUT, JSON.stringify(out) + '\n');
console.log('Saved ' + list.length + ' players for GW' + gws[0] + '-GW' + gws[gws.length - 1]);
} catch (e) {
  // Shows up as a red message on the run page, so the reason is easy to see.
  console.log('::error title=Projections update failed::' + String(e && e.message || e).replace(/\s+/g, ' ').slice(0, 400));
  process.exit(1);
}
