// CrashRecast project page: the Task section (plain script, loaded with defer; no dependencies).
//
// Input -> output as one unit: a stack of crash reports (pick one; open it large in a dialog), the key facts read from
// it, and the 4D viewer (#vx, built by viewer.js) showing the reconstruction of that crash.
//
// Data: static/data/reports.json (display copy of the reports, in picker order, with a default scene). Each report's
// sheet is drawn here in HTML from that data. Viewer contract (viewer.js, an ES module that may start before or after
// this script): window.CrashRecastViewer = { ready, scenes(), current(), select(slug) } and the document events
// "crashrecast:ready" {scenes} and "crashrecast:scene" {slug}. Without that API, scene chips that an older viewer
// renders into #vx-chips are clicked instead. Without reports.json the viewer is left alone (with a chip row if the
// viewer hides its own).
(function () {
  'use strict';
  const DATA_URL = 'static/data/reports.json';
  const root = document.getElementById('tk');
  if (!root) return;
  const pick = document.getElementById('tk-pick');
  const card = document.getElementById('tk-card');
  const now = document.getElementById('tk-now');
  const vxRoot = document.getElementById('vx');
  const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let reports = [];                 // display order
  const bySlug = Object.create(null);
  let current = null;               // selected slug (the picker is the source of truth)
  let viewerScenes = null;          // [{slug, name}] once the viewer is ready
  let synced = false;               // the viewer has confirmed our selection at least once
  let retries = 0;
  let readyDone = false;
  let loaded = false;               // reports.json fetched (or failed)

  // ---------------- small DOM helpers ----------------
  function el(tag, attrs, kids) {
    const n = document.createElement(tag);
    if (attrs) for (const k in attrs) {
      if (attrs[k] == null || attrs[k] === false) continue;
      if (k === 'text') n.textContent = attrs[k];
      else if (k === 'class') n.className = attrs[k];
      else n.setAttribute(k, attrs[k] === true ? '' : attrs[k]);
    }
    if (kids) for (const c of [].concat(kids)) if (c != null && c !== false) n.append(c);
    return n;
  }
  const NS = 'http://www.w3.org/2000/svg';
  const ICONS = {
    pin: '<path d="M12 21s-7-6.1-7-11a7 7 0 0 1 14 0c0 4.9-7 11-7 11z"/><circle cx="12" cy="10" r="2.4"/>',
    crash: '<path d="M12 2.5l2 5.2 5.4-1.6-2.9 4.8 4.5 3.2-5.6.6.5 5.6-3.9-4-3.9 4 .5-5.6-5.6-.6 4.5-3.2-2.9-4.8L10 7.7z"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3l1.8 1.8M16.9 16.9l1.8 1.8M5.3 18.7l1.8-1.8M16.9 7.1l1.8-1.8"/>',
    open: '<path d="M14 4h6v6M20 4l-8 8M10 5H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2v-4"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    warn: '<path d="M12 4l9 16H3z"/><path d="M12 10v4.5M12 17.5v.01"/>',
  };
  function icon(name) {
    const s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('class', 'ic'); s.setAttribute('aria-hidden', 'true');
    s.innerHTML = ICONS[name];
    return s;
  }
  const str = v => (typeof v === 'string' ? v : '');
  const okSrc = u => typeof u === 'string' && /^static\/[\w./-]+$/.test(u);
  const shortDate = d => str(d).replace(/^(\w{3})\w*\s/, '$1 ');
  const vehLabel = v => (v === 'a' ? 'Vehicle A' : v === 'b' ? 'Vehicle B' : null);
  const lower1 = s => (s && !/^[A-Z]{2,}\b/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);   // keeps acronyms (SUV)
  const FORM = { police: 'Traffic crash report', av: 'Automated vehicle crash report' };

  // narrative text: "[[redacted]]" becomes a redaction bar
  function narrative(paras, cls) {
    const box = el('div', { class: cls });
    for (const p of Array.isArray(paras) ? paras : []) {
      const para = el('p');
      str(p).split('[[redacted]]').forEach((part, i) => {
        if (i) para.append(el('span', { class: 'tk-bar', role: 'img', 'aria-label': 'text withheld' }));
        if (part) para.append(document.createTextNode(part));
      });
      box.append(para);
    }
    return box;
  }
  function field(label, value, cls) {
    if (!value) return null;
    return el('div', { class: 'tk-f' + (cls ? ' ' + cls : '') }, [el('span', { class: 'tk-fl', text: label }), el('span', { class: 'tk-fv', text: value })]);
  }
  function diagram(r, big) {
    const d = r.diagram;
    if (d && okSrc(d.src)) {
      return el('figure', { class: 'tk-diag' }, el('img', {
        src: d.src, width: d.width || null, height: d.height || null, loading: big ? 'eager' : 'lazy', decoding: 'async',
        alt: 'Crash diagram from the ' + r.name + ' report',
      }));
    }
    return big ? el('div', { class: 'tk-diag none', text: 'This report has no diagram.' }) : null;
  }

  // ---------------- the paper sheet, small (an open entry of the stack) or large (dialog) ----------------
  function sheet(r, big) {
    const s = el('div', { class: 'tk-sheet ' + (big ? 'big' : 'mini') });
    s.append(el('div', { class: 'tk-sh-head' }, [
      el('span', { text: FORM[r.form] || FORM.police }),
      el('span', { class: 'tk-no' }, ['No. ', el('span', { class: 'tk-bar', role: 'img', 'aria-label': 'number withheld' })]),
    ]));
    if (big) s.append(el('div', { class: 'tk-sh-title' }, [el('h3', { class: 'tk-city', text: r.name }), el('span', { text: str(r.date) })]));
    const roads = Array.isArray(r.roads) ? r.roads.join(' × ') : '';
    if (big) {
      s.append(el('div', { class: 'tk-fields' }, [
        field('Location', roads, 'w2'), field('Crash type', r.crash_type), field('Traffic control', r.traffic_control),
        field('Weather', r.weather), field('Light', r.light), field('Road surface', r.surface),
        field('Speed limit', r.speed_limit), field('Lanes', r.lanes),
      ]));
      const rows = (r.units || []).map(u => el('tr', null, [
        el('th', { scope: 'row' }, [u.unit, u.kind ? el('small', { text: u.kind }) : null]),
        el('td', { text: u.direction }), el('td', { text: u.action }),
        el('td', null, vehLabel(u.vehicle) ? el('span', { class: 'tk-vtag', style: '--c:var(--veh-' + u.vehicle + ')', text: vehLabel(u.vehicle) }) : el('span', { class: 'tk-dim', text: '—' })),
      ]));
      s.append(el('table', { class: 'tk-units' }, [
        el('thead', null, el('tr', null, ['Unit', 'Direction', 'Action before crash', 'Re-enacted as'].map(h => el('th', { scope: 'col', text: h })))),
        el('tbody', null, rows),
      ]));
      s.append(el('div', { class: 'tk-body' + (r.diagram ? '' : ' nodiag') }, [
        el('div', { class: 'tk-bl' }, [el('span', { class: 'tk-fl', text: 'Diagram' }), diagram(r, true)]),
        el('div', { class: 'tk-bl' }, [el('span', { class: 'tk-fl', text: 'Narrative' }), narrative(r.narrative, 'tk-narr')]),
      ]));
      s.append(el('p', { class: 'tk-foot', text: 'Shown for illustration. Report number, coordinates, personal and injury details are withheld.' }));
    } else {
      // location and crash type are on the entry's strip above
      const fields = el('div', { class: 'tk-fields' }, [
        field('Light', r.light), field('Weather, road', [r.weather, r.surface && lower1(r.surface)].filter(Boolean).join(', ')),
        field('Traffic control', r.traffic_control),
      ]);
      const dg = diagram(r, false);
      s.append(el('div', { class: 'tk-mini' + (dg ? '' : ' nodiag') }, [fields, dg, narrative(r.narrative, 'tk-narr')]));
    }
    return s;
  }

  // ---------------- key facts card ----------------
  function fact(ic, label, value, sub) {
    return el('div', { class: 'tk-fact' }, [ic, el('dt', { text: label }), el('dd', null, [value, sub ? el('small', { text: sub }) : null])]);
  }
  function unitFact(u) {
    const v = u.vehicle === 'a' || u.vehicle === 'b' ? u.vehicle : null;
    const dot = el('span', { class: 'tk-ico tk-dot' + (v ? '' : ' none'), style: v ? '--c:var(--veh-' + v + ')' : null, 'aria-hidden': 'true' }, el('i'));
    const label = v ? vehLabel(v) : u.unit;
    const sub = v ? u.unit + (u.kind ? ', ' + lower1(u.kind) : '') : (u.kind || '');
    return fact(dot, label, [u.direction, lower1(u.action)].filter(Boolean).join(' · '), sub);
  }
  const ico = name => el('span', { class: 'tk-ico', 'aria-hidden': 'true' }, icon(name));
  function renderCard(r, fallbackName, target) {
    const box = target || card;
    box.replaceChildren();
    if (!r) {
      box.append(el('dl', { class: 'tk-facts' }, [fact(ico('pin'), 'Where', fallbackName || 'Unknown')]),
        el('p', { class: 'tk-match none', text: 'There is no crash report for this scene.' }));
      return;
    }
    const units = Array.isArray(r.units) ? r.units : [];
    const cond = [r.light, r.surface && lower1(r.surface) + ' road', r.traffic_control && (r.traffic_control === 'None' ? 'no traffic control' : lower1(r.traffic_control))].filter(Boolean).join(' · ');
    box.append(el('dl', { class: 'tk-facts' }, [
      fact(ico('pin'), 'Where', r.name, Array.isArray(r.roads) ? r.roads.join(' × ') : ''),
      fact(ico('crash'), 'Crash', r.crash_type, r.date),
      ...units.map(unitFact),
      fact(ico('sun'), 'Conditions', cond),
    ]));
    const m = r.match;
    if (m === 'consistent') {
      box.append(el('p', { class: 'tk-match ok' }, [icon('check'), el('span', { text: 'Re-enacted as reported.' })]));
    } else if (m === 'partial' || m === 'mismatch') {
      box.append(el('p', { class: 'tk-match ' + m }, [icon('warn'), el('span', null, [
        el('b', { text: (m === 'partial' ? 'Partly re-enacted: ' : 'Re-enacted differently: ') }),
        str(r.match_note),
      ])]));
    }
  }

  // ---------------- the stack: one entry per report; the selected one opens in place into its sheet ----------------
  // Each entry is a paper strip (city, month and year, crash type and roads) with a drawer under it holding the small
  // sheet. Opening an entry expands its drawer and collapses the previous one, so the entries below slide down. The pile
  // keeps the height of its tallest state, so the card and the viewer beside and below it never move.
  let pile = null;
  const entries = Object.create(null);   // slug -> {ent, tab, drawer, inner}
  function buildPicker() {
    pile = el('div', { class: 'tk-pile', role: 'group', 'aria-label': 'Crash reports' });
    reports.forEach(r => {
      const id = 'tk-' + r.slug.replace(/[^\w-]/g, '');
      const ent = el('div', { class: 'tk-ent', 'data-slug': r.slug });
      const tab = el('button', { class: 'tk-tab', type: 'button', id: id + '-t', 'aria-expanded': 'false', 'aria-controls': id + '-d' }, [
        el('span', { class: 'tk-tab-1' }, [el('span', { class: 'tk-tab-c', text: r.name }), el('span', { class: 'tk-tab-d', text: str(r.date) })]),
        el('span', { class: 'tk-tab-2', text: [r.crash_type, Array.isArray(r.roads) ? r.roads.join(' × ') : ''].filter(Boolean).join(' · ') }),
      ]);
      tab.addEventListener('click', () => { if (current === r.slug) openReport(r); else select(r.slug, true); });
      const open = el('button', { class: 'tk-open', type: 'button', 'aria-haspopup': 'dialog', 'aria-label': 'Open the full ' + r.name + ', ' + r.date + ' report' },
        el('span', { class: 'tk-open-pill' }, [icon('open'), 'Open report']));
      open.addEventListener('click', () => openReport(r));
      const inner = el('div', { class: 'tk-drawer-in' }, [sheet(r, false), open]);
      const drawer = el('div', { class: 'tk-drawer', id: id + '-d', role: 'region', 'aria-labelledby': id + '-t' }, inner);
      ent.append(tab, drawer);
      pile.append(ent);
      entries[r.slug] = { ent, tab, drawer, inner };
      inner.querySelectorAll('img').forEach(im => im.addEventListener('load', reserve));
    });
    // arrow keys move along the stack
    pile.addEventListener('keydown', e => {
      const tabs = [...pile.querySelectorAll('.tk-tab')];
      const k = tabs.indexOf(document.activeElement);
      if (k < 0) return;
      let j = null;
      if (e.key === 'ArrowDown' || e.key === 'ArrowRight') j = Math.min(tabs.length - 1, k + 1);
      else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') j = Math.max(0, k - 1);
      else if (e.key === 'Home') j = 0;
      else if (e.key === 'End') j = tabs.length - 1;
      if (j == null) return;
      e.preventDefault(); tabs[j].focus();
    });
    pick.replaceChildren(pile);
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(reserve).observe(pick);
  }

  function setOpen(slug) {
    for (const s in entries) {
      const x = entries[s], on = s === slug;
      x.ent.classList.toggle('open', on);
      x.tab.setAttribute('aria-expanded', String(on));
      x.tab.setAttribute('aria-label', bySlug[s].name + ', ' + bySlug[s].date + (on ? ': open the full report' : ''));
      if (on) { x.drawer.removeAttribute('inert'); x.drawer.removeAttribute('aria-hidden'); }
      else { x.drawer.setAttribute('inert', ''); x.drawer.setAttribute('aria-hidden', 'true'); }
    }
    reserve();
  }

  // reserve the height of the tallest open state (measured independently of any running transition)
  let reserveQueued = false;
  function reserve() {
    if (reserveQueued || !pile) return;
    reserveQueued = true;
    requestAnimationFrame(() => {
      reserveQueued = false;
      // pile: strips + the tallest drawer + the gap that opens under an open entry that is not the last one
      const cs = getComputedStyle(pile);
      const gap = (parseFloat(cs.getPropertyValue('--tk-gap')) || 0) + (parseFloat(cs.getPropertyValue('--tk-overlap')) || 0);
      const list = Object.keys(entries);
      let drawers = 0, tallest = 0;
      list.forEach((s, i) => {
        drawers += entries[s].drawer.getBoundingClientRect().height;
        tallest = Math.max(tallest, entries[s].inner.scrollHeight + (i < list.length - 1 ? gap : 0));
      });
      // the gap actually present right now (margins may be mid-transition)
      let gapNow = 0;
      list.forEach((s, i) => { if (i) gapNow += (parseFloat(getComputedStyle(entries[s].ent).marginTop) || 0) + (parseFloat(cs.getPropertyValue('--tk-overlap')) || 0); });
      pile.style.minHeight = Math.ceil(pileContent() - drawers - gapNow + tallest) + 'px';
      // key-facts card: the height of its tallest content, measured in a hidden twin of the same width
      const twin = el('div', { class: 'tk-card', 'aria-hidden': 'true', style: 'position:absolute;left:0;top:0;visibility:hidden;width:' + card.getBoundingClientRect().width + 'px' });
      card.parentNode.append(twin);
      let ch = 0;
      for (const r of reports) { renderCard(r, r.name, twin); ch = Math.max(ch, twin.getBoundingClientRect().height); }
      twin.remove();
      card.style.minHeight = Math.ceil(ch) + 'px';
    });
  }
  // height of the pile's content (not its reserved min-height)
  function pileContent() {
    const kids = pile.children;
    if (!kids.length) return 0;
    const top = kids[0].getBoundingClientRect().top, last = kids[kids.length - 1].getBoundingClientRect();
    const cs = getComputedStyle(kids[kids.length - 1]);
    return last.bottom - top + Math.max(0, parseFloat(cs.marginBottom) || 0) + (parseFloat(getComputedStyle(pile).paddingTop) || 0) + (parseFloat(getComputedStyle(pile).paddingBottom) || 0);
  }

  function nameOf(slug) {
    if (bySlug[slug]) return bySlug[slug].name;
    const v = viewerScenes && viewerScenes.find(s => s.slug === slug);
    return v ? v.name : slug;
  }

  // ---------------- selection ----------------
  function select(slug, fromUser) {
    if (!slug) return;
    const changed = slug !== current;
    current = slug;
    const r = bySlug[slug] || null;
    if (pile && changed) setOpen(r ? slug : null);
    if (changed || !card.firstChild) renderCard(r, nameOf(slug));
    if (now) now.textContent = nameOf(slug);
    if (fromUser) { synced = false; retries = 0; }
    viewerSelect(slug);
  }

  function setAvailable(ok) {
    root.classList.toggle('tk-nosc', !ok);
    if (now) now.textContent = ok ? nameOf(current) : nameOf(current) + ' (no 3D scene yet)';
  }

  // ---------------- link to the viewer ----------------
  function api() {
    const a = window.CrashRecastViewer;
    return a && typeof a.select === 'function' ? a : null;
  }
  function viewerSelect(slug) {
    const a = api();
    if (a) {
      if (!viewerScenes) return;                // not ready yet: selected once it is
      let ok = false;
      try { ok = a.current && a.current() === slug ? true : a.select(slug) !== false; } catch (e) { ok = false; }
      setAvailable(ok);
      return;
    }
    // an older viewer without the API: click its scene chip
    const b = vxRoot && [...vxRoot.querySelectorAll('#vx-chips [data-slug]')].find(x => x.dataset.slug === slug);
    if (b) { if (b.getAttribute('aria-pressed') !== 'true') b.click(); setAvailable(true); }
  }
  function cleanScenes(list) {
    return (Array.isArray(list) ? list : []).filter(s => s && typeof s.slug === 'string').map(s => ({ slug: s.slug, name: typeof s.name === 'string' ? s.name : s.slug }));
  }
  function onViewerReady(list) {
    if (readyDone) return;
    const a = api();
    const scenes = cleanScenes(list && list.length ? list : a && a.scenes ? safe(() => a.scenes()) : []);
    if (!scenes.length) return;
    readyDone = true;
    viewerScenes = scenes;
    if (!loaded) return;                        // start() finishes the link
    if (!reports.length) return fallbackChips();
    viewerSelect(current);
  }
  function onViewerScene(slug) {
    if (typeof slug !== 'string' || !slug) return;
    if (slug === current) { synced = true; return; }
    if (!reports.length) return markFallback(slug);
    if (!synced && retries < 3) { retries++; viewerSelect(current); return; }   // the viewer's own first pick
    select(slug, false);                                                          // changed from inside the viewer
  }
  function safe(f) { try { return f(); } catch (e) { return null; } }

  // no reports.json: the viewer alone, with a scene row if it hides its own chips
  let fbRow = null;
  function fallbackChips() {
    root.classList.add('tk-noreports');
    const a = api();
    if (!a || !viewerScenes || fbRow) return;
    if (vxRoot && vxRoot.querySelector('#vx-chips [data-slug]')) return;   // the viewer shows its own
    fbRow = el('div', { class: 'chips tk-fb', role: 'group', 'aria-label': 'Scene' });
    const cur = safe(() => a.current());
    for (const s of viewerScenes) {
      const b = el('button', { class: 'chip', type: 'button', 'data-slug': s.slug, 'aria-pressed': String(s.slug === cur), text: s.name });
      b.addEventListener('click', () => { safe(() => a.select(s.slug)); markFallback(s.slug); });
      fbRow.append(b);
    }
    vxRoot.before(fbRow);
  }
  function markFallback(slug) {
    if (fbRow) for (const b of fbRow.children) b.setAttribute('aria-pressed', String(b.dataset.slug === slug));
  }

  function hookViewer() {
    const a = api();
    if (a && a.ready && typeof a.ready.then === 'function') a.ready.then(() => onViewerReady(null), () => {});
    else if (a && a.scenes) onViewerReady(null);
  }
  document.addEventListener('crashrecast:ready', e => onViewerReady(e.detail && e.detail.scenes));
  document.addEventListener('crashrecast:scene', e => onViewerScene(e.detail && e.detail.slug));

  // older viewer: wait for its chips, then put it on our scene
  function watchChips() {
    const chips = document.getElementById('vx-chips');
    if (!chips || typeof MutationObserver === 'undefined') return;
    const mo = new MutationObserver(() => {
      if (api()) { mo.disconnect(); return; }
      if (chips.querySelector('[data-slug]')) {
        mo.disconnect();
        if (!reports.length) return;
        viewerScenes = [...chips.querySelectorAll('[data-slug]')].map(b => ({ slug: b.dataset.slug, name: b.textContent }));
        viewerSelect(current);
      }
    });
    mo.observe(chips, { childList: true });
  }

  // ---------------- dialog ----------------
  const dialog = document.getElementById('report-dialog');
  let opener = null;
  function openReport(r) {
    if (!dialog || typeof dialog.showModal !== 'function') return;
    opener = document.activeElement;
    document.getElementById('report-title').textContent = (FORM[r.form] || FORM.police) + ' · ' + r.name + ', ' + r.date;
    const body = document.getElementById('report-body');
    body.replaceChildren(sheet(r, true));
    dialog.showModal();
    document.body.style.overflow = 'hidden';
    body.scrollTop = 0; dialog.scrollTop = 0;
  }
  if (dialog) {
    document.getElementById('report-close').addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      document.body.style.overflow = '';
      if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus();
    });
    dialog.addEventListener('click', e => {
      const b = dialog.getBoundingClientRect();
      if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom) dialog.close();
    });
  }

  // ---------------- data ----------------
  function clean(data) {
    if (!data || !Array.isArray(data.scenes)) return [];
    return data.scenes.filter(r => r && typeof r.slug === 'string' && typeof r.name === 'string' && !bySlug[r.slug] && (bySlug[r.slug] = r));
  }
  async function start() {
    watchChips();
    let data = null;
    try {
      const res = await fetch(DATA_URL, { cache: 'no-cache' });
      if (res.ok) data = await res.json();
    } catch (e) { data = null; }
    reports = clean(data);
    loaded = true;
    if (!reports.length) {
      root.classList.add('tk-noreports');
      if (viewerScenes) fallbackChips(); else hookViewer();
      return;
    }
    root.classList.add('linked');
    buildPicker();
    const def = data && typeof data.default === 'string' && bySlug[data.default] ? data.default : reports[0].slug;
    select(def, false);
    // transitions only after the first state is on screen
    if (!reduce) requestAnimationFrame(() => requestAnimationFrame(() => pile.classList.add('anim')));
    if (viewerScenes) viewerSelect(current);
    hookViewer();
  }
  // the viewer may have finished before this script ran
  start();
})();
