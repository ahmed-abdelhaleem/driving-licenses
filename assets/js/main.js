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
