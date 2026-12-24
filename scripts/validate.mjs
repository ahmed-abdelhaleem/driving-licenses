// Checks the content and the built site.  npm test  (= node scripts/validate.mjs)
// 1. Rebuilds docs/ and fails on any build problem (unknown signs, terms, sources, lessons …).
// 2. Loads the built data and checks questions, the exam simulator, the dictionary,
//    sources, photo licences, diagrams and the ids used in links.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = path.join(ROOT, 'docs');
const errors = [];
const warnings = [];
const fail = (msg) => errors.push(msg);
const warn = (msg) => warnings.push(msg);
let checks = 0;
const check = (ok, msg) => { checks += 1; if (!ok) fail(msg); };

// ---------------------------------------------------------------- 1. build
const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], { encoding: 'utf8' });
const stats = JSON.parse(/Built docs\/: (\{.*\})/.exec(out)?.[1] || '{}');
check(!/problem\(s\):/.test(out), `build reported problems:\n${out.split('problem(s):')[1] || ''}`);

// ---------------------------------------------------------------- 2. load the built data like the browser does
const ctx = { window: {}, console };
vm.createContext(ctx);
for (const f of ['content', 'questions', 'signs', 'search', 'sign-bundles']) {
  vm.runInContext(fs.readFileSync(path.join(DOCS, `assets/data/${f}.js`), 'utf8'), ctx);
}
const C = ctx.window.DL_CONTENT;
const Q = ctx.window.DL_QUESTIONS;
const S = ctx.window.DL_SIGNS;
const PATHS = C.paths.map((p) => p.id);
const AREAS = Object.keys(C.areas);
const lessonIds = new Set(C.lessons.map((l) => l.id));
const signIds = new Set(S.map((s) => s.id));
const sourceIds = new Set(C.sources.map((s) => s.id));

// Ids end up in links such as #lesson.<id>; keep them to characters every host passes through.
const SAFE_ID = /^[A-Za-z0-9_~-]+$/;
for (const [kind, ids] of [['lesson', [...lessonIds]], ['term', C.glossary.map((t) => t.id)], ['sign', [...signIds]], ['source', [...sourceIds]]]) {
  const seen = new Set();
  for (const id of ids) {
    check(SAFE_ID.test(id), `${kind} id "${id}" has characters that are unsafe in a link`);
    check(!seen.has(id), `duplicate ${kind} id "${id}"`);
    seen.add(id);
  }
}

