// CrashRecast project page: plain JS, no dependencies.
// Page chrome only: a section list that tracks the scroll position, figures that open enlarged, and a copy button
// for the citation. Media driven by static/data/media.json lives in gallery.js; the 3D viewer in viewer.js.
(function () {
  'use strict';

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
      // at the very bottom of the page the last section may never reach the 35% line
      if (window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2) k = links.length - 1;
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

  // ---------------- enlarged figures ----------------
  function figures() {
    const dialog = document.getElementById('figure-dialog');
    if (!dialog || !dialog.showModal) return;
    const image = document.getElementById('figure-image');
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

  const start = () => { navigation(); figures(); citation(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
