// Saves each player's projected points to projections.json. Runs on GitHub (see .github/workflows/update.yml).
// 1. Preferred: the FPL Form predicted-points table (next six gameweeks, takes the opponent into account).
// 2. Fallback: the official FPL site's own expected points (next gameweek only, mostly form-based).
// If anything looks wrong it stops without touching the existing file, so the last good numbers stay.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fetchLeagues, parseIds } from './leagues.mjs';

const API = 'https://fantasy.premierleague.com/api/bootstrap-static/';
const FIX_API = 'https://fantasy.premierleague.com/api/fixtures/';
const FORM_URL = 'https://fplform.com/fpl-predicted-points';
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

// ---- FPL Form ----
function decode(t) {
  return t
    .replace(/&#x([0-9a-f]+);/gi, (m, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (m, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
}
function cellText(h) {
  return decode(h.replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}
async function getFormHtml() {
  if (process.env.FORM_FILE) return readFileSync(process.env.FORM_FILE, 'utf8'); // for testing
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 90000);
  try {
    const res = await fetch(FORM_URL, { signal: ctl.signal, headers: { 'user-agent': 'fpl-projections-updater (personal project; twice daily)', accept: 'text/html' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    // The page is huge, but the tables come first: stop reading once both have ended.
    const reader = res.body.getReader();
    const chunks = []; let got = 0, html = '';
    while (got < 16 * 1024 * 1024) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value)); got += value.length;
      html = Buffer.concat(chunks).toString('utf8');
      if ((html.match(/<\/table>/gi) || []).length >= 2) break;
    }
    try { await reader.cancel(); } catch (e) {}
    return html;
  } finally { clearTimeout(timer); }
}
// Returns { gws:[16..21], rows:[{n,t,vals:[...]}] } or throws with the reason.
function parseForm(html, nextId) {
  if (/just a moment|cf-chl|challenge-platform/i.test(html.slice(0, 20000))) throw new Error('blocked by a bot check');
  const trs = html.match(/<tr[\s\S]*?<\/tr>/gi) || [];
  let head = null, cols = null;
  for (const tr of trs) {
    const cells = (tr.match(/<t[hd][\s\S]*?<\/t[hd]>/gi) || []).map(cellText);
    if (cells.includes('Player') && cells.includes('Team') && cells.some(c => /^Pts GW\s*\d+/.test(c))) {
      head = cells;
      const pts = [];
      cells.forEach((c, i) => { const m = c.match(/^Pts GW\s*(\d+)\b/); if (m) pts.push({ gw: parseInt(m[1], 10), i }); });
      cols = { player: cells.indexOf('Player'), team: cells.indexOf('Team'), prob: cells.findIndex(c => /^Prob\.? of Appear/.test(c)), pts };
      break;
    }
  }
  if (!head) throw new Error('could not find the predicted-points table');
  cols.pts.sort((a, b) => a.gw - b.gw);
  const gws = cols.pts.map(x => x.gw);
  if (gws[0] !== nextId) throw new Error('the table starts at GW' + gws[0] + ' but the next gameweek is GW' + nextId);
  const seen = new Set(); const rows = [];
  for (const tr of trs) {
    if (!/<td/i.test(tr)) continue;
    const cells = (tr.match(/<t[hd][\s\S]*?<\/t[hd]>/gi) || []).map(cellText);
    if (cells.length !== head.length) continue;
    const n = cells[cols.player], t = String(cells[cols.team] || '').toUpperCase();
    if (!n || !/^[A-Z]{3}$/.test(t) || /[|\n]/.test(n)) continue;
    const key = n + '|' + t;
    if (seen.has(key)) continue;
    seen.add(key);
    const vals = cols.pts.map(x => parseFloat(cells[x.i]));
    if (vals.every(v => isNaN(v))) continue;
    // Their points assume the player appears. Keep them as listed and save the chance of appearing separately.
    const prob = cols.prob >= 0 ? parseFloat(cells[cols.prob]) : NaN;
    const okProb = !isNaN(prob) && prob >= 0 && prob <= 1;
    rows.push({ n, t, vals: vals.map(v => isNaN(v) ? '' : String(Math.round(v * 10) / 10)), pct: okProb ? String(Math.round(prob * 100)) : '' });
  }
  if (rows.length < 250) throw new Error('only ' + rows.length + ' players found');
  return { gws, rows };
}

try {
  const j = await getJson();
  if (!j || !Array.isArray(j.elements) || !Array.isArray(j.teams) || !Array.isArray(j.events)) {
    throw new Error('The FPL data was not in the expected format; leaving ' + OUT + ' unchanged.');
  }
  const next = j.events.find(e => e.is_next);
  if (!next) throw new Error('The FPL site shows no upcoming gameweek; leaving ' + OUT + ' unchanged.');

  const teams = Object.fromEntries(j.teams.map(t => [t.id, String(t.short_name || '').toUpperCase()]));
  // Results so far: each club's games played and recent goals, used to judge attack, defence and rotation.
  const fx = await getFixtures();
  const tstat = {};
  j.teams.forEach(t => { tstat[t.id] = { p: 0, gf: 0, ga: 0, games: [] }; });
  (fx || []).filter(f => f.finished && f.team_h_score !== null && f.team_h_score !== undefined && f.team_a_score !== null && f.team_a_score !== undefined)
    .sort((a, b) => String(a.kickoff_time).localeCompare(String(b.kickoff_time)))
    .forEach(f => {
      [[f.team_h, f.team_h_score, f.team_a_score], [f.team_a, f.team_a_score, f.team_h_score]].forEach(([id, gf, ga]) => {
        const t = tstat[id]; if (!t) return;
        t.p++; t.gf += gf; t.ga += ga; t.games.push([gf, ga]);
      });
    });
  const last6 = (t) => t.games.slice(-6);
  // Price, position, injury news and playing time come from the official data, matched by name and club.
  const POS = { 1: 'GK', 2: 'DEF', 3: 'MID', 4: 'FWD' };
  const meta = {};
  for (const p of j.elements) {
    const key = String(p.web_name) + '|' + teams[p.team];
    const games = (tstat[p.team] || {}).p || 0;
    const sec = games > 0 && Number.isFinite(p.starts) ? Math.round(Math.min(1, p.starts / games) * 100) : '';
    const num = (v) => { const x = parseFloat(v); return Number.isFinite(x) ? String(Math.round(x * 100) / 100) : ''; };
    if (!meta[key]) meta[key] = { cost: Number.isFinite(p.now_cost) ? (p.now_cost / 10).toFixed(1) : '', pos: POS[p.element_type] || '', news: String(p.news || '').replace(/[|\r\n,]+/g, ' ').trim().slice(0, 100), newsAt: p.news && p.news_added ? String(p.news_added).slice(0, 16) + 'Z' : '', sec, xg: num(p.expected_goals_per_90), xa: num(p.expected_assists_per_90) };
  }
  const extra = (n, t) => { const m = meta[n + '|' + t]; return m ? '|' + m.cost + '|' + m.pos + '|' + m.news + '|' + m.sec + '|' + m.xg + '|' + m.xa + '|' + m.newsAt : '|||||||'; };
  let out, data, count;
  try {
    const form = parseForm(await getFormHtml(), next.id);
    data = form.rows
      .sort((a, b) => a.t.localeCompare(b.t) || a.n.localeCompare(b.n))
      .map(r => r.n + '|' + r.t + '|' + r.vals.join(',') + '|' + r.pct + extra(r.n, r.t))
      .join('\n');
    count = form.rows.length;
    out = { asOf: new Date().toISOString(), label: 'FPL Form', source: FORM_URL, gws: form.gws, data };
    console.log('Using FPL Form: ' + count + ' players, GW' + form.gws[0] + '-' + form.gws[form.gws.length - 1]);
  } catch (e) {
    console.log('::warning title=FPL Form not used::' + String(e && e.message || e).replace(/\s+/g, ' ').slice(0, 300));
    const rows = [];
    for (const p of j.elements) {
      const v = parseFloat(p.ep_next);
      if (isNaN(v) || !teams[p.team] || !p.web_name || /[|\n]/.test(p.web_name)) continue;
      const cp = p.chance_of_playing_next_round;   // empty means no news, so assume fit
      rows.push({ n: p.web_name, t: teams[p.team], v: Math.round(v * 10) / 10, pct: String(cp === null || cp === undefined ? 100 : cp) });
    }
    if (rows.length < 250) {
      throw new Error('Data looked incomplete (' + rows.length + ' players); leaving ' + OUT + ' unchanged.');
    }
    data = rows
      .sort((a, b) => a.t.localeCompare(b.t) || a.n.localeCompare(b.n))
      .map(r => r.n + '|' + r.t + '|' + r.v + '|' + r.pct + extra(r.n, r.t))
      .join('\n');
    count = rows.length;
    out = { asOf: new Date().toISOString(), label: 'the official FPL site', source: API, gws: [next.id], data };
  }
  // Fixtures for the next few gameweeks (small), so the tracker can fill opponents without calling the FPL site itself.
  if (fx) {
    out.teams = j.teams.map(t => {
      const st = tstat[t.id], l6 = last6(st);
      return { id: t.id, name: t.name, short_name: t.short_name,
        soh: t.strength_overall_home, soa: t.strength_overall_away,   // 1-5 overall strength (the attack/defence ratings are not filled in this season)
        p: st.p, gf: st.gf, ga: st.ga, gf6: l6.reduce((a, g) => a + g[0], 0), ga6: l6.reduce((a, g) => a + g[1], 0), n6: l6.length, cs6: l6.filter(g => g[1] === 0).length };
    });
    out.fixtures = fx
      .filter(f => f.event && f.event >= next.id && f.event <= 38)
      .map(f => ({ event: f.event, team_h: f.team_h, team_a: f.team_a, kickoff_time: f.kickoff_time }));
  }
  // Official deadline for every gameweek, so the tracker moves on the moment one passes.
  out.deadlines = Object.fromEntries(j.events.filter(e => e.deadline_time).map(e => [e.id, e.deadline_time]));
  // Who owns whom in the mini-leagues listed in leagues.txt (counts only). If it cannot be read this time, the last saved counts stay.
  try {
    const ids = parseIds((process.env.FPL_LEAGUES || '') + ' ' + (existsSync('leagues.txt') ? readFileSync('leagues.txt', 'utf8') : ''));
    if (ids.length && !process.env.SOURCE_FILE) {
      const lg = await fetchLeagues(ids, j, teams);
      if (lg.length) { out.leagues = lg; console.log('League ownership saved for ' + lg.map(l => l.name + ' (' + l.n + ' squads, GW' + l.gw + ')').join(', ')); }
      else {
        try { const o = JSON.parse(readFileSync(OUT, 'utf8')); if (o && o.leagues) out.leagues = o.leagues; } catch (e) {}
      }
    }
  } catch (e) {
    console.log('::warning title=League ownership not saved::' + String(e && e.message || e).replace(/\s+/g, ' ').slice(0, 300));
  }
  // Keep the last version whose numbers were different, so the tracker can show what changed between two updates.
  // It rolls forward only when the player data actually changed; a run that finds the same numbers keeps the older snapshot.
  try {
    const old = JSON.parse(readFileSync(OUT, 'utf8'));
    const slim = (o) => ({ asOf: o.asOf, label: o.label, gws: o.gws, data: o.data, teams: o.teams });
    if (old && old.label === out.label) {
      if (old.data !== out.data) out.prev = slim(old);
      else if (old.prev) out.prev = old.prev;
    }
  } catch (e) { /* no earlier file: nothing to compare */ }
  writeFileSync(OUT, JSON.stringify(out) + '\n');
  // Script copy: lets a web page load the numbers with a <script> tag, which works where fetch() is blocked.
  writeFileSync('projections.js', 'window.FPL_PROJECTIONS=' + JSON.stringify(out) + ';\n');
  // Plain text copy: easier for a person (or Claude) to read than JSON.
  writeFileSync('projections.txt', 'asOf: ' + out.asOf + '\nlabel: ' + out.label + '\ngameweeks: ' + out.gws.join(',') + '\n---\n' + data + '\n');
  console.log('Saved ' + count + ' players for GW' + out.gws.join(','));
} catch (e) {
  // Shows up as a red message on the run page, so the reason is easy to see.
  console.log('::error title=Projections update failed::' + String(e && e.message || e).replace(/\s+/g, ' ').slice(0, 400));
  process.exit(1);
}
