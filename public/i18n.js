// OneClade languages (beta). Translates what relatives see, as it appears on screen.
// The words live in /i18n/<lang>.json as { "English phrase": "translation" }. A phrase with blanks, like
// "Open {}", matches "Open Hazel"; a translation can reorder blanks with {0}, {1}. Anything without a translation stays
// in English. Names, stories and anything a family typed are never translated: they don't match any phrase.
// Arabic switches the page to right-to-left; the family tree itself keeps its shape.
(function () {
  const LANGS = { en: 'English', es: 'Español', pt: 'Português', hi: 'हिन्दी', bn: 'বাংলা', ar: 'العربية', it: 'Italiano', zh: '中文（简体）', ja: '日本語' };
  const RTL = { ar: 1 };
  const KEY = 'oneLang';
  const store = { get() { try { return localStorage.getItem(KEY); } catch (e) { return null; } }, set(v) { try { v ? localStorage.setItem(KEY, v) : localStorage.removeItem(KEY); } catch (e) {} } };
  function fromDevice() {
    for (const l of (navigator.languages || [navigator.language || 'en'])) {
      const p = String(l).toLowerCase().split('-')[0];
      if (LANGS[p]) return p;
    }
    return 'en';
  }
  const chosen = store.get();
  const lang = chosen && LANGS[chosen] ? chosen : fromDevice();
  const root = document.documentElement;
  root.lang = lang; root.dir = RTL[lang] ? 'rtl' : 'ltr';
  // A small picker on the first screens (join, front door): any element with id="langPick".
  function picker() {
    const box = document.getElementById('langPick');
    if (!box || box.dataset.ready) return;
    box.dataset.ready = '1'; box.setAttribute('data-noi18n', '');
    const sel = document.createElement('select');
    sel.setAttribute('aria-label', 'Language');
    sel.innerHTML = Object.entries(LANGS).map(([k, v]) => `<option value="${k}"${k === lang ? ' selected' : ''}>${v}</option>`).join('');
    sel.onchange = () => { store.set(sel.value); location.reload(); };
    const g = document.createElement('span'); g.textContent = '🌐'; g.setAttribute('aria-hidden', 'true');
    box.append(g, sel);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', picker); else picker();
  if (!document.getElementById('langPickCss')) {
    const st = document.createElement('style'); st.id = 'langPickCss';
    st.textContent = '#langPick{position:absolute;top:calc(10px + env(safe-area-inset-top));inset-inline-end:12px;display:flex;align-items:center;gap:4px;z-index:20}#langPick select{font:15px system-ui,sans-serif;padding:7px 8px;border-radius:10px;border:1px solid rgba(0,0,0,.18);background:rgba(255,255,255,.85);color:#222}';
    document.head.appendChild(st);
  }
  if (lang === 'en') { window.OneLang = api({}, []); return; }

  // Hide the page for a moment so it doesn't flash in English (never longer than 1.2s).
  const hide = document.createElement('style'); hide.textContent = 'html.i18n-wait body{visibility:hidden}'; document.head.appendChild(hide);
  root.classList.add('i18n-wait');
  const show = () => root.classList.remove('i18n-wait');
  setTimeout(show, 1200);

  const norm = (s) => s.replace(/\s+/g, ' ').trim();
  let dict = {}, pats = [];
  const esc = (s) => s.replace(/[.*+?^$()|[\]\\]/g, '\\$&');
  function compile(d) {
    dict = d; pats = [];
    for (const k in d) if (k.includes('{}')) {
      const parts = k.split('{}').map(esc);
      pats.push({ re: new RegExp('^' + parts.join('(.*?)') + '$'), to: d[k] });
    }
    pats.sort((a, b) => b.re.source.length - a.re.source.length);   // most specific first
  }
  function T(s) {
    if (s == null) return s;
    const str = String(s), n = norm(str);
    if (!n) return str;
    let out = dict[n];
    if (out === undefined) {
      for (const p of pats) {
        const m = n.match(p.re);
        if (m) { let i = 0; out = p.to.replace(/\{(\d*)\}/g, (_, d) => { const v = m[(d === '' ? i : +d) + 1]; i++; return v === undefined ? '' : T(v); }); break; }
      }
    }
    if (out === undefined || out === '') { if (window.__i18nMiss) window.__i18nMiss.add(n); return str; }
    const lead = str.match(/^\s*/)[0], trail = str.match(/\s*$/)[0];
    return lead + out + trail;
  }
  const SKIP = 'script,style,textarea,svg,code,pre,[data-noi18n],[contenteditable=""],[contenteditable="true"]';
  const ATTRS = ['placeholder', 'aria-label', 'title', 'alt'];
  const done = new WeakMap();   // text node -> the text we put there
  function doText(t) {
    const v = t.nodeValue;
    if (done.get(t) === v || !/[A-Za-z]/.test(v)) return;
    const p = t.parentElement;
    if (!p || p.closest(SKIP)) return;
    const out = T(v);
    if (out !== v) t.nodeValue = out;
    done.set(t, t.nodeValue);
  }
  function doEl(el) {
    if (el.closest && el.closest(SKIP)) return;
    for (const a of ATTRS) if (el.hasAttribute && el.hasAttribute(a)) { const v = el.getAttribute(a), o = T(v); if (o !== v) el.setAttribute(a, o); }
    if (el.tagName === 'INPUT' && /^(button|submit)$/i.test(el.type) && el.value) { const o = T(el.value); if (o !== el.value) el.value = o; }
  }
  function walk(node) {
    if (node.nodeType === 3) return doText(node);
    if (node.nodeType !== 1 && node.nodeType !== 11) return;
    if (node.nodeType === 1) { if (node.matches(SKIP)) return; doEl(node); }
    const w = document.createTreeWalker(node, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
      acceptNode: (n) => (n.nodeType === 1 && n.matches(SKIP) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT) });
    let n; while ((n = w.nextNode())) n.nodeType === 3 ? doText(n) : doEl(n);
  }
  function start() {
    walk(document.body); document.title = T(document.title); show();
    new MutationObserver((ms) => {
      for (const m of ms) {
        if (m.type === 'characterData') doText(m.target);
        else if (m.type === 'attributes') doEl(m.target);
        else m.addedNodes.forEach(walk);
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
  }
  // Pop-up messages go through the same words.
  const oA = window.alert.bind(window), oC = window.confirm.bind(window), oP = window.prompt.bind(window);
  window.alert = (m) => oA(T(m)); window.confirm = (m) => oC(T(m)); window.prompt = (m, d) => oP(T(m), d);

  fetch('/i18n/' + lang + '.json', { credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : {})).catch(() => ({})).then((d) => {
    compile(d || {});
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
  });
  window.OneLang = api(dict, pats);

  function api() {
    return {
      get lang() { return lang; }, list: LANGS, rtl: !!RTL[lang], chosen: store.get(), device: fromDevice(),
      T: (s) => (lang === 'en' ? s : T(s)),
      // The how-to videos have a dubbed voice in each language: /media/<base>-<lang>.mp4 (English: /media/<base>.mp4).
      video(base, ext) { return '/media/' + base + (lang !== 'en' && LANGS[lang] ? '-' + lang : '') + '.' + (ext || 'mp4'); },
      // Pick a language: '' means "same as this phone".
      set(l) { store.set(l && LANGS[l] ? l : ''); location.reload(); },
    };
  }
})();
