/* Puts "Watch" boxes into the Semester 3 and 4 guides.

     node study-guides/videos-sem34.cjs            place the boxes
     node study-guides/videos-sem34.cjs --verify   re-read every video on YouTube first
     node study-guides/videos-sem34.cjs --check gct-3__immunology   only check those files, place nothing

   One file per guide in videos-sem34/, named after the guide path with / as __:
   { "<section id>": [[id, channel, title, from, to|'end', what it covers], ...] }
   Same box markup as videos.cjs, kept apart so the two lists never overwrite each other. */
const fs = require('fs');
const path = require('path');
const DIR = path.join(__dirname, 'videos-sem34');
const seconds = (t) => t.split(':').reduce((s, x) => s * 60 + Number(x), 0);
const esc = (s) => s.replace(/&(?!amp;|lt;|gt;|#)/g, '&amp;').replace(/</g, '&lt;');
function box(videos) {
  const items = videos.map(([id, channel, title, from, to, what]) => {
    const t = seconds(from);
    const url = `https://www.youtube.com/watch?v=${id}${t ? `&amp;t=${t}s` : ''}`;
    const range = to === 'end' ? `from ${from} to the end` : `from ${from} to ${to}`;
    return `    <li><a href="${url}" target="_blank" rel="noopener">${esc(channel)} · ${esc(title)}</a>
      <span class="lb-when">Watch ${range}: ${esc(what)}.</span></li>`;
  });
  return `<aside class="lb-box lb-video" data-auto="video">
    <span class="lb-box-title">Watch: explains the section above</span>
    <ul>
${items.join('\n')}
    </ul>
  </aside>
`;
}
const H = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124 Safari/537.36', 'Accept-Language': 'en-US,en;q=0.9', Cookie: 'CONSENT=YES+1; SOCS=CAI' };
// One YouTube request every ~2.5 s across all helpers on this computer, and back off when YouTube says "too many requests" (429).
const _os = require('os'), _fs = require('fs'), _p = require('path');
const _STAMP = _p.join(_os.tmpdir(), 'labobo-yt-last.txt');
const _sleep = (ms) => new Promise((z) => setTimeout(z, ms));
async function ytFetch(url, headers) {
  for (let n = 0; ; n++) {
    for (;;) {
      let last = 0; try { last = Number(_fs.readFileSync(_STAMP, 'utf8')) || 0; } catch {}
      const wait = last + 2500 - Date.now();
      if (wait <= 0) { _fs.writeFileSync(_STAMP, String(Date.now())); break; }
      await _sleep(wait + Math.floor(Math.random() * 400));
    }
    const r = await fetch(url, { headers });
    if (r.status !== 429) return r.text();
    if (n >= 4) throw new Error('YouTube is still refusing (429 too many requests); wait 15 minutes and try again');
    _fs.writeFileSync(_STAMP, String(Date.now() + 60000 * (n + 1)));
    console.error('YouTube asked us to slow down; waiting ' + (n + 1) + ' min');
  }
}
async function info(id, n = 0) {
  const r = await info1(id).catch((e) => { if (/429/.test(e.message)) throw e; return { ok: false }; });
  if (r.ok || n >= 3) return r;
  await new Promise((z) => setTimeout(z, 1500 * (n + 1)));
  return info(id, n + 1);
}
async function info1(id) {
  const h = await ytFetch('https://www.youtube.com/watch?v=' + id, H);
  const p = JSON.parse((h.match(/var ytInitialPlayerResponse = (\{.*?\});(?:var|<\/script>)/s) || [, '{}'])[1]);
  const d = JSON.parse((h.match(/var ytInitialData = (\{.*?\});<\/script>/s) || [, '{}'])[1]);
  const walk = (o, out = []) => { if (o && typeof o === 'object') { if (o.chapterRenderer) out.push(o.chapterRenderer.timeRangeStartMillis / 1000); if (o.macroMarkersListItemRenderer) { const t = o.macroMarkersListItemRenderer.onTap?.watchEndpoint?.startTimeSeconds; if (t != null) out.push(t); } Object.values(o).forEach((x) => walk(x, out)); } return out; };
  const starts = [...new Set(walk(d).map((t) => Math.round(t)))];
  return { ok: p.playabilityStatus?.status === 'OK', title: p.videoDetails?.title || '', author: p.videoDetails?.author || '', len: Number(p.videoDetails?.lengthSeconds || 0), starts };
}
(async () => {
  const ci = process.argv.indexOf('--check'); const only = ci > 0 ? process.argv[ci + 1] || '' : '';
  const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.json') && f.startsWith(only));
  const all = files.map((f) => [f.replace(/\.json$/, '').split('__').join('/') + '.html', JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'))]);
  if (process.argv.includes('--verify') || ci > 0) {
    const ids = [...new Set(all.flatMap(([, s]) => Object.values(s).flat().map((x) => x[0])))];
    const I = {};
    for (let i = 0; i < ids.length; i += 1) await Promise.all(ids.slice(i, i + 1).map(async (id) => { I[id] = await info(id).catch(() => ({ ok: false })); }));
    const bad = [];
    for (const [rel, s] of all) for (const [sec, vs] of Object.entries(s)) for (const [id, ch, title, from, to] of vs) {
      if (!I[id]) continue;
      const v = I[id], w = `${rel}#${sec} ${id}`;
      const need = [seconds(from), to === 'end' ? 0 : seconds(to)].filter((x) => x > 0);
      for (let k = 0; v.ok && v.starts.length && k < 2 && need.some((t) => !v.starts.some((x) => Math.abs(x - t) <= 1)); k++) {
        // YouTube does not always send the chapter list; look again before calling a time wrong.
        const r = await info(id); if (r.ok) v.starts = [...new Set([...v.starts, ...r.starts])];
      }
      if (!v.ok) { bad.push(`${w}: not playable`); continue; }
      if (v.author !== ch.replace(/&amp;/g, '&')) bad.push(`${w}: channel is "${v.author}"`);
      const a = seconds(from), b = to === 'end' ? v.len : seconds(to);
      if (b > v.len + 1 || a >= b) bad.push(`${w}: ${from}-${to} outside 0-${Math.floor(v.len / 60)}:${v.len % 60}`);
      if (v.starts.length && a > 0 && !v.starts.some((x) => Math.abs(x - a) <= 1)) bad.push(`${w}: ${from} is not a chapter start`);
      if (v.starts.length && to !== 'end' && !v.starts.some((x) => Math.abs(x - b) <= 1)) bad.push(`${w}: ${to} is not a chapter start (use the next chapter's start or 'end')`);
      if (!v.starts.length && (a > 0 || to !== 'end')) bad.push(`${w}: this video has no chapters, so use 0:00 to end`);
      if (v.len < 60) bad.push(`${w}: too short (a Short?)`);
    }
    console.log(`${ids.length} videos checked; ${bad.length} problems`); bad.forEach((b) => console.log('  ' + b));
    if (bad.length) process.exit(1);
    if (ci > 0) return;
  }
  let added = 0;
  for (const [rel, sections] of all) {
    const file = path.join(__dirname, rel);
    let html = fs.readFileSync(file, 'utf8');
    html = html.replace(/<aside class="lb-box lb-video" data-auto="video">[\s\S]*?<\/aside>\r?\n/g, '');
    for (const [id, videos] of Object.entries(sections)) {
      const start = html.indexOf(`<section class="lb-section" id="${id}">`);
      if (start < 0) throw new Error(`${rel}: no section #${id}`);
      const end = html.indexOf('</section>', start);
      html = html.slice(0, end) + box(videos) + html.slice(end);
      added++;
    }
    fs.writeFileSync(file, html);
  }
  console.log(`${added} Watch boxes placed in ${all.length} guides`);
})();
