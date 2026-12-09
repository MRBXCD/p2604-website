// CrashRecast project page: everything that comes from static/data/media.json.
//   hero     -> the teaser video under the header (plays while on screen, muted, unless reduced motion is preferred)
//   crashes  -> the crash gallery: scene chips, a Vehicle A / Vehicle B toggle and ONE shared <video> element
//   stages   -> the stage-by-stage clips (loaded when scrolled into view, paused when scrolled away)
// While the file or an entry is missing, the "Coming soon" placeholders written in index.html stay in place.
(function () {
  'use strict';
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const MEDIA_URL = 'static/data/media.json';

  // ---------------- small helpers ----------------
  // URLs in the JSON must be site-relative paths (no scheme, no protocol-relative or absolute paths).
  const okUrl = u => typeof u === 'string' && u.length > 0 && !/^[a-z][a-z0-9+.-]*:/i.test(u) && !u.startsWith('//');
  const okText = s => typeof s === 'string' && s.trim().length > 0;
  function el(tag, props, children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class') node.className = v;
      else if (k === 'text') node.textContent = v;
      else if (k in node && typeof v !== 'string') node[k] = v;
      else node.setAttribute(k, v === true ? '' : v);
    }
    for (const c of [].concat(children || [])) if (c) node.append(c);
    return node;
  }
  function soon(title, text, extra) {
    return el('div', { class: 'soon' + (extra ? ' ' + extra : '') }, [el('b', { text: title }), el('span', { text: text || 'Coming soon' })]);
  }
  function icon(id, extraClass) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'ic' + (extraClass ? ' ' + extraClass : '')); svg.setAttribute('aria-hidden', 'true');
    const use = document.createElementNS(ns, 'use'); use.setAttribute('href', '#i-' + id);
    svg.append(use);
    return svg;
  }
  // Size a video box before it loads, so the page does not jump.
  function sizeVideo(video, item) {
    const w = Number(item.width), h = Number(item.height);
    if (w > 0 && h > 0) { video.width = w; video.height = h; video.style.aspectRatio = w + ' / ' + h; }
  }
  // Base video element: muted, inline, no download before the visitor or the page asks for it.
  function baseVideo(item, cls) {
    const v = el('video', { class: cls, muted: true, loop: true, playsInline: true, controls: true, preload: 'none' });
    v.muted = true; // the attribute alone is not enough for autoplay policies in every browser
    v.setAttribute('playsinline', '');
    if (okUrl(item.poster)) v.poster = item.poster;
    if (okText(item.alt)) v.setAttribute('aria-label', item.alt);
    sizeVideo(v, item);
    return v;
  }

  // Plays a video while it is on screen. A pause the page did not issue is the visitor's choice and is kept.
  // `autoplay` false (reduced motion) means: never start on its own, only pause when scrolled away.
  function playWhileVisible(video, { threshold = 0.4, autoplay = true, onFirstVisible } = {}) {
    let wanted = autoplay, visible = false, auto = false, seen = false;
    video.addEventListener('pause', () => { if (!auto && visible && !document.hidden && !video.ended) wanted = false; });
    video.addEventListener('play', () => { wanted = true; });
    function refresh() {
      auto = true;
      if (wanted && visible && !document.hidden) video.play().catch(() => {}); else if (!video.paused) video.pause();
      setTimeout(() => { auto = false; }, 0);
    }
    new IntersectionObserver(entries => {
      visible = entries[0].isIntersecting;
      if (visible && !seen) { seen = true; if (onFirstVisible) onFirstVisible(); }
      refresh();
    }, { threshold }).observe(video);
    document.addEventListener('visibilitychange', refresh);
  }

  // Chip labels: the scene name, with " (1)", " (2)" ... appended when several scenes share a name.
  function chipLabels(scenes) {
    const count = {}, seen = {}, out = {};
    scenes.forEach(s => { count[s.name] = (count[s.name] || 0) + 1; });
    scenes.forEach(s => { seen[s.name] = (seen[s.name] || 0) + 1; out[s.slug] = count[s.name] > 1 ? s.name + ' (' + seen[s.name] + ')' : s.name; });
    return out;
  }

  // ---------------- teaser video ----------------
  function hero(item) {
    const wrap = document.getElementById('hero');
    if (!wrap || !item || !okUrl(item.video)) return;
    const video = baseVideo(item, 'trailer');
    video.id = 'teaser-video';
    video.preload = reduceMotion.matches ? 'none' : 'metadata';
    const source = el('source', { src: item.video, type: /\.webm(\?|$)/i.test(item.video) ? 'video/webm' : 'video/mp4' });
    // a missing or undecodable file falls back to the placeholder
    source.addEventListener('error', () => { video.replaceWith(soon('Overview video', 'Coming soon', 'video')); wrap.classList.remove('loading'); });
    video.append(source);
    wrap.querySelector('.soon').replaceWith(video);

    const bar = wrap.querySelector('.ld i');
    const fill = () => {
      if (bar && video.duration && video.buffered.length)
        bar.style.width = Math.min(100, video.buffered.end(video.buffered.length - 1) / video.duration * 100) + '%';
    };
    video.addEventListener('waiting', () => { if (video.readyState < 4) wrap.classList.add('loading'); fill(); });
    video.addEventListener('progress', fill);
    video.addEventListener('canplaythrough', () => { fill(); wrap.classList.remove('loading'); });
    video.addEventListener('playing', () => wrap.classList.remove('loading'));
    playWhileVisible(video, { threshold: 0.25, autoplay: !reduceMotion.matches });
  }

  // ---------------- crash gallery ----------------
  const clipName = c => (c.id === 'a' ? 'Vehicle A' : c.id === 'b' ? 'Vehicle B' : (okText(c.label) ? c.label : 'Clip'));

  function gallery(list) {
    const root = document.getElementById('gal');
    if (!root || !Array.isArray(list)) return;
    const scenes = list
      .filter(s => s && okText(s.slug) && okText(s.name) && Array.isArray(s.clips))
      .map(s => Object.assign({}, s, { clips: s.clips.filter(c => c && okText(c.id) && okUrl(c.video)) }))
      .filter(s => s.clips.length > 0);
    if (!scenes.length) return;

    const featured = scenes.filter(s => s.featured !== false);
    const others = scenes.filter(s => s.featured === false);
    // two scenes can share a city name: number the chips of such scenes so they stay distinguishable
    const chipLabel = chipLabels(scenes);
    const chipFor = s => el('button', { class: 'chip', type: 'button', text: chipLabel[s.slug], 'aria-pressed': 'false', 'data-slug': s.slug });
    const chips = el('div', { class: 'chips', role: 'group', 'aria-label': 'Crash scene' }, featured.map(chipFor));
    let more = null;
    if (others.length) {
      more = el('details', { class: 'more' }, [
        el('summary', {}, [document.createTextNode('More scenes (' + others.length + ')'), icon('chev', 'chev')]),
        el('div', { class: 'chips', role: 'group', 'aria-label': 'More crash scenes' }, others.map(chipFor)),
      ]);
    }

    const name = el('h3', { class: 'gal-name' });
    const type = el('p', { class: 'gal-type' });
    const seg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Whose cameras' });
    const segButtons = ['a', 'b'].map(id => {
      const b = el('button', { type: 'button', 'aria-pressed': 'false', 'data-clip': id }, [
        el('i', { class: 'sw', style: '--c:var(--veh-' + id + ')', 'aria-hidden': 'true' }), document.createTextNode(id === 'a' ? 'Vehicle A' : 'Vehicle B'),
      ]);
      seg.append(b);
      return b;
    });
    const video = el('video', { muted: true, loop: true, playsInline: true, controls: true, preload: 'none' });
    video.setAttribute('playsinline', '');
    const stage = el('div', { class: 'gal-stage' }, video);
    const label = el('p', { class: 'gal-label' });
    const note = el('p', { class: 'gal-note', hidden: true });
    const missing = el('div', { class: 'soon', hidden: true }, [el('b', { text: 'This clip is not available yet' })]);
    video.addEventListener('error', () => { if (video.getAttribute('src')) { stage.hidden = true; missing.hidden = false; } });

    root.replaceChildren(chips, ...(more ? [more] : []),
      el('div', { class: 'gal-head' }, [el('div', {}, [name, type]), seg]), stage, missing, label, note);

    let scene = null, clip = null;
    function show(nextScene, clipId) {
      const sameScene = nextScene === scene;
      const wasPlaying = !video.paused && !video.ended;
      const time = video.currentTime || 0;
      scene = nextScene;
      clip = scene.clips.find(c => c.id === clipId) || scene.clips[0];

      root.querySelectorAll('.chip').forEach(c => c.setAttribute('aria-pressed', String(c.dataset.slug === scene.slug)));
      if (more && others.includes(scene)) more.open = true;
      name.textContent = scene.name;
      type.textContent = okText(scene.crash_type) ? scene.crash_type : '';
      segButtons.forEach(b => {
        const has = scene.clips.some(c => c.id === b.dataset.clip);
        b.disabled = !has;
        b.setAttribute('aria-pressed', String(b.dataset.clip === clip.id));
      });
      seg.hidden = !scene.clips.some(c => c.id === 'a' || c.id === 'b');
      label.textContent = okText(clip.label) ? clip.label : clipName(clip);
      note.textContent = okText(scene.note) ? scene.note : '';
      note.hidden = !okText(scene.note);

      // one video element for the whole gallery: swap its source; nothing downloads until play
      video.pause();
      stage.hidden = false; missing.hidden = true;
      video.poster = okUrl(clip.poster) ? clip.poster : '';
      video.preload = 'none';
      video.removeAttribute('width'); video.removeAttribute('height'); video.style.aspectRatio = '';
      sizeVideo(video, clip);
      video.setAttribute('aria-label', okText(clip.alt) ? clip.alt : scene.name + ', ' + clipName(clip));
      video.src = clip.video;
      // switching A <-> B while playing keeps playing from the same moment, so the two views can be compared
      if (wasPlaying) {
        if (sameScene) video.addEventListener('loadedmetadata', () => { video.currentTime = Math.min(time, (video.duration || time) - 0.05); }, { once: true });
        video.play().catch(() => {});
      }
    }
    root.addEventListener('click', e => {
      const chip = e.target.closest('.chip');
      if (chip) { const s = scenes.find(x => x.slug === chip.dataset.slug); if (s && s !== scene) show(s, clip ? clip.id : 'a'); return; }
      const b = e.target.closest('.seg button');
      if (b && !b.disabled && clip && b.dataset.clip !== clip.id) show(scene, b.dataset.clip);
    });
    // stop playback when the gallery is scrolled away or the tab is hidden; the visitor restarts it
    new IntersectionObserver(entries => { if (!entries[0].isIntersecting && !video.paused) video.pause(); }, { threshold: 0.1 }).observe(stage);
    document.addEventListener('visibilitychange', () => { if (document.hidden && !video.paused) video.pause(); });
    show(featured[0] || others[0], 'a');
  }

  // ---------------- stage-by-stage clips ----------------
  function stageClips(list) {
    const root = document.getElementById('stage-clips');
    if (!root || !Array.isArray(list)) return;
    const items = list.filter(s => s && okText(s.title) && okUrl(s.video));
    if (!items.length) return;
    root.replaceChildren(...items.map(item => {
      const video = baseVideo(item);
      const fig = el('figure', { class: 'clip' }, [
        el('h3', { text: item.title }), video,
        okText(item.caption) ? el('figcaption', { class: 'figure-caption', text: item.caption }) : null,
      ]);
      video.addEventListener('error', () => { if (video.getAttribute('src')) video.replaceWith(soon(item.title, 'This clip is not available yet')); });
      // the source is attached the first time the clip comes into view (lazy loading)
      playWhileVisible(video, {
        threshold: 0.4,
        autoplay: !reduceMotion.matches,
        onFirstVisible: () => { if (!video.getAttribute('src')) { video.preload = 'metadata'; video.src = item.video; } },
      });
      return fig;
    }));
  }

  // ---------------- load the data file; any failure leaves the placeholders in place ----------------
  async function start() {
    let data = null;
    try {
      const r = await fetch(MEDIA_URL, { cache: 'no-cache' });
      if (r.ok) data = await r.json();
    } catch (e) { data = null; }
    if (!data || typeof data !== 'object') return;
    try { hero(data.hero); } catch (e) { /* keep placeholder */ }
    try { gallery(data.crashes); } catch (e) { /* keep placeholder */ }
    try { stageClips(data.stages); } catch (e) { /* keep placeholder */ }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
