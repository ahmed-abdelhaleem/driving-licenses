// Finds numbers in a question's right answer or explanation that its lesson does not contain.
// A hit is not always an error (a worked example has its own numbers), but every hit deserves a look.
// Usage: node scripts/tools/qnumbers.mjs [file part]   (run "npm run build" first)
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import yaml from 'js-yaml';

const ROOT = path.resolve(import.meta.dirname, '../..');
const ctx = { window: {} };
vm.createContext(ctx);
for (const f of ['content', 'questions']) vm.runInContext(fs.readFileSync(path.join(ROOT, `docs/assets/data/${f}.js`), 'utf8'), ctx);
const text = (h) => String(h).replace(/<(script|style)[\s\S]*?<\/\1>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/&nbsp;|&#160;/g, ' ').replace(/(\d),(\d{3})/g, '$1$2');
const WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15 };
const nums = (s) => new Set([...(text(s).toLowerCase().match(/\d+(?:\.\d+)?/g) || []), ...Object.entries(WORDS).filter(([w]) => new RegExp(`\\b${w}\\b`, 'i').test(s)).map(([, n]) => String(n))]);
const lessons = new Map(ctx.window.DL_CONTENT.lessons.map((l) => [l.id, nums([l.html, l.summary, ...(l.recap || [])].join(' '))]));
const fileOf = new Map();
for (const f of fs.readdirSync(path.join(ROOT, 'content/questions'))) for (const q of yaml.load(fs.readFileSync(path.join(ROOT, 'content/questions', f), 'utf8'))) fileOf.set(q.id, f);
let n = 0;
for (const q of ctx.window.DL_QUESTIONS) {
  if (q.gen || (process.argv[2] && !fileOf.get(q.id).includes(process.argv[2]))) continue;
  const have = lessons.get(q.lesson) || new Set();
  const own = nums(q.q);
  const cleaned = (s) => String(s).replace(/<a class="cite"[\s\S]*?<\/a>/g, ' ').replace(/(?:kap\.?|§§?)\s*\d+[a-z]?|\d+(?::\d+)?\s*(?:[a-z]\s*)?(?:kap\.?|§§?)|\b[A-Z]{1,3}\d+(?:-\d+)?\b|\brule \d+|\d+:\d+[a-z]?/g, ' ');
  const miss = [...nums(cleaned(`${q.opts[q.a]} . ${q.ex}`))].filter((x) => !have.has(x) && !own.has(x) && Number(x) > 2);
  if (!miss.length) continue;
  n += 1;
  console.log(`@${q.id} [${fileOf.get(q.id)}] {${q.lesson}} ${miss.join(' ')}\n   ${text(q.q).trim().slice(0, 110)} => ${text(q.opts[q.a]).slice(0, 90)}\n   ${text(q.ex).trim()}`);
}
console.log(n, 'questions with numbers the lesson does not have');
