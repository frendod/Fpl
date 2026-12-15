/* nav.js — nav-2026-12-15g
 *
 * The site menu, in one place. Every page has a placeholder:
 *
 *   <nav class="tabs" role="tablist" data-page="odds"></nav>
 *   <script src="nav.js"></script>
 *
 * and this file fills it. To add, remove, rename or reorder a tab, edit NAV
 * below and nothing else.
 *
 * data-page says which page this is, so its tab is shown as current:
 *   index    the main app — its own views become in-page buttons
 *   odds     gw-odds.html
 *   targets  fixture-targets.html
 *   prices   price-changes.html
 *
 * On index.html the view tabs are <button data-view>, exactly as before, and
 * index.html's own code still wires their clicks and highlighting. That is why
 * this script must load straight after the placeholder, before the page's main
 * script: index.html binds its click handlers to whatever .tab elements exist
 * when it runs. On every other page the same views are links to
 * index.html?view=…, which index.html already opens.
 *
 * Language follows the page: it starts from the shared 'fplLang' key and
 * relabels in place whenever the page changes <html lang>, which every page's
 * setLang() already does. Relabelling never rebuilds the buttons, so the
 * listeners index.html attached survive a language switch.
 *
 * It also carries the shared header look (SITE_CSS below): the stamp line,
 * the theme and language toggles, the title and, on phones, a one-row
 * scrolling menu with the current tab centred. The header markup stays in
 * each page; this sheet is added after the page's own styles, so where both
 * style the same element at the same strength, this one wins. Page-specific
 * pieces (tab colours, light-mode outlines) still live in each page.
 *
 * It also draws the site's blue-and-white ball: every ⚽ in a page title
 * (h1, .epc-title) is redrawn with its dark patches turned blue. This used to
 * live only in fixture-targets.html; here it covers every page that loads
 * nav.js, in both themes.
 */
