// Reads the official Fantasy Premier League data and saves each player's expected points
// for the next gameweek to projections.json. Runs on GitHub (see .github/workflows/update.yml).
// If anything looks wrong it stops without touching the existing file, so the last good numbers stay.
import { readFileSync, writeFileSync } from 'node:fs';

const API = 'https://fantasy.premierleague.com/api/bootstrap-static/';
const FIX_API = 'https://fantasy.premierleague.com/api/fixtures/';
const OUT = 'projections.json';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';

async function getJson() {
  if (process.env.SOURCE_FILE) return JSON.parse(readFileSync(process.env.SOURCE_FILE, 'utf8')); // for testing
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(API, { headers: { 'user-agent': UA, accept: 'application/json' } });
      if (!res.ok) {
        const body = (await res.text()).replace(/\s+/g, ' ').slice(0, 160);
        throw new Error('HTTP ' + res.status + ' from the FPL site: ' + body);
      }
      return await res.json();
    } catch (e) {
      lastErr = e;
      await new Promise(r => setTimeout(r, 4000 * attempt));
    }
  }
  throw new Error('Could not load the FPL data: ' + lastErr.message);
}

async function getFixtures() {
  if (process.env.FIXTURES_FILE) return JSON.parse(readFileSync(process.env.FIXTURES_FILE, 'utf8')); // for testing
  try {
    const res = await fetch(FIX_API, { headers: { 'user-agent': UA, accept: 'application/json' } });
    if (!res.ok) return null;
    const f = await res.json();
    return Array.isArray(f) ? f : null;
  } catch (e) { return null; }
}

try {
  const j = await getJson();
  if (!j || !Array.isArray(j.elements) || !Array.isArray(j.teams) || !Array.isArray(j.events)) {
    throw new Error('The FPL data was not in the expected format; leaving ' + OUT + ' unchanged.');
  }
  const next = j.events.find(e => e.is_next);
  if (!next) throw new Error('The FPL site shows no upcoming gameweek; leaving ' + OUT + ' unchanged.');

  const teams = Object.fromEntries(j.teams.map(t => [t.id, String(t.short_name || '').toUpperCase()]));
  const rows = [];
  for (const p of j.elements) {
    const v = parseFloat(p.ep_next);
    if (isNaN(v) || !teams[p.team] || !p.web_name || /[|\n]/.test(p.web_name)) continue;
    rows.push({ n: p.web_name, t: teams[p.team], v: Math.round(v * 10) / 10 });
  }
  if (rows.length < 250) {
    throw new Error('Data looked incomplete (' + rows.length + ' players); leaving ' + OUT + ' unchanged.');
  }
  const data = rows
    .sort((a, b) => a.t.localeCompare(b.t) || a.n.localeCompare(b.n))
    .map(r => r.n + '|' + r.t + '|' + r.v)
    .join('\n');

  const out = {
    asOf: new Date().toISOString(),
    label: 'the official FPL site',
    source: API,
    gws: [next.id],
    data
  };
  // Fixtures for the next few gameweeks (small), so the tracker can fill opponents without calling the FPL site itself.
  const fx = await getFixtures();
  if (fx) {
    out.teams = j.teams.map(t => ({ id: t.id, name: t.name, short_name: t.short_name }));
    out.fixtures = fx
      .filter(f => f.event && f.event >= next.id && f.event <= next.id + 5)
      .map(f => ({ event: f.event, team_h: f.team_h, team_a: f.team_a, kickoff_time: f.kickoff_time }));
  }
  writeFileSync(OUT, JSON.stringify(out) + '\n');
  // Script copy: lets a web page load the numbers with a <script> tag, which works where fetch() is blocked.
  writeFileSync('projections.js', 'window.FPL_PROJECTIONS=' + JSON.stringify(out) + ';\n');
  // Plain text copy: easier for a person (or Claude) to read than JSON.
  writeFileSync('projections.txt', 'asOf: ' + out.asOf + '\nlabel: ' + out.label + '\ngameweeks: ' + out.gws.join(',') + '\n---\n' + data + '\n');
  console.log('Saved ' + rows.length + ' players for GW' + next.id);
} catch (e) {
  // Shows up as a red message on the run page, so the reason is easy to see.
  console.log('::error title=Projections update failed::' + String(e && e.message || e).replace(/\s+/g, ' ').slice(0, 400));
  process.exit(1);
}
