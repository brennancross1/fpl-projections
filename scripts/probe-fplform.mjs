// One-off test: can GitHub's servers read the FPL Form predicted-points page?
// It only records what it found in probe.json. It does not touch projections.json.
import fs from 'node:fs';

const URL_ = 'https://fplform.com/fpl-predicted-points';
const MAX = 4 * 1024 * 1024;   // the player table is at the start of a very large page
const out = { at: new Date().toISOString(), url: URL_ };

function text(h){ return h.replace(/<script[\s\S]*?<\/script>/gi,'').replace(/<style[\s\S]*?<\/style>/gi,'').replace(/<[^>]+>/g,' ').replace(/&nbsp;/g,' ').replace(/&amp;/g,'&').replace(/\s+/g,' ').trim(); }

try{
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 60000);
  const res = await fetch(URL_, {
    signal: ctl.signal,
    headers: { 'user-agent': 'fpl-projections-updater (personal project; twice daily)', 'accept': 'text/html' }
  });
  out.status = res.status;
  out.contentType = res.headers.get('content-type');
  out.server = res.headers.get('server');
  out.cfMitigated = res.headers.get('cf-mitigated');
  out.contentLength = res.headers.get('content-length');
  const reader = res.body.getReader();
  const chunks = []; let got = 0;
  while(got < MAX){
    const { done, value } = await reader.read();
    if(done) break;
    chunks.push(value); got += value.length;
  }
  try{ await reader.cancel(); }catch(e){}
  clearTimeout(timer);
  const html = Buffer.concat(chunks.map(c => Buffer.from(c))).toString('utf8');
  out.bytesRead = got;
  out.challenge = /just a moment|cf-chl|challenge-platform|attention required/i.test(html.slice(0, 20000));
  out.title = (html.match(/<title>([\s\S]*?)<\/title>/i) || [,''])[1].trim();
  out.tables = (html.match(/<table/gi) || []).length;
  const rows = html.match(/<tr[\s\S]*?<\/tr>/gi) || [];
  out.rows = rows.length;
  const cells = r => (r.match(/<t[hd][\s\S]*?<\/t[hd]>/gi) || []).map(text);
  out.headerSample = rows.slice(0, 2).map(cells);
  out.firstRows = rows.filter(r => /<td/i.test(r)).slice(0, 4).map(cells);
  out.haalandRow = (rows.find(r => /haaland/i.test(r)) ? cells(rows.find(r => /haaland/i.test(r))) : null);
  out.head = html.slice(0, 300).replace(/\s+/g, ' ');
}catch(e){
  out.error = String((e && e.message) || e);
}
fs.writeFileSync('probe.json', JSON.stringify(out, null, 2));
console.log(JSON.stringify(out, null, 2).slice(0, 3000));