(function(){
  const NAV_BUILD = 'nav-2026-12-15g';

  /* ── SHARED HEADER STYLE ───────────────────────────────── */
  const SITE_CSS = `
.masthead-row{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:nowrap}
.eyebrow{font-family:Arial,Helvetica,sans-serif;font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:var(--dim);min-width:0;line-height:1.4}
.langtoggle,.themtoggle{display:flex;gap:0;flex-shrink:0;border-radius:3px;overflow:hidden}
.langbtn,.themebtn{font-family:Arial,Helvetica,sans-serif;font-size:11px;letter-spacing:.08em;padding:6px 11px;cursor:pointer;border:none;background:transparent;color:var(--dim)}
.langbtn:hover,.themebtn:hover{color:var(--paper)}
/* Fixed gold, not var(--accent): index.html fades --accent toward white as the
   season's live data takes over, which left the active EN button white on white
   in light mode. Selected = solid gold + bold black, as for tabs. */
.langbtn[aria-pressed="true"],.themebtn[aria-pressed="true"]{background:#d9a441;color:#000;font-weight:700}
.masthead h1,.epc-title{font-family:Arial,Helvetica,sans-serif;font-size:clamp(34px,7vw,58px);font-weight:400;line-height:.98;letter-spacing:-.01em}
:where(a,button,select,input,summary,[tabindex]):focus-visible{outline:2px solid #2f80ff;outline-offset:2px}
@media (max-width:600px){
  /* Menu: one row that scrolls sideways instead of five wrapped rows. */
  nav.tabs{flex-wrap:nowrap;overflow-x:auto;overscroll-behavior-x:contain;scrollbar-width:none;
    -webkit-overflow-scrolling:touch;margin-left:-16px;margin-right:-16px;padding:2px 16px 6px;
    -webkit-mask-image:linear-gradient(90deg,transparent 0,#000 14px,#000 calc(100% - 24px),transparent);
            mask-image:linear-gradient(90deg,transparent 0,#000 14px,#000 calc(100% - 24px),transparent)}
  nav.tabs::-webkit-scrollbar{display:none}
  nav.tabs .tab{flex:none;font-size:12px;letter-spacing:.04em;padding:10px 14px}
  /* Stamp line: build stamp only, one line. It stays visible on phones because
     it is the first check after a deploy. */
  .masthead-row{gap:10px}
  .masthead-row > div:last-child{gap:8px !important}   /* beats the pages' inline 12px */
  .eyebrow{font-size:0;letter-spacing:0;white-space:nowrap}
  .eyebrow #buildStamp{font-size:9.5px;letter-spacing:0}
  .langbtn,.themebtn{font-size:12px;padding:9px 11px}
  /* index.html: evidence blend and the about (i) line go; the status dot
     moves up beside the title. */
  .masthead-hero{flex-direction:row;align-items:center;justify-content:space-between;gap:12px}
  .masthead-meta{width:auto;margin:0}
  .masthead-meta .evidence,.data-status-label,.masthead-bottom{display:none}
  .data-status-icon{font-size:18px}
  /* Compact header (nav-2026-12-15g): smaller title, less padding, and a
     short gap under the menu, so the page content starts higher. */
  .masthead{padding:calc(8px + env(safe-area-inset-top)) 0 8px !important}
  .masthead-row{margin-bottom:2px !important}
  .masthead-hero{margin-top:2px !important}
  .masthead h1,.epc-title{font-size:28px !important}
  nav.tabs{margin-bottom:8px !important}
  /* One top padding only (nav-2026-12-15g). index.html pads the masthead; the
     companion pages also padded their .wrap (gw-odds, fixture-targets) or used
     their own header block (price-changes), so the status-bar inset was added
     twice and their stamp line sat ~60px lower than My Team's. */
  .wrap{padding-top:0 !important}
  /* The line under a page title (GW odds, Fixture targets): one small row */
  .masthead .subline{font-size:12px !important;line-height:1.4 !important;margin:2px 0 0 !important;
    white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .masthead .subline{flex-wrap:nowrap !important;gap:8px !important}
  /* Status line now sits under the menu; keep the block below it tight */
  .wrap>.masthead{margin-bottom:8px !important}
  .masthead nav.tabs+script+.subline,.masthead nav.tabs+.subline{margin-top:0 !important}
  .gwnav{margin-top:8px !important}
  .masthead nav.tabs,.epc-header nav.tabs{margin-top:6px !important}
  .epc-header .epc-topline{margin-top:-6px}
  .epc-header{padding-top:calc(8px + env(safe-area-inset-top)) !important;gap:8px !important}
}`;
  if (!document.getElementById('site-css')) {
    const st = document.createElement('style');
    st.id = 'site-css';
    st.textContent = SITE_CSS;
    document.head.appendChild(st);
  }

  /* view: a view inside index.html.  href: a separate page.  page: matches data-page. */
  const NAV = [
    // index.html opens on the first view in this list (My Team)
    { view:'myteam',  en:'My Team',         es:'Mi equipo' },
    { view:'leagues', en:'My Leagues',      es:'Mis ligas' },
    { view:'xi',      en:'Best XI',         es:'Mejor XI' },
    { view:'table',   en:'All players',     es:'Jugadores' },
    { href:'gw-odds.html',         page:'odds',    en:'GW odds',         es:'Cuotas' },
    { href:'fixture-targets.html', page:'targets', en:'Fixture targets', es:'Objetivos por calendario' },
    { href:'price-changes.html',   page:'prices',  en:'Price changes',   es:'Cambios de precio' },
    { view:'picks',   en:'Picks',           es:'Selecciones' },
    { view:'plan',    en:'Season plan',     es:'Plan de temporada' },
  ];

  const host = document.currentScript && document.currentScript.previousElementSibling;
  const nav = (host && host.matches('nav[data-page]')) ? host : document.querySelector('nav[data-page]');
  if (!nav) { console.warn('nav.js: no <nav data-page> placeholder'); return; }
  const here = nav.dataset.page;
  const onIndex = here === 'index';

  function lang(){
    const l = document.documentElement.getAttribute('lang');
    if (l === 'en' || l === 'es') return l;
    try { return localStorage.getItem('fplLang') === 'es' ? 'es' : 'en'; } catch(e) { return 'en'; }
  }

  const items = [];
  NAV.forEach((it, i) => {
    let el;
    if (it.view && onIndex) {
      el = document.createElement('button');
      el.setAttribute('role', 'tab');
      el.dataset.view = it.view;
      el.setAttribute('aria-selected', String(i === 0));     // index opens on its first view
    } else if (it.page && it.page === here) {
      el = document.createElement('span');
      el.setAttribute('aria-selected', 'true');
    } else {
      el = document.createElement('a');
      el.href = it.view ? 'index.html?view=' + it.view : it.href;
    }
    el.className = 'tab';
    nav.appendChild(el);
    items.push([el, it]);
  });

  function label(){
    const l = lang();
    items.forEach(([el, it]) => { el.textContent = it[l] || it.en; });
  }
  label();
  new MutationObserver(label).observe(document.documentElement, { attributes:true, attributeFilter:['lang'] });

  /* On phones, keep the current tab in view: centre it in the scrolling row.
     Re-run once fonts load (widths change) and whenever index.html switches
     view (it moves aria-selected between the buttons). */
  function centre(){
    if (window.innerWidth > 600) return;
    const a = nav.querySelector('[aria-selected="true"]');
    if (!a) return;
    const d = a.getBoundingClientRect().left - nav.getBoundingClientRect().left
            - (nav.clientWidth - a.offsetWidth) / 2;
    nav.scrollLeft += d;
  }
  requestAnimationFrame(centre);
  window.addEventListener('load', centre);
  window.addEventListener('resize', centre);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(centre);
  new MutationObserver(centre).observe(nav, { subtree:true, attributes:true, attributeFilter:['aria-selected'] });

  window.SiteNav = { build: NAV_BUILD, relabel: label };
})();

