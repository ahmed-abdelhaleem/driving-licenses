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
