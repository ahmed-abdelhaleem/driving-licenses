// Tools against the "longest answer is the right one" bias in the question bank.
//   node scripts/tools/qopts.mjs list <file.yaml> [minRatio]   questions whose right answer stands out as longest
//   node scripts/tools/qopts.mjs apply <patch.txt>             change option texts
//   node scripts/tools/qopts.mjs stat                          share per file
// Patch format:  "@question-id" on one line, then "<option number>=<new text>", "q=<new question>"
// or "ex=<new explanation>" lines. Option numbers count from 0, in file order.
import fs from 'node:fs';
import yaml from 'js-yaml';
const DIR = new URL('../../content/questions/', import.meta.url).pathname;
const files = fs.readdirSync(DIR).filter((f) => f.endsWith('.yaml')).sort();
export const plain = (s) => String(s).replace(/\[\[\w+:([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_, a, b) => b || a).replace(/[*_]/g, '');
const lens = (q) => q.options.map((o) => plain(o).length);
const ratio = (q) => { const l = lens(q); return l[q.answer] / Math.max(...l.filter((_, i) => i !== q.answer)); };
const [cmd, arg, arg2] = process.argv.slice(2);
if (cmd === 'stat') {
  let T = 0; let L = 0; let B = 0;
  for (const f of files) {
    const qs = yaml.load(fs.readFileSync(DIR + f, 'utf8'));
    const l = qs.filter((q) => ratio(q) > 1).length; const b = qs.filter((q) => ratio(q) > 1.25).length;
    T += qs.length; L += l; B += b;
    console.log(f.padEnd(42), String(qs.length).padStart(4), `longest ${l}`.padEnd(13), `>1.25× ${b}`);
  }
  console.log(`total ${T}: right answer longest ${(100 * L / T).toFixed(1)} %, clearly longest ${(100 * B / T).toFixed(1)} %`);
} else if (cmd === 'list') {
  for (const q of yaml.load(fs.readFileSync(DIR + arg, 'utf8'))) {
    if (ratio(q) <= Number(arg2 || 1.1)) continue;
    console.log(`@${q.id} ${plain(q.q).trim()}`);
    q.options.forEach((o, i) => console.log(` ${i}${i === q.answer ? '*' : ' '}${plain(o)}`));
  }
} else if (cmd === 'apply') {
  const patches = new Map(); let cur = null;
  for (const line of fs.readFileSync(arg, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    if (line[0] === '@') { cur = {}; patches.set(line.slice(1).trim().split(' ')[0], cur); continue; }
    const m = /^(\d|q|ex)=(.*)$/.exec(line); if (!m || !cur) throw new Error(`bad line: ${line}`);
    cur[m[1]] = m[2].trim();
  }
  let done = 0;
  for (const f of files) {
    const parts = fs.readFileSync(DIR + f, 'utf8').split(/^(?=- id: )/m); let touched = false;
    parts.forEach((part, k) => {
      const id = /^- id: (\S+)/.exec(part)?.[1]; const p = patches.get(id); if (!p) return;
      const q = yaml.load(part)[0]; const opts = q.options.slice();
      for (const [key, v] of Object.entries(p)) if (/^\d$/.test(key)) { if (opts[key] === undefined) throw new Error(`${id}: no option ${key}`); opts[key] = v; }
      let out = part.replace(/^  options:[\s\S]*?(?=^  \w)/m, `  options:\n${opts.map((o) => `    - ${JSON.stringify(o)}\n`).join('')}`);
      if (p.q) out = out.replace(/^  q:[\s\S]*?(?=^  \w)/m, `  q: ${JSON.stringify(p.q)}\n`);
      if (p.ex) out = out.replace(/^  explain:[\s\S]*?(?=^  \w)/m, `  explain: ${JSON.stringify(p.ex)}\n`);
      const nq = yaml.load(out)[0];
      if (JSON.stringify(nq.options) !== JSON.stringify(opts) || nq.answer !== q.answer) throw new Error(`${id}: rewrite failed`);
      if (ratio(nq) > 1.1) console.log(`still long: ${id} ${ratio(nq).toFixed(2)}`);
      parts[k] = out; touched = true; patches.delete(id); done += 1;
    });
    if (touched) fs.writeFileSync(DIR + f, parts.join(''));
  }
  console.log(`${done} questions changed${patches.size ? `; NOT FOUND: ${[...patches.keys()].join(', ')}` : ''}`);
}