/* ── BALL ──────────────────────────────────────────────────
   The ⚽ emoji drawn by the device's own emoji font, with its dark patches
   turned blue: only dark pixels are recoloured, keeping their shading, so the
   white panels stay white. Drawn once and reused. Titles that a page relabels
   on a language switch (Price Changes) are watched and redrawn. If canvas or
   the emoji font is unavailable, the plain emoji stays. */
(function(){
  const SEL = 'h1, .epc-title';
  let art = null, tried = false;

  function draw(){
    if (tried) return art; tried = true;
    try{
      const px = 128, pad = 24, c = document.createElement('canvas');
      c.width = c.height = px + pad * 2;
      const g = c.getContext('2d', { willReadFrequently:true });
      g.font = px + 'px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.fillText('⚽', c.width / 2, c.height / 2);
      const d = g.getImageData(0, 0, c.width, c.height), a = d.data, B = [31, 95, 191];
      let x0 = c.width, y0 = c.height, x1 = -1, y1 = -1;
      for (let i = 0; i < a.length; i += 4){
        if (!a[i + 3]) continue;
        const L = .299 * a[i] + .587 * a[i + 1] + .114 * a[i + 2];
        const w = L >= 150 ? 0 : L <= 95 ? 1 : (150 - L) / 55;
        if (w) for (let k = 0; k < 3; k++){ const blue = Math.min(255, B[k] * (.7 + L / 170)); a[i + k] = a[i + k] * (1 - w) + blue * w; }
        const x = (i / 4) % c.width, y = (i / 4) / c.width | 0;
        if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
      if (x1 < 0) return null;                       // no emoji font: keep the text
      g.putImageData(d, 0, 0);
      const w = x1 - x0 + 1, h = y1 - y0 + 1, o = document.createElement('canvas');
      o.width = w; o.height = h;
      o.getContext('2d').drawImage(c, x0, y0, w, h, 0, 0, w, h);
      art = { src:o.toDataURL(), em:h / px, wem:w / px };
    }catch(e){ art = null; }
    return art;
  }

  function img(){
    const im = new Image();
    im.src = art.src; im.alt = '⚽'; im.className = 'ball site-ball';
    im.style.cssText = 'display:inline-block;height:' + art.em + 'em;width:' + art.wem + 'em;vertical-align:'
      + (-(art.em - 0.7) / 2).toFixed(3) + 'em';
    return im;
  }

  function apply(root){
    if (!draw()) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const hits = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (n.nodeValue.indexOf('⚽') > -1) hits.push(n);
    hits.forEach(n => {
      const parts = n.nodeValue.split('⚽'), frag = document.createDocumentFragment();
      parts.forEach((t, i) => { if (i) frag.appendChild(img()); if (t) frag.appendChild(document.createTextNode(t)); });
      n.parentNode.replaceChild(frag, n);
    });
  }

  function run(){
    document.querySelectorAll(SEL).forEach(el => {
      apply(el);
      if (el.__ballWatch) return;
      el.__ballWatch = new MutationObserver(() => apply(el));   // relabels put the emoji back
      el.__ballWatch.observe(el, { childList:true, characterData:true, subtree:true });
    });
  }
  run();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', run);
  if (window.SiteNav) window.SiteNav.ball = run;
})();
