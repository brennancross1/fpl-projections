// Who owns whom in your mini-leagues, as counts only. No manager names or team names are saved.
// Reads the public FPL league standings, then each manager's picks for the latest gameweek whose deadline has passed.
// Any problem here is reported as a warning and never stops the projections update.

const BASE = 'https://fantasy.premierleague.com/api/';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const MAX_MANAGERS = 100;   // per league
const MAX_PAGES = 4;        // 50 managers a page

async function defaultGet(path) {
  const res = await fetch(BASE + path, { headers: { 'user-agent': UA, accept: 'application/json' } });
  if (!res.ok) throw new Error('HTTP ' + res.status + ' for ' + path);
  return res.json();
}

export function parseIds(text) {
  return Array.from(new Set(String(text || '').split(/[\s,;]+/).filter(x => /^\d{3,10}$/.test(x))));
}

// bootstrap = the FPL bootstrap-static data; teams = { teamId: 'ARS' }. Returns an array of leagues (possibly empty).
export async function fetchLeagues(ids, bootstrap, teams, get = defaultGet, now = Date.now()) {
  const done = (bootstrap.events || []).filter(e => e.deadline_time && Date.parse(e.deadline_time) <= now);
  if (!done.length || !ids.length) return [];
  const gw = done[done.length - 1].id;
  const keyOf = {};
  for (const p of bootstrap.elements) keyOf[p.id] = String(p.web_name) + '|' + teams[p.team];
  const out = [];
  for (const id of ids) {
    try {
      let name = '', entries = [], rankOf = {};
      for (let page = 1; page <= MAX_PAGES && entries.length < MAX_MANAGERS; page++) {
        const j = await get('leagues-classic/' + id + '/standings/?page_standings=' + page);
        const st = j && j.standings;
        if (!st || !Array.isArray(st.results)) throw new Error('unexpected standings for league ' + id);
        name = (j.league && j.league.name) || name;
        st.results.forEach(r => { if (r && r.entry) rankOf[r.entry] = Number(r.rank) || 0; });
        entries = entries.concat(st.results.map(r => r.entry).filter(Boolean));
        if (!st.has_next) break;
      }
      entries = entries.slice(0, MAX_MANAGERS);
      const own = {}, cap = {}, ranks = {};
      let n = 0;
      // A few at a time, so the FPL site is not hammered.
      for (let i = 0; i < entries.length; i += 5) {
        const batch = await Promise.all(entries.slice(i, i + 5).map(async e => {
          try { const r = await get('entry/' + e + '/event/' + gw + '/picks/'); return r && { picks: r.picks, rank: rankOf[e] || 0 }; } catch (err) { return null; }
        }));
        for (const b of batch) {
          if (!b || !Array.isArray(b.picks) || b.picks.length < 11) continue;
          n++;
          for (const pk of b.picks) {
            const k = keyOf[pk.element]; if (!k) continue;
            own[k] = (own[k] || 0) + 1;
            if (b.rank) (ranks[k] = ranks[k] || []).push(b.rank);
            if (pk.is_captain) cap[k] = (cap[k] || 0) + 1;
          }
        }
        await new Promise(r => setTimeout(r, 250));
      }
      // Who owns him, as averages: the owners' average league rank and how many of them are in the top three. Only for players
      // owned by 3 or more managers, so no single manager can be picked out.
      const rk = {};
      const size = Math.max(...Object.values(rankOf), entries.length, 3);
      for (const k of Object.keys(ranks)) {
        const r = ranks[k]; if (r.length < 3) continue;
        rk[k] = [Math.round(r.reduce((a, x) => a + x, 0) / r.length * 10) / 10, r.filter(x => x <= 3).length];
      }
      if (n >= 2) out.push({ id: Number(id), name: String(name).slice(0, 60), gw, n, size, own, cap, rk });
      else console.log('::warning title=League ' + id + ' skipped::only ' + n + ' squads could be read');
    } catch (e) {
      console.log('::warning title=League ' + id + ' skipped::' + String(e && e.message || e).slice(0, 200));
    }
  }
  return out;
}