// ---------------------------------------------------------------- questions
const qIds = new Set();
for (const q of Q) {
  const where = `question ${q.id}`;
  check(!qIds.has(q.id), `duplicate question id ${q.id}`);
  qIds.add(q.id);
  check(AREAS.includes(q.area), `${where}: unknown area "${q.area}"`);
  check(q.paths.length > 0 && q.paths.every((p) => PATHS.includes(p)), `${where}: bad paths ${q.paths}`);
  check(lessonIds.has(q.lesson), `${where}: unknown lesson "${q.lesson}"`);
  check(typeof q.q === 'string' && q.q.trim().length > 5, `${where}: missing question text`);
  check(Array.isArray(q.opts) && q.opts.length >= 2 && q.opts.length <= 6, `${where}: needs 2–6 options`);
  const norm = q.opts.map((o) => String(o).replace(/<[^>]+>/g, '').trim().toLowerCase());
  check(new Set(norm).size === norm.length, `${where}: two options are the same`);
  check(norm.every((o) => o.length > 0), `${where}: empty option`);
  check(Number.isInteger(q.a) && q.a >= 0 && q.a < q.opts.length, `${where}: answer index out of range`);
  check(typeof q.ex === 'string' && q.ex.trim().length > 10, `${where}: missing explanation`);
  if (!q.gen) {
    // The build resolves every "source|location" into a citation link (and reports unknown ids).
    check(Array.isArray(q.src) && q.src.length > 0, `${where}: no source given`);
    for (const s of q.src || []) check(/class="cite" href="https:\/\//.test(s), `${where}: source is not a resolved citation link`);
  }
  for (const s of q.signs || []) check(signIds.has(s.replace(/-\d+$/, '')) || signIds.has(s), `${where}: unknown sign ${s}`);
}

// The right answer must not give itself away by being the longest one.
{
  const written = Q.filter((q) => !q.gen && q.opts.length === 4);
  const len = (o) => String(o).replace(/<[^>]+>/g, '').replace(/&[a-z#0-9]+;/g, '-').length;
  let longest = 0;
  for (const q of written) {
    const right = len(q.opts[q.a]);
    const other = Math.max(...q.opts.filter((_, i) => i !== q.a).map(len));
    if (right > other) longest += 1;
    check(right <= Math.max(other * 1.5, other + 8), `question ${q.id}: the right answer stands out as the longest (${right} against ${other} characters)`);
  }
  check(longest <= written.length * 0.35, `the right answer is the longest one in ${longest} of ${written.length} questions – run "node scripts/tools/qopts.mjs stat"`);
}

// ---------------------------------------------------------------- the exam simulator, run with the site's own code
const appCtx = { window: ctx.window, console, document: undefined, Math, Date, Map, Set, JSON };
vm.createContext(appCtx);
const strip = (f) => fs.readFileSync(path.join(ROOT, 'assets/js', f), 'utf8').replace(/^export\s+/gm, '');
vm.runInContext(`${strip('util.js')}\n${strip('store.js')}\n${strip('quiz.js')}\n${strip('course.js')}\nthis.__exam = { Course, CHECK_SIZE, CHECK_PASS, assembleExam, Practice, State, EXAM_MIX, EXAM_TRIAL, MAX_SIGN_QUESTIONS_IN_EXAM };`, appCtx);
const { assembleExam, Practice, State, EXAM_MIX, EXAM_TRIAL, MAX_SIGN_QUESTIONS_IN_EXAM } = appCtx.__exam;
const SCORED = Object.values(EXAM_MIX).reduce((a, b) => a + b, 0);
const QI = new Map(Q.map((q) => [q.id, q]));
for (const p of PATHS) {
  for (let run = 0; run < 200; run++) {
    const exam = assembleExam(p);
    const scored = exam.filter((e) => !e.trial);
    const trial = exam.filter((e) => e.trial);
    const ids = exam.map((e) => e.id);
    check(exam.length === SCORED + EXAM_TRIAL, `exam ${p}: ${exam.length} questions, expected ${SCORED + EXAM_TRIAL}`);
    check(scored.length === SCORED && trial.length === EXAM_TRIAL, `exam ${p}: wrong scored/trial split`);
    check(new Set(ids).size === ids.length, `exam ${p}: the same question twice`);
    const qs = ids.map((id) => QI.get(id));
    check(qs.every((q) => q && q.paths.includes(p)), `exam ${p}: contains a question from another licence`);
    check(qs.every((q) => !q.noExam), `exam ${p}: contains a practice-only question`);
    const byArea = {};
    for (const e of scored) { const a = QI.get(e.id).area; byArea[a] = (byArea[a] || 0) + 1; }
    for (const [a, n] of Object.entries(EXAM_MIX)) check(byArea[a] === n, `exam ${p}: ${byArea[a] || 0} ${a} questions, expected ${n}`);
    const signs = scored.filter((e) => QI.get(e.id).gen === 'sign').length;
    check(signs <= MAX_SIGN_QUESTIONS_IN_EXAM, `exam ${p}: ${signs} sign questions`);
    for (const e of exam) {
      const q = QI.get(e.id);
      check(Array.isArray(e.order) && e.order.length === q.opts.length && [...e.order].sort().join() === q.opts.map((_, i) => i).join(), `exam ${p}: bad option order for ${q.id}`);
    }
  }
  // Pool size per area, so that exams keep varying.
  for (const a of AREAS) {
    const n = Q.filter((q) => q.paths.includes(p) && q.area === a && !q.noExam).length;
    check(n >= (EXAM_MIX[a] || 0) * 2, `exam ${p}: only ${n} ${a} questions for ${EXAM_MIX[a]} places`);
  }
}

// ---------------------------------------------------------------- stages, checkpoints and repetition
{
  const { Course, CHECK_SIZE, CHECK_PASS } = appCtx.__exam;
  check(CHECK_PASS / CHECK_SIZE >= 52 / 65, 'a checkpoint must not be easier to pass than the real test');
  for (const p of C.paths) {
    const stages = Course.stages(p);
    check(stages.length === 6 && Course.guide(p), `${p.id}: needs six stages and a licence guide`);
    const all = p.modules.flatMap((m) => m.lessons);
    check(new Set(all).size === all.length, `${p.id}: a lesson appears twice in the course`);
    for (const m of stages) {
      check(m.intro && m.outcome, `${p.id}/${m.id}: needs an intro and an outcome`);
      for (let run = 0; run < 20; run++) {
        const qs = Course.checkpointQuestions(p.id, m);
        check(qs.length === CHECK_SIZE && new Set(qs.map((q) => q.id)).size === CHECK_SIZE, `${p.id}/${m.id}: the checkpoint needs ${CHECK_SIZE} different questions`);
        check(qs.every((q) => q.paths.includes(p.id) && m.lessons.includes(q.lesson)), `${p.id}/${m.id}: a checkpoint question from outside the stage`);
        check(new Set(qs.map((q) => q.lesson)).size === m.lessons.length, `${p.id}/${m.id}: the checkpoint leaves out a lesson`);
      }
    }
    // The next step always leads through lessons, then the checkpoint, stage by stage, to the exam.
    State.resetAll();
    let steps = 0;
    for (let s = Course.next(p); s.kind !== 'exam' && steps < 100; s = Course.next(p), steps++) {
      const target = s.href.split('.').pop();
      if (s.kind === 'lesson') State.markDone(target);
      else State.recordCheck(`${p.id}.${target}`, CHECK_PASS, CHECK_SIZE, true);
    }
    check(steps === Course.lessons(p).length + stages.length, `${p.id}: the course takes ${steps} steps, expected ${Course.lessons(p).length + stages.length}`);
  }
  // A wrong answer stays in the repetition pile until it was right three times, on the days it was due.
  State.resetAll();
  const id = Q[0].id;
  State.recordAnswer(id, false);
  check(State.inReview(id) && State.dueAt(id) <= Date.now(), 'repetition: a wrong answer is due at once');
  State.recordAnswer(id, true);
  const firstDue = State.dueAt(id);
  State.recordAnswer(id, true);
  check(firstDue > Date.now() && State.dueAt(id) === firstDue, 'repetition: answering early does not move a question on');
  for (let i = 0; i < 2; i++) { State.qstats[id].due = 0; State.recordAnswer(id, true); }
  check(!State.inReview(id), 'repetition: after three right answers the question leaves the pile');
  State.resetAll();
}

// ---------------------------------------------------------------- dictionary
for (const t of C.glossary) {
  const where = `term ${t.id}`;
  check(t.sv && t.en && t.def, `${where}: needs sv, en and def`);
  for (const r of t.related) check(C.glossary.some((x) => x.id === r), `${where}: unknown related term ${r}`);
  for (const l of t.lessons) check(lessonIds.has(l), `${where}: unknown lesson ${l}`);
  check(C.lessons.some((l) => l.terms.includes(t.id)), `${where}: not linked inline in any lesson`);
}
const withPictures = C.glossary.filter((t) => t.imageHtml).length;

// ---------------------------------------------------------------- lessons
for (const l of C.lessons) {
  check(l.sources.length > 0, `lesson ${l.id}: cites no source`);
  check(Array.isArray(l.recap) && l.recap.length >= 3, `lesson ${l.id}: needs a recap of at least three points`);
  for (const s of l.sources) check(sourceIds.has(s.id), `lesson ${l.id}: unknown source ${s.id}`);
  check(!/\[\[[a-z]+:/.test(l.html), `lesson ${l.id}: an unrendered [[shortcode]] is left in the page`);
  check(l.paths.every((p) => PATHS.includes(p)), `lesson ${l.id}: bad paths`);
  check(l.photos.length + l.diagrams.length + l.signs.length > 0, `lesson ${l.id}: has no picture or sign`);
  if (l.module !== 'signs') check(l.photos.length + l.diagrams.length > 0, `lesson ${l.id}: non-sign lesson has no photo or diagram`);
}

// Every lesson needs enough written questions for its "practise this lesson" round,
// counted per licence so that, for example, a car-only question does not count for riders.
const MIN_QUESTIONS_PER_LESSON = 12;
for (const l of C.lessons) {
  for (const p of l.paths) {
    const qs = Q.filter((q) => !q.gen && q.lesson === l.id && q.paths.includes(p));
    check(qs.length >= MIN_QUESTIONS_PER_LESSON, `lesson ${l.id} (${p}): only ${qs.length} written questions, expected at least ${MIN_QUESTIONS_PER_LESSON}`);
    check(qs.some((q) => Boolean(q.img)), `lesson ${l.id} (${p}): has no visual question`);
    check(Practice.pick('lesson', l.id, p).ids.length >= MIN_QUESTIONS_PER_LESSON, `Practice.pick lesson ${l.id} (${p}) returned too few questions`);
  }
}
check(Practice.pick('sign', 'T24', 'car-manual').ids.length > Practice.pick('sign', 'T24', 'motorcycle').ids.length, 'Practice.pick sign T24 did not filter by licence path');
check(Practice.pick('sign', 't24', 'car-manual').title === 'Questions about T24', 'Practice.pick sign t24 did not resolve canonical sign id');

// Bookmarks, backup export/import, and core sign tip coverage.
State.toggleSaved(Q[0].id);
check(Practice.pick('saved', null, '').ids.includes(Q[0].id), 'Practice.pick saved did not return bookmarked question');
const exported = State.exportData();
State.resetAll();
check(State.saved.size === 0, 'State.resetAll did not clear saved bookmarks');
State.importData(exported);
check(State.saved.has(Q[0].id), 'State.importData did not restore saved bookmarks');
State.resetAll();

const CORE_TIP_CATS = new Set(['A', 'B', 'C', 'D', 'E', 'T', 'M', 'SIG', 'P', 'X', 'Y']);
for (const s of S) {
  if (CORE_TIP_CATS.has(s.cat)) check(Boolean(s.tip && s.tip.trim().length > 10), `sign ${s.id}: missing practical tip`);
}

// README counts stay in sync with the built site.
const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
check(readme.includes(`**Structured lessons** (${stats.lessons})`), `README lesson count does not match ${stats.lessons}`);
check(readme.includes(`(${stats.signs}, with ${stats.signImages} images)`), `README sign count does not match ${stats.signs}/${stats.signImages}`);
check(readme.includes(`of ${C.glossary.length} Swedish licence and traffic words`) && readme.includes(`for ${withPictures} of them`), `README dictionary counts do not match ${C.glossary.length}/${withPictures}`);
check(readme.includes(`${stats.questions} written questions plus ${stats.signQuestions} sign-recognition questions`), `README question counts do not match ${stats.questions}/${stats.signQuestions}`);
check(readme.includes(`${C.photos.length} freely licensed photos`) && readme.includes(`${C.diagrams.length} diagrams drawn for the site`), `README media counts do not match ${C.photos.length}/${C.diagrams.length}`);

// ---------------------------------------------------------------- sources
for (const s of C.sources) {
  const where = `source ${s.id}`;
  check(/^https:\/\//.test(s.url), `${where}: url must be https`);
  check(/^\d{4}-\d{2}-\d{2}/.test(String(s.accessed)), `${where}: accessed date missing`);
  check(s.short && s.title && s.publisher && s.kind, `${where}: needs short, title, publisher and kind`);
  if (!s.usedBy.length && s.use !== 'images') warn(`${where}: not cited anywhere`);
}

// ---------------------------------------------------------------- photos (licences and files)
const FREE = [/^Public domain$/i, /^CC0/i, /^CC BY(-SA)? \d\.\d( [a-z]{2})?$/i, /^No restrictions$/i];
for (const p of C.photos) {
  const where = `photo ${p.id}`;
  check(FREE.some((re) => re.test(p.license)), `${where}: licence "${p.license}" is not on the free list`);
  check(p.author && p.page && p.alt && p.caption, `${where}: needs author, page, alt and caption`);
  if (/^CC BY/i.test(p.license)) check(/^https:\/\/creativecommons\.org\/licenses\//.test(p.licenseUrl), `${where}: CC licence needs its licence link`);
  const f = path.join(DOCS, 'assets/photos', `${p.id}.webp`);
  check(fs.existsSync(f), `${where}: file missing`);
  if (fs.existsSync(f)) check(fs.statSync(f).size < 250 * 1024, `${where}: file over 250 kB`);
}

// ---------------------------------------------------------------- diagrams
const svgIds = new Map();
for (const d of C.diagrams) {
  const f = path.join(ROOT, 'assets/diagrams', `${d.id}.svg`);
  check(fs.existsSync(f), `diagram ${d.id}: file missing`);
  if (!fs.existsSync(f)) continue;
  const svg = fs.readFileSync(f, 'utf8');
  check(/<title[ >]/.test(svg) && /<desc[ >]/.test(svg), `diagram ${d.id}: needs <title> and <desc> for screen readers`);
  check(/role="img"/.test(svg), `diagram ${d.id}: needs role="img"`);
  // Several diagrams can be inlined on one page, so element ids must not collide.
  for (const [, id] of svg.matchAll(/\sid="([^"]+)"/g)) {
    check(!svgIds.has(id), `diagram ${d.id}: id "${id}" is also used in ${svgIds.get(id)}`);
    svgIds.set(id, d.id);
  }
}

// ---------------------------------------------------------------- search index
const search = ctx.window.DL_SEARCH;
check(search && search.index && Object.keys(search.docs).length === stats.searchDocs, 'search index does not match the build');
for (const probe of ['B1', 'C31']) check(Object.values(search.docs).some((d) => d.title.includes(probe) || d.route === `sign.${probe}`), `search: no document for ${probe}`);

// ---------------------------------------------------------------- sizes (each published file must stay well under 16 MB)
for (const f of fs.readdirSync(path.join(DOCS, 'assets/data'))) {
  const size = fs.statSync(path.join(DOCS, 'assets/data', f)).size;
  check(size < 8 * 1024 * 1024, `docs/assets/data/${f} is ${(size / 1048576).toFixed(1)} MB`);
}

// ---------------------------------------------------------------- service worker (offline cache)
const swPath = path.join(DOCS, 'sw.js');
check(fs.existsSync(swPath), 'docs/sw.js missing');
if (fs.existsSync(swPath)) {
  const swSrc = fs.readFileSync(swPath, 'utf8');
  const pre = JSON.parse(/const PRECACHE = (\[.*\]);/.exec(swSrc)?.[1] || '[]');
  check(pre.length > 10, 'docs/sw.js PRECACHE list is empty');
  for (const rel of pre) {
    if (rel === './') continue;
    check(fs.existsSync(path.join(DOCS, rel.replace(/^\.\//, ''))), `docs/sw.js references missing file ${rel}`);
  }
}
check(!fs.readFileSync(path.join(DOCS, 'artifact.html'), 'utf8').includes('serviceWorker'), 'artifact.html must not register a service worker');

// ---------------------------------------------------------------- web app manifest
const manifestPath = path.join(DOCS, 'manifest.webmanifest');
check(fs.existsSync(manifestPath), 'docs/manifest.webmanifest missing');
if (fs.existsSync(manifestPath)) {
  const mf = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  check(Boolean(mf.name && mf.short_name && mf.start_url && Array.isArray(mf.icons) && mf.icons.length), 'docs/manifest.webmanifest is incomplete');
}

// ---------------------------------------------------------------- report
console.log(`Checked: ${stats.lessons} lessons, ${Q.length} questions (${Q.filter((q) => !q.gen).length} written + ${Q.filter((q) => q.gen).length} sign questions), ${C.glossary.length} dictionary words (${withPictures} with pictures), ${C.sources.length} sources, ${C.photos.length} photos, ${C.diagrams.length} diagrams, ${PATHS.length} exam simulators × 200 runs.`);
for (const p of PATHS) {
  const counts = AREAS.map((a) => `${a} ${Q.filter((q) => q.paths.includes(p) && q.area === a && !q.noExam).length}`).join(', ');
  console.log(`  ${p}: ${counts}`);
}
if (warnings.length) {
  console.log(`\n${warnings.length} warning(s):`);
  for (const w of warnings) console.log('  ! ' + w);
}
if (errors.length) {
  console.log(`\n${errors.length} error(s) in ${checks} checks:`);
  for (const e of errors.slice(0, 100)) console.log('  ✗ ' + e);
  process.exit(1);
}
console.log(`\nAll ${checks} checks passed.`);
