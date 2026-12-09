// WorldCorner project page: plain JS, no dependencies.
// Behaviour follows the AGT project page: a section list that tracks the scroll position, an overview video
// that plays while it is on screen, figures that open enlarged, and a copy button for the citation.
(function () {
  'use strict';
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  // ---------------- section list: the dot follows the section in view; on narrow screens it folds into a pill ----------------
  function navigation() {
    const nav = document.querySelector('.cols nav');
    if (!nav) return;
    const toggle = nav.querySelector('.navt');
    const current = nav.querySelector('.navt-l');
    const links = [...nav.querySelectorAll('.nl a[href^="#"]')];
    const targets = links.map(a => document.querySelector(a.getAttribute('href')));
    const dot = nav.querySelector('.nl .dot');
    const setOpen = open => { nav.classList.toggle('open', open); toggle.setAttribute('aria-expanded', String(open)); };

    toggle.addEventListener('click', e => { e.stopPropagation(); setOpen(!nav.classList.contains('open')); });
    links.forEach(a => a.addEventListener('click', () => setOpen(false)));
    document.addEventListener('click', e => { if (!nav.contains(e.target)) setOpen(false); });
    window.addEventListener('keydown', e => { if (e.key === 'Escape') setOpen(false); });

    // the pill appears on narrow screens once the header has scrolled away
    new IntersectionObserver(entries => {
      const away = !entries[0].isIntersecting;
      nav.classList.toggle('shown', away);
      if (!away) setOpen(false);
    }).observe(document.querySelector('.hdr'));

    let queued = false;
    function spy() {
      queued = false;
      let k = 0;
      targets.forEach((s, i) => { if (s && s.getBoundingClientRect().top < window.innerHeight * 0.35) k = i; });
      links.forEach((a, i) => a.classList.toggle('on', i === k));
      current.textContent = links[k].textContent;
      const ra = links[k].getBoundingClientRect(), ru = dot.parentElement.getBoundingClientRect();
      dot.style.top = (ra.top - ru.top + ra.height / 2 - 3) + 'px';
    }
    const queue = () => { if (!queued) { queued = true; requestAnimationFrame(spy); } };
    window.addEventListener('scroll', queue, { passive: true });
    window.addEventListener('resize', queue);
    spy();
  }

  // ---------------- overview video: plays while on screen, unless the visitor paused it or prefers reduced motion ----------------
  function teaser() {
    const video = document.getElementById('teaser-video');
    if (!video) return;
    video.muted = true;
    const wrap = video.closest('.vw');
    const bar = wrap && wrap.querySelector('.ld i');
    const fill = () => {
      if (bar && video.duration && video.buffered.length)
        bar.style.width = Math.min(100, video.buffered.end(video.buffered.length - 1) / video.duration * 100) + '%';
    };
    const busy = () => { if (video.readyState < 4 && wrap) wrap.classList.add('loading'); fill(); };
    const idle = () => { if (wrap) wrap.classList.remove('loading'); };
    video.addEventListener('waiting', busy);
    video.addEventListener('progress', fill);
    video.addEventListener('canplaythrough', () => { fill(); idle(); });
    video.addEventListener('playing', idle);

    let wanted = !reduceMotion.matches, visible = false, auto = false;
    // A pause the page did not issue is the visitor's choice and is kept.
    video.addEventListener('pause', () => { if (!auto && visible && !document.hidden && !video.ended) wanted = false; });
    video.addEventListener('play', () => { wanted = true; busy(); });
    function refresh() {
      auto = true;
      if (wanted && visible && !document.hidden) video.play().catch(() => {}); else video.pause();
      setTimeout(() => { auto = false; }, 0);
    }
    new IntersectionObserver(entries => { visible = entries[0].isIntersecting; refresh(); }, { threshold: 0.25 }).observe(video);
    document.addEventListener('visibilitychange', refresh);
  }

  // ---------------- enlarged paper figures ----------------
  function figures() {
    const dialog = document.getElementById('figure-dialog');
    if (!dialog || !dialog.showModal) return;
    const image = document.getElementById('figure-image');
    // delegated, so figures rendered later (the qualitative examples) open too
    document.addEventListener('click', event => {
      const button = event.target.closest('.figure-open');
      if (!button) return;
      const source = button.querySelector('img');
      document.getElementById('figure-title').textContent = button.dataset.figureTitle || '';
      image.src = source.currentSrc || source.src;
      image.alt = source.alt;
      dialog.showModal();
      document.body.style.overflow = 'hidden';
      dialog.querySelector('.figure-viewport').scrollTo(0, 0);
    });
    document.getElementById('figure-close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => { document.body.style.overflow = ''; });
    dialog.addEventListener('click', event => {
      const box = dialog.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom) dialog.close();
    });
  }

  // ---------------- copy the citation; where the clipboard is refused, select the text instead ----------------
  function citation() {
    const button = document.getElementById('copy-bibtex');
    if (!button) return;
    const label = button.querySelector('.copy-text');
    const code = document.getElementById('bibtex-code');
    const flash = text => { label.textContent = text; setTimeout(() => { label.textContent = 'Copy'; }, 2000); };
    const select = () => {
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      flash('Selected');
    };
    button.addEventListener('click', () => {
      if (navigator.clipboard && navigator.clipboard.writeText)
        navigator.clipboard.writeText(code.textContent).then(() => flash('Copied!'), select);
      else select();
    });
  }

  const start = () => { navigation(); teaser(); figures(); citation(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
