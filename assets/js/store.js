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
