(function(){'use strict';
// ---- search-options.js
// Shared by the build (Node) and the browser so the index and the queries
// treat words the same way. Swedish letters are folded (ä -> a, ö -> o, å -> a)
// so "vajningsplikt" finds "väjningsplikt".
function processTerm(term) {
  const t = term
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9-]/g, '');
  if (!t) return null;
  if (t.length < 2 && !/^[0-9]$/.test(t)) return null;
  return t;
}

const SEARCH_OPTIONS = {
  fields: ['title', 'code', 'sv', 'kw', 'text'],
  storeFields: [],
  tokenize: (text) => String(text).split(/[\s,.;:!?()"“”'’/]+/u),
  searchOptions: {
    boost: { code: 6, title: 3, sv: 2.5, kw: 2, text: 1 },
    prefix: true,
    fuzzy: (term) => (term.length > 4 ? 0.2 : false),
    combineWith: 'AND',
  },
};

// ---- util.js
// Small DOM and text helpers shared by every view.
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function shuffle(list) {
  const a = list.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function sample(list, n) {
  return shuffle(list).slice(0, n);
}

function plural(n, word, many) {
  return `${n} ${n === 1 ? word : many || `${word}s`}`;
}

function fmtDate(ts) {
  try {
    return new Date(ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
  } catch (e) {
    return '';
  }
}

function fmtClock(seconds) {
  const s = Math.max(0, Math.round(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// Plain text from an HTML string (for titles and aria labels).
function textOf(html) {
  const d = document.createElement('div');
  d.innerHTML = html;
  return d.textContent.replace(/\s+/g, ' ').trim();
}

function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// ---- store.js
// Progress kept in this browser only (localStorage). Every access is guarded:
// in private windows or previews storage can be missing, and the site must still work.
const Store = {
  prefix: 'ovningskor:',
  get(key, fallback) {
    try {
      const raw = window.localStorage.getItem(this.prefix + key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch (e) {
      return fallback;
    }
  },
  set(key, value) {
    try {
      window.localStorage.setItem(this.prefix + key, JSON.stringify(value));
    } catch (e) {
      /* storage unavailable: progress lives only for this visit */
    }
  },
  remove(key) {
    try {
      window.localStorage.removeItem(this.prefix + key);
    } catch (e) {
      /* ignore */
    }
  },
};

// Days until a question you got wrong comes back, after each right answer.
const REVIEW_DAYS = [1, 4];

const State = {
  path: Store.get('path', ''),
  theme: Store.get('theme', ''),
  done: new Set(Store.get('done', [])),
  saved: new Set(Store.get('saved', [])),
  termsDone: new Set(Store.get('terms-done', [])),
  qstats: Store.get('qstats', {}),
  exams: Store.get('exams', []),
  checks: Store.get('checks', {}), // passed and tried checkpoints, by "path.stage"

  setPath(p) {
    this.path = p;
    Store.set('path', p);
  },
  setTheme(t) {
    this.theme = t;
    if (t) Store.set('theme', t);
    else Store.remove('theme');
    this.applyTheme();
  },
  applyTheme() {
    if (typeof document === 'undefined' || !document) return;
    if (this.theme === 'light' || this.theme === 'dark') document.documentElement.dataset.theme = this.theme;
    else delete document.documentElement.dataset.theme;
  },
  toggleDone(lessonId) {
    if (this.done.has(lessonId)) this.done.delete(lessonId);
    else this.done.add(lessonId);
    Store.set('done', Array.from(this.done));
  },
  toggleSaved(qid) {
    if (this.saved.has(qid)) this.saved.delete(qid);
    else this.saved.add(qid);
    Store.set('saved', Array.from(this.saved));
    return this.saved.has(qid);
  },
  markTerm(termId, learned = true) {
    if (learned) this.termsDone.add(termId);
    else this.termsDone.delete(termId);
    Store.set('terms-done', Array.from(this.termsDone));
  },
  recordAnswer(qid, correct) {
    const s = this.qstats[qid] || { r: 0, w: 0, last: 0 };
    if (correct) s.r += 1;
    else s.w += 1;
    s.last = correct ? 1 : -1;
    s.t = Date.now();
    // Repetition: a wrong answer puts the question in box 0. Each right answer on or after
    // its due time moves it on; after three it leaves the pile.
    if (!correct) { s.b = 0; s.due = s.t; }
    else if (s.b != null && s.t >= (s.due || 0)) {
      s.b += 1;
      if (s.b > REVIEW_DAYS.length) { delete s.b; delete s.due; }
      else s.due = s.t + REVIEW_DAYS[s.b - 1] * 86400000;
    }
    this.qstats[qid] = s;
    Store.set('qstats', this.qstats);
  },
  // Questions answered wrong before repetition existed have no box yet: treat them as due now.
  inReview(qid) {
    const s = this.qstats[qid];
    return Boolean(s && (s.b != null || s.last === -1));
  },
  dueAt(qid) {
    const s = this.qstats[qid];
    return s && s.b != null ? (s.due || 0) : 0;
  },
  markDone(lessonId) {
    this.done.add(lessonId);
    Store.set('done', Array.from(this.done));
  },
  recordCheck(key, right, total, pass) {
    const old = this.checks[key];
    this.checks[key] = { right, total, pass: pass || Boolean(old && old.pass), best: Math.max(right, old ? old.best : 0), t: Date.now() };
    Store.set('checks', this.checks);
  },
  recordExam(entry) {
    this.exams.unshift(entry);
    this.exams = this.exams.slice(0, 50);
    Store.set('exams', this.exams);
  },
  exportData() {
    return {
      v: 1,
      exported: new Date().toISOString(),
      path: this.path || '',
      theme: this.theme || '',
      done: Array.from(this.done),
      saved: Array.from(this.saved),
      termsDone: Array.from(this.termsDone),
      qstats: this.qstats,
      exams: this.exams,
      checks: this.checks,
    };
  },
  importData(raw) {
    if (!raw || typeof raw !== 'object' || !raw.v) throw new Error('Invalid backup file');
    const arr = (k) => (Array.isArray(raw[k]) ? raw[k].filter((x) => typeof x === 'string') : []);
    this.path = typeof raw.path === 'string' ? raw.path : '';
    this.theme = raw.theme === 'light' || raw.theme === 'dark' ? raw.theme : '';
    this.done = new Set(arr('done'));
    this.saved = new Set(arr('saved'));
    this.termsDone = new Set(arr('termsDone'));
    const cleanStats = {};
    if (raw.qstats && typeof raw.qstats === 'object') {
      for (const [qid, s] of Object.entries(raw.qstats)) {
        if (!s || typeof s !== 'object') continue;
        cleanStats[qid] = {
          r: Number(s.r) || 0,
          w: Number(s.w) || 0,
          last: s.last === 1 ? 1 : (s.last === -1 ? -1 : 0),
          t: Number(s.t) || 0,
        };
        if (Number.isFinite(s.b)) Object.assign(cleanStats[qid], { b: s.b, due: Number(s.due) || 0 });
      }
    }
    this.qstats = cleanStats;
    this.exams = Array.isArray(raw.exams)
      ? raw.exams.filter((e) => e && typeof e.path === 'string' && Number.isFinite(e.right) && Number.isFinite(e.total)).slice(0, 50)
      : [];
    this.checks = {};
    if (raw.checks && typeof raw.checks === 'object') {
      for (const [k, c] of Object.entries(raw.checks)) {
        if (!c || !Number.isFinite(c.right) || !Number.isFinite(c.total)) continue;
        this.checks[k] = { right: c.right, total: c.total, pass: c.pass === true, best: Number(c.best) || c.right, t: Number(c.t) || 0 };
      }
    }
    Store.set('path', this.path);
    if (this.theme) Store.set('theme', this.theme); else Store.remove('theme');
    Store.set('done', Array.from(this.done));
    Store.set('saved', Array.from(this.saved));
    Store.set('terms-done', Array.from(this.termsDone));
    Store.set('qstats', this.qstats);
    Store.set('exams', this.exams);
    Store.set('checks', this.checks);
    this.applyTheme();
  },
  resetAll() {
    this.done = new Set();
    this.saved = new Set();
    this.termsDone = new Set();
    this.qstats = {};
    this.exams = [];
    this.checks = {};
    ['done', 'saved', 'terms-done', 'qstats', 'exams', 'checks', 'exam-live'].forEach((k) => Store.remove(k));
  },
};
State.applyTheme();

// ---- signs.js
// Official sign images live in a few bundles (base64 WebP) that load on demand.
// Views render <img data-sign="A1-1"> without src; hydrateSigns() fills them in.
const SIGNIMG = {};
window.DL_SIGNIMG_ADD = (map) => Object.assign(SIGNIMG, map);
const bundleLoads = {};

function loadSignBundle(name) {
  if (!bundleLoads[name]) {
    bundleLoads[name] = new Promise((resolve) => {
      const s = document.createElement('script');
      s.src = `assets/signs/bundle-${name}.js`;
      s.onload = resolve;
      s.onerror = resolve; // a missing bundle leaves grey placeholders, never breaks the page
      document.head.appendChild(s);
    });
  }
  return bundleLoads[name];
}

function signSrc(key) {
  return SIGNIMG[key] ? `data:image/webp;base64,${SIGNIMG[key]}` : '';
}

async function hydrateSigns(root) {
  const imgs = $$('img[data-sign]', root || document).filter((i) => !i.getAttribute('src'));
  if (!imgs.length) return;
  const bundleOf = window.DL_SIGN_BUNDLE_OF || {};
  const needed = new Set(imgs.map((i) => bundleOf[i.dataset.sign]).filter(Boolean));
  await Promise.all(Array.from(needed).map(loadSignBundle));
  for (const img of imgs) {
    const src = signSrc(img.dataset.sign);
    if (src) img.src = src;
  }
}

// Load every bundle when the browser is idle so search results show images quickly.
function prefetchSignBundles() {
  const all = new Set(Object.values(window.DL_SIGN_BUNDLE_OF || {}));
  const run = () => all.forEach(loadSignBundle);
  if ('requestIdleCallback' in window) window.requestIdleCallback(run, { timeout: 4000 });
  else setTimeout(run, 2500);
}

function signImgTag(key, alt, cls = '') {
  return `<img class="sign-img ${cls}" data-sign="${esc(key)}" alt="${esc(alt)}" width="64" height="64">`;
}

function signCard(sign, opts = {}) {
  const key = opts.key || sign.img;
  const variant = sign.variants.find((v) => v.key === key);
  const name = variant && variant.en ? variant.en : sign.en || sign.sv;
  return `<a class="sign-card" href="#sign.${esc(sign.id)}">${signImgTag(key, `${sign.id} ${name}`)}<span class="sign-code">${esc(key === sign.img ? sign.id : key)}</span><span class="sign-name">${esc(name)}${opts.sv ? `<span class="sv" lang="sv">${esc(sign.sv)}</span>` : ''}</span></a>`;
}

// ---- search.js
// Site search: signs (by code, English or Swedish name), lesson sections and dictionary words.
let searchIndex = null;
const TYPE_LABEL = { sign: 'Road sign', lesson: 'Lesson', term: 'Dictionary' };

function getSearchIndex() {
  if (!searchIndex) {
    searchIndex = window.MiniSearch.loadJS(window.DL_SEARCH.index, { ...SEARCH_OPTIONS, processTerm });
  }
  return searchIndex;
}

function runSearch(query, limit = 60) {
  const q = query.trim();
  if (!q) return [];
  const idx = getSearchIndex();
  let res = idx.search(q);
  if (!res.length) res = idx.search(q, { combineWith: 'OR' });
  const docs = window.DL_SEARCH.docs;
  const out = res.map((r) => ({ id: r.id, score: r.score, ...docs[r.id] }));
  // A query that is exactly a dictionary word, in Swedish or English, puts that word first.
  const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim();
  const fq = fold(q);
  const word = out.findIndex((r) => r.type === 'term' && [r.sv, r.title].some((v) => fold(v).split(/\s*\/\s*/).includes(fq)));
  if (word > 0) out.unshift(out.splice(word, 1)[0]);
  // A query that is exactly a sign code (e.g. "c31", "B 1") puts that sign first.
  const code = q.replace(/\s+/g, '').toUpperCase();
  const exact = out.findIndex((r) => r.type === 'sign' && r.id.toUpperCase() === `S:${code}`);
  if (exact > 0) out.unshift(out.splice(exact, 1)[0]);
  return out.slice(0, limit);
}

function resultIcon(r) {
  if (r.type === 'sign') return `<span class="sr-icon">${signImgTag(r.img, r.title)}</span>`;
  const letter = r.type === 'term' ? 'Aa' : '§';
  return `<span class="sr-icon" aria-hidden="true">${letter}</span>`;
}

function resultItem(r, i) {
  const meta = r.type === 'sign'
    ? `<span lang="sv">${esc(r.sv)}</span>`
    : r.type === 'term'
      ? `<span lang="sv">${esc(r.sv)}</span> · ${esc(r.snippet)}`
      : esc(r.snippet);
  return `<a class="sr-item" role="option" id="sr-${i}" href="#${esc(r.route)}" aria-selected="false">${resultIcon(r)}<span><span class="sr-type">${TYPE_LABEL[r.type] || ''}</span><span class="sr-title">${esc(r.title)}</span><span class="sr-meta">${meta}</span></span></a>`;
}

const Search = {
  lastQuery: '',
  active: -1,

  init() {
    const input = $('#q');
    const pop = $('#search-pop');
    const update = debounce(() => this.showPop(input.value), 90);
    input.addEventListener('input', update);
    input.addEventListener('focus', () => { if (input.value.trim()) this.showPop(input.value); });
    input.addEventListener('keydown', (e) => {
      const items = $$('.sr-item', pop);
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (pop.hidden || !items.length) return;
        e.preventDefault();
        this.active = (this.active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        items.forEach((el, i) => el.setAttribute('aria-selected', String(i === this.active)));
        input.setAttribute('aria-activedescendant', items[this.active].id);
        items[this.active].scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (this.active >= 0 && items[this.active]) {
          location.hash = items[this.active].getAttribute('href');
        } else {
          this.openPage(input.value);
        }
        this.hidePop();
      } else if (e.key === 'Escape') {
        this.hidePop();
      }
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.search-box')) this.hidePop();
      else if (e.target.closest('.sr-item, .sr-all')) setTimeout(() => this.hidePop(), 0);
    });
  },

  showPop(value) {
    const pop = $('#search-pop');
    const input = $('#q');
    const q = value.trim();
    this.active = -1;
    input.removeAttribute('aria-activedescendant');
    if (!q) { this.hidePop(); return; }
    const results = runSearch(q, 8);
    pop.innerHTML = results.length
      ? results.map(resultItem).join('') + `<a class="sr-all" href="#search">See all results for “${esc(q)}”</a>`
      : `<p class="sr-empty">No matches for “${esc(q)}”. Try a sign code (like B1), an English word, or the Swedish word.</p>`;
    this.lastQuery = q;
    pop.hidden = false;
    input.setAttribute('aria-expanded', 'true');
    hydrateSigns(pop);
  },

  hidePop() {
    const pop = $('#search-pop');
    pop.hidden = true;
    $('#q').setAttribute('aria-expanded', 'false');
  },

  openPage(q) {
    this.lastQuery = q.trim();
    if (location.hash === '#search') App.render();
    else location.hash = '#search';
  },
};

// ---- quiz.js
// Question rendering, practice sessions and the theory-exam simulator.
const AREA_ORDER = ['rules', 'safety', 'vehicle', 'environment', 'personal'];
const LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'];

// Our exam mix. Trafikverket publishes the five areas but not how many questions
// each area gets, so this split is the site's own choice (65 scored questions).
const EXAM_MIX = { rules: 24, safety: 17, vehicle: 10, environment: 6, personal: 8 };
const MAX_SIGN_QUESTIONS_IN_EXAM = 10;
const EXAM_TRIAL = 5;
const EXAM_SECONDS = 50 * 60;
const EXAM_PASS = 52;

const QIndex = new Map((window.DL_QUESTIONS || []).map((q) => [q.id, q]));

function questionsFor(path) {
  return (window.DL_QUESTIONS || []).filter((q) => !path || q.paths.includes(path));
}

function optionOrder(q) {
  const idx = q.opts.map((_, i) => i);
  return q.fix ? idx : shuffle(idx);
}

function assembleExam(path) {
  const pool = questionsFor(path).filter((q) => !q.noExam);
  const used = new Set();
  const picked = [];
  const take = (list, n) => {
    for (const q of shuffle(list)) {
      if (n <= 0) break;
      if (used.has(q.id)) continue;
      used.add(q.id);
      picked.push(q);
      n -= 1;
    }
    return n; // how many we could not find
  };
  let shortfall = 0;
  for (const area of AREA_ORDER) {
    let n = EXAM_MIX[area];
    if (area === 'rules') {
      const signQs = pool.filter((q) => q.gen === 'sign');
      const nSigns = Math.min(MAX_SIGN_QUESTIONS_IN_EXAM, signQs.length);
      const left = take(pool.filter((q) => q.area === 'rules' && !q.gen), n - nSigns);
      n = take(signQs, nSigns + left);
    } else {
      n = take(pool.filter((q) => q.area === area), n);
    }
    shortfall += n;
  }
  take(pool, shortfall);
  const scored = picked.slice();
  picked.length = 0;
  take(pool, EXAM_TRIAL);
  const trial = picked.slice();
  return shuffle([
    ...scored.map((q) => ({ id: q.id, trial: false })),
    ...trial.map((q) => ({ id: q.id, trial: true })),
  ]).map((it) => ({ ...it, choice: null, flag: false, order: optionOrder(QIndex.get(it.id)) }));
}

function renderOptions(q, order, chosen, reveal) {
  return order.map((i, pos) => {
    let cls = 'opt';
    if (reveal) {
      if (i === q.a) cls += ' correct';
      else if (i === chosen) cls += ' wrong';
    }
    const pressed = chosen === i ? 'true' : 'false';
    return `<button type="button" class="${cls}" data-i="${i}" aria-pressed="${pressed}" ${reveal ? 'disabled' : ''}><span class="key" aria-hidden="true">${LETTERS[pos]}</span><span>${q.opts[i]}</span></button>`;
  }).join('');
}

function feedbackHtml(q, chosen) {
  const ok = chosen === q.a;
  const lesson = q.lesson ? (window.DL_CONTENT.lessons.find((l) => l.id === q.lesson)) : null;
  return `<div class="feedback ${ok ? 'ok' : 'no'}" role="status">
    <p class="verdict">${ok ? 'Correct' : 'Not quite'}</p>
    ${ok ? '' : `<p>The right answer is: <strong>${q.opts[q.a]}</strong></p>`}
    <p>${q.ex}</p>
    <p class="small">Source: ${q.src.join(' ')}${lesson ? ` · Learn more: <a href="#lesson.${esc(lesson.id)}">${esc(lesson.title)}</a>` : ''}</p>
  </div>`;
}

function saveBtnHtml(qid) {
  const on = State.saved.has(qid);
  return `<button type="button" class="btn ghost small save-q" data-save-q="${esc(qid)}" aria-pressed="${on}" title="Save question to review later">${on ? '★ Saved' : '☆ Save'}</button>`;
}

// A self-checking question card used in lessons and practice sessions.
function mountPracticeQuestion(container, q, opts = {}) {
  const order = optionOrder(q);
  const area = window.DL_CONTENT.areas[q.area] || '';
  container.innerHTML = `<article class="qcard" data-qid="${esc(q.id)}">
    <div class="qhead"><p class="eyebrow">${opts.label ? `${esc(opts.label)} · ` : ''}${esc(area)}</p>${saveBtnHtml(q.id)}</div>
    <div class="qtext">${q.q}</div>
    ${q.img || ''}
    <div class="options" role="group" aria-label="Answer options">${renderOptions(q, order, null, false)}</div>
    <div class="fb"></div>
    <div class="btn-row next-row" hidden></div>
  </article>`;
  hydrateSigns(container);
  const card = $('.qcard', container);
  const answer = (i) => {
    if (card.dataset.done) return;
    card.dataset.done = '1';
    const correct = i === q.a;
    State.recordAnswer(q.id, correct);
    $('.options', card).innerHTML = renderOptions(q, order, i, true);
    $('.fb', card).innerHTML = feedbackHtml(q, i);
    if (opts.onAnswer) opts.onAnswer(correct, card);
  };
  card.addEventListener('click', (e) => {
    const b = e.target.closest('.opt');
    if (b && !b.disabled) answer(Number(b.dataset.i));
  });
  card.addEventListener('keydown', (e) => {
    const k = e.key.toUpperCase();
    const pos = LETTERS.indexOf(k) >= 0 ? LETTERS.indexOf(k) : ['1', '2', '3', '4', '5', '6'].indexOf(e.key);
    if (pos >= 0 && pos < order.length && !e.target.matches('input, select, textarea')) answer(order[pos]);
  });
  return card;
}

// ---------------------------------------------------------------- practice sessions
const Practice = {
  session: null,

  pick(mode, arg, path) {
    const pool = questionsFor(path);
    let list = [];
    let title = 'Practice';
    if (mode === 'quick') { list = sample(pool, 10); title = 'Quick 10'; }
    else if (mode === 'area') { list = sample(pool.filter((q) => q.area === arg), 15); title = window.DL_CONTENT.areas[arg] || 'Practice'; }
    else if (mode === 'lesson') {
      list = sample(pool.filter((q) => q.lesson === arg), 20);
      const l = window.DL_CONTENT.lessons.find((x) => x.id === arg);
      title = l ? l.title : 'Lesson questions';
    } else if (mode === 'module') {
      const p = window.DL_CONTENT.paths.find((x) => x.id === path) || window.DL_CONTENT.paths[0];
      const mod = p.modules.find((m) => m.id === arg);
      const ids = new Set(mod ? mod.lessons : []);
      list = sample(pool.filter((q) => ids.has(q.lesson)), 20);
      title = mod ? mod.title : 'Module questions';
    } else if (mode === 'signs') {
      const signIds = arg ? new Set(window.DL_SIGNS.filter((s) => s.cat === arg).map((s) => s.id)) : null;
      list = sample(pool.filter((q) => q.gen === 'sign' && (!signIds || signIds.has(q.signs[0]))), 20);
      title = arg ? `Sign drill: ${(window.DL_CONTENT.cats.find((c) => c.id === arg) || {}).en || arg}` : 'Sign drill';
    } else if (mode === 'sign') {
      const s = (window.DL_SIGNS || []).find((x) => x.id.toLowerCase() === String(arg || '').toLowerCase());
      const signId = s ? s.id : arg;
      list = shuffle(pool.filter((q) => q.signs.includes(signId) && !q.gen));
      title = `Questions about ${signId}`;
    } else if (mode === 'mistakes') {
      list = sample(Course.reviewList(path), 20);
      title = 'Your mistakes';
    } else if (mode === 'review') {
      list = shuffle(Course.reviewDue(path).slice(0, 20));
      title = 'Repeat your mistakes';
    } else if (mode === 'check') {
      const p = Course.path(path);
      const m = p && Course.stages(p).find((x) => x.id === arg);
      list = m ? Course.checkpointQuestions(path, m) : [];
      title = m ? `Checkpoint ${Course.stages(p).indexOf(m) + 1}: ${m.title}` : 'Checkpoint';
    } else if (mode === 'saved') {
      list = sample(pool.filter((q) => State.saved.has(q.id)), 20);
      title = 'Saved questions';
    } else if (mode === 'new') {
      list = sample(pool.filter((q) => !State.qstats[q.id]), 15);
      title = 'Questions you have not seen';
    }
    return { title, ids: list.map((q) => q.id) };
  },

  start(mode, arg) {
    const { title, ids } = this.pick(mode, arg, State.path);
    this.session = { title, ids, i: 0, right: 0, answered: 0, wrong: [], mode, arg, path: State.path };
  },
};

function viewPracticeRun(mode, arg) {
  const cur = Practice.session;
  // A new round when the choice or the licence changed; otherwise continue (or show the result of) the current one.
  if (!cur || cur.mode !== mode || cur.arg !== (arg || undefined) || cur.path !== State.path) {
    Practice.start(mode, arg || undefined);
  }
  const s = Practice.session;
  const main = $('#main');
  if (!s.ids.length) {
    const emptyMsg = mode === 'mistakes'
      ? 'No mistakes to repeat. Questions you answer wrong will collect here.'
      : mode === 'review'
        ? 'Nothing to repeat today. Questions you answer wrong come back here until you know them.'
        : mode === 'check'
          ? 'Choose your licence at the top first. Checkpoints belong to a licence course.'
      : mode === 'saved'
        ? 'No saved questions yet. Click “☆ Save” (or press S) on any question to bookmark tricky ones here.'
        : 'There are no questions for this choice yet.';
    main.innerHTML = `<div class="page-head"><p class="crumbs"><a href="#practice">Practice</a></p><h1>${esc(s.title)}</h1>
      <p class="lede">${emptyMsg}</p></div>
      <p class="btn-row"><a class="btn" href="#practice">Back to practice</a></p>`;
    return `${s.title}`;
  }
  if (s.i >= s.ids.length && mode === 'check') return checkpointResult(main, s);
  if (s.i >= s.ids.length) {
    const pct = Math.round((s.right / s.ids.length) * 100);
    main.innerHTML = `<div class="page-head"><p class="crumbs"><a href="#practice">Practice</a></p><h1>${esc(s.title)}: done</h1>
      <p class="lede">You answered <strong>${s.right} of ${s.ids.length}</strong> correctly (${pct}%).</p></div>
      ${s.wrong.length ? `<h2 class="section">Questions to look at again</h2><div class="review">${s.wrong.map((id) => reviewItem(QIndex.get(id), null)).join('')}</div>` : '<p>Every answer was right.</p>'}
      <p class="btn-row section"><button class="btn" id="again">Practise again</button><a class="btn ghost" href="#practice">Choose another practice</a></p>`;
    hydrateSigns(main);
    $('#again').addEventListener('click', () => { Practice.start(mode, arg || undefined); App.render(); });
    return `${s.title} results`;
  }
  const q = QIndex.get(s.ids[s.i]);
  const crumb = mode === 'check' ? `<a href="#learn.${s.path}">Course</a>` : '<a href="#practice">Practice</a>';
  main.innerHTML = `<div class="page-head"><p class="crumbs">${crumb}</p><h1>${esc(s.title)}</h1>
    <div class="progressbar" aria-hidden="true"><span style="width:${Math.round((s.i / s.ids.length) * 100)}%"></span></div>
    <p class="muted tabular">Question ${s.i + 1} of ${s.ids.length} · ${s.right} correct so far</p></div><div id="qslot"></div>
    <p class="kbd-hint">Keyboard: A–D or 1–4 to answer · Enter or → for next · S to save</p>`;
  const card = mountPracticeQuestion($('#qslot'), q, {
    label: `Question ${s.i + 1}`,
    onAnswer(correct, cardEl) {
      s.answered += 1;
      if (correct) s.right += 1;
      else s.wrong.push(q.id);
      const row = $('.next-row', cardEl);
      row.hidden = false;
      row.innerHTML = `<button class="btn" id="nextq">${s.i + 1 < s.ids.length ? 'Next question' : 'See results'}</button>`;
      $('#nextq').focus();
      $('#nextq').addEventListener('click', () => {
        s.i += 1;
        if (s.i === s.ids.length && mode === 'check') State.recordCheck(`${s.path}.${s.arg}`, s.right, s.ids.length, s.right >= CHECK_PASS);
        App.render();
      });
    },
  });
  $('.opt', card).focus({ preventScroll: true });
  return s.title;
}

// The end of a stage checkpoint: passed or not, what to read again, and where to go next.
function checkpointResult(main, s) {
  const p = Course.path(s.path);
  const stages = Course.stages(p);
  const m = stages.find((x) => x.id === s.arg);
  const pass = s.right >= CHECK_PASS;
  const nextStage = stages[stages.indexOf(m) + 1];
  const lessons = [...new Set(s.wrong.map((id) => QIndex.get(id).lesson))].map((id) => lessonMap.get(id)).filter(Boolean);
  main.innerHTML = `<div class="page-head"><p class="crumbs"><a href="#learn.${p.id}">Course</a></p><h1>${esc(s.title)}</h1></div>
    <section class="result-banner ${pass ? 'pass' : 'fail'}">
      <p class="big">${s.right} / ${s.ids.length}</p>
      <p><strong>${pass ? 'Checkpoint passed.' : 'Not passed yet.'}</strong> ${pass ? `You needed ${CHECK_PASS}.` : `You need ${CHECK_PASS}. Read the lessons below again, then try new questions.`}</p>
      <p class="btn-row" style="margin-top:.4rem">${pass
        ? (nextStage ? `<a class="btn" href="#lesson.${nextStage.lessons[0]}">Next stage: ${esc(nextStage.title)}</a>` : `<a class="btn" href="#exam.${p.id}">Take a full practice exam</a>`)
        : '<button class="btn" id="again">Try again</button>'}<a class="btn ghost" href="#learn.${p.id}">Back to the course</a></p>
    </section>
    ${lessons.length ? `<section class="section"><h2>${pass ? 'Worth another look' : 'Read these again'}</h2><div class="quick">${lessons.map((l) => `<a href="#lesson.${esc(l.id)}"><strong>${esc(l.title)}</strong><span>${plural(s.wrong.filter((id) => QIndex.get(id).lesson === l.id).length, 'wrong answer')}</span></a>`).join('')}</div></section>
    <section class="section"><h2>The questions you got wrong</h2><p class="muted" style="margin:-.5rem 0 1rem">They will also come back under “Repeat your mistakes”.</p><div class="review">${s.wrong.map((id) => reviewItem(QIndex.get(id), null)).join('')}</div></section>` : ''}`;
  hydrateSigns(main);
  const again = $('#again');
  if (again) again.addEventListener('click', () => { Practice.start('check', s.arg); App.render(); });
  return `${s.title} result`;
}

// The check at the end of a lesson: five questions, one at a time. Four right marks the lesson as learned.
function mountLessonCheck(box, lessonId, nextHtml, onPass) {
  let list = Course.lessonCheckQuestions(State.path, lessonId);
  let i = 0;
  let right = 0;
  const show = (focus) => {
    if (i >= list.length) {
      const need = Math.min(LESSON_CHECK_PASS, list.length);
      const pass = right >= need;
      if (pass) onPass();
      box.innerHTML = `<div class="result-banner ${pass ? 'pass' : 'fail'}" role="status"><p class="big">${right} / ${list.length}</p>
        <p><strong>${pass ? 'Lesson learned.' : 'Nearly there.'}</strong> ${pass ? 'It is ticked off in your course.' : `You need ${need} right. Look through the lesson again and try new questions.`}</p>
        <p class="btn-row" style="margin-top:.4rem">${pass ? nextHtml : ''}<button type="button" class="btn ${pass ? 'ghost' : ''}" id="lc-again">${pass ? 'More questions' : 'Try again'}</button></p></div>`;
      const target = $('.btn', box);
      if (target) target.focus({ preventScroll: true });
      $('#lc-again', box).addEventListener('click', () => { list = Course.lessonCheckQuestions(State.path, lessonId); i = 0; right = 0; show(true); });
      return;
    }
    const card = mountPracticeQuestion(box, QIndex.get(list[i].id), {
      label: `Question ${i + 1} of ${list.length}`,
      onAnswer(correct, cardEl) {
        if (correct) right += 1;
        const row = $('.next-row', cardEl);
        row.hidden = false;
        row.innerHTML = `<button type="button" class="btn">${i + 1 < list.length ? 'Next question' : 'See result'}</button>`;
        const b = $('.btn', row);
        b.focus({ preventScroll: true });
        b.addEventListener('click', () => { i += 1; show(true); });
      },
    });
    if (focus) {
      $('.opt', card).focus({ preventScroll: true });
      box.scrollIntoView({ block: 'start' });
    }
  };
  show(false);
}

function reviewItem(q, item, index = null) {
  if (!q) return '';
  const chosen = item ? item.choice : null;
  const isTrial = Boolean(item && item.trial);
  const isOk = Boolean(item && !item.trial && chosen === q.a);
  const isWrong = !isTrial && !isOk;
  const isFlagged = Boolean(item && item.flag);
  const status = item
    ? isTrial ? '<span class="chip">Trial question – not scored</span>'
      : isOk ? '<span class="chip green">Correct</span>'
        : chosen == null ? '<span class="chip red">Not answered</span>' : '<span class="chip red">Wrong</span>'
    : '<span class="chip red">Wrong</span>';
  const flagChip = isFlagged ? '<span class="chip yellow">Flagged</span>' : '';
  const num = index != null ? `<span class="muted tabular" style="flex:none">#${index + 1}</span>` : '';
  const attrs = index != null
    ? `id="exam-q-${index}" data-wrong="${isWrong ? '1' : ''}" data-flagged="${isFlagged ? '1' : ''}" data-trial="${isTrial ? '1' : ''}"`
    : '';
  const order = item ? item.order : q.opts.map((_, i) => i);
  return `<details ${attrs} ${item && !isTrial && chosen !== q.a ? 'open' : ''}><summary>${num}${status}${flagChip}<span>${textOf(q.q).slice(0, 140)}</span></summary>
    <div class="qtext">${q.q}</div>${q.img || ''}
    <div class="options">${renderOptions(q, order, chosen, true)}</div>
    ${feedbackHtml(q, chosen == null ? -1 : chosen).replace('Not quite', chosen == null ? 'Not answered' : 'Not quite')}
    <p class="btn-row">${saveBtnHtml(q.id)}</p>
  </details>`;
}

// ---------------------------------------------------------------- exam simulator
const Exam = {
  live: Store.get('exam-live', null),
  timer: null,

  start(path) {
    this.live = { path, started: Date.now(), items: assembleExam(path), i: 0, submitted: false };
    this.save();
  },
  save() { Store.set('exam-live', this.live); },
  clear() { this.live = null; Store.remove('exam-live'); clearInterval(this.timer); },
  remaining() { return this.live ? EXAM_SECONDS - (Date.now() - this.live.started) / 1000 : 0; },

  score() {
    const items = this.live.items;
    const scored = items.filter((it) => !it.trial);
    const right = scored.filter((it) => it.choice === QIndex.get(it.id).a).length;
    const byArea = {};
    for (const it of scored) {
      const q = QIndex.get(it.id);
      const a = byArea[q.area] || (byArea[q.area] = { n: 0, ok: 0 });
      a.n += 1;
      if (it.choice === q.a) a.ok += 1;
    }
    return { right, total: scored.length, pass: right >= EXAM_PASS, byArea };
  },

  submit() {
    if (!this.live || this.live.submitted) return;
    clearInterval(this.timer);
    const s = this.score();
    for (const it of this.live.items) {
      if (it.choice != null) State.recordAnswer(it.id, it.choice === QIndex.get(it.id).a);
    }
    this.live.submitted = true;
    this.live.finished = Date.now();
    this.live.result = s;
    this.save();
    State.recordExam({ path: this.live.path, date: this.live.finished, right: s.right, total: s.total, pass: s.pass, secs: Math.round((this.live.finished - this.live.started) / 1000) });
  },
};

function examIntro(path) {
  const p = window.DL_CONTENT.paths.find((x) => x.id === path);
  const pool = questionsFor(path);
  const F = window.DL_CONTENT.facts.theory;
  return `<div class="page-head"><p class="crumbs"><a href="#practice">Practice &amp; exam</a></p>
    <h1>Theory exam: ${esc(p ? p.title : path)}</h1>
    <p class="lede">Same format as Trafikverket's test: ${F.questions.value} questions, ${F.minutes.value} minutes, pass with ${F.passMark.value} of ${F.scored.value} points. ${F.questions.value - F.scored.value} questions are unscored trial questions, as in the real test.</p></div>
    <div class="panel" style="max-width:46rem">
      <h2>How it works</h2>
      <ul>
        <li>You can move between questions, change answers and flag questions to come back to.</li>
        <li>No feedback until you finish. Then you see your score, the areas where you made mistakes, and every question with its explanation and source.</li>
        <li>The real test does not show which questions you got wrong; this simulator does, so you can learn from them.</li>
        <li>Questions are drawn from this site's bank of ${pool.length} questions for this licence. The real test uses Trafikverket's own questions, which are not published.</li>
      </ul>
      <p class="small muted">The split between the five areas is this site's own choice. Trafikverket lists the areas but not how many questions each one gets.</p>
      <div class="btn-row"><button class="btn" id="start-exam">Start the exam</button><a class="btn ghost" href="#practice">Not yet</a></div>
    </div>`;
}

function viewExam(path) {
  hideRail();
  const main = $('#main');
  if (!path) {
    main.innerHTML = `<div class="page-head"><p class="crumbs"><a href="#practice">Practice &amp; exam</a></p><h1>Choose your licence for the exam</h1><p class="lede">Each exam has ${window.DL_CONTENT.facts.theory.questions.value} questions drawn from the chosen licence path.</p></div>
      <div class="lanes">${window.DL_CONTENT.paths.map((x) => `<a class="lane" href="#exam.${x.id}" data-pick="${x.id}">${PATH_PICT[x.id] || ''}<span class="cat">${esc(x.badge || '')}</span><h2>${esc(x.title)}</h2><p>${esc(x.blurb || '')}</p><span class="go">${Exam.live && Exam.live.path === x.id && !Exam.live.submitted ? 'Resume exam →' : 'Open exam →'}</span></a>`).join('')}</div>`;
    $$('.lane', main).forEach((a) => a.addEventListener('click', () => App.setPath(a.dataset.pick, { silent: true })));
    return 'Choose your licence · Exam';
  }
  const p = window.DL_CONTENT.paths.find((x) => x.id === path);
  if (!p) return viewNotFound();
  if (State.path !== p.id) App.setPath(p.id, { silent: true });
  const live = Exam.live;
  if (!live || live.path !== path) {
    main.innerHTML = examIntro(path);
    $('#start-exam').addEventListener('click', () => { Exam.start(path); App.render(); });
    return `Exam – ${p.title}`;
  }
  if (live.submitted) { renderExamResult(main, p); return `Exam result – ${p.title}`; }
  if (Exam.remaining() <= 0) { Exam.submit(); renderExamResult(main, p); return `Exam result – ${p.title}`; }
  renderExamQuestion(main, p);
  return `Exam – ${p.title}`;
}

function renderExamQuestion(main, p) {
  const live = Exam.live;
  const it = live.items[live.i];
  const q = QIndex.get(it.id);
  const answered = live.items.filter((x) => x.choice != null).length;
  main.innerHTML = `<div class="exam-bar" role="region" aria-label="Exam status">
      <span class="timer tabular" id="timer" aria-live="off">${fmtClock(Exam.remaining())}</span>
      <span class="tabular">Question <strong>${live.i + 1}</strong> of ${live.items.length}</span>
      <span class="tabular muted">${answered} answered</span>
      <span class="btn-row" style="margin-left:auto">${saveBtnHtml(q.id)}<button class="btn ghost small" id="flag" aria-pressed="${it.flag}">${it.flag ? 'Flagged' : 'Flag'}</button><button class="btn small" id="finish">Finish exam</button></span>
    </div>
    <article class="qcard" data-qid="${esc(q.id)}">
      <div class="qtext">${q.q}</div>
      ${q.img || ''}
      <div class="options" role="group" aria-label="Answer options">${renderOptions(q, it.order, it.choice, false)}</div>
      <div class="btn-row"><button class="btn ghost" id="prev" ${live.i === 0 ? 'disabled' : ''}>Previous</button><button class="btn" id="next">${live.i + 1 < live.items.length ? 'Next' : 'Review answers'}</button></div>
    </article>
    <p class="kbd-hint">Keyboard: A–D or 1–4 to choose · ← / → to move · F to flag · S to save</p>
    <nav class="qnav" aria-label="All questions">${live.items.map((x, i) => `<button type="button" data-go="${i}" class="${x.choice != null ? 'answered' : ''} ${x.flag ? 'flagged' : ''}" aria-current="${i === live.i}" aria-label="Question ${i + 1}${x.choice != null ? ', answered' : ''}${x.flag ? ', flagged' : ''}">${i + 1}</button>`).join('')}</nav>`;
  hydrateSigns(main);
  const go = (i) => { live.i = Math.max(0, Math.min(live.items.length - 1, i)); Exam.save(); App.render({ keepScroll: false }); };
  $('.options', main).addEventListener('click', (e) => {
    const b = e.target.closest('.opt');
    if (!b) return;
    it.choice = Number(b.dataset.i);
    Exam.save();
    $$('.opt', main).forEach((o) => o.setAttribute('aria-pressed', String(Number(o.dataset.i) === it.choice)));
    const nav = $(`.qnav [data-go="${live.i}"]`, main);
    if (nav) nav.classList.add('answered');
  });
  $('#prev').addEventListener('click', () => go(live.i - 1));
  $('#next').addEventListener('click', () => (live.i + 1 < live.items.length ? go(live.i + 1) : confirmFinish()));
  $('#flag').addEventListener('click', () => { it.flag = !it.flag; Exam.save(); App.render(); });
  $('#finish').addEventListener('click', confirmFinish);
  $('.qnav', main).addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (b) go(Number(b.dataset.go)); });
  clearInterval(Exam.timer);
  Exam.timer = setInterval(() => {
    const t = $('#timer');
    if (!t || !Exam.live || Exam.live.submitted) { clearInterval(Exam.timer); return; }
    const r = Exam.remaining();
    t.textContent = fmtClock(r);
    t.classList.toggle('low', r < 300);
    if (r <= 0) { Exam.submit(); App.render(); }
  }, 1000);

  function confirmFinish() {
    $$('.dialog-back').forEach((el) => el.remove());
    const unanswered = live.items.filter((x) => x.choice == null).length;
    const flagged = live.items.filter((x) => x.flag).length;
    const back = document.createElement('div');
    back.className = 'dialog-back';
    back.innerHTML = `<div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-t">
      <h2 id="dlg-t">Finish the exam?</h2>
      <p>${unanswered ? `<strong>${plural(unanswered, 'question')} not answered.</strong> ` : 'All questions answered. '}${flagged ? `${plural(flagged, 'question')} flagged.` : ''}</p>
      <div class="btn-row"><button class="btn" id="dlg-yes">Finish and see result</button><button class="btn ghost" id="dlg-no">Keep going</button></div></div>`;
    document.body.appendChild(back);
    $('#dlg-yes', back).focus();
    const close = () => back.remove();
    $('#dlg-no', back).addEventListener('click', close);
    back.addEventListener('click', (e) => { if (e.target === back) close(); });
    back.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    $('#dlg-yes', back).addEventListener('click', () => { close(); Exam.submit(); App.render(); });
  }
}

function renderExamResult(main, p) {
  const live = Exam.live;
  const s = live.result || Exam.score();
  const areas = window.DL_CONTENT.areas;
  const weak = AREA_ORDER.filter((a) => s.byArea[a] && s.byArea[a].ok < s.byArea[a].n);
  const mins = Math.round(((live.finished || Date.now()) - live.started) / 60000);
  const nWrong = live.items.filter((it) => !it.trial && it.choice !== QIndex.get(it.id).a).length;
  const nFlagged = live.items.filter((it) => it.flag).length;
  const nTrial = live.items.filter((it) => it.trial).length;
  const navHtml = live.items.map((it, i) => {
    const q = QIndex.get(it.id);
    const cls = `${it.trial ? 'r-trial' : (it.choice === q.a ? 'r-ok' : 'r-no')}${it.flag ? ' flagged' : ''}`;
    const verdict = it.trial ? 'trial question (unscored)' : (it.choice === q.a ? 'correct' : (it.choice == null ? 'not answered' : 'wrong'));
    return `<button type="button" data-rgo="${i}" class="${cls}" aria-label="Jump to question ${i + 1}: ${verdict}${it.flag ? ', flagged' : ''}">${i + 1}</button>`;
  }).join('');
  main.innerHTML = `<div class="page-head"><p class="crumbs"><a href="#practice">Practice &amp; exam</a></p><h1>Your result</h1></div>
    <section class="result-banner ${s.pass ? 'pass' : 'fail'}" aria-live="polite">
      <p class="eyebrow">${esc(p.title)} · ${fmtDate(live.finished || Date.now())} · ${mins} min</p>
      <p class="big">${s.right} / ${s.total}</p>
      <p><strong>${s.pass ? 'Pass.' : 'Not a pass yet.'}</strong> You need ${EXAM_PASS} of ${s.total} points. ${s.pass ? 'Keep practising the areas below to make it a safe pass.' : `You were ${EXAM_PASS - s.right} point${EXAM_PASS - s.right === 1 ? '' : 's'} short.`}</p>
    </section>
    <section class="section"><h2>Result by area</h2>
      <div class="bars">${AREA_ORDER.filter((a) => s.byArea[a]).map((a) => {
        const v = s.byArea[a];
        const pct = Math.round((v.ok / v.n) * 100);
        return `<div class="bar-row"><span>${esc(areas[a])}</span><span class="bar" role="img" aria-label="${pct}%"><span style="width:${pct}%"></span></span><span class="pct">${v.ok}/${v.n}</span></div>`;
      }).join('')}</div>
      ${weak.length ? `<p class="section">Trafikverket's result shows the areas where you made mistakes. Here they are: <strong>${weak.map((a) => esc(areas[a])).join(', ')}</strong>.</p>
      <p class="btn-row" style="margin-top:.75rem">${weak.map((a) => `<a class="btn ghost small" href="#quiz.area.${a}">Practise ${esc(areas[a].toLowerCase())}</a>`).join('')}</p>` : ''}
    </section>
    <section class="section"><h2>All questions</h2>
      <p class="muted">Wrong and unanswered questions are open. The ${EXAM_TRIAL} trial questions (faded) did not count, just like in the real test. Click any number to jump straight to that question.</p>
      <nav class="qnav" id="result-qnav" aria-label="Jump to question">${navHtml}</nav>
      <div class="btn-row" id="review-filter" role="group" aria-label="Filter reviewed questions" style="margin-top:.85rem">
        <button type="button" class="btn small" data-rf="all">All (${live.items.length})</button>
        <button type="button" class="btn small ghost" data-rf="wrong">Wrong &amp; unanswered (${nWrong})</button>
        ${nFlagged ? `<button type="button" class="btn small ghost" data-rf="flagged">Flagged (${nFlagged})</button>` : ''}
        <button type="button" class="btn small ghost" data-rf="trial">Trial (${nTrial})</button>
      </div>
      <div class="review" id="exam-review" style="margin-top:1rem">${live.items.map((it, i) => reviewItem(QIndex.get(it.id), it, i)).join('')}</div>
      <p class="empty" id="review-empty" hidden>No questions match this filter.</p>
    </section>
    <p class="btn-row section"><button class="btn" id="new-exam">Take a new exam</button><a class="btn ghost" href="#practice">Back to practice</a></p>`;
  hydrateSigns(main);
  const applyFilter = (rf) => {
    $$('#review-filter button', main).forEach((b) => b.classList.toggle('ghost', b.dataset.rf !== rf));
    let shown = 0;
    $$('#exam-review details', main).forEach((el) => {
      const ok = rf === 'all'
        || (rf === 'wrong' && el.dataset.wrong === '1')
        || (rf === 'flagged' && el.dataset.flagged === '1')
        || (rf === 'trial' && el.dataset.trial === '1');
      el.hidden = !ok;
      if (ok) shown += 1;
    });
    $('#review-empty', main).hidden = shown > 0;
  };
  $('#review-filter', main).addEventListener('click', (e) => {
    const b = e.target.closest('[data-rf]');
    if (b) applyFilter(b.dataset.rf);
  });
  $('#result-qnav', main).addEventListener('click', (e) => {
    const b = e.target.closest('[data-rgo]');
    if (!b) return;
    const el = document.getElementById(`exam-q-${b.dataset.rgo}`);
    if (!el) return;
    if (el.hidden) applyFilter('all');
    el.open = true;
    el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  $('#new-exam').addEventListener('click', () => { Exam.clear(); Exam.start(p.id); App.render(); });
}

// ---- course.js
// The course: stages, checkpoints, readiness and what to do next.
// Pure logic on top of State and the question bank; the pages live in views.js.
const CHECK_SIZE = 15;
const CHECK_PASS = 12; // 80 %, the same level as the real test (52 of 65)
const LESSON_CHECK_SIZE = 5;
const LESSON_CHECK_PASS = 4;
const READY_MIN_ANSWERS = 20; // per area, before we say anything about readiness
const READY_PCT = 85;

const Course = {
  path(id) { return (window.DL_CONTENT.paths || []).find((p) => p.id === id) || null; },
  // The stages of the theory course; the licence guide stands beside them.
  stages(p) { return p.modules.filter((m) => !m.guide); },
  guide(p) { return p.modules.find((m) => m.guide) || null; },
  lessons(p) { return this.stages(p).flatMap((m) => m.lessons); },
  stageOf(p, lessonId) { return p ? p.modules.find((m) => m.lessons.includes(lessonId)) || null : null; },

  // The two car paths share most stages, so a checkpoint passed in one counts in the other.
  check(p, m) {
    const own = State.checks[`${p.id}.${m.id}`];
    if (own) return own;
    if (!p.id.startsWith('car-')) return null;
    for (const o of window.DL_CONTENT.paths) {
      if (o.id === p.id || !o.id.startsWith('car-')) continue;
      const same = o.modules.find((x) => x.id === m.id && x.lessons.join() === m.lessons.join());
      if (same && State.checks[`${o.id}.${m.id}`]) return State.checks[`${o.id}.${m.id}`];
    }
    return null;
  },
  stageState(p, m) {
    const done = m.lessons.filter((id) => State.done.has(id)).length;
    const check = m.guide ? null : this.check(p, m);
    const passed = Boolean(check && check.pass);
    return { done, total: m.lessons.length, check, passed, complete: m.guide ? done === m.lessons.length : passed };
  },
  current(p) { return this.stages(p).find((m) => !this.stageState(p, m).complete) || null; },
  passedStages(p) { return this.stages(p).filter((m) => this.stageState(p, m).complete).length; },
  examPassed(p) { return State.exams.some((e) => e.path === p.id && e.pass); },

  // One clear next step.
  next(p) {
    const live = Exam.live;
    if (live && live.path === p.id && !live.submitted && Exam.remaining() > 0) return { kind: 'exam', href: `#exam.${p.id}`, label: 'Resume your exam', why: 'The clock is still running.' };
    const stages = this.stages(p);
    const m = this.current(p);
    if (m) {
      const n = stages.indexOf(m) + 1;
      const id = m.lessons.find((x) => !State.done.has(x));
      if (id) {
        const l = window.DL_CONTENT.lessons.find((x) => x.id === id);
        const pos = m.lessons.indexOf(id) + 1;
        return { kind: 'lesson', href: `#lesson.${id}`, label: l.title, why: `Stage ${n}: ${m.title} · lesson ${pos} of ${m.lessons.length} · about ${l.minutes} min` };
      }
      return { kind: 'check', href: `#quiz.check.${m.id}`, label: `Checkpoint ${n}: ${m.title}`, why: `${CHECK_SIZE} questions from this stage. You need ${CHECK_PASS} right to pass.` };
    }
    return { kind: 'exam', href: `#exam.${p.id}`, label: 'Take a full practice exam', why: this.examPassed(p) ? 'You have passed one. Pass several in a row before you book.' : 'You have passed every checkpoint. Now practise the real thing.' };
  },

  // Fifteen questions spread evenly over the lessons of a stage.
  checkpointQuestions(path, m) {
    const pool = questionsFor(path).filter((q) => !q.noExam && !q.gen);
    const byLesson = shuffle(m.lessons).map((id) => shuffle(pool.filter((q) => q.lesson === id)));
    const out = [];
    while (out.length < CHECK_SIZE && byLesson.some((l) => l.length)) {
      for (const l of byLesson) if (l.length && out.length < CHECK_SIZE) out.push(l.pop());
    }
    return shuffle(out);
  },
  // Questions for the check at the end of a lesson: wrong ones first, then unseen ones.
  lessonCheckQuestions(path, id) {
    const rank = (q) => { const s = State.qstats[q.id]; return !s ? 1 : (s.last === -1 ? 0 : 2); };
    const written = shuffle(questionsFor(path).filter((q) => q.lesson === id && !q.gen)).sort((a, b) => rank(a) - rank(b));
    return shuffle(written.slice(0, LESSON_CHECK_SIZE));
  },

  // Repetition: a wrong answer comes back until it has been right three times, with longer and longer gaps.
  reviewList(path) { return questionsFor(path).filter((q) => State.inReview(q.id)); },
  reviewDue(path, now = Date.now()) {
    return this.reviewList(path).filter((q) => State.dueAt(q.id) <= now).sort((a, b) => State.dueAt(a.id) - State.dueAt(b.id));
  },

  // How sure the answers so far make us, for each area of the theory test.
  readiness(path) {
    const pool = questionsFor(path);
    return AREA_ORDER.map((area) => {
      const answered = pool.filter((q) => q.area === area && State.qstats[q.id]);
      const right = answered.filter((q) => State.qstats[q.id].last === 1).length;
      const pct = answered.length ? Math.round((right / answered.length) * 100) : 0;
      const level = answered.length < READY_MIN_ANSWERS ? 'unknown' : (pct >= READY_PCT ? 'ready' : (pct >= 70 ? 'close' : 'weak'));
      return { area, answered: answered.length, right, pct, level, total: pool.filter((q) => q.area === area).length };
    });
  },
  // Ready to book: every area is ready and the last two practice exams were passed.
  readyToBook(p) {
    const last = State.exams.filter((e) => e.path === p.id).slice(0, 2);
    return last.length === 2 && last.every((e) => e.pass) && this.readiness(p.id).every((a) => a.level === 'ready');
  },
};

// ---- views.js
// Page views. Each view writes into <main> and returns the page title.
const C = () => window.DL_CONTENT;
const SIGNS = () => window.DL_SIGNS;
const signMap = new Map((window.DL_SIGNS || []).map((s) => [s.id, s]));
const lessonMap = new Map((window.DL_CONTENT.lessons || []).map((l) => [l.id, l]));
const termMap = new Map((window.DL_CONTENT.glossary || []).map((t) => [t.id, t]));
const sourceMap = new Map((window.DL_CONTENT.sources || []).map((s) => [s.id, s]));

const PATH_PICT = {
  'car-manual': `<svg class="lane-pict" viewBox="0 0 72 48" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round"><path d="M14 10v28M36 10v28M58 10v28M14 24h44"/></g><g fill="currentColor"><circle cx="14" cy="10" r="4.2"/><circle cx="36" cy="10" r="4.2"/><circle cx="58" cy="10" r="4.2"/><circle cx="14" cy="38" r="4.2"/><circle cx="36" cy="38" r="4.2"/><circle cx="58" cy="38" r="4.2"/></g><g font-family="var(--font-display)" font-weight="700" font-size="9" fill="var(--paper)" text-anchor="middle"><text x="14" y="13">1</text><text x="36" y="13">3</text><text x="58" y="13">5</text><text x="14" y="41">2</text><text x="36" y="41">4</text><text x="58" y="41">R</text></g></svg>`,
  'car-automatic': `<svg class="lane-pict" viewBox="0 0 72 48" aria-hidden="true"><rect x="2" y="6" width="68" height="36" rx="8" fill="none" stroke="currentColor" stroke-width="3"/><g font-family="var(--font-display)" font-weight="700" font-size="17" text-anchor="middle" fill="currentColor"><text x="16" y="30">P</text><text x="30" y="30">R</text><text x="44" y="30">N</text></g><rect x="50" y="12" width="15" height="24" rx="4" fill="currentColor"/><text x="57.5" y="30" font-family="var(--font-display)" font-weight="700" font-size="17" text-anchor="middle" fill="var(--paper)">D</text></svg>`,
  motorcycle: `<svg class="lane-pict" viewBox="0 0 72 48" aria-hidden="true"><g fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="14" cy="34" r="10"/><circle cx="58" cy="34" r="10"/><path d="M14 34 27 22h15l8 12M42 22l-4-9h-7M50 34 46 16h9M27 22l-5-6"/></g></svg>`,
};

function pathById(id) {
  return C().paths.find((p) => p.id === id);
}

function lessonsInPath(p) {
  return p.modules.flatMap((m) => m.lessons);
}

// ---------------------------------------------------------------- course navigation (sidebar and phone menu)
const TICK = { done: 'Learned', started: 'Started', todo: 'Not started' };
function tick(status) {
  return `<span class="tick ${status}"><span class="visually-hidden">${TICK[status]}: </span></span>`;
}
function lessonStatus(id, pool) {
  if (State.done.has(id)) return 'done';
  return pool.some((q) => q.lesson === id && !q.gen && State.qstats[q.id]) ? 'started' : 'todo';
}
function stageBadge(n, st) {
  return `<span class="stage-n ${st.complete ? 'done' : ''}" aria-hidden="true">${st.complete ? '✓' : n}</span>`;
}

function courseNavHtml(p, currentLessonId) {
  const pool = questionsFor(p.id);
  const stages = Course.stages(p);
  const open = Course.stageOf(p, currentLessonId) || Course.current(p) || stages[stages.length - 1];
  const group = (m, badge, tail) => `<details class="rail-mod" ${m === open ? 'open' : ''}><summary>${badge}<span>${esc(m.title)}</span></summary><ol>${m.lessons.map((id) => {
    const l = lessonMap.get(id);
    return l ? `<li><a href="#lesson.${id}" ${id === currentLessonId ? 'aria-current="page"' : ''}>${tick(lessonStatus(id, pool))}<span>${esc(l.title)}</span></a></li>` : '';
  }).join('')}${tail}</ol></details>`;
  const guide = Course.guide(p);
  return stages.map((m, i) => {
    const st = Course.stageState(p, m);
    return group(m, stageBadge(i + 1, st), `<li><a class="rail-check" href="#quiz.check.${m.id}">${tick(st.passed ? 'done' : 'todo')}<span>Checkpoint ${i + 1}</span></a></li>`);
  }).join('')
    + `<p class="rail-exam"><a class="btn small" href="#exam.${p.id}">Practice exam</a></p>`
    + (guide ? group(guide, '<span class="stage-n guide" aria-hidden="true">i</span>', '') : '');
}

function renderRail(currentLessonId) {
  const rail = $('#rail');
  const layout = $('#layout');
  const p = pathById(State.path);
  if (!p) { rail.hidden = true; layout.classList.remove('has-rail'); return; }
  rail.hidden = false;
  layout.classList.add('has-rail');
  rail.innerHTML = `<div class="rail-path">${PATH_PICT[p.id] ? PATH_PICT[p.id].replace('lane-pict', 'rail-pict" width="34" height="24') : ''}<a href="#learn.${p.id}">${esc(p.title)}</a></div>${courseNavHtml(p, currentLessonId)}`;
  const cur = $('[aria-current="page"]', rail);
  rail.scrollTop = cur ? Math.max(0, cur.offsetTop - rail.clientHeight / 2) : 0;
}

function hideRail() {
  $('#rail').hidden = true;
  $('#layout').classList.remove('has-rail');
}

// ---------------------------------------------------------------- home
function stageDots(p) {
  return `<ol class="stage-dots">${Course.stages(p).map((m, i) => {
    const st = Course.stageState(p, m);
    const cur = Course.current(p) === m;
    return `<li class="${cur ? 'now' : ''}"><a href="#learn.${p.id}.${m.id}">${stageBadge(i + 1, st)}<span>${esc(m.title)}</span><span class="small muted">${st.passed ? 'Passed' : `${st.done}/${st.total} lessons`}</span></a></li>`;
  }).join('')}</ol>`;
}

function dashboardHtml(p) {
  const next = Course.next(p);
  const started = next.kind !== 'lesson' || Course.lessons(p).some((id) => State.done.has(id));
  const due = Course.reviewDue(p.id).length;
  const ready = Course.readiness(p.id);
  const nReady = ready.filter((a) => a.level === 'ready').length;
  const lastExam = State.exams.find((e) => e.path === p.id);
  return `<section class="dash" aria-labelledby="dash-h">
    <div class="dash-main">
      <p class="eyebrow">${esc(p.title)}</p>
      <h1 id="dash-h">${started ? 'Continue your course' : 'Start your course'}</h1>
      <a class="next-card" href="${next.href}"><span><strong>${esc(next.label)}</strong><span>${esc(next.why)}</span></span><span class="go" aria-hidden="true">→</span></a>
    </div>
    <div class="dash-side">
      <a href="#quiz.review"><strong>${due}</strong><span>${due === 1 ? 'mistake' : 'mistakes'} to repeat today</span></a>
      <a href="#progress"><strong>${nReady} of ${ready.length}</strong><span>test areas ready</span></a>
      <a href="#exam.${p.id}"><strong>${lastExam ? `${lastExam.right}/${lastExam.total}` : '–'}</strong><span>${lastExam ? 'your last practice exam' : 'no practice exam yet'}</span></a>
    </div>
    ${stageDots(p)}
  </section>`;
}

function lanesHtml(cta) {
  return `<div class="lanes">${C().paths.map((p) => `<a class="lane" href="#learn.${p.id}" data-pick="${p.id}" ${State.path === p.id ? 'aria-current="true"' : ''}>
      ${PATH_PICT[p.id] || ''}
      <span class="cat">${esc(p.badge || '')}</span>
      <h2>${esc(p.title)}</h2>
      <p>${esc(p.blurb || '')}</p>
      <span class="go">${State.path === p.id ? 'Your course →' : cta}</span>
    </a>`).join('')}</div>`;
}

function viewHome() {
  hideRail();
  const c = C();
  const F = c.facts;
  const p = pathById(State.path);
  const mc = State.path === 'motorcycle';
  const nQuestions = (window.DL_QUESTIONS || []).length;
  const stepLink = (id, text) => (lessonMap.has(id) ? `<a href="#lesson.${id}">${text}</a>` : text);
  const intro = `<section class="hero">
    <h1>Learn Swedish driving theory in plain English</h1>
    <p class="lede">Choose the licence you are studying for. You get a course in six stages, from the first words to a full practice exam.</p>
  </section>
  ${lanesHtml('Start this course →')}
  <section class="section">
    <h2>How the course works</h2>
    <ol class="how">
      <li><strong>Read a lesson</strong><span>Short, with pictures, and in an order that builds up step by step. Every rule links to the Swedish law or official page.</span></li>
      <li><strong>Check yourself</strong><span>Five questions after each lesson. Four right, and the lesson is ticked off.</span></li>
      <li><strong>Pass the checkpoint</strong><span>${CHECK_SIZE} questions at the end of each stage. You need ${CHECK_PASS} right, the same level as the real test.</span></li>
      <li><strong>Take practice exams</strong><span>${esc(F.theory.questions.value)} questions in ${esc(F.theory.minutes.value)} minutes, like Trafikverket's test. Your mistakes come back until you know them.</span></li>
    </ol>
  </section>`;
  $('#main').innerHTML = `${p ? dashboardHtml(p) : intro}
  <section class="section">
    <h2>Look things up</h2>
    <div class="quick">
      <a href="#signs"><strong>Road signs</strong><span>All ${SIGNS().length} official signs, markings and signals, with the Swedish name and an English explanation.</span></a>
      <a href="#dictionary"><strong>Dictionary</strong><span>${c.glossary.length} Swedish traffic words in simple English, with pictures.</span></a>
      <a href="#practice"><strong>Practice and exam</strong><span>${nQuestions} questions: by topic, by sign, or as a full exam.</span></a>
      <a href="#sources"><strong>Sources</strong><span>The ${c.sources.length} laws, regulations and official pages behind this site.</span></a>
    </div>
  </section>

  <section class="section">
    <h2>The road to your licence</h2>
    <ol class="journey">
      <li><div><h3>${stepLink('learner-permit', 'Get a learner’s permit')}</h3><p>Apply to Transportstyrelsen with a health declaration and an eyesight certificate. Applying is ${esc(F.prices.permit.value)}. It takes ${esc(F.permit.processing.value)}, and the permit is valid for ${esc(F.permit.validity.value)}.</p></div></li>
      <li><div><h3>${stepLink('practice-driving', 'Practise')}</h3><p>At a driving school, privately with an approved supervisor, or both.${mc ? '' : ` Cars: from ${esc(F.ages.practiceCar.value)}.`}</p></div></li>
      <li><div><h3>${stepLink('risk-education', 'Do the risk education')}</h3><p>Two compulsory parts, done before the tests. The car course and the motorcycle course are separate.</p></div></li>
      <li><div><h3>${stepLink('theory-test', 'Pass the theory test')}</h3><p>${esc(F.theory.questions.value)} questions in ${esc(F.theory.minutes.value)} minutes; ${esc(F.theory.passMark.value)} of ${esc(F.theory.scored.value)} points to pass. ${mc ? 'Trafikverket lists translated tests for category B only, so check the language before you book.' : `The category B test can be taken in English.${p ? '' : ' For motorcycles, check the language before you book.'}`}</p></div></li>
      <li><div><h3>${stepLink(mc ? 'riding-test-mc' : 'driving-test-car', mc ? 'Pass the riding test' : 'Pass the driving test')}</h3><p>${mc ? 'A safety check, manoeuvres in a closed area, and riding in traffic.' : 'A safety check, special manoeuvres and driving in traffic.'}</p></div></li>
      <li><div><h3>${stepLink('after-the-test', 'Drive on probation')}</h3><p>For the first ${esc(F.probation.length.value)}. If your licence is revoked in that time, you must take both tests again.</p></div></li>
    </ol>
  </section>

  <section class="section">
    <div class="notice">
      <p><strong>Recent rule changes already included</strong></p>
      <ul style="margin:.4rem 0 0;padding-left:1.2rem">
        <li>From ${esc(F.supervisor.introCourseRemoved.value)}, private practice for a car licence no longer requires the introduction course (introduktionsutbildning). ${stepLink('practice-driving', 'Read more')}</li>
        <li>A theory test passed on or after ${esc(F.theory.validityChangeDate.value)} is valid for ${esc(F.theory.validity.value)} (before: four months). ${stepLink('theory-test', 'Read more')}</li>
      </ul>
    </div>
  </section>
  ${p ? `<section class="section"><h2>Your licence</h2>${lanesHtml('Switch to this course →')}</section>` : ''}`;
  $$('.lane', $('#main')).forEach((a) => a.addEventListener('click', () => App.setPath(a.dataset.pick, { silent: true })));
  return 'Swedish driving theory in English';
}

// ---------------------------------------------------------------- learn: choose a path / path overview
function viewLearn(pathId, stageId) {
  if (!pathId && State.path) pathId = State.path;
  if (!pathId) {
    hideRail();
    $('#main').innerHTML = `<div class="page-head"><h1>Choose your licence</h1><p class="lede">Each licence has its own course. Rules and signs are shared; the vehicle, the tests and some rules differ.</p></div>${lanesHtml('Start this course →')}`;
    $$('.lane', $('#main')).forEach((a) => a.addEventListener('click', () => App.setPath(a.dataset.pick, { silent: true })));
    return 'Choose your licence';
  }
  const p = pathById(pathId);
  if (!p) return viewNotFound();
  if (State.path !== p.id) App.setPath(p.id, { silent: true });
  hideRail();
  const pool = questionsFor(p.id);
  const stages = Course.stages(p);
  const all = Course.lessons(p);
  const done = all.filter((id) => State.done.has(id)).length;
  const current = Course.current(p);
  const next = Course.next(p);
  const openStage = p.modules.find((m) => m.id === stageId) || current;
  const guide = Course.guide(p);
  const lessonRows = (m) => m.lessons.map((id) => {
    const l = lessonMap.get(id);
    if (!l) return '';
    const isNext = next.href === `#lesson.${id}`;
    return `<li><a href="#lesson.${id}" class="${isNext ? 'is-next' : ''}">${tick(lessonStatus(id, pool))}<span><span class="ltitle">${esc(l.title)}</span><span class="lsum">${esc(l.summary)}</span></span><span class="lmin">${isNext ? '<span class="chip blue">Next</span>' : `${l.minutes} min`}</span></a></li>`;
  }).join('');
  const mins = (m) => m.lessons.reduce((n, id) => n + ((lessonMap.get(id) || {}).minutes || 0), 0);
  const exams = State.exams.filter((e) => e.path === p.id);
  $('#main').innerHTML = `<div class="page-head">
      <p class="eyebrow">${esc(p.badge || '')}</p>
      <h1>${esc(p.title)}</h1>
      <p class="lede">${esc(p.intro || p.blurb || '')}</p>
      <div class="progressbar" role="img" aria-label="${done} of ${all.length} lessons learned"><span style="width:${all.length ? Math.round((done / all.length) * 100) : 0}%"></span></div>
      <p class="muted small">${done} of ${all.length} lessons learned · ${Course.passedStages(p)} of ${stages.length} checkpoints passed</p>
    </div>
    <a class="next-card" href="${next.href}"><span><span class="eyebrow">Next step</span><strong>${esc(next.label)}</strong><span>${esc(next.why)}</span></span><span class="go" aria-hidden="true">→</span></a>
    <ol class="roadmap">${stages.map((m, i) => {
      const st = Course.stageState(p, m);
      const checkText = st.passed ? `Passed with ${st.check.best} of ${st.check.total}` : st.check ? `Best so far ${st.check.best} of ${st.check.total} – you need ${CHECK_PASS}` : `${CHECK_SIZE} questions, ${CHECK_PASS} right to pass`;
      return `<li class="stage ${st.complete ? 'is-done' : ''} ${m === current ? 'is-now' : ''}" id="stage-${m.id}">${stageBadge(i + 1, st)}
        <details ${m === openStage ? 'open' : ''}><summary><span class="stage-title"><h2>${esc(m.title)}</h2><span class="muted small">${st.done} of ${st.total} lessons · about ${mins(m)} min${st.passed ? ' · <strong class="ok-text">checkpoint passed</strong>' : ''}</span></span></summary>
          <p class="module-intro">${esc(m.intro)}</p>
          <p class="outcome"><strong>After this stage:</strong> ${esc(m.outcome)}</p>
          <ol class="lesson-list">${lessonRows(m)}</ol>
          <a class="checkpoint ${st.passed ? 'passed' : ''} ${next.href === `#quiz.check.${m.id}` ? 'is-next' : ''}" href="#quiz.check.${m.id}"><span><strong>Checkpoint ${i + 1}</strong><span>${checkText}</span></span><span class="go">${st.passed ? 'Take it again' : 'Start'} →</span></a>
          ${!st.passed && st.done === 0 ? '<p class="small muted" style="margin-top:.5rem">Know this already? Go straight to the checkpoint.</p>' : ''}
        </details></li>`;
    }).join('')}
      <li class="stage ${Course.examPassed(p) ? 'is-done' : ''} ${current ? '' : 'is-now'}">${stageBadge(stages.length + 1, { complete: Course.examPassed(p) })}
        <div class="stage-final"><span class="stage-title"><h2>Practice exams</h2><span class="muted small">${exams.length ? `${plural(exams.length, 'exam')} taken · best ${Math.max(...exams.map((e) => e.right))} of ${exams[0].total}` : 'The real format, against the clock'}</span></span>
        <a class="btn ${current ? 'ghost' : ''}" href="#exam.${p.id}">Open the exam</a></div></li>
    </ol>
    ${guide ? `<section class="section guide-box" id="stage-${guide.id}"><h2>${esc(guide.title)}</h2><p class="module-intro">${esc(guide.intro)}</p><ol class="lesson-list">${lessonRows(guide)}</ol></section>` : ''}`;
  if (stageId && p.modules.some((m) => m.id === stageId)) App.pendingAnchor = `stage-${stageId}`;
  return p.title;
}

// ---------------------------------------------------------------- lesson
function viewLesson(id, sectionId) {
  const l = lessonMap.get(id);
  if (!l) return viewNotFound();
  let p = pathById(State.path);
  const inPath = p && lessonsInPath(p).includes(id);
  if (!inPath) p = C().paths.find((x) => lessonsInPath(x).includes(id)) || null;
  renderRail(id);
  const mod = p ? p.modules.find((m) => m.lessons.includes(id)) : null;
  const isGuide = Boolean(mod && mod.guide);
  const stages = p ? Course.stages(p) : [];
  const order = !p ? [] : (isGuide ? mod.lessons : Course.lessons(p));
  const pos = order.indexOf(id);
  const prev = pos > 0 ? lessonMap.get(order[pos - 1]) : null;
  const next = pos >= 0 && pos < order.length - 1 ? lessonMap.get(order[pos + 1]) : null;
  const pathChips = l.paths.map((pid) => `<span class="chip ${State.path === pid ? 'green' : ''}">${esc(C().pathLabels[pid])}</span>`).join('');
  const sources = l.sources.map((s) => {
    const src = sourceMap.get(s.id);
    if (!src) return '';
    const sections = s.locs.length ? ` Cited: ${s.locs.map((loc) => citeHtml(s.id, loc)).join(' ')}` : '';
    return `<li><strong>${esc(src.title)}</strong>${src.titleEn && src.titleEn !== src.title ? ` (${esc(src.titleEn)})` : ''} — ${esc(src.publisher)}${src.consolidated ? `, ${esc(src.consolidated)}` : ''}. <a href="${esc(src.url)}" target="_blank" rel="noopener">Open the official source</a>.${sections}</li>`;
  }).join('');
  const qs = questionsFor(State.path).filter((q) => q.lesson === id);
  const stageN = mod && !isGuide ? stages.indexOf(mod) + 1 : 0;
  const lastInStage = Boolean(stageN && mod.lessons[mod.lessons.length - 1] === id);
  // After the last lesson of a stage comes its checkpoint.
  const onward = lastInStage ? { href: `#quiz.check.${mod.id}`, dir: 'Next', label: `Checkpoint ${stageN}: ${mod.title}` }
    : (next ? { href: `#lesson.${next.id}`, dir: 'Next', label: next.title }
      : (p ? { href: `#learn.${p.id}`, dir: 'Back to', label: 'Your course' } : null));
  const courseP = pathById(State.path);
  const mobileCourse = courseP ? `<details class="mobile-course"><summary>${stageN ? `Stage ${stageN}: ${esc(mod.title)} · ${mod.lessons.indexOf(id) + 1} of ${mod.lessons.length}` : esc(courseP.title)}</summary><div class="mobile-course-body rail-body">${courseNavHtml(courseP, id)}</div></details>` : '';
  const h2s = (l.headings || []).filter((h) => h.level === 'h2' && h.text && h.text.trim());
  const tocHtml = h2s.length >= 3
    ? `<nav class="toc" id="lesson-toc" aria-label="On this page"><span class="toc-label">On this page</span>${h2s.map((h) => `<a href="#lesson.${esc(l.id)}.${esc(h.id)}" data-h="${esc(h.id)}">${esc(h.text)}</a>`).join('')}</nav>`
    : '';
  $('#main').innerHTML = `<article class="lesson">
    ${mobileCourse}
    <div class="page-head">
      <p class="crumbs">${p ? `<a href="#learn.${p.id}">${esc(p.title)}</a><span aria-hidden="true">›</span>` : ''}${mod ? `<a href="#learn.${p.id}.${mod.id}">${stageN ? `Stage ${stageN}: ` : ''}${esc(mod.title)}</a>` : ''}${stageN ? `<span aria-hidden="true">›</span><span>Lesson ${mod.lessons.indexOf(id) + 1} of ${mod.lessons.length}</span>` : ''}</p>
      <h1>${esc(l.title)}</h1>
      ${l.summary ? `<p class="lede">${esc(l.summary)}</p>` : ''}
      <div class="lesson-meta"><span>${l.minutes} min read</span><span>Checked ${esc(l.updated)}</span><span class="chips">${pathChips}</span></div>
      ${State.path && !l.paths.includes(State.path) ? `<p class="notice small">This lesson is not part of the ${esc(C().pathLabels[State.path])} path, but you can still read it.</p>` : ''}
    </div>
    ${l.goals.length ? `<div class="goals"><h2>In this lesson</h2><ul>${l.goals.map((g) => `<li>${esc(g)}</li>`).join('')}</ul></div>` : ''}
    ${tocHtml}
    <div class="prose" id="lesson-body">${l.html}</div>
    ${l.recap.length ? `<section class="recap"><h2>Remember this</h2><ul>${l.recap.map((r) => `<li>${r}</li>`).join('')}</ul></section>` : ''}
    ${qs.length ? `<section class="check-yourself"><h2>Check yourself</h2><p class="muted">${LESSON_CHECK_SIZE} questions. Get ${LESSON_CHECK_PASS} right to tick off this lesson.</p><div id="cy"></div></section>` : ''}
    <p class="btn-row lesson-actions"><button type="button" class="btn ghost small" id="mark-done">${State.done.has(id) ? '✓ Learned (undo)' : 'Tick off without the questions'}</button><a class="btn ghost small" href="#quiz.lesson.${id}">Practise more on this lesson</a></p>
    <section class="lesson-sources"><h2>Sources for this lesson</h2><ol>${sources}</ol></section>
    <nav class="lesson-nav" aria-label="Lesson navigation">
      ${prev ? `<a href="#lesson.${prev.id}"><span class="dir">Previous</span><span>${esc(prev.title)}</span></a>` : '<span></span>'}
      ${onward ? `<a class="onward" href="${onward.href}"><span class="dir">${onward.dir}</span><span>${esc(onward.label)}</span></a>` : ''}
    </nav>
  </article>`;
  applyPathFilter($('#lesson-body'));
  const toc = $('#lesson-toc');
  if (toc) {
    let shown = 0;
    $$('a[data-h]', toc).forEach((a) => {
      const hEl = document.getElementById(a.dataset.h);
      const hidden = !hEl || Boolean(hEl.closest('.only.hidden-for-path'));
      a.hidden = hidden;
      if (!hidden) shown += 1;
    });
    if (shown < 2) toc.hidden = true;
    toc.addEventListener('click', (e) => {
      const a = e.target.closest('a[data-h]');
      if (!a) return;
      const target = document.getElementById(a.dataset.h);
      if (!target) return;
      e.preventDefault();
      try { history.replaceState(null, '', a.getAttribute('href')); } catch (err) { /* ignore */ }
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
  $$('table', $('#lesson-body')).forEach((t) => {
    if (t.parentElement.classList.contains('table-wrap')) return;
    const w = document.createElement('div');
    w.className = 'table-wrap';
    t.replaceWith(w);
    w.appendChild(t);
  });
  const syncDone = () => {
    $('#mark-done').textContent = State.done.has(id) ? '✓ Learned (undo)' : 'Tick off without the questions';
    renderRail(id);
  };
  if (qs.length) {
    mountLessonCheck($('#cy'), id, onward ? `<a class="btn" href="${onward.href}">${onward.dir}: ${esc(onward.label)}</a>` : '', () => { State.markDone(id); syncDone(); });
  }
  $('#mark-done').addEventListener('click', () => { State.toggleDone(id); syncDone(); });
  if (sectionId) App.pendingAnchor = sectionId;
  return l.title;
}

function citeHtml(id, loc) {
  const s = sourceMap.get(id);
  if (!s) return '';
  let href = s.url;
  let label = s.short || s.title;
  if (loc) {
    const [k, p] = loc.includes(':') ? loc.split(':') : [null, loc];
    if (s.section) href = s.section.replace('{k}', k ?? '').replace('{p}', p);
    label = (s.kind === 'law' || s.kind === 'regulation') ? (k ? `${s.short} ${k} kap. ${p} §` : `${s.short} ${p} §`) : `${s.short} ${loc}`;
  }
  return `<a class="cite" href="${esc(href)}" target="_blank" rel="noopener">${esc(label)}</a>`;
}

// Show only the "Only for ..." blocks that match the chosen licence path.
function applyPathFilter(root) {
  $$('.only', root).forEach((el) => {
    const paths = (el.dataset.paths || '').split(' ');
    el.classList.toggle('hidden-for-path', Boolean(State.path) && !paths.includes(State.path));
  });
}

// ---------------------------------------------------------------- road signs
function viewSigns(catId) {
  hideRail();
  const cats = C().cats;
  const cat = catId ? cats.find((c) => c.id.toLowerCase() === catId.toLowerCase()) : null;
  const tabs = `<nav class="cat-tabs" aria-label="Sign categories"><a href="#signs" ${!cat ? 'aria-current="page"' : ''}>Overview</a>${cats.map((c) => `<a href="#signs.${c.id}" ${cat && cat.id === c.id ? 'aria-current="page"' : ''}>${esc(c.id)} <span class="n">${esc(c.en)}</span></a>`).join('')}</nav>`;
  if (!cat) {
    $('#main').innerHTML = `<div class="page-head"><h1>Road signs, markings and signals</h1>
      <p class="lede">All ${SIGNS().length} entries in Transportstyrelsen's official catalogue, grouped the way the Road Signs Ordinance (Vägmärkesförordningen) groups them. Tap a sign for its meaning in English, the official Swedish text and the lessons that use it.</p></div>
      ${tabs}
      <div class="filter-row"><label class="visually-hidden" for="all-sign-filter">Filter all signs</label><input class="field" id="all-sign-filter" type="search" placeholder="Filter all ${SIGNS().length} signs by code, English or Swedish name…" style="max-width:26rem"><a class="btn ghost small" href="#quiz.signs">Drill all signs</a></div>
      <div class="sign-grid" id="all-sign-results" hidden style="margin-bottom:1.5rem"></div>
      <p class="empty" id="all-sign-empty" hidden>No sign matches that filter.</p>
      <div class="quick" id="sign-cat-cards">${cats.map((c) => {
        const first = SIGNS().filter((s) => s.cat === c.id).slice(0, 4);
        return `<a href="#signs.${c.id}"><strong>${esc(c.id)} · ${esc(c.en)}</strong><span lang="sv"><i>${esc(c.sv)}</i></span><span class="chips" style="margin-top:.4rem">${first.map((s) => signImgTag(s.img, s.en, 'inline')).join('')}</span><span>${plural(c.count, 'entry', 'entries')}</span></a>`;
      }).join('')}</div>
      <p class="small muted section">Images: Transportstyrelsen, free to use (see <a href="#credits">credits</a>). The codes A1, B2 … are the official codes from the Road Signs Ordinance. "SIG" numbers are Transportstyrelsen's catalogue numbers for traffic signals, which have no legal code.</p>`;
    const allInput = $('#all-sign-filter');
    allInput.addEventListener('input', () => {
      const q = (processTerm(allInput.value) || '').trim();
      const box = $('#all-sign-results');
      const empty = $('#all-sign-empty');
      if (!q) {
        box.hidden = true;
        box.innerHTML = '';
        empty.hidden = true;
        return;
      }
      const matches = SIGNS().filter((s) => {
        const hay = [s.id, s.en, s.sv, ...s.variants.map((v) => v.key + ' ' + v.en), ...(s.kw || [])].join(' ').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
        return hay.includes(q);
      });
      box.innerHTML = matches.slice(0, 80).map((s) => signCard(s, { sv: true })).join('');
      box.hidden = matches.length === 0;
      empty.hidden = matches.length > 0;
      hydrateSigns(box);
    });
    return 'Road signs';
  }
  const list = SIGNS().filter((s) => s.cat === cat.id);
  $('#main').innerHTML = `<div class="page-head"><p class="crumbs"><a href="#signs">Road signs</a></p><h1>${esc(cat.id)} · ${esc(cat.en)}</h1>
    <p class="lede"><span lang="sv"><i>${esc(cat.sv)}</i></span> · ${plural(list.length, 'entry', 'entries')} · ${citeHtml('vmf', cat.vmf)}</p></div>
    ${tabs}
    <div class="filter-row"><label class="visually-hidden" for="sign-filter">Filter this category</label><input class="field" id="sign-filter" type="search" placeholder="Filter by code, English or Swedish name"><a class="btn ghost small" href="#quiz.signs.${cat.id}">Drill these signs</a></div>
    <div class="sign-grid" id="sign-grid">${list.map((s) => signCard(s, { sv: true })).join('')}</div>
    <p class="empty" id="sign-empty" hidden>No sign in this category matches.</p>`;
  const input = $('#sign-filter');
  input.addEventListener('input', () => {
    const q = processTerm(input.value) || '';
    let shown = 0;
    $$('#sign-grid .sign-card').forEach((card, i) => {
      const s = list[i];
      const hay = [s.id, s.en, s.sv, ...s.variants.map((v) => v.key + ' ' + v.en), ...(s.kw || [])].join(' ').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
      const ok = !q || hay.includes(q);
      card.hidden = !ok;
      if (ok) shown += 1;
    });
    $('#sign-empty').hidden = shown > 0;
  });
  return `${cat.en} (${cat.id})`;
}

function viewSign(id) {
  hideRail();
  const s = signMap.get(id) || SIGNS().find((x) => x.id.toLowerCase() === String(id).toLowerCase());
  if (!s) return viewNotFound();
  const cat = C().cats.find((c) => c.id === s.cat);
  const inLessons = C().lessons.filter((l) => l.signs.includes(s.id));
  const qs = questionsFor(State.path).filter((q) => q.signs.includes(s.id) && !q.gen);
  const related = (s.related || []).map((r) => signMap.get(r)).filter(Boolean);
  const siblings = SIGNS().filter((x) => x.cat === s.cat);
  const idx = siblings.indexOf(s);
  const prev = siblings[idx - 1];
  const next = siblings[idx + 1];
  $('#main').innerHTML = `<p class="crumbs" style="margin-bottom:1rem"><a href="#signs">Road signs</a><span aria-hidden="true">›</span><a href="#signs.${s.cat}">${esc(cat.id)} · ${esc(cat.en)}</a></p>
  <div class="sign-detail">
    <div class="sign-hero">${signImgTag(s.img, `${s.id} ${s.en}`, '')}</div>
    <div class="sign-body">
      <p class="eyebrow">${esc(s.id)} · ${esc(cat.en)}</p>
      <h1>${esc(s.en || s.sv)}</h1>
      <p class="sv-name">Official Swedish name: <i lang="sv">${esc(s.sv)}</i></p>
      ${s.enText ? `<div class="panel"><h2>What it means</h2><p>${s.enText}</p>${s.tip ? `<p>${s.tip}</p>` : ''}</div>` : ''}
      ${s.svText ? `<div class="panel"><h2>Official text</h2><blockquote lang="sv">${esc(s.svText)}</blockquote><p class="small muted">From Transportstyrelsen's catalogue, which quotes the Road Signs Ordinance ${citeHtml('vmf', cat.vmf)}. The English text above is this site's translation.</p></div>` : ''}
      ${s.variants.length ? `<div><h2 style="font-size:1.3rem;margin-bottom:.6rem">Other versions of this sign</h2><div class="sign-grid">${s.variants.map((v) => `<div class="sign-card">${signImgTag(v.key, `${v.key} ${v.en || s.en}`)}<span class="sign-code">${esc(v.key)}</span><span class="sign-name">${esc(v.en || 'Variant')}</span></div>`).join('')}</div></div>` : ''}
      ${related.length ? `<div><h2 style="font-size:1.3rem;margin-bottom:.6rem">Related signs</h2><div class="sign-grid">${related.map((r) => signCard(r)).join('')}</div></div>` : ''}
      ${inLessons.length ? `<div class="panel"><h2>Explained in</h2><ul>${inLessons.map((l) => `<li><a href="#lesson.${l.id}">${esc(l.title)}</a></li>`).join('')}</ul></div>` : ''}
      ${qs.length ? `<p><a class="btn ghost small" href="#quiz.sign.${s.id}">Practise questions about this sign (${qs.length})</a></p>` : ''}
      <p class="small muted">Source: <a href="${esc(s.url)}" target="_blank" rel="noopener">Transportstyrelsen – ${esc(s.id)} ${esc(s.sv)}</a></p>
      <nav class="lesson-nav" aria-label="Neighbouring signs">${prev ? `<a href="#sign.${prev.id}"><span class="dir">Previous</span><span>${esc(prev.id)} ${esc(prev.en)}</span></a>` : '<span></span>'}${next ? `<a href="#sign.${next.id}" style="text-align:right"><span class="dir">Next</span><span>${esc(next.id)} ${esc(next.en)}</span></a>` : ''}</nav>
    </div>
  </div>`;
  return `${s.id} ${s.en}`;
}

// ---------------------------------------------------------------- dictionary
const SV_ORDER = 'abcdefghijklmnopqrstuvwxyzåäö';
function svKey(w) {
  return w.toLowerCase().split('').map((ch) => {
    const i = SV_ORDER.indexOf(ch);
    return i >= 0 ? String.fromCharCode(97 + i) : ch;
  }).join('');
}

const DictCards = {
  path: null,
  dir: 'sv-en',
  scope: 'unlearned',
  queue: [],
  total: 0,
  done: 0,
  revealed: false,
  poolForPath() {
    const p = pathById(State.path);
    let pool = C().glossary;
    if (p) {
      const pathLessonIds = new Set(lessonsInPath(p));
      const usedTerms = new Set();
      C().lessons.filter((l) => pathLessonIds.has(l.id)).forEach((l) => (l.terms || []).forEach((tid) => usedTerms.add(tid)));
      const filtered = pool.filter((t) => usedTerms.has(t.id) || (t.lessons || []).some((lid) => pathLessonIds.has(lid)));
      if (filtered.length >= 20) pool = filtered;
    }
    return pool;
  },
  start() {
    const allPool = this.poolForPath();
    const unlearned = allPool.filter((t) => !State.termsDone.has(t.id));
    const activePool = this.scope === 'unlearned' && unlearned.length ? unlearned : allPool;
    this.path = State.path || '';
    this.queue = sample(activePool, 20).map((t) => t.id);
    this.total = this.queue.length;
    this.done = 0;
    this.revealed = false;
  },
};

function viewDictionaryCards() {
  hideRail();
  if (!DictCards.total || DictCards.path !== (State.path || '')) DictCards.start();
  const main = $('#main');
  const allPool = DictCards.poolForPath();
  const masteredCount = allPool.filter((t) => State.termsDone.has(t.id)).length;
  const unlearnedCount = allPool.length - masteredCount;
  const svToEn = DictCards.dir === 'sv-en';
  const controlsHtml = `<div class="btn-row" style="margin-bottom:1rem">
    <button type="button" class="btn small ${svToEn ? '' : 'ghost'}" id="fc-dir-sv">Swedish → English</button>
    <button type="button" class="btn small ${!svToEn ? '' : 'ghost'}" id="fc-dir-en">English → Swedish</button>
    <button type="button" class="btn small ${DictCards.scope === 'unlearned' ? '' : 'ghost'}" id="fc-scope-un">Unlearned (${unlearnedCount})</button>
    <button type="button" class="btn small ${DictCards.scope === 'all' ? '' : 'ghost'}" id="fc-scope-all">All (${allPool.length})</button>
  </div>`;
  const bindControls = () => {
    $('#fc-dir-sv', main)?.addEventListener('click', () => { DictCards.dir = 'sv-en'; DictCards.revealed = false; App.render({ keepScroll: true }); });
    $('#fc-dir-en', main)?.addEventListener('click', () => { DictCards.dir = 'en-sv'; DictCards.revealed = false; App.render({ keepScroll: true }); });
    $('#fc-scope-un', main)?.addEventListener('click', () => { DictCards.scope = 'unlearned'; DictCards.start(); App.render({ keepScroll: true }); });
    $('#fc-scope-all', main)?.addEventListener('click', () => { DictCards.scope = 'all'; DictCards.start(); App.render({ keepScroll: true }); });
  };
  if (!DictCards.queue.length) {
    main.innerHTML = `<div class="page-head"><p class="crumbs"><a href="#dictionary">Dictionary</a></p><h1>Swedish word flashcards</h1>
      <p class="lede">You finished all <strong>${DictCards.total}</strong> words in this round (${masteredCount} of ${allPool.length} mastered overall).</p></div>
      ${controlsHtml}
      <div class="btn-row"><button type="button" class="btn" id="fc-restart">Practise another round</button><a class="btn ghost" href="#dictionary">Back to dictionary</a></div>`;
    bindControls();
    $('#fc-restart').addEventListener('click', () => { DictCards.start(); App.render(); });
    return 'Flashcards · Dictionary';
  }
  const t = termMap.get(DictCards.queue[0]);
  const p = pathById(State.path);
  const promptEyebrow = svToEn ? 'What does this Swedish traffic word mean?' : 'What is the Swedish term for this?';
  const promptWord = svToEn
    ? `<p class="flashcard-word" lang="sv">${esc(t.sv)}</p>`
    : `<p class="flashcard-word">${esc(t.en)}</p>`;
  const answerHeading = svToEn
    ? `<p style="font-family:var(--font-display);font-weight:700;font-size:1.45rem">${esc(t.en)}${t.also.length ? ` <span class="muted" style="font-weight:400;font-size:1rem">(${t.also.map(esc).join(', ')})</span>` : ''}</p>`
    : `<p style="font-family:var(--font-display);font-weight:700;font-size:1.45rem" lang="sv">${esc(t.sv)}</p>`;
  main.innerHTML = `<div class="page-head"><p class="crumbs"><a href="#dictionary">Dictionary</a></p><h1>Swedish word flashcards</h1>
    <p class="muted tabular">${DictCards.done} of ${DictCards.total} in this round · ${plural(DictCards.queue.length, 'card')} left · ${masteredCount}/${allPool.length} mastered${p ? ` · ${esc(p.title)}` : ''}</p></div>
    ${controlsHtml}
    <article class="flashcard" aria-live="polite">
      <p class="eyebrow">${promptEyebrow}</p>
      ${promptWord}
      ${DictCards.revealed ? `<div class="flashcard-answer">
        ${answerHeading}
        <p>${t.def}</p>
        ${t.imageHtml || ''}
        ${t.lawHtml ? `<p class="small muted">Law: ${t.lawHtml}</p>` : ''}
        <p class="small"><a href="#term.${esc(t.id)}">Open full dictionary entry →</a></p>
      </div>
      <div class="btn-row">
        <button type="button" class="btn" id="fc-got">Got it</button>
        <button type="button" class="btn ghost" id="fc-again">Ask me again</button>
        <button type="button" class="btn ghost small" id="fc-new" style="margin-left:auto">New set</button>
      </div>
      <p class="kbd-hint">Keyboard: 1 = Ask me again · 2 or → = Got it</p>` : `<div class="btn-row">
        <button type="button" class="btn" id="fc-reveal">${svToEn ? 'Show English meaning' : 'Show Swedish word'}</button>
        <button type="button" class="btn ghost small" id="fc-new" style="margin-left:auto">New set</button>
      </div>
      <p class="kbd-hint">Keyboard: Space to reveal</p>`}
    </article>`;
  bindControls();
  const rev = $('#fc-reveal', main);
  if (rev) rev.addEventListener('click', () => { DictCards.revealed = true; App.render({ keepScroll: true }); $('#fc-got')?.focus({ preventScroll: true }); });
  const got = $('#fc-got', main);
  if (got) got.addEventListener('click', () => {
    State.markTerm(t.id, true);
    DictCards.queue.shift();
    DictCards.done += 1;
    DictCards.revealed = false;
    App.render({ keepScroll: true });
    ($('#fc-reveal') || $('#fc-restart'))?.focus({ preventScroll: true });
  });
  const again = $('#fc-again', main);
  if (again) again.addEventListener('click', () => {
    State.markTerm(t.id, false);
    DictCards.queue.push(DictCards.queue.shift());
    DictCards.revealed = false;
    App.render({ keepScroll: true });
    $('#fc-reveal')?.focus({ preventScroll: true });
  });
  $('#fc-new', main)?.addEventListener('click', () => { DictCards.start(); App.render({ keepScroll: true }); $('#fc-reveal')?.focus({ preventScroll: true }); });
  return 'Flashcards · Dictionary';
}

function viewDictionary(arg) {
  if (arg === 'cards') return viewDictionaryCards();
  hideRail();
  const sortSv = arg === 'sv' || (arg || '').startsWith('sv-');
  const letter = (arg || '').replace(/^sv-?/, '').toLowerCase();
  const all = C().glossary.slice().sort((a, b) => (sortSv ? svKey(a.sv).localeCompare(svKey(b.sv)) : a.en.localeCompare(b.en, 'en')));
  const headword = (t) => (sortSv ? t.sv : t.en).toLowerCase();
  const letters = Array.from(new Set(all.map((t) => headword(t)[0]))).sort((a, b) => (sortSv ? SV_ORDER.indexOf(a) - SV_ORDER.indexOf(b) : a.localeCompare(b)));
  const list = letter ? all.filter((t) => headword(t)[0] === letter) : all;
  const base = sortSv ? 'dictionary.sv' : 'dictionary';
  $('#main').innerHTML = `<div class="page-head"><h1>Dictionary</h1>
    <p class="lede">Swedish traffic and licence words explained in simple English. Words underlined with dots in the lessons open these explanations.</p></div>
    <div class="filter-row"><label class="visually-hidden" for="dict-filter">Filter the dictionary</label><input class="field" id="dict-filter" type="search" placeholder="Filter in English or Swedish">
      <span class="btn-row"><a class="btn small ${sortSv ? 'ghost' : ''}" href="#dictionary">Sort A–Z by English</a><a class="btn small ${sortSv ? '' : 'ghost'}" href="#dictionary.sv">Sort A–Ö by Swedish</a><a class="btn small ghost" href="#dictionary.cards">Flashcards</a></span></div>
    <nav class="letters" aria-label="Jump to letter"><a href="#${base}" ${!letter ? 'aria-current="page"' : ''}>All</a>${letters.map((L) => `<a href="#${sortSv ? 'dictionary.sv-' : 'dictionary.'}${encodeURIComponent(L)}" ${letter === L ? 'aria-current="page"' : ''}>${esc(L.toUpperCase())}</a>`).join('')}</nav>
    <div class="terms" id="terms">${list.map((t) => termCard(t, sortSv)).join('')}</div>
    <p class="empty" id="terms-empty" ${list.length ? 'hidden' : ''}>No word matches. Try the search box at the top, which also searches lessons and signs.</p>`;
  const input = $('#dict-filter');
  input.addEventListener('input', () => {
    const q = processTerm(input.value) || '';
    let shown = 0;
    $$('#terms .term-card').forEach((card, i) => {
      const t = list[i];
      const hay = [t.en, t.sv, ...t.also].join(' ').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
      const ok = !q || hay.includes(q);
      card.hidden = !ok;
      if (ok) shown += 1;
    });
    $('#terms-empty').hidden = shown > 0;
  });
  return 'Dictionary';
}

function termThumb(t) {
  const m = /data-sign="([^"]+)"/.exec(t.imageHtml || '');
  if (m) return `<span class="thumb">${signImgTag(m[1], '')}</span>`;
  const p = /src="(assets\/photos\/[^"]+)"/.exec(t.imageHtml || '');
  if (p) return `<span class="thumb"><img src="${p[1]}" alt="" loading="lazy" width="52" height="52" style="border-radius:6px;object-fit:cover"></span>`;
  if ((t.imageHtml || '').includes('<figure class="diagram"')) {
    return `<span class="thumb thumb-fig" title="Includes an illustration" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="m21 15-5-5L5 21"/></svg></span>`;
  }
  return '';
}

function termCard(t, sortSv) {
  const head = sortSv ? `<span class="en" lang="sv">${esc(t.sv)}</span><span class="sv" lang="en">${esc(t.en)}</span>` : `<span class="en">${esc(t.en)}</span><span class="sv" lang="sv">${esc(t.sv)}</span>`;
  return `<a class="term-card" href="#term.${esc(t.id)}"><span>${head}</span>${termThumb(t)}<span class="def">${t.def}</span></a>`;
}

function viewTerm(id) {
  hideRail();
  const t = termMap.get(id);
  if (!t) return viewNotFound();
  const related = t.related.map((r) => termMap.get(r)).filter(Boolean);
  const lessons = t.lessons.map((l) => lessonMap.get(l)).filter(Boolean);
  const usedIn = C().lessons.filter((l) => l.terms.includes(t.id) && !t.lessons.includes(l.id));
  $('#main').innerHTML = `<article class="term-detail">
    <p class="crumbs" style="margin-bottom:1rem"><a href="#dictionary">Dictionary</a></p>
    <p class="eyebrow">Swedish: <span lang="sv">${esc(t.sv)}</span></p>
    <h1>${esc(t.en)}</h1>
    ${t.also.length ? `<p class="muted">Also called: ${t.also.map(esc).join(', ')}</p>` : ''}
    <div class="prose" style="margin-top:1rem">
      <p style="font-size:var(--step-1)">${t.def}</p>
      ${t.imageHtml || ''}
      ${t.more || ''}
      ${t.lawHtml ? `<p class="small">Law: ${t.lawHtml}</p>` : ''}
    </div>
    ${related.length ? `<section class="section"><h2 style="font-size:1.4rem;margin-bottom:.6rem">Related words</h2><div class="terms">${related.map((r) => termCard(r)).join('')}</div></section>` : ''}
    ${lessons.length || usedIn.length ? `<section class="section"><h2 style="font-size:1.4rem;margin-bottom:.6rem">Lessons</h2><ul>${[...lessons, ...usedIn].map((l) => `<li><a href="#lesson.${l.id}">${esc(l.title)}</a></li>`).join('')}</ul></section>` : ''}
  </article>`;
  return `${t.en} (${t.sv})`;
}

// ---------------------------------------------------------------- practice hub
function weakLessonsFor(path, limit = 6) {
  const pool = questionsFor(path);
  const counts = new Map();
  for (const q of pool) {
    if (!q.lesson || (State.qstats[q.id] || {}).last !== -1) continue;
    const l = lessonMap.get(q.lesson);
    if (!l || (path && !l.paths.includes(path))) continue;
    counts.set(q.lesson, (counts.get(q.lesson) || 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([id, wrong]) => ({ lesson: lessonMap.get(id), wrong }));
}

const READY_LABEL = { unknown: ['Not enough answers', ''], weak: ['Needs work', 'red'], close: ['Nearly there', 'yellow'], ready: ['Ready', 'green'] };
function readinessHtml(path) {
  const areas = C().areas;
  return `<div class="ready-list">${Course.readiness(path).map((a) => {
    const [label, cls] = READY_LABEL[a.level];
    const left = Math.max(0, READY_MIN_ANSWERS - a.answered);
    return `<a href="#quiz.area.${a.area}"><strong>${esc(areas[a.area])}</strong><span class="chip ${cls}">${label}</span>
      <span class="progressbar" aria-hidden="true"><span class="${a.level}" style="width:${a.answered ? a.pct : 0}%"></span></span>
      <span class="small muted">${a.answered ? `${a.right} of ${a.answered} right (${a.pct}%)` : 'No answers yet'}${left ? ` · answer ${left} more to get a verdict` : ''}</span></a>`;
  }).join('')}</div>
  <p class="small muted" style="margin-top:.6rem">“Ready” means at least ${READY_MIN_ANSWERS} questions answered and ${READY_PCT}% right the last time you saw them. The real test needs 80%. This is the site's own yardstick, not Trafikverket's.</p>`;
}

function viewPractice() {
  hideRail();
  // A finished round is not resumed: choosing it again from here starts a new one.
  if (Practice.session && Practice.session.i >= Practice.session.ids.length) Practice.session = null;
  const path = State.path;
  const p = pathById(path);
  const pool = questionsFor(path);
  const mistakes = Course.reviewList(path).length;
  const due = Course.reviewDue(path).length;
  const savedCount = pool.filter((q) => State.saved.has(q.id)).length;
  const unseen = pool.filter((q) => !State.qstats[q.id]).length;
  const weakLessons = weakLessonsFor(path, 4);
  const areas = C().areas;
  const recent = State.exams.slice(0, 5);
  $('#main').innerHTML = `<div class="page-head"><h1>Practice and exam</h1>
    <p class="lede">${p ? `Questions for <strong>${esc(p.title)}</strong>.` : 'Choose your licence at the top to get the right questions. Until then you see questions for all licences.'} Every answer comes with an explanation and its source.</p></div>
    <div class="quiz-hub">
      <section class="mode featured"><p class="eyebrow">Exam simulator</p><h3>Full theory exam</h3>
        <p>${esc(C().facts.theory.questions.value)} questions, ${esc(C().facts.theory.minutes.value)} minutes, pass mark ${esc(C().facts.theory.passMark.value)}/${esc(C().facts.theory.scored.value)} – the same format as Trafikverket's test.</p>
        <div class="btn-row">${p ? `<a class="btn" href="#exam.${p.id}">${Exam.live && Exam.live.path === p.id && !Exam.live.submitted ? 'Resume exam' : 'Start exam'}</a>` : C().paths.map((x) => `<a class="btn small" href="#exam.${x.id}" data-pick="${x.id}">${esc(x.short || x.title)}</a>`).join('')}</div></section>
      <section class="mode ${due ? 'due' : ''}"><p class="eyebrow">Repeat</p><h3>Your mistakes</h3><p>${due ? `<strong>${plural(due, 'question')} to repeat today.</strong> ` : ''}${mistakes ? 'A question you got wrong comes back until you have had it right three times, a few days apart.' : 'Questions you answer wrong collect here and come back until you know them.'}</p><div class="btn-row"><a class="btn ${due ? '' : 'ghost'}" href="#quiz.review">Repeat today's</a>${mistakes > due ? `<a class="btn ghost small" href="#quiz.mistakes">All ${mistakes}</a>` : ''}</div></section>
      <section class="mode"><p class="eyebrow">Warm-up</p><h3>Quick 10</h3><p>Ten random questions with instant feedback.</p><div class="btn-row"><a class="btn" href="#quiz.quick">Start</a></div></section>
      <section class="mode"><p class="eyebrow">Signs</p><h3>Sign drill</h3><p>See a sign, choose what it means. Twenty signs per round.</p><div class="btn-row"><a class="btn" href="#quiz.signs">All signs</a><a class="btn ghost small" href="#quiz.signs.A">Warning</a><a class="btn ghost small" href="#quiz.signs.C">Prohibitory</a><a class="btn ghost small" href="#quiz.signs.M">Markings</a></div></section>
      <section class="mode"><p class="eyebrow">Bookmarks</p><h3>Saved questions</h3><p>${savedCount ? `${plural(savedCount, 'question')} you saved to review.` : 'Click “☆ Save” on any question to collect tricky ones here.'}</p><div class="btn-row"><a class="btn ${savedCount ? '' : 'ghost'}" href="#quiz.saved">Practise saved</a></div></section>
      <section class="mode"><p class="eyebrow">Something new</p><h3>Unseen questions</h3><p>${plural(unseen, 'question')} you have not answered yet.</p><div class="btn-row"><a class="btn ghost" href="#quiz.new">Start</a></div></section>
      <section class="mode"><p class="eyebrow">Swedish words</p><h3>Word flashcards</h3><p>Practise Swedish traffic and licence terms in either direction (${State.termsDone.size}/${C().glossary.length} mastered).</p><div class="btn-row"><a class="btn ghost" href="#dictionary.cards">Open flashcards</a></div></section>
    </div>
    ${weakLessons.length ? `<section class="section"><h2>Lessons to revisit</h2><p class="muted" style="margin:-.5rem 0 1rem">Lessons behind questions you last answered wrong.</p><div class="quick">${weakLessons.map(({ lesson, wrong }) => `<a href="#lesson.${esc(lesson.id)}"><strong>${esc(lesson.title)}</strong><span>${plural(wrong, 'question')} to review →</span></a>`).join('')}</div></section>` : ''}
    <section class="section"><h2>By test area</h2><p class="muted" style="margin:-.5rem 0 1rem">The five areas of Trafikverket's theory test ${citeHtml('tv-theory-b')}, and how ready your answers say you are.</p>${readinessHtml(path)}</section>
    ${p ? `<section class="section"><h2>By stage of the course</h2><div class="quick">${Course.stages(p).map((m, i) => {
      const ids = new Set(m.lessons);
      return `<a href="#quiz.module.${m.id}"><strong>${i + 1}. ${esc(m.title)}</strong><span>${plural(pool.filter((q) => ids.has(q.lesson)).length, 'question')}</span></a>`;
    }).join('')}</div></section>` : ''}
    <section class="section"><h2>Your recent exams</h2>${recent.length ? `<div class="review">${recent.map((e) => `<div class="panel"><p><strong>${e.right}/${e.total}</strong> ${e.pass ? '<span class="chip green">Pass</span>' : '<span class="chip red">Fail</span>'} <span class="muted">${esc(C().pathLabels[e.path] || e.path)} · ${fmtDate(e.date)} · ${Math.round(e.secs / 60)} min</span></p></div>`).join('')}</div>` : '<p class="muted">No exams yet. Results are saved in this browser only.</p>'}</section>`;
  $$('[data-pick]', $('#main')).forEach((a) => a.addEventListener('click', () => App.setPath(a.dataset.pick, { silent: true })));
  return 'Practice and exam';
}

function viewQuiz(mode, arg) {
  hideRail();
  return viewPracticeRun(mode, arg);
}

// ---------------------------------------------------------------- search page
function viewSearch() {
  hideRail();
  const q = Search.lastQuery || '';
  $('#main').innerHTML = `<div class="page-head"><h1>Search</h1><p class="lede">Search all signs, lessons and dictionary words. Type a sign code (C31), an English word (roundabout) or a Swedish word (väjningsplikt).</p></div>
    <div class="filter-row"><label class="visually-hidden" for="q2">Search</label><input class="field" id="q2" type="search" value="${esc(q)}" placeholder="Search…" style="max-width:32rem">
    <span class="btn-row" id="type-filter" role="group" aria-label="Show"><button class="btn small" data-t="">All</button><button class="btn small ghost" data-t="sign">Signs</button><button class="btn small ghost" data-t="lesson">Lessons</button><button class="btn small ghost" data-t="term">Dictionary</button></span></div>
    <p class="muted small" id="search-count"></p>
    <div id="search-results" class="review"></div>`;
  let type = '';
  const input = $('#q2');
  const draw = () => {
    const query = input.value.trim();
    Search.lastQuery = query;
    const res = query ? runSearch(query, 200).filter((r) => !type || r.type === type) : [];
    $('#search-count').textContent = query ? `${plural(res.length, 'result')} for “${query}”` : 'Type to search.';
    $('#search-results').innerHTML = res.map((r, i) => resultItem(r, i)).join('');
    hydrateSigns($('#search-results'));
  };
  input.addEventListener('input', debounce(draw, 120));
  $('#type-filter').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    type = b.dataset.t;
    $$('#type-filter button').forEach((x) => x.classList.toggle('ghost', x !== b));
    draw();
  });
  draw();
  setTimeout(() => input.focus(), 0);
  return 'Search';
}

// ---------------------------------------------------------------- sources, credits, about, progress
function viewSources(focusId) {
  hideRail();
  const groups = [
    ['law', 'Swedish laws and ordinances', 'The legal texts. Lessons quote them in Swedish and translate them.'],
    ['regulation', 'Regulations from Transportstyrelsen (TSFS)', 'Detailed rules issued by the Swedish Transport Agency.'],
    ['official-web', 'Official web pages', 'Swedish authorities – Transportstyrelsen (licences, rules), Trafikverket (the tests, road safety), the Police, 1177 and others – and, for general driving and riding technique only, the UK Highway Code and a Canadian licensing authority\'s motorcycle handbook.'],
    ['brochure', 'Official guides and brochures', 'Short guides from Swedish authorities and municipalities. Many of Transportstyrelsen\'s guides have an official English version.'],
  ];
  $('#main').innerHTML = `<div class="page-head"><h1>Sources</h1>
    <p class="lede">Everything on this site is based on these sources. Each lesson lists the ones it uses, and each rule box links to the exact paragraph.</p></div>
    <div class="panel" style="max-width:60rem"><h2>How the content is checked</h2>
      <ul>
        <li>Facts come from the Swedish law texts, Transportstyrelsen's regulations and the official pages of Transportstyrelsen and Trafikverket, read on ${esc(C().facts.checkedOn)}.</li>
        <li>Important rules are shown with the original Swedish wording next to the English translation, so you can check the translation.</li>
        <li>Numbers that change (prices, ages, test format) are kept in one place and linked to their source.</li>
        <li>Rules change. The site cannot promise to stay current after its check date, so confirm anything important on the official sites before your test.</li>
      </ul></div>
    ${groups.map(([kind, title, intro]) => `<section class="section"><h2>${esc(title)}</h2><p class="muted" style="margin:-.5rem 0 1rem">${esc(intro)}</p><div class="src-list">${C().sources.filter((s) => s.kind === kind).map((s) => `<article class="src" id="src-${esc(s.id)}">
        <h3><a href="${esc(s.url)}" target="_blank" rel="noopener">${esc(s.title)}</a></h3>
        ${s.titleEn && s.titleEn !== s.title ? `<p>${esc(s.titleEn)}</p>` : ''}
        <p>${esc(s.publisher)}${s.consolidated ? ` · ${esc(s.consolidated)}` : ''} · read ${esc(s.accessed)}</p>
        ${s.note ? `<p>${esc(s.note)}</p>` : ''}
        ${s.alt ? `<p class="small"><a href="${esc(s.alt)}" target="_blank" rel="noopener">${esc(s.altLabel || "Same text in Regeringskansliet's legal database")}</a></p>` : ''}
        ${s.en ? `<p class="small"><a href="${esc(s.en)}" target="_blank" rel="noopener">Official English version</a>${s.enNote ? ` (${esc(s.enNote)})` : ''}</p>` : ''}
        ${s.usedBy && s.usedBy.length ? `<p class="small">Used in: ${s.usedBy.map((id) => lessonMap.get(id)).filter(Boolean).map((l) => `<a href="#lesson.${l.id}">${esc(l.title)}</a>`).join(', ')}</p>` : ''}
      </article>`).join('')}</div></section>`).join('')}`;
  if (focusId) App.pendingAnchor = `src-${focusId}`;
  return 'Sources';
}

function viewCredits() {
  hideRail();
  const photos = C().photos;
  $('#main').innerHTML = `<div class="page-head"><h1>Image credits</h1><p class="lede">Where every picture on this site comes from.</p></div>
    <section class="panel" style="max-width:60rem"><h2>Road signs, markings and signals</h2>
      <p>All ${SIGNS().length} sign entries use the official image files from <a href="https://www.transportstyrelsen.se/sv/vagtrafik/vagmarken/" target="_blank" rel="noopener">Transportstyrelsen's road sign catalogue</a>, converted to WebP. Transportstyrelsen states: <i lang="sv">“Du kan ladda ner filer av vägmärken och använda fritt för olika ändamål utan Transportstyrelsens godkännande.”</i> (You can download road sign files and use them freely for different purposes without the Transport Agency's approval.) ${citeHtml('ts-press')}</p></section>
    <section class="panel" style="max-width:60rem;margin-top:1rem"><h2>Illustrations</h2><p>Diagrams marked “Illustration made for this site” were drawn for this site to show situations that a photo cannot show clearly.</p></section>
    <section class="section"><h2>Photos</h2>${photos.length ? `<div class="credits-list">${photos.map((p) => `<figure class="credit-card"><img src="assets/photos/${esc(p.id)}.webp" alt="${esc(p.alt)}" loading="lazy" width="${p.w || 900}" height="${p.h || 600}"><div><p><strong>${esc(p.title || p.alt)}</strong></p><p>${esc(p.author)} · ${p.licenseUrl ? `<a href="${esc(p.licenseUrl)}" target="_blank" rel="noopener">${esc(p.license)}</a>` : esc(p.license)}</p><p><a href="${esc(p.page)}" target="_blank" rel="noopener">Original on ${esc(p.via)}</a></p></div></figure>`).join('')}</div>` : '<p class="muted">No photos yet.</p>'}</section>
    <section class="section"><h2>Software and fonts</h2><ul><li>Fonts: Atkinson Hyperlegible (Braille Institute) and Barlow Semi Condensed (Jeremy Tribby), both under the SIL Open Font License, served by Google Fonts.</li><li>Search: MiniSearch by Luca Ongaro, MIT License.</li></ul></section>`;
  return 'Image credits';
}

function viewAbout() {
  hideRail();
  $('#main').innerHTML = `<div class="page-head"><h1>About this site</h1><p class="lede">An English study guide for the Swedish driving licence theory test, for car (manual or automatic) and motorcycle category A.</p></div>
  <div class="prose lesson">
    <h2>How the course is organised</h2>
    <p>Each licence has a course in six stages: foundations, signs, traffic rules, your vehicle, risk and conditions, and you as a driver. The order is chosen so that each stage builds on the ones before. Every lesson ends with a summary and five questions, and every stage ends with a checkpoint. The licence guide – permit, tests, probation – stands beside the course.</p>
    <p>Transportstyrelsen's course plans for the car licence (TSFS 2011:20) and the motorcycle licence (TSFS 2011:19) list what you must learn. Trafikverket's theory test checks five areas: vehicle knowledge and handling, environment, traffic safety, traffic rules, and personal factors. Each path on this site covers all five.</p>
    <p>Rules and signs are the same for everyone, so those lessons are shared. Boxes marked <strong>“Only for …”</strong> hold details that apply to one licence. When you choose a licence at the top, the boxes for the other licences are hidden.</p>
    <h2>Accuracy</h2>
    <p>Every rule is taken from the current Swedish law text or from Swedish authorities such as Transportstyrelsen, Trafikverket and the Police, and each lesson lists its sources. For general driving and riding technique – not rules – some lessons also cite the UK Highway Code and the motorcycle handbook of SGI, the licensing authority in Saskatchewan, Canada; those citations are named as such, and those countries' traffic laws do not apply in Sweden. Swedish legal wording is translated as literally as plain English allows, and the original is shown next to it. Content was checked on ${esc(C().facts.checkedOn)}.</p>
    <p>This is not an official site. If anything here differs from Transportstyrelsen, Trafikverket or the law, the official source is right. The practice questions are written for this site; Trafikverket does not publish its test questions.</p>
    <h2>Your data</h2>
    <p>Your chosen licence, learned lessons, checkpoints, answers and exam results are saved only in this browser (local storage). Nothing is sent anywhere. You can clear it on the <a href="#progress">progress page</a>.</p>
  </div>`;
  return 'About';
}

function viewProgress() {
  hideRail();
  const pool = questionsFor(State.path);
  const stats = Object.values(State.qstats);
  const seen = stats.length;
  const right = stats.filter((s) => s.last === 1).length;
  const weakLessons = weakLessonsFor(State.path, 6);
  const p = pathById(State.path);
  const savedCount = pool.filter((q) => State.saved.has(q.id)).length;
  $('#main').innerHTML = `<div class="page-head"><h1>Your progress</h1><p class="lede">Saved in this browser only.</p></div>
    <div class="quick">${C().paths.map((p) => {
      const all = Course.lessons(p);
      const done = all.filter((id) => State.done.has(id)).length;
      return `<a href="#learn.${p.id}"><strong>${esc(p.title)}</strong><span>${done} of ${all.length} lessons learned · ${Course.passedStages(p)} of ${Course.stages(p).length} checkpoints passed</span><span class="progressbar"><span style="width:${all.length ? Math.round((done / all.length) * 100) : 0}%"></span></span></a>`;
    }).join('')}</div>
    <section class="section"><h2>Questions &amp; vocabulary</h2><p>${seen ? `You have answered ${plural(seen, 'question')}. Your latest answer was right for ${right} of them (${Math.round((right / seen) * 100)}%).` : 'You have not answered any questions yet.'}</p>
      <p style="margin-top:.45rem">Saved questions: ${savedCount ? `<a href="#quiz.saved"><strong>${plural(savedCount, 'question')}</strong></a>` : '<span class="muted">none saved yet</span>'} · Swedish word flashcards mastered: <a href="#dictionary.cards"><strong>${State.termsDone.size} of ${C().glossary.length}</strong></a>.</p>
</section>
    <section class="section"><h2>Are you ready for the test?</h2>${p ? `<p style="margin-bottom:1rem">${Course.readyToBook(p) ? '<strong class="ok-text">Yes, by this site\'s yardstick.</strong> Every area is ready and you passed your last two practice exams.' : 'Aim for “Ready” in all five areas and a pass in your last two practice exams before you book.'}</p>` : ''}${readinessHtml(State.path)}</section>
    ${weakLessons.length ? `<section class="section"><h2>Lessons to revisit</h2><p class="muted" style="margin:-.5rem 0 1rem">Lessons where you have questions currently marked wrong.</p><div class="quick">${weakLessons.map(({ lesson, wrong }) => `<a href="#lesson.${esc(lesson.id)}"><strong>${esc(lesson.title)}</strong><span>${plural(wrong, 'question')} to review · open lesson →</span></a>`).join('')}</div></section>` : ''}
    <section class="section"><h2>Exams</h2>${State.exams.length ? `<ul>${State.exams.map((e) => `<li>${fmtDate(e.date)} · ${esc(C().pathLabels[e.path] || e.path)} · <strong>${e.right}/${e.total}</strong> ${e.pass ? '(pass)' : '(fail)'}</li>`).join('')}</ul>` : '<p class="muted">No exams yet.</p>'}</section>
    <section class="section"><h2>Back up or move devices</h2><p class="muted">Copy your progress as text, keep it somewhere safe, and paste it here in another browser or on another device. You can also use a file, where your browser allows downloads.</p>
      <p class="btn-row" style="margin-top:.6rem"><button type="button" class="btn small" id="copy-prog">Copy backup</button><button type="button" class="btn ghost small" id="export-prog">Download file</button><label class="btn ghost small" for="import-prog" style="cursor:pointer">Restore from file</label><input id="import-prog" type="file" accept=".json,application/json" hidden></p>
      <p style="margin-top:.8rem"><label class="small" for="backup-text">Backup text</label><textarea class="field backup-text" id="backup-text" rows="3" spellcheck="false" placeholder="Paste a backup here to restore it"></textarea></p>
      <p class="btn-row" style="margin-top:.4rem"><button type="button" class="btn ghost small" id="paste-prog">Restore from text</button></p>
      <p class="small" id="backup-msg" aria-live="polite" style="margin-top:.45rem"></p></section>
    <section class="section"><h2>Start over</h2><p class="muted">Removes learned lessons, checkpoints, answer history and exam results from this browser.</p><p class="btn-row" style="margin-top:.6rem"><button class="btn ghost" id="reset">Clear my progress</button></p><p id="reset-confirm" hidden class="btn-row" style="margin-top:.6rem"><span>Clear everything?</span><button class="btn small" id="reset-yes">Yes, clear</button><button class="btn small ghost" id="reset-no">Cancel</button></p></section>`;
  $('#export-prog').addEventListener('click', () => {
    const data = JSON.stringify(State.exportData(), null, 2);
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ovningskor-progress-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    $('#backup-msg').textContent = 'Your browser should now save the file. If nothing happens, use “Copy backup”.';
  });
  $('#copy-prog').addEventListener('click', async () => {
    const box = $('#backup-text');
    box.value = JSON.stringify(State.exportData());
    box.select();
    try {
      await navigator.clipboard.writeText(box.value);
      $('#backup-msg').textContent = 'Backup copied. Paste it somewhere safe.';
    } catch (err) {
      $('#backup-msg').textContent = 'Copy the marked text and keep it somewhere safe.';
    }
  });
  const restore = (text) => {
    try {
      State.importData(JSON.parse(text));
    } catch (err) {
      $('#backup-msg').textContent = 'That is not a backup from Övningskör. Nothing was changed.';
      return;
    }
    $('#pathsel').value = State.path || '';
    syncThemeBtn();
    Practice.session = null;
    App.render();
    $('#backup-msg').textContent = 'Backup restored.';
  };
  $('#paste-prog').addEventListener('click', () => restore($('#backup-text').value));
  $('#import-prog').addEventListener('change', async (e) => {
    const f = e.target.files && e.target.files[0];
    if (!f) return;
    restore(await f.text());
  });
  $('#reset').addEventListener('click', () => { $('#reset-confirm').hidden = false; });
  $('#reset-no').addEventListener('click', () => { $('#reset-confirm').hidden = true; });
  $('#reset-yes').addEventListener('click', () => { State.resetAll(); Practice.session = null; Exam.clear(); App.render(); });
  return 'Your progress';
}

function viewNotFound() {
  hideRail();
  $('#main').innerHTML = `<div class="page-head"><h1>Page not found</h1><p class="lede">That link does not lead anywhere on this site. Try the search box or go to the <a href="#home">start page</a>.</p></div>`;
  return 'Not found';
}

// ---- main.js
// Router and app shell. Routes use only letters, digits, dots and hyphens
// (#lesson.speed, #sign.B1) so links also work when the page is embedded.
const App = {
  pendingAnchor: null,
  first: true,

  parse() {
    const raw = decodeURIComponent((location.hash || '').replace(/^#/, '')) || 'home';
    const [view, ...args] = raw.split('.');
    return { view, args };
  },

  setPath(p, opts = {}) {
    State.setPath(p);
    $('#pathsel').value = p || '';
    if (!opts.silent) this.render({ keepScroll: true });
  },

  render(opts = {}) {
    const { view, args } = this.parse();
    clearInterval(Exam.timer);
    $$('.dialog-back').forEach((el) => el.remove());
    if (view !== 'quiz' && Practice.session && Practice.session.i >= Practice.session.ids.length) {
      Practice.session = null;
    }
    let title;
    switch (view) {
      case 'home': title = viewHome(); break;
      case 'learn': title = viewLearn(args[0], args[1]); break;
      case 'lesson': title = viewLesson(args[0], args[1]); break;
      case 'signs': title = viewSigns(args[0]); break;
      case 'sign': title = viewSign(args.join('.')); break;
      case 'dictionary': title = viewDictionary(args.join('.')); break;
      case 'term': title = viewTerm(args[0]); break;
      case 'practice': title = viewPractice(); break;
      case 'quiz': title = viewQuiz(args[0], args[1]); break;
      case 'exam': title = viewExam(args[0] || State.path); break;
      case 'search': title = viewSearch(); break;
      case 'sources': title = viewSources(args[0]); break;
      case 'credits': title = viewCredits(); break;
      case 'about': title = viewAbout(); break;
      case 'progress': title = viewProgress(); break;
      default:
        // A bare token from a shared link may name a licence path.
        if (C().paths.some((p) => p.id === view)) { title = viewLearn(view); break; }
        title = viewNotFound();
    }
    document.title = title ? `${title} · Övningskör` : 'Övningskör';
    const navKey = view === 'quiz' && args[0] === 'check' ? 'learn' : { lesson: 'learn', sign: 'signs', term: 'dictionary', quiz: 'practice', exam: 'practice' }[view] || view;
    $$('#mainnav a').forEach((a) => (a.dataset.nav === navKey ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
    const main = $('#main');
    hydrateSigns(main);
    if (this.pendingAnchor) {
      const target = document.getElementById(this.pendingAnchor);
      this.pendingAnchor = null;
      if (target) { target.scrollIntoView(); return; }
    }
    if (!opts.keepScroll) window.scrollTo(0, 0);
    if (!this.first && !opts.keepScroll && !main.contains(document.activeElement)) main.focus({ preventScroll: true });
    this.first = false;
  },
};

// ---------------------------------------------------------------- dictionary pop-ups on dotted words
const TermPop = {
  timer: null,
  current: null,
  show(link) {
    const t = termMap.get(link.dataset.term);
    if (!t) return;
    const pop = $('#term-pop');
    pop.innerHTML = `<p class="tp-en">${esc(t.en)}</p><p class="tp-sv" lang="sv">${esc(t.sv)}</p><p>${t.def}</p><p><a href="#term.${esc(t.id)}">Open in the dictionary →</a></p>`;
    pop.hidden = false;
    const r = link.getBoundingClientRect();
    const w = pop.offsetWidth;
    const left = Math.min(Math.max(16, r.left), window.innerWidth - w - 16);
    let top = r.bottom + 8;
    if (top + pop.offsetHeight > window.innerHeight - 8) top = Math.max(8, r.top - pop.offsetHeight - 8);
    pop.style.left = `${left}px`;
    pop.style.top = `${top}px`;
    this.current = link;
  },
  hide() {
    $('#term-pop').hidden = true;
    this.current = null;
  },
};

function syncThemeBtn() {
  const btn = $('#theme-btn');
  if (!btn) return;
  const t = State.theme;
  const label = t === 'light' ? 'Light' : t === 'dark' ? 'Dark' : 'Auto';
  const icon = t === 'light' ? '<circle cx="12" cy="12" r="4.5" fill="currentColor"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>'
    : t === 'dark' ? '<path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" fill="currentColor"/>'
      : '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5a8.5 8.5 0 0 1 0 17z" fill="currentColor"/>';
  $('#theme-label', btn).textContent = label;
  $('.theme-icon', btn).innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">${icon}</svg>`;
  btn.setAttribute('aria-label', `Theme: ${label}`);
}

function openShortcutsModal() {
  $$('.dialog-back').forEach((el) => el.remove());
  const back = document.createElement('div');
  back.className = 'dialog-back';
  back.innerHTML = `<div class="dialog" role="dialog" aria-modal="true" aria-labelledby="kbd-t">
    <h2 id="kbd-t">Keyboard shortcuts</h2>
    <div class="kbd-grid">
      <kbd>/</kbd><span>Focus search box</span>
      <kbd>?</kbd><span>Show this shortcut help</span>
      <kbd>A–D / 1–4</kbd><span>Choose an answer option (quizzes &amp; exam)</span>
      <kbd>→ / Enter</kbd><span>Next question in practice quizzes</span>
      <kbd>← / →</kbd><span>Previous / next question in the exam</span>
      <kbd>F</kbd><span>Flag question in the exam</span>
      <kbd>S</kbd><span>Save / bookmark current question</span>
      <kbd>Space / 1 / 2</kbd><span>Reveal / Ask again / Got it in flashcards</span>
      <kbd>Esc</kbd><span>Close dialog or word popup</span>
    </div>
    <div class="btn-row"><button type="button" class="btn small" id="kbd-close">Close</button></div>
  </div>`;
  document.body.appendChild(back);
  const close = () => back.remove();
  $('#kbd-close', back).focus();
  $('#kbd-close', back).addEventListener('click', close);
  back.addEventListener('click', (e) => { if (e.target === back) close(); });
  back.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
}

function boot() {
  $('#pathsel').value = State.path || '';
  $('#pathsel').addEventListener('change', (e) => App.setPath(e.target.value));
  syncThemeBtn();
  $('#kbd-help')?.addEventListener('click', (e) => { e.preventDefault(); openShortcutsModal(); });
  $('#theme-btn')?.addEventListener('click', () => {
    const prefersDark = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches;
    const order = prefersDark ? ['', 'light', 'dark'] : ['', 'dark', 'light'];
    const next = order[(order.indexOf(State.theme || '') + 1) % order.length];
    State.setTheme(next);
    syncThemeBtn();
  });
  $('#checked-on').textContent = C().facts.checkedOn;
  Search.init();
  window.addEventListener('hashchange', () => { TermPop.hide(); App.render(); });

  // Dotted dictionary words: hover shows the definition; on touch screens the first tap shows it.
  const main = document.body;
  main.addEventListener('mouseover', (e) => {
    const link = e.target.closest('a.term');
    if (!link) return;
    clearTimeout(TermPop.timer);
    TermPop.timer = setTimeout(() => TermPop.show(link), 250);
  });
  main.addEventListener('mouseout', (e) => {
    if (e.target.closest('a.term') || e.target.closest('#term-pop')) {
      clearTimeout(TermPop.timer);
      TermPop.timer = setTimeout(() => {
        if (!$('#term-pop:hover')) TermPop.hide();
      }, 300);
    }
  });
  main.addEventListener('click', (e) => {
    const saveBtn = e.target.closest('[data-save-q]');
    if (saveBtn) {
      const qid = saveBtn.dataset.saveQ;
      const on = State.toggleSaved(qid);
      $$('[data-save-q]').forEach((b) => {
        if (b.dataset.saveQ !== qid) return;
        b.setAttribute('aria-pressed', String(on));
        b.textContent = on ? '★ Saved' : '☆ Save';
      });
      return;
    }
    const link = e.target.closest('a.term');
    if (link && window.matchMedia('(hover: none)').matches && TermPop.current !== link) {
      e.preventDefault();
      TermPop.show(link);
      return;
    }
    if (!e.target.closest('#term-pop') && !link) TermPop.hide();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') TermPop.hide();
    if (e.metaKey || e.ctrlKey || e.altKey || $('.dialog-back')) return;
    if (e.target && e.target.matches && e.target.matches('input, select, textarea, [contenteditable]')) return;
    if (e.key === '/') {
      const q = $('#q');
      if (q) { e.preventDefault(); q.focus(); q.select(); }
      return;
    }
    if (e.key === '?') {
      e.preventDefault();
      openShortcutsModal();
      return;
    }
    const { view, args } = App.parse();
    if (view === 'quiz') {
      if (e.key === 's' || e.key === 'S') {
        const sb = $('#qslot [data-save-q]');
        if (sb) { e.preventDefault(); sb.click(); return; }
      }
      const nextBtn = $('#nextq');
      if (nextBtn) {
        if (e.key === 'ArrowRight' || (e.key === 'Enter' && document.activeElement !== nextBtn)) {
          e.preventDefault();
          nextBtn.click();
        }
        return;
      }
      if (!e.target.closest || !e.target.closest('.qcard')) {
        const k = e.key.toUpperCase();
        const pos = LETTERS.indexOf(k) >= 0 ? LETTERS.indexOf(k) : ['1', '2', '3', '4', '5', '6'].indexOf(e.key);
        const opts = $$('#qslot .opt:not([disabled])');
        if (pos >= 0 && pos < opts.length) { e.preventDefault(); opts[pos].click(); }
      }
    } else if (view === 'exam' && Exam.live && !Exam.live.submitted && $('#timer')) {
      if (e.key === 's' || e.key === 'S') {
        const sb = $('.exam-bar [data-save-q]');
        if (sb) { e.preventDefault(); sb.click(); return; }
      }
      const k = e.key.toUpperCase();
      const pos = LETTERS.indexOf(k) >= 0 ? LETTERS.indexOf(k) : ['1', '2', '3', '4', '5', '6'].indexOf(e.key);
      const opts = $$('.qcard .opt');
      if (pos >= 0 && pos < opts.length) { e.preventDefault(); opts[pos].click(); return; }
      if (e.key === 'ArrowLeft') {
        const prev = $('#prev');
        if (prev && !prev.disabled) { e.preventDefault(); prev.click(); }
      } else if (e.key === 'ArrowRight') {
        const next = $('#next');
        if (next) { e.preventDefault(); next.click(); }
      } else if (e.key === 'f' || e.key === 'F') {
        const flag = $('#flag');
        if (flag) { e.preventDefault(); flag.click(); }
      }
    } else if (view === 'dictionary' && args[0] === 'cards') {
      const rev = $('#fc-reveal');
      if (rev && e.key === ' ' && document.activeElement !== rev) { e.preventDefault(); rev.click(); return; }
      if (e.key === '1' && $('#fc-again')) { e.preventDefault(); $('#fc-again').click(); return; }
      if ((e.key === '2' || e.key === 'ArrowRight') && $('#fc-got')) { e.preventDefault(); $('#fc-got').click(); }
    }
  });
  window.addEventListener('scroll', () => { if (TermPop.current) TermPop.hide(); }, { passive: true });

  App.render();
  prefetchSignBundles();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
else boot();

})();
