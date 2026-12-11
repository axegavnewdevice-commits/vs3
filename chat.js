/*
 * Chat (Majlis) for online rooms. Loaded by multiplayer.js the first time a room is entered (solo / computer games never download it).
 *
 * Messages travel on the private realtime channel "room:CODE" that multiplayer.js already opens (only the two seated players can use it).
 * Four tiny broadcast events: chat {id,text,ts} · typing {on} · react {e} · seen {id}. Nothing is stored on the server: chat is live only.
 * The last 60 lines are kept in this browser tab (sessionStorage) so a refresh does not wipe the screen.
 * Every text from the other player is treated as plain text (textContent), cleaned, length-limited and rate-limited.
 */
(() => {
  'use strict';
  if (window.MPChat) return;

  const VER = 'c2';
  const KEY = 'arabicScrabble.chat.v1:';
  const MUTE_KEY = 'arabicScrabble.chat.muted.v1';
  const MAX = 200, KEEP = 60;
  const EMOJI = ['👏', '🔥', '😂', '😮', '❤️', '🤝', '👍', '🌹'];
  const PHRASES = ['ما شاء الله', 'أحسنت!', 'بالتوفيق', 'دورك ⏳', 'لحظة…', 'يا سلام!', 'شكراً', 'حظ سعيد'];
  const T = {
    chat: 'chat', open: 'open chat', close: 'close chat', mute: 'mute chat', unmute: 'unmute chat', expand: 'expand chat', send: 'send', write: 'write a message…', live: 'live chat · it clears when the room closes',
    online: 'online', offline: 'offline', typing: 'typing…', youOffline: 'you are offline', closed: 'room closed', played: 'played', passed: 'passed', swapped: 'swapped tiles', you: 'you',
    wentOff: 'went offline', back: 'is back', newGame: 'new game started', muted: 'muted on this device: no bubble, badge or sound', unmuted: 'unmuted', notSent: 'not sent · tap to retry', roomClosed: 'the room was closed',
  };
  const ICON = {
    chat: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 8.6 8.6 0 0 1-3.6-.8L3 21l1.9-5.1A8.4 8.4 0 1 1 21 11.5z"/></svg>',
    send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4z"/></svg>',
    close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>',
    bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.7 21a2 2 0 0 1-3.4 0"/><path class="mpc-slash" d="M3 3l18 18" style="display:none"/></svg>',
    up: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg>',
    tick: '<svg viewBox="0 0 20 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M1 6.5 4.5 10 11 2"/><path class="t2" d="M8 8.5 9.5 10 16 2"/></svg>',
  };

  // loads its stylesheet next to itself (same cache-busting version)
  try {
    if (!document.querySelector('link[data-mpc]')) {
      const base = (document.currentScript && document.currentScript.src) || '';
      const l = document.createElement('link');
      l.rel = 'stylesheet'; l.dataset.mpc = '1';
      l.href = base ? new URL('chat.css?v=' + VER, base).href : 'chat.css?v=' + VER;
      document.head.appendChild(l);
    }
  } catch (_) {}

  const $ = (id) => document.getElementById(id);
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const clean = (s, max) => Array.from(String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2028\u2029\u2066-\u2069\ufeff]/g, ' ').replace(/\s+/g, ' ').trim()).slice(0, max).join('');
  const uid = () => { try { return crypto.randomUUID().replace(/-/g, '').slice(0, 14); } catch (_) { return (Date.now().toString(36) + Math.random().toString(36).slice(2, 8)); } };
  const fmtTime = (t) => { try { return new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }); } catch (_) { return ''; } };
  const fmtClock = (s) => String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  const reduced = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (_) { return false; } };

  const C = {
    mp: null, code: null, seat: 0, opp: 0, built: false, open: false, tall: false, unread: 0, muted: false,
    msgs: [], ids: new Set(), els: new Map(), last: null,
    typingUntil: 0, typingTimer: 0, outTypingOn: false, outTypingAt: 0, idleTimer: 0,
    lastSent: 0, inRate: [], reactIn: [], reactOut: [], seenSent: null, oppOn: null, wentOff: false, offT: 0, closedNoted: false, saveT: 0, clockT: 0, peekT: 0,
  };
  try { C.muted = localStorage.getItem(MUTE_KEY) === '1'; } catch (_) {}

  /* ------------------------------------------------------------------ */
  /* Storage                                                             */
  /* ------------------------------------------------------------------ */
  const save = () => {
    clearTimeout(C.saveT);
    C.saveT = setTimeout(() => {
      try { sessionStorage.setItem(KEY + C.code, JSON.stringify(C.msgs.slice(-KEEP).map((m) => ({ id: m.id, k: m.k, text: m.text, t: m.t, seat: m.seat, words: m.words, pts: m.pts, state: m.state })))); } catch (_) {}
    }, 300);
  };
  function load() {
    let arr = [];
    try { arr = JSON.parse(sessionStorage.getItem(KEY + C.code) || '[]'); } catch (_) {}
    if (!Array.isArray(arr)) return;
    arr.slice(-KEEP).forEach((m) => {
      if (!m || typeof m.id !== 'string' || !['me', 'peer', 'ev', 'note'].includes(m.k)) return;
      const o = { id: m.id.slice(0, 40), k: m.k, text: clean(m.text, MAX), t: Number(m.t) || Date.now() };
      if (m.k === 'ev') { o.seat = m.seat === 1 || m.seat === 2 ? m.seat : 0; o.words = Array.isArray(m.words) ? m.words.slice(0, 8).map((w) => clean(w, 15)).filter(Boolean) : []; o.pts = Number(m.pts) || 0; }
      if (m.k === 'me') o.state = m.state === 'seen' ? 'seen' : m.state === 'sent' ? 'sent' : 'failed';
      add(o, false, true);
    });
  }

  /* ------------------------------------------------------------------ */
  /* DOM                                                                 */
  /* ------------------------------------------------------------------ */
  function build() {
    if (C.built) return; C.built = true;
    const root = mk('div'); root.id = 'mpc-root'; root.setAttribute('dir', 'ltr');
    root.innerHTML = `
      <div id="mpc-fx" aria-hidden="true"></div>
      <div id="mpc-peek" role="button" tabindex="-1" aria-label="${T.open}"><span class="mpc-pa"></span><span class="mpc-pt" dir="auto"></span><span class="mpc-pd"><i class="mpc-d"></i><i class="mpc-d"></i><i class="mpc-d"></i></span></div>
      <section id="mpc-sheet" role="dialog" aria-label="${T.chat}" aria-hidden="true">
        <button class="mpc-grab" id="mpc-grab" type="button" aria-label="${T.expand}"></button>
        <div class="mpc-sh">
          <div class="mpc-av" id="mpc-av"><span id="mpc-avl"></span><i></i></div>
          <div class="mpc-who"><b id="mpc-name" dir="auto"></b><span id="mpc-sub"></span></div>
          <div class="mpc-clk" id="mpc-clk" hidden><i></i><span id="mpc-clkt"></span></div>
          <button class="mpc-ib" id="mpc-mute" type="button" aria-pressed="false" aria-label="${T.mute}">${ICON.bell}</button>
          <button class="mpc-ib" id="mpc-tall" type="button" aria-label="${T.expand}">${ICON.up}</button>
          <button class="mpc-ib" id="mpc-x" type="button" aria-label="${T.close}">${ICON.close}</button>
        </div>
        <div class="mpc-th" id="mpc-th" role="log" aria-live="polite" aria-relevant="additions">
          <div class="mpc-note">${T.live}</div>
          <div class="mpc-m peer mpc-typing" id="mpc-typing" hidden><div class="mpc-b"><i class="mpc-d"></i><i class="mpc-d"></i><i class="mpc-d"></i></div></div>
        </div>
        <div class="mpc-qr" id="mpc-qr"></div>
        <div class="mpc-cp">
          <input id="mpc-in" type="text" maxlength="${MAX}" dir="auto" autocomplete="off" autocorrect="off" spellcheck="false" enterkeyhint="send" placeholder="${T.write}" aria-label="${T.write}">
          <span class="mpc-cnt" id="mpc-cnt" hidden></span>
          <button class="mpc-send" id="mpc-send" type="button" aria-label="${T.send}" disabled>${ICON.send}</button>
        </div>
      </section>`;
    document.body.appendChild(root);
    C.th = $('mpc-th'); C.typingEl = $('mpc-typing'); C.sheet = $('mpc-sheet'); C.input = $('mpc-in'); C.sendBtn = $('mpc-send'); C.peek = $('mpc-peek');
    C.sheet.inert = true;

    const qr = $('mpc-qr');
    EMOJI.forEach((e) => { const b = mk('button', 'mpc-qe', e); b.type = 'button'; b.setAttribute('aria-label', 'react ' + e); b.addEventListener('click', () => react(e)); qr.appendChild(b); });
    qr.appendChild(mk('i', 'mpc-sep'));
    PHRASES.forEach((p) => { const b = mk('button', 'mpc-qp', p); b.type = 'button'; b.addEventListener('click', () => submit(p)); qr.appendChild(b); });

    $('mpc-x').addEventListener('click', close);
    $('mpc-tall').addEventListener('click', () => toggleTall());
    $('mpc-mute').addEventListener('click', toggleMute);
    C.peek.addEventListener('click', open);
    C.peek.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(); } });
    C.sendBtn.addEventListener('click', () => { const v = C.input.value; if (submit(v)) { C.input.value = ''; syncInput(); } });
    C.input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); C.sendBtn.click(); } });
    C.input.addEventListener('input', onInput);
    C.input.addEventListener('blur', () => sendTyping(false));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && C.open) close(); });
    // tapping the board closes the sheet (it never blocks a turn)
    document.addEventListener('pointerdown', (e) => { if (C.open && e.target && e.target.closest && e.target.closest('#game-board')) close(); }, true);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && C.open) markSeen(); });

    // drag handle: tap = taller / shorter, pull down = close, pull up = taller
    const g = $('mpc-grab'); let y0 = null;
    g.addEventListener('pointerdown', (e) => { y0 = e.clientY; try { g.setPointerCapture(e.pointerId); } catch (_) {} });
    g.addEventListener('pointerup', (e) => {
      if (y0 == null) return; const dy = e.clientY - y0; y0 = null;
      if (dy > 60) { if (C.tall) toggleTall(false); else close(); } else if (dy < -40) toggleTall(true); else toggleTall();
    });
    g.addEventListener('pointercancel', () => { y0 = null; });

    // keyboard (phones): keep the sheet above it
    const vv = window.visualViewport;
    if (vv) { let raf = 0; const f = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; kbFit(); }); }; vv.addEventListener('resize', f); vv.addEventListener('scroll', f); }
    window.addEventListener('resize', () => { placePeek(); });
    paintMute();
  }

  function kbFit() {
    if (!C.built) return;
    const vv = window.visualViewport;
    if (!vv || !C.open) { C.sheet.style.removeProperty('--mpc-kb'); C.sheet.style.removeProperty('--mpc-vvh'); return; }
    const layoutH = document.documentElement.clientHeight || window.innerHeight;
    const kb = Math.max(0, Math.round(layoutH - vv.height - vv.offsetTop));
    const overlay = kb > 100 && Math.abs((vv.scale || 1) - 1) < 0.01;
    C.sheet.style.setProperty('--mpc-kb', overlay ? kb + 'px' : '0px');
    C.sheet.style.setProperty('--mpc-vvh', Math.round(vv.height) + 'px');
    if (overlay) setTimeout(scrollEnd, 50);
  }

  function placeButton() {
    let b = $('mpc-btn');
    const host = $('player-' + C.opp + '-turn') || document.querySelector('#player-' + C.opp + '-area .player-head') || $('player-' + C.opp + '-area');
    if (!host) return;
    if (!b) {
      b = mk('button', 'mpc-btn'); b.id = 'mpc-btn'; b.type = 'button'; b.setAttribute('aria-label', T.open); b.title = T.chat;
      b.innerHTML = ICON.chat + '<span class="mpc-badge" hidden></span>';
      b.addEventListener('click', () => (C.open ? close() : open()));
    }
    if (b.parentNode !== host) host.appendChild(b);
    b.hidden = true;
  }

  /* ------------------------------------------------------------------ */
  /* Thread                                                              */
  /* ------------------------------------------------------------------ */
  const scrollEnd = () => { if (C.th) C.th.scrollTop = C.th.scrollHeight; };
  const oppName = () => (C.mp && C.mp.names && C.mp.names[C.opp]) || ('player ' + C.opp);
  const nameOf = (seat) => (seat === C.seat ? T.you : ((C.mp && C.mp.names && C.mp.names[seat]) || 'player ' + seat));

  function add(m, animate, silent) {
    if (C.ids.has(m.id) && m.k !== 'note') return;
    C.ids.add(m.id); C.msgs.push(m);
    while (C.msgs.length > KEEP) { const old = C.msgs.shift(); const r = C.els.get(old.id); if (r) r.node.remove(); C.els.delete(old.id); }
    if (C.built) render(m, animate !== false);
    if (!silent) save();
  }


  /* A played-word tile: an exact square whose letter is centred by its real ink (measured), not by the font's line box, so every glyph sits dead centre. */
  const TILE = 22, TFONT = "700 15px Amiri, 'Traditional Arabic', serif";
  let tctx = null;
  function placeGlyph(text, ch) {
    try {
      tctx = tctx || document.createElement('canvas').getContext('2d');
      tctx.font = TFONT; tctx.direction = 'ltr'; tctx.textAlign = 'left'; tctx.textBaseline = 'alphabetic';
      const m = tctx.measureText(ch);
      const w = m.actualBoundingBoxRight - m.actualBoundingBoxLeft, asc = m.actualBoundingBoxAscent, desc = m.actualBoundingBoxDescent;
      if (!isFinite(w) || !isFinite(asc) || !isFinite(desc) || (asc === 0 && desc === 0)) throw 0;
      text.setAttribute('text-anchor', 'start'); text.removeAttribute('dominant-baseline');
      text.setAttribute('x', String(TILE / 2 - (m.actualBoundingBoxRight - m.actualBoundingBoxLeft) / 2));
      text.setAttribute('y', String(TILE / 2 + (asc - desc) / 2));
    } catch (_) { text.setAttribute('x', String(TILE / 2)); text.setAttribute('y', String(TILE / 2)); text.setAttribute('text-anchor', 'middle'); text.setAttribute('dominant-baseline', 'central'); }
  }
  function miniTile(ch) {
    const NS = 'http://www.w3.org/2000/svg', b = mk('b');
    const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 ' + TILE + ' ' + TILE); svg.setAttribute('aria-hidden', 'true');
    const t = document.createElementNS(NS, 'text'); t.textContent = ch; t.setAttribute('fill', 'currentColor');
    t.setAttribute('style', "font:" + TFONT + ";direction:ltr;unicode-bidi:isolate");
    svg.appendChild(t); b.appendChild(svg); b.setAttribute('aria-label', ch);
    placeGlyph(t, ch);
    try { if (document.fonts && document.fonts.load) document.fonts.load(TFONT, ch).then(() => placeGlyph(t, ch), () => {}); } catch (_) {}
    return b;
  }

  function render(m, animate) {
    let node, rec = {};
    if (m.k === 'note') { node = mk('div', 'mpc-note', m.text); C.last = null; }
    else if (m.k === 'ev') {
      node = mk('div', 'mpc-ev'); C.last = null;
      const best = (m.words || []).slice().sort((a, b) => b.length - a.length)[0] || '';
      const mini = mk('span', 'mpc-mini'); Array.from(best).slice(0, 9).forEach((ch) => mini.appendChild(miniTile(ch)));
      const txt = mk('span'); txt.appendChild(document.createTextNode(nameOf(m.seat) + ' ' + T.played + ' '));
      txt.appendChild(mk('strong', null, '+' + m.pts));
      if ((m.words || []).length > 1) txt.appendChild(document.createTextNode(' · ' + m.words.length + ' words'));
      node.append(mini, txt);
    } else {
      node = mk('div', 'mpc-m ' + m.k);
      const b = mk('div', 'mpc-b', m.text); b.setAttribute('dir', 'auto'); node.appendChild(b);
      const prev = C.last;
      if (prev && prev.k === m.k && m.t - prev.t < 180000) { prev.node.classList.remove('mpc-end'); if (prev.mt) prev.mt.remove(); } else node.classList.add('mpc-start');
      node.classList.add('mpc-end');
      const mt = mk('div', 'mpc-mt'); mt.appendChild(mk('span', null, fmtTime(m.t)));
      let tk = null;
      if (m.k === 'me') { tk = mk('span', 'mpc-tk'); tk.innerHTML = ICON.tick; mt.appendChild(tk); b.addEventListener('click', () => { if (m.state === 'failed') retry(m); }); }
      node.appendChild(mt);
      rec = { mt, tk }; C.last = { k: m.k, t: m.t, node, mt };
    }
    if (!animate) node.classList.add('mpc-still');
    rec.node = node; C.els.set(m.id, rec);
    C.th.insertBefore(node, C.typingEl);
    if (m.k === 'me') paintState(m);
    scrollEnd();
  }

  function paintState(m) {
    const r = C.els.get(m.id); if (!r || m.k !== 'me') return;
    if (r.tk) r.tk.dataset.s = m.state === 'seen' ? 'seen' : m.state === 'sending' ? 'sending' : 'sent';
    r.node.classList.toggle('mpc-failed', m.state === 'failed');
    if (r.mt) { const bad = r.mt.querySelector('.mpc-bad'); if (m.state === 'failed' && !bad) r.mt.appendChild(mk('span', 'mpc-bad', T.notSent)); else if (m.state !== 'failed' && bad) bad.remove(); }
  }

  /* ------------------------------------------------------------------ */
  /* Open / close / badge / peek                                         */
  /* ------------------------------------------------------------------ */
  function open() {
    if (!C.built || C.open) return;
    C.open = true; C.sheet.inert = false; C.sheet.setAttribute('aria-hidden', 'false'); C.sheet.classList.add('mpc-open');
    C.unread = 0; paintBadge(); hidePeek(); paintHeader(); paintClock(); kbFit();
    clearInterval(C.clockT); C.clockT = setInterval(paintClock, 500);
    setTimeout(scrollEnd, 60); markSeen();
  }
  function close() {
    if (!C.built || !C.open) return;
    C.open = false; sendTyping(false);
    const had = C.sheet.contains(document.activeElement);
    if (had) { try { document.activeElement.blur(); } catch (_) {} }
    C.sheet.classList.remove('mpc-open', 'mpc-tall'); C.tall = false; C.sheet.setAttribute('aria-hidden', 'true'); C.sheet.inert = true;
    clearInterval(C.clockT); kbFit();
    if (had) { const b = $('mpc-btn'); if (b) { try { b.focus({ preventScroll: true }); } catch (_) {} } }
  }
  function toggleTall(v) { C.tall = v == null ? !C.tall : !!v; C.sheet.classList.toggle('mpc-tall', C.tall); setTimeout(scrollEnd, 380); }

  function paintBadge() {
    const b = $('mpc-btn'); if (!b) return;
    const bd = b.querySelector('.mpc-badge');
    bd.hidden = !C.unread; bd.textContent = C.unread > 9 ? '9+' : String(C.unread);
    b.setAttribute('aria-label', C.unread ? T.open + ' (' + C.unread + ')' : T.open);
    b.classList.remove('mpc-wig', 'mpc-ring');
    if (C.unread) { void b.offsetWidth; b.classList.add('mpc-wig', 'mpc-ring'); }
  }

  function placePeek() {
    if (!C.built) return;
    const card = $('player-' + C.opp + '-area'); const p = C.peek;
    if (!card) return;
    const r = card.getBoundingClientRect();
    p.style.maxWidth = Math.max(160, Math.min(window.innerWidth - 16, r.width - 8)) + 'px';
    p.style.right = Math.max(6, window.innerWidth - r.right + 6) + 'px'; p.style.left = 'auto';
    if (r.top < 52) { p.classList.add('mpc-below'); p.style.top = (r.bottom + 10) + 'px'; p.style.bottom = 'auto'; }
    else { p.classList.remove('mpc-below'); p.style.bottom = (window.innerHeight - r.top + 8) + 'px'; p.style.top = 'auto'; }
  }
  function showPeek(text, dots) {
    if (!C.built) return;
    placePeek();
    C.peek.classList.toggle('mpc-dots', !!dots);
    C.peek.querySelector('.mpc-pt').textContent = text || '';
    C.peek.querySelector('.mpc-pa').textContent = avatarLetter();
    C.peek.classList.add('mpc-on'); C.peek.tabIndex = 0; clearTimeout(C.peekT);
    if (!dots) C.peekT = setTimeout(hidePeek, 5400);
  }
  function hidePeek() { if (!C.built) return; clearTimeout(C.peekT); C.peek.classList.remove('mpc-on', 'mpc-dots'); C.peek.tabIndex = -1; }

  const avatarLetter = () => (Array.from((oppName() || '?').trim())[0] || '?').toUpperCase();

  /* ------------------------------------------------------------------ */
  /* Header, clock, mute                                                 */
  /* ------------------------------------------------------------------ */
  function paintHeader() {
    if (!C.built || !C.mp) return;
    const MP = C.mp;
    $('mpc-name').textContent = oppName(); $('mpc-avl').textContent = avatarLetter();
    const typing = C.typingUntil > Date.now();
    let text, on = MP.oppOnline ? '1' : '0';
    if (MP.status === 'closed') text = T.closed;
    else if (!MP.net) text = T.youOffline;
    else if (typing) text = T.typing;
    else text = MP.oppOnline ? T.online : T.offline;
    const sub = $('mpc-sub'); sub.textContent = text; sub.classList.toggle('mpc-typ', typing && MP.status !== 'closed');
    $('mpc-av').dataset.on = on;
    const closed = MP.status === 'closed';
    C.input.disabled = closed; C.sendBtn.disabled = closed || !C.input.value.trim();
    document.querySelectorAll('#mpc-sheet .mpc-qe, #mpc-sheet .mpc-qp').forEach((b) => { b.disabled = closed; });
  }
  function paintClock() {
    if (!C.built || !C.mp) return;
    const v = C.mp.view, pill = $('mpc-clk'); let s = null;
    try { s = playerTimes[C.seat]; } catch (_) {}
    if (!v || v.noClock || v.ended || typeof s !== 'number') { pill.hidden = true; return; }
    pill.hidden = false; $('mpc-clkt').textContent = fmtClock(s);
    pill.classList.toggle('mpc-mine', v.current === C.seat && v.started && !v.paused);
    pill.classList.toggle('mpc-low', s > 0 && s < 60);
  }
  function paintMute() {
    if (!C.built) return;
    const b = $('mpc-mute'); b.setAttribute('aria-pressed', String(C.muted)); b.setAttribute('aria-label', C.muted ? T.unmute : T.mute);
    const sl = b.querySelector('.mpc-slash'); if (sl) sl.style.display = C.muted ? '' : 'none';
  }
  function toggleMute() {
    C.muted = !C.muted; try { localStorage.setItem(MUTE_KEY, C.muted ? '1' : '0'); } catch (_) {}
    paintMute(); if (C.muted) { hidePeek(); C.unread = 0; paintBadge(); }
    add({ id: 'n' + uid(), k: 'note', text: C.muted ? T.muted : T.unmuted, t: Date.now() });
  }

  /* ------------------------------------------------------------------ */
  /* Sending                                                             */
  /* ------------------------------------------------------------------ */
  const canSend = () => C.mp && C.mp.status === 'playing';
  function onInput() {
    syncInput();
    if (C.input.value.trim()) {
      const now = Date.now();
      if (!C.outTypingOn || now - C.outTypingAt > 2500) sendTyping(true);
      clearTimeout(C.idleTimer); C.idleTimer = setTimeout(() => sendTyping(false), 3000);
    } else sendTyping(false);
  }
  function syncInput() {
    const n = Array.from(C.input.value).length;
    C.sendBtn.disabled = !C.input.value.trim() || (C.mp && C.mp.status === 'closed');
    const c = $('mpc-cnt'); c.hidden = n < 150; c.textContent = n + '/' + MAX;
  }
  function sendTyping(on) {
    if (!C.mp) return;
    if (on) { C.outTypingOn = true; C.outTypingAt = Date.now(); C.mp.chatSend('typing', { on: true }); }
    else if (C.outTypingOn) { C.outTypingOn = false; clearTimeout(C.idleTimer); C.mp.chatSend('typing', { on: false }); }
  }
  /** Returns true when the text was accepted (so the field can be emptied). */
  function submit(raw) {
    const text = clean(raw, MAX); const now = Date.now();
    if (!text || !canSend() || now - C.lastSent < 700) return false;
    C.lastSent = now; sendTyping(false);
    const m = { id: uid(), k: 'me', text, t: now, state: 'sending' };
    add(m); transmit(m);
    return true;
  }
  async function transmit(m) {
    let ok = false;
    try { ok = await C.mp.chatSend('chat', { id: m.id, text: m.text, ts: m.t }); } catch (_) {}
    if (m.state === 'seen') return;
    m.state = ok ? 'sent' : 'failed'; paintState(m); save();
  }
  function retry(m) { m.state = 'sending'; paintState(m); transmit(m); }
  function react(e) {
    if (!EMOJI.includes(e) || !canSend()) return;
    const now = Date.now(); C.reactOut = C.reactOut.filter((t) => now - t < 5000);
    if (C.reactOut.length >= 3) return;
    C.reactOut.push(now); C.mp.chatSend('react', { e }); burst(e, 'me');
  }
  function markSeen() {
    if (!C.open || document.visibilityState !== 'visible' || !C.mp) return;
    for (let i = C.msgs.length - 1; i >= 0; i--) {
      const m = C.msgs[i];
      if (m.k === 'peer') { if (C.seenSent !== m.id) { C.seenSent = m.id; C.mp.chatSend('seen', { id: m.id }); } return; }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Receiving (everything from the channel is untrusted text)           */
  /* ------------------------------------------------------------------ */
  function onEvent(name, p) {
    if (!C.built || !C.mp || !p || typeof p !== 'object') return;
    const now = Date.now();
    if (name === 'chat') {
      const id = typeof p.id === 'string' && /^[\w-]{1,40}$/.test(p.id) ? p.id : null, text = clean(p.text, MAX);
      if (!id || !text || C.ids.has(id)) return;
      C.inRate = C.inRate.filter((t) => now - t < 10000); if (C.inRate.length >= 12) return; C.inRate.push(now);
      C.typingUntil = 0; clearTimeout(C.typingTimer);
      add({ id, k: 'peer', text, t: now });
      updateTyping();
      if (C.open && document.visibilityState === 'visible') { markSeen(); }
      else if (!C.muted) { C.unread++; paintBadge(); showPeek(text); sound(); }
    } else if (name === 'typing') {
      if (p.on === true) { C.typingUntil = now + 4500; clearTimeout(C.typingTimer); C.typingTimer = setTimeout(updateTyping, 4600); } else C.typingUntil = 0;
      updateTyping();
    } else if (name === 'react') {
      if (!EMOJI.includes(p.e) || C.muted) return;
      C.reactIn = C.reactIn.filter((t) => now - t < 5000); if (C.reactIn.length >= 4) return; C.reactIn.push(now);
      burst(p.e, 'peer');
    } else if (name === 'seen') {
      if (typeof p.id !== 'string') return;
      C.msgs.forEach((m) => { if (m.k === 'me' && (m.state === 'sent' || m.state === 'sending')) { m.state = 'seen'; paintState(m); } });
      save();
    }
  }
  function updateTyping() {
    const typing = C.typingUntil > Date.now();
    C.typingEl.hidden = !typing; if (typing) scrollEnd();
    paintHeader();
    if (!C.open && !C.muted) { if (typing) showPeek('', true); else if (C.peek.classList.contains('mpc-dots')) hidePeek(); }
  }
  function sound() { try { if (window.gameSound) window.gameSound('notice'); } catch (_) {} }

  /** The game tells chat what happened on the board. */
  function onGame(ev, v) {
    if (!C.built || !ev || !v) return;
    const h = (v.history || []).slice(-1)[0];
    const id = 'g' + (v.game == null ? 0 : v.game) + ':' + ev.no;
    if (C.ids.has(id)) return;
    if (ev.type === 'move' && h && h.type === 'move') add({ id, k: 'ev', t: Date.now(), seat: h.seat, words: (h.words || []).slice(0, 8).map((w) => clean(w, 15)).filter(Boolean), pts: Number(h.score) || 0 });
    else if (ev.type === 'pass' || ev.type === 'swap') add({ id, k: 'note', text: nameOf(ev.seat) + ' ' + (ev.type === 'pass' ? T.passed : T.swapped), t: Date.now() });
    else if (ev.type === 'new_game') add({ id, k: 'note', text: T.newGame, t: Date.now() });
  }

  /* ------------------------------------------------------------------ */
  /* Flying reactions                                                    */
  /* ------------------------------------------------------------------ */
  function burst(emoji, from) {
    if (!C.built) return;
    const card = $('player-' + (from === 'peer' ? C.opp : C.seat) + '-area'), board = $('game-board');
    if (!card) return;
    const a = card.getBoundingClientRect(), b = board ? board.getBoundingClientRect() : { top: a.top - 300, height: 0 };
    const fx = $('mpc-fx');
    const n = reduced() ? 1 : 7;
    for (let i = 0; i < n; i++) setTimeout(() => {
      const f = mk('div', 'mpc-fl' + (n === 1 ? ' mpc-still' : ''), emoji);
      f.style.left = (a.left + a.width / 2 + (n === 1 ? 0 : Math.random() * 120 - 60)) + 'px'; f.style.top = (a.top + 6) + 'px';
      f.style.fontSize = (n === 1 ? 38 : 26 + Math.random() * 16) + 'px';
      f.style.setProperty('--dx', (Math.random() * 90 - 45) + 'px');
      f.style.setProperty('--dy', -Math.max(120, a.top - (b.top + b.height / 3)) + 'px');
      f.style.setProperty('--rot', (Math.random() * 50 - 25) + 'deg');
      fx.appendChild(f); setTimeout(() => f.remove(), 2500);
    }, i * 90 + (n === 1 ? 0 : Math.random() * 120));
    if (from === 'peer') sound();
  }

  /* ------------------------------------------------------------------ */
  /* Public hooks, called from multiplayer.js                            */
  /* ------------------------------------------------------------------ */
  function refresh() {
    const MP = C.mp; if (!MP || !C.built) return;
    const b = $('mpc-btn');
    if (b) b.hidden = !(MP.active && MP.seated >= 2 && C.seat);
    paintHeader(); if (C.open) paintClock();
    // presence notes (a one-second network blink is ignored)
    if (MP.presenceSynced && MP.status === 'playing') {
      const on = !!MP.oppOnline;
      if (C.oppOn !== null && on !== C.oppOn) {
        clearTimeout(C.offT);
        if (!on) C.offT = setTimeout(() => { if (!C.mp.oppOnline) { C.wentOff = true; add({ id: 'n' + uid(), k: 'note', text: oppName() + ' ' + T.wentOff, t: Date.now() }); } }, 4000);
        else if (C.wentOff) { C.wentOff = false; add({ id: 'n' + uid(), k: 'note', text: oppName() + ' ' + T.back, t: Date.now() }); }
      }
      C.oppOn = on;
    }
    if (MP.status === 'closed' && !C.closedNoted) { C.closedNoted = true; add({ id: 'n' + uid(), k: 'note', text: T.roomClosed, t: Date.now() }); }
  }

  function enter(MP) {
    if (!MP || !MP.code || !MP.seat) return;
    const same = C.code === MP.code && C.seat === MP.seat;
    C.mp = MP;
    if (same && C.built) { placeButton(); refresh(); return; }
    C.code = MP.code; C.seat = MP.seat; C.opp = MP.seat === 1 ? 2 : 1;
    C.msgs = []; C.ids = new Set(); C.els = new Map(); C.last = null; C.unread = 0; C.seenSent = null; C.oppOn = null; C.wentOff = false; C.closedNoted = false;
    build();
    [...C.th.querySelectorAll('.mpc-m:not(.mpc-typing),.mpc-ev,.mpc-note:not(:first-child)')].forEach((n) => n.remove());
    placeButton(); load(); paintBadge(); paintHeader(); refresh();
  }

  window.MPChat = { enter, onEvent, onGame, refresh, version: VER };
})();
