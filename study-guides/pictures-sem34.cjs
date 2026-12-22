/* Puts real figures (from the lecture slides, or a textbook where no slide has one) into the Semester 3 and 4 guides.

     node study-guides/pictures-sem34.cjs
     node study-guides/pictures-sem34.cjs --check <file name prefix>   check those files only, change nothing

   One file per guide in pictures-sem34/, named after the guide path with / as __:
   { "<section id>": [["<picture path under study-guides/img/>", "<caption>", "<where it is from>"], ...] }
   Each section's pictures go right under its heading. Blocks this script wrote before
   (data-auto="sem34") are removed first, so it can be run again. Kept apart from figures.cjs,
   which deletes and rebuilds img/slides each time. */
const fs = require('fs');
const path = require('path');
const DIR = path.join(__dirname, 'pictures-sem34');
const esc = (s) => s.replace(/&(?!amp;|lt;|gt;|quot;|#)/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
function size(buf) {
  if (buf.readUInt32BE(0) === 0x89504e47) return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
  for (let i = 2; i < buf.length - 9;) {
    if (buf[i] !== 0xff) { i++; continue; }
    const m = buf[i + 1];
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)];
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return [0, 0];
}
const AUTO = /\n?<div class="lb-figures[^"]*" data-auto="sem34">[\s\S]*?<\/div><!-- \/sem34 -->\n?/g;
const ci = process.argv.indexOf('--check'); const only = ci > 0 ? process.argv[ci + 1] || '' : null;
let placed = 0, guides = 0; const bad = []; const seen = new Map();
for (const f of fs.readdirSync(DIR).filter((x) => x.endsWith('.json') && (only === null || x.startsWith(only)))) {
  const rel = f.replace(/\.json$/, '').split('__').join('/') + '.html';
  const file = path.join(__dirname, rel);
  const picks = JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8'));
  let html = fs.readFileSync(file, 'utf8').replace(AUTO, '\n');
  if (only !== null) {
    for (const [section, list] of Object.entries(picks)) {
      if (!html.includes(`<section class="lb-section" id="${section}">`)) bad.push(`${f}: no section #${section}`);
      if (!Array.isArray(list) || list.length > 2) bad.push(`${f}#${section}: give 1 or 2 pictures`);
      for (const p of list) {
        const [img, caption, credit] = p;
        if (!img || !caption || !credit || p.length !== 3) { bad.push(`${f}#${section}: each picture is [path, caption, credit]`); continue; }
        if (!/^sem34\/[a-z0-9-]+\/[a-z0-9-]+\/lec\d+\/[a-z0-9-]+\.jpg$/.test(img)) bad.push(`${f}#${section}: path ${img} should look like sem34/<subject>/<part>/lecNN/<name>.jpg`);
        const src = path.join(__dirname, 'img', img);
        if (!fs.existsSync(src)) { bad.push(`${f}#${section}: missing img/${img}`); continue; }
        const [w, h] = size(fs.readFileSync(src));
        if (w < 300 || h < 150) bad.push(`${f}#${section}: ${img} is only ${w}x${h}`);
        if (fs.statSync(src).size > 450000) bad.push(`${f}#${section}: ${img} is over 450 KB`);
        if (seen.has(img)) bad.push(`${f}#${section}: ${img} also used in ${seen.get(img)}`); seen.set(img, `${f}#${section}`);
        if (caption.length < 40) bad.push(`${f}#${section}: caption too short`);
      }
    }
    guides++; continue;
  }
  for (const [section, list] of Object.entries(picks)) {
    const head = new RegExp(`(<section class="lb-section" id="${section}">\\s*<h2[^>]*>[\\s\\S]*?</h2>)`);
    if (!head.test(html)) throw new Error(`${rel}: no section #${section}`);
    const figs = list.map(([img, caption, credit]) => {
      const src = path.join(__dirname, 'img', img);
      if (!fs.existsSync(src)) throw new Error(`${rel}: missing img/${img}`);
      const [w, h] = size(fs.readFileSync(src));
      return `  <figure class="lb-figure">
    <img src="/guides/img/${img}" width="${w}" height="${h}" loading="lazy" decoding="async" alt="${esc(caption)}">
    <figcaption>${esc(caption)} <span class="lb-credit">${esc(credit)}</span></figcaption>
  </figure>`;
    });
    html = html.replace(head, `$1\n<div class="lb-figures${figs.length > 1 ? ' lb-figures-2' : ''}" data-auto="sem34">\n${figs.join('\n')}\n</div><!-- /sem34 -->`);
    placed += figs.length;
  }
  fs.writeFileSync(file, html);
  guides++;
}
if (only !== null) { console.log(`${guides} files checked; ${bad.length} problems`); bad.forEach((b) => console.log('  ' + b)); process.exit(bad.length ? 1 : 0); }
console.log(`${placed} pictures placed in ${guides} guides`);
