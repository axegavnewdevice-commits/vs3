/*
 * Online multiplayer client (classic script, loaded after the game script in index.html).
 *
 * The server is the single source of truth: it holds both racks and the tile bag, validates and scores
 * every move with the original rules, and answers each request with the public state plus ONLY the
 * caller's own rack. Realtime Broadcast carries just a tiny "something changed" ping and the opponent's
 * tentative tiles; Presence carries online/offline. The original single-player game code is untouched
 * unless MP.active is true (a few one-line hooks in index.html call into window.MP).
 */
(() => {
  'use strict';
  const SESSION_KEY = 'arabicScrabble.mp.session.v1';
  const NAME_KEY = 'arabicScrabble.mp.name.v1';
  const GRACE_MS = 90 * 1000;   // how long a vanished opponent is shown as "reconnecting"
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const T = {
    title: 'play online', yourName: 'your name', nameRequired: 'please enter your name first', create: 'create a room', join: 'join', code: 'room code', copy: 'copy code', copied: 'code copied',
    watchTitle: 'watch link', watching: 'watching', watchNote: "let other people watch this game. they see the board, scores and the letters being placed, never your racks, and they can't play.",
    watchFootOn: 'anyone with this link can watch. switch it off any time and the link stops working.', watchFootOff: 'watching is off. nobody can watch until you switch it on.',
    watchCopy: 'copy link', watchCopied: 'link copied', watchFail: "couldn't change it. try again.",
    watchingRoom: 'watching', connecting: 'connecting…', live: 'live', noClock: 'no clock', noWords: 'no words yet', played: 'played', passed: 'passed', swapped: 'swapped tiles', undone: 'undid the move',
    gameOver: 'game over', bag: 'tiles left in bag', paused: 'game paused', quranMode: 'quran mode', checkOff: 'word check off', won: 'won', tie: "it's a tie", roomClosed: 'room closed', reconnecting: 'reconnecting…',
    watchOnly: "you are watching. you can't move tiles.", watchLeave: 'leave', soundOn: 'sound: on', soundOff: 'sound: off',
    watchOffMsg: "watching isn't switched on. this page updates by itself when a player switches it on.", waiting2: 'waiting', notFound: 'not found',
    watchNotFound: 'room not found. check the link.', watchExpired: 'this room has closed.', watchBadLink: "this watch link isn't valid.",
    share: 'share', leave: 'leave room', confirmLeave: 'tap again to leave', player: 'player', you: 'you', moves: 'move history',
    waiting: 'waiting for the opponent to join…', oppOn: 'opponent online', oppOff: 'opponent offline', oppBack: 'opponent is back', oppGone: 'opponent disconnected',
    oppRecon: 'opponent offline – waiting for them to return', oppLong: 'opponent has been offline for a while', reconnecting: 'reconnecting…', offline: 'no internet connection',
    connecting: 'connecting to the room…', closed: 'the room was closed', oppLeft: 'the opponent left the room', joined: 'the opponent joined – start playing!',
    undoAsk: 'your opponent asks to undo your last move. do you agree?', yes: 'agree', no: 'decline', undoSent: 'undo request sent', undoDeclined: 'the opponent declined the undo',
    paused: 'the game is paused', resumed: 'the game has resumed',
    valOn: 'word checking is on', valOff: 'word checking is off', oppValOn: 'the opponent turned word checking on', oppValOff: 'the opponent turned word checking off', synced: 'the game was updated',
    pass: 'pass', swap: 'swap', undone: 'undid the move', ended: 'game over', surrender: 'surrendered', timeout: 'time is up',
  };
  const ERR = {
    room_not_found: 'room code is not correct', room_expired: 'the room has expired', room_closed: 'the room was closed', room_full: 'the room is full (two players only)',
    invalid_code: 'enter a 6-character code', network: 'could not reach the server, try again', unauthorized: 'could not sign in', server_not_configured: 'the server is not set up yet',
    not_your_turn: 'it is not your turn', stale: 'the game changed and was refreshed', paused: 'the game is paused', game_over: 'the game is over', game_not_over: 'you cannot start a new game before the current one ends',
    bag_too_small: 'not enough tiles in the bag to swap', waiting_for_opponent: 'waiting for the opponent to join', nothing_to_undo: 'there is no move to undo', invalid_word: 'the word is not in the word list', quran_locked: 'quran mode can only be changed before the first move', wordlist_unavailable: 'could not load the word list on the server', not_a_member: 'you do not have a seat in this room',
    api_missing: 'the server files (api folder) are not published or not enabled on vercel', server_error: 'a server error occurred',
    supabase_lib: 'could not load the supabase library from the internet', anonymous_disabled: 'turn on anonymous sign-ins in the supabase settings (authentication)',
    supabase_unreachable: 'could not reach supabase: check supabase_url and that the project is not paused', auth_failed: 'supabase refused the sign-in: check supabase_anon_key',
    db_not_ready: 'the database is not ready: run the sql file in supabase (sql editor)', database_error: 'database error',
    tile_not_in_rack: 'that tile is not in your rack', square_taken: 'that square is taken', blank_letter_required: 'choose a letter for the blank tile',
  };
  const DB_MISSING = ['PGRST202', 'PGRST205', '42883', '42P01'];   // function / table not found: the SQL migration has not been run
  const errText = (e) => {
    const d = (e && e.data) || {};
    if (d.message) return d.message;
    if (d.error === 'database_error' && DB_MISSING.includes(d.code)) return ERR.db_not_ready;
    const base = ERR[d.error || (e && e.message)] || 'could not complete the request';
    return d.error === 'server_not_configured' && Array.isArray(d.missing) && d.missing.length ? `${base}: ${d.missing.join(', ')}` : base;
  };
  const fail = (code, detail, data = {}) => Object.assign(new Error(code), { data: { ...data, error: code }, detail, final: true });
  const diagOf = (e) => (e && (e.detail || (e.status ? 'HTTP ' + e.status : e.message))) || '';

  const MP = (window.MP = {
    active: false, seat: 0, code: null, status: 'idle', version: -1, view: null, names: { 1: 'Player 1', 2: 'Player 2' },
    busy: false, skew: 0, oppOnline: false, oppSeen: false, oppGoneAt: 0, connected: null, net: true, draft: null, seated: 1,
    lastEventNo: 0, resultGame: null, applying: false, lastDraftSig: '[]', timeoutKey: '',
  });

  /* ------------------------------------------------------------------ */
  /* Transports: Supabase (production) and a local simulator (dev/tests) */
  /* ------------------------------------------------------------------ */
  let transport = null, sub = null;

  const loadScript = (src) => new Promise((resolve, reject) => {
    const s = document.createElement('script'); s.src = src; s.async = true; s.onload = resolve; s.onerror = () => reject(new Error('script ' + src)); document.head.appendChild(s);
  });

  async function supabaseTransport(cfg) {
    if (!window.supabase) await loadScript('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js');
    const sb = window.supabase.createClient(cfg.url, cfg.anonKey, {
      auth: { persistSession: true, autoRefreshToken: true, storageKey: 'arabicScrabble.mp.auth' },
      realtime: { params: { eventsPerSecond: 10 } },
    });
    const session = async () => {
      const { data } = await sb.auth.getSession();
      if (data && data.session) return data.session;
      const r = await sb.auth.signInAnonymously();            // anonymous user: a stable id per browser, survives refresh
      if (r.error) throw r.error;
      return r.data.session;
    };
    sb.auth.onAuthStateChange((_e, s) => { if (s) sb.realtime.setAuth(s.access_token); });
    return {
      name: 'supabase',
      token: async () => (await session()).access_token,
      async subscribe(code, seat, h) {
        const s = await session();
        await sb.realtime.setAuth(s.access_token);
        let closed = false;
        const ch = sb.channel('room:' + code, { config: { private: true, broadcast: { self: false }, presence: { key: String(seat) } } });
        ['chat', 'typing', 'react', 'seen'].forEach((name) => ch.on('broadcast', { event: name }, (m) => { if (h.onChat) h.onChat(name, (m && m.payload) || {}); }));   // chat.js: live chat on the same private channel
        ch.on('broadcast', { event: 'ping' }, (m) => h.onPing((m && m.payload) || {}))
          .on('broadcast', { event: 'draft' }, (m) => h.onDraft((m && m.payload) || {}))
          .on('presence', { event: 'sync' }, () => h.onPresence(new Set(Object.keys(ch.presenceState()).map(Number))))
          .subscribe(async (status) => {
            if (closed) return;
            if (status === 'SUBSCRIBED') { try { await ch.track({ seat, at: Date.now() }); } catch (_) {} h.onStatus(true); }
            else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') h.onStatus(false);
          });
        // public read-only channel of the watch link: tiles being placed go out on it, and its presence list is the viewer count
        let wch = null;
        try {
          const w = sb.channel('watch:' + code, { config: { private: false, broadcast: { self: false } } });
          w.on('presence', { event: 'sync' }, () => { if (!closed && h.onViewers) h.onViewers(viewerCount(w)); });
          w.subscribe(); wch = w;
        } catch (_) {}   // never let the watch channel disturb the game
        return {
          sendDraft: (payload) => { try { ch.send({ type: 'broadcast', event: 'draft', payload }); } catch (_) {} },
          sendChat: async (event, payload) => { try { return (await ch.send({ type: 'broadcast', event, payload })) === 'ok'; } catch (_) { return false; } },
          sendWatchDraft: (payload) => {
            try { if (!wch) return; const r = wch.send({ type: 'broadcast', event: 'draft', payload }); if (r && r.catch) r.catch(() => {}); } catch (_) {}
          },
          close: () => { closed = true; try { sb.removeChannel(ch); } catch (_) {} try { if (wch) sb.removeChannel(wch); } catch (_) {} },
        };
      },
    };
  }

  /** Watchers announce themselves with a key that starts with "w-"; players on the same channel only listen. */
  function viewerCount(ch) { return Object.keys(ch.presenceState()).filter((k) => k.startsWith('w-')).length; }

  function devTransport() {
    const KEY = 'arabicScrabble.mp.devauth';
    const auth = async () => {
      let a = null; try { a = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (_) {}
      if (!a) { a = await (await fetch('/dev/auth', { method: 'POST' })).json(); localStorage.setItem(KEY, JSON.stringify(a)); }
      return a;
    };
    return {
      name: 'dev',
      token: async () => (await auth()).token,
      async subscribe(code, seat, h) {
        const a = await auth();
        const es = new EventSource(`/dev/events?code=${encodeURIComponent(code)}&token=${encodeURIComponent(a.token)}`);
        es.addEventListener('ping', (e) => h.onPing(JSON.parse(e.data)));
        es.addEventListener('draft', (e) => h.onDraft(JSON.parse(e.data)));
        es.addEventListener('presence', (e) => h.onPresence(new Set(JSON.parse(e.data).seats)));
        es.onopen = () => h.onStatus(true);
        es.onerror = () => h.onStatus(false);
        return {
          sendDraft: (payload) => { fetch('/dev/draft', { method: 'POST', body: JSON.stringify({ token: a.token, code, payload }) }).catch(() => {}); },
          sendWatchDraft: () => {},
          sendChat: async () => false,   // the local dev simulator does not relay chat
          close: () => es.close(),
        };
      },
    };
  }

  async function loadTransport() {
    if (transport) return transport;
    let res, text;
    try { res = await fetch('/api/config', { cache: 'no-store' }); text = await res.text(); }
    catch (e) { throw fail('network', 'GET /api/config failed: ' + (e && e.message || e)); }
    let cfg = null; try { cfg = JSON.parse(text); } catch (_) {}
    const type = (res.headers.get('content-type') || '?').split(';')[0];
    if (!cfg) throw fail(res.status === 404 ? 'api_missing' : 'server_error', `GET /api/config -> HTTP ${res.status} (${type}), not JSON`);
    if (!res.ok || cfg.error) throw fail(cfg.error || 'server_error', `GET /api/config -> HTTP ${res.status} ${cfg.error || ''}`, cfg);
    if (cfg.mode === 'dev') transport = devTransport();
    else { try { transport = await supabaseTransport(cfg); } catch (e) { throw fail('supabase_lib', 'supabase-js: ' + (e && e.message || e)); } }
    return transport;
  }

  /** Turns a supabase-js auth failure into something a person can act on. */
  function authFailure(e) {
    const msg = String((e && e.message) || e), code = e && (e.code || e.error_code), status = e && e.status;
    if (code === 'anonymous_provider_disabled' || /anonymous/i.test(msg)) return fail('anonymous_disabled', `auth: ${status || ''} ${msg}`);
    if (!status || /fetch|network|failed to/i.test(msg)) return fail('supabase_unreachable', `auth: ${msg}`);
    return fail('auth_failed', `auth: HTTP ${status} ${msg}`);
  }

  /** JSON call with the user's bearer token. Network failures and 5xx are retried (actions are idempotent via actionId). */
  async function api(method, path, body, retries = 0) {
    for (let i = 0; ; i++) {
      try {
        let token;
        try { token = await transport.token(); } catch (e) { throw authFailure(e); }
        const res = await fetch(path, { method, cache: 'no-store', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: body ? JSON.stringify(body) : undefined });
        let data = null; try { data = await res.json(); } catch (_) {}
        if (!res.ok) {
          const d = data || { error: res.status === 404 ? 'api_missing' : 'server_error' };
          throw Object.assign(new Error(d.error || 'http_' + res.status), { status: res.status, data: d, detail: `${method} ${path.split('?')[0]} -> HTTP ${res.status} ${d.error || ''}${d.code ? ' (' + d.code + ')' : ''}` });
        }
        setNet(true);
        return data;
      } catch (e) {
        if (e.final) throw e;
        const retryable = !e.status || e.status >= 500;
        if (!e.status) setNet(false);
        if (!retryable) throw e;
        if (i >= retries) throw e.status ? e : fail('network', `${method} ${path.split('?')[0]} failed: ${e && e.message || e}`);
        await sleep(Math.min(5000, 700 * 2 ** i));
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Applying server state to the original game's globals                */
  /* ------------------------------------------------------------------ */
  const dummyRack = (seat, n) => Array.from({ length: 7 }, (_, i) => (i < n ? { id: `hidden-${seat}-${i}`, letter: '', value: 0, isBlank: false } : null));
  const ownRackArray = () => (MP.seat === 1 ? player1Rack : player2Rack);

  function restage(draft) {
    const rack = ownRackArray();
    draft.forEach((d) => {
      const idx = rack.findIndex((t) => t && t.id === d.id);
      if (idx < 0 || boardState[d.r][d.c]) return;
      const t = rack[idx];
      if (t.isBlank) t.letter = d.letter;
      rack[idx] = null; boardState[d.r][d.c] = t;
      placedTilesInTurn.push({ r: d.r, c: d.c, originalTile: t, tileId: d.id, originalRackIndex: idx });
    });
  }

  function apply(resp) {
    if (!resp) return;
    if (resp.status === 'waiting') MP.wasWaiting = true;   // the host saw the room empty; the first 'playing' after this is the guest joining
    if (resp.unchanged) { MP.seated = resp.seated; if (resp.status !== MP.status) { MP.status = resp.status; } refresh(); return; }
    if (!resp.view || resp.version < MP.version) return;
    const v = resp.view, prev = MP.view;
    const sameTurn = !!prev && prev.game === v.game && prev.turnNo === v.turnNo;
    MP.applying = true;
    try {
      // keep the tiles I am arranging if only something unrelated (pause, presence ...) changed
      let draft = null;
      if (placedTilesInTurn.length && sameTurn && v.current === MP.seat && !v.ended) {
        draft = placedTilesInTurn.map((p) => ({ id: p.tileId, r: p.r, c: p.c, letter: p.originalTile.letter }));
      }
      try { hideBlankSelectionModal(); } catch (_) {}
      if (!sameTurn) { isSwappingMode = false; tilesToSwapIndices = []; MP.draft = null; }
      if (placedTilesInTurn.length) resetMove(true);

      MP.seat = resp.seat || MP.seat; MP.view = v; MP.version = resp.version; MP.status = resp.status; MP.names = resp.names || MP.names;
      MP.seated = resp.seated; MP.skew = resp.serverNow - Date.now();
      try { if (window.WordLog) window.WordLog.fromHistory(v); } catch (_) {}   // owner-only word log (does nothing unless unlocked)

      const board = Array.from({ length: 15 }, () => Array(15).fill(null));
      v.board.forEach((c) => { board[c.r][c.c] = { id: c.id, letter: c.letter, value: c.value, isBlank: c.isBlank }; });
      boardState = board;
      scores = { 1: v.scores[1], 2: v.scores[2] };
      currentPlayer = v.current; gameStarted = v.started; gamePaused = v.paused; gameEnded = v.ended; consecutiveScorelessTurns = v.scoreless;
      tileBag = Array.from({ length: v.bagCount }, (_, i) => ({ id: 'bag-' + i }));    // only the COUNT of the bag is known here
      const opp = MP.seat === 1 ? 2 : 1;
      const mine = (resp.rack || []).map((t) => (t ? { id: t.id, letter: t.letter, value: t.value, isBlank: t.isBlank } : null));
      if (window.applyRackOrder) window.applyRackOrder(mine);                         // keep the order I arranged my tiles in
      const theirs = dummyRack(opp, v.rackCounts[opp]);                                  // face-down placeholders, no letters
      player1Rack = MP.seat === 1 ? mine : theirs; player2Rack = MP.seat === 1 ? theirs : mine;
      placedTilesInTurn = []; selectedRackTileId = null; draggedTileId = null; draggedTileOrigin = null;
      lastMoveData = v.lastMove ? { playerId: v.lastMove.seat, score: v.lastMove.score, boardPlacements: [], tilesDrawn: [] } : null;

      clockTick();
      if (draft) restage(draft);
      if (window.setLastWord) window.setLastWord(Array.isArray(v.lastWord) ? v.lastWord.map(([r, c]) => ({ r, c })) : null, false);   // green outline round the last word (same for both players)
      MP.lastDraftSig = JSON.stringify(placedTilesInTurn.map((p) => [p.r, p.c, p.tileId, p.originalTile.letter]));
      updateUI(true);
    } finally { MP.applying = false; }

    if (!prev && v.turnLimit && MP.seat === 2) toast('one-minute turn limit is on');
    // one-off reactions to what just happened
    const ev = v.event;
    if (ev) {
      if (!prev) MP.lastEventNo = ev.no;
      else if (ev.no > MP.lastEventNo) {
        MP.lastEventNo = ev.no;
        try { if (window.MPChat) window.MPChat.onGame(ev, v); } catch (_) {}   // chat: played words and passes appear in the thread
        if (ev.type === 'move' && window.gameSound) window.gameSound('word', Array.isArray(v.lastWord) ? v.lastWord.length : (ev.cells && ev.cells[0] ? ev.cells[0].length : 4));   // the tiles settle into one word
        if (ev.type === 'move' && window.showScorePopup) window.showScorePopup(ev.seat, ev.score, true, (Array.isArray(v.lastWord) && v.lastWord.length ? [v.lastWord.map(([r, c]) => ({ r, c }))] : (Array.isArray(ev.cells) ? ev.cells.map((w) => w.map(([r, c]) => ({ r, c }))) : null)), 2);   // "+N" flies to the scorer (both players see it)
        if (ev.type === 'undo' && window.gameSound) window.gameSound('undo');
        if (window.gameVoice && window.gameVoice.online) window.gameVoice.online(ev, v, MP.seat);   // British voice: praise for a word (both players), "Your turn." after the opponent's word / pass / swap
        else if ((ev.type === 'pass' || ev.type === 'swap') && ev.seat !== MP.seat && window.gameSound) window.gameSound('notice');   // the opponent passed / swapped tiles
        if (ev.type === 'move' && Array.isArray(ev.cells) && window.animateFormedWords) window.animateFormedWords(ev.cells.map((w) => w.map(([r, c]) => ({ r, c }))));
        if (ev.type === 'undo_declined' && ev.seat !== MP.seat) toast(T.undoDeclined);
        if (ev.type === 'new_game') closeResult();
        if (ev.type === 'undo_request' && ev.seat !== MP.seat) { /* the dialog below handles it */ }
      if (ev.type === 'turn_limit' && ev.seat !== MP.seat) toast(ev.on ? 'the host turned the one-minute turn limit on' : 'the host turned the one-minute turn limit off');
      if (ev.type === 'quran' && ev.seat !== MP.seat) toast(ev.on ? 'the opponent turned quran mode on: quran words only' : 'the opponent turned quran mode off');
      }
    }
    // the guest joined: tell the host once (only on the real waiting -> playing change, never after an ordinary move)
    if (MP.wasWaiting && resp.status === 'playing') { MP.wasWaiting = false; if (MP.seat === 1) { toast(T.joined); if (window.gameCue) window.gameCue('welcome'); else if (window.gameSound) window.gameSound('notice'); } }
    if (resp.status === 'closed' && prev && !v.result?.left) toast(T.closed);
    if (resp.status === 'closed' && v.result && v.result.left && v.result.loser !== MP.seat) toast(T.oppLeft);
    if (v.ended) {
      if (MP.resultGame !== v.game) { MP.resultGame = v.game; if (window.showGameResult) window.showGameResult({ reason: v.result && v.result.reason, loser: v.result && v.result.loser }); }
    } else if (MP.resultGame !== null) { MP.resultGame = null; closeResult(); }
    const asked = v.undoRequest && v.lastMove && v.lastMove.seat === MP.seat && !v.ended;
    $('mp-undo-modal').classList.toggle('mp-open', !!asked);
    refresh();
  }
  const closeResult = () => { const b = $('result-close-btn'); if (b && !$('result-modal').classList.contains('hidden')) b.click(); };

  /* ---------------- clocks (display only; the server decides) ---------------- */
  function clockTick() {
    const v = MP.view; if (!v) return;
    const t = Date.now() + MP.skew;
    const running = v.started && !v.paused && !v.ended && !v.noClock && v.turnStartedAt != null;   // no clock: nothing runs, nothing can time out
    const el = running ? Math.max(0, t - v.turnStartedAt) : 0;
    const rem = (s) => Math.max(0, Math.ceil((v.clocks[s] - (running && v.current === s ? el : 0)) / 1000));
    playerTimes = { 1: rem(1), 2: rem(2) };
    updateTimerDisplay();
    // one minute per turn: either player's app asks the server to pass (the server checks the time itself)
    const key = v.game + ':' + v.turnNo;
    let since = v.limitFrom != null ? v.limitFrom : (v.started ? v.turnStartedAt : null);   // the minute's own start (a pause does not restart it)
    // a server without limitFrom: this phone counts the minute itself, from the moment it saw the turn
    if (!v.turnLimit || v.paused || v.ended) MP.localFrom = null;
    else if (!v.started && since == null) {
      if (!MP.localFrom || MP.localFrom.key !== key) MP.localFrom = { key, at: t };
      since = MP.localFrom.at;
    }
    if (v.turnLimit && !v.paused && !v.ended && since != null) {
      const used = t - since, mine = v.current === MP.seat;
      if (used >= 50000 && used < 60000 && mine && MP.warnKey !== key) { MP.warnKey = key; toast('10 seconds left, then your turn passes'); }
      if (used >= 60000 && !MP.busy) {
        if (mine && placedTilesInTurn.length) recallTiles();   // time is up: unsubmitted tiles go back to the rack at once
        if (MP.autoKey !== key || Date.now() >= MP.autoRetry) {
          // a normal pass when the server cannot time this turn itself (or has refused to for 3 s)
          const plain = mine && ((!v.started && v.limitFrom == null) || used >= 63000);
          MP.autoKey = key; MP.autoRetry = Date.now() + 3000;
          setTimeout(() => send(plain ? { type: 'pass', timedOut: true } : { type: 'auto_pass' }, true), 0);
        }
      }
    }
    if (running && playerTimes[v.current] <= 0) {
      const key = v.game + ':' + v.turnNo;
      if (MP.timeoutKey !== key && !MP.busy) { MP.timeoutKey = key; setTimeout(() => send({ type: 'timeout' }, true).then((ok) => { if (!ok) MP.timeoutKey = ''; }), 500); }
    }
  }

  /* ---------------- sending actions ---------------- */
  const canAct = () => MP.active && MP.status === 'playing' && !!MP.view && currentPlayer === MP.seat && !gameEnded && !gamePaused && !MP.busy;

  async function send(action, silent) {
    if (MP.busy || !MP.view) return false;
    MP.busy = true; updateUI(false);
    const body = { code: MP.code, actionId: crypto.randomUUID(), game: MP.view.game, turnNo: MP.view.turnNo, ...action };
    try {
      const resp = await api('POST', '/api/action', body, 4);     // same actionId on every retry => never applied twice
      apply(resp);
      return true;
    } catch (e) {
      if (e.data && e.data.view) apply(e.data);                    // the server sends its current state with each refusal
      if (e.status === 410) { sessionLost(e); return false; }
      if (action && action.type === 'move' && e.data && e.data.error === 'invalid_word') { try { if (window.WordLog) window.WordLog.record(e.data.words || [], 'no', 'online'); } catch (_) {} }   // owner-only word log
      if (action && action.type === 'move' && e.data && (e.data.error === 'invalid_word' || e.data.error === 'invalid_placement')) recallTiles();   // refused move: tiles back to my rack
      // a refused word / illegal placement is silent (the tiles just stay on the board); real problems still show a message
      if (!silent && !(e.data && (e.data.error === 'invalid_word' || e.data.error === 'invalid_placement'))) toast(errText(e));
      return false;
    } finally { MP.busy = false; updateUI(false); }
  }

  /** A refused move: take the staged tiles off the board and put them back on my rack. */
  function recallTiles() {
    try { if (placedTilesInTurn.length > 0 && !gameEnded) { resetMove(true); window.gameSound && window.gameSound('back'); } } catch (_) {}
  }

  /* ---------------- chat (chat.js loads itself on the first room, solo games never download it) ---------------- */
  function onChat(name, payload) { try { if (window.MPChat) window.MPChat.onEvent(name, payload); } catch (_) {} }
  MP.chatSend = async (event, payload) => { if (!sub || !sub.sendChat || MP.connected !== true) return false; try { return await sub.sendChat(event, payload); } catch (_) { return false; } };
  let chatLoading = null;
  function loadChat() {
    const go = () => { try { if (window.MPChat) window.MPChat.enter(MP); } catch (_) {} };
    if (window.MPChat) { go(); return; }
    if (!chatLoading) chatLoading = loadScript('chat.js?v=c3').catch(() => null);
    chatLoading.then(go);
  }
  MP.canAct = canAct;
  MP.toast = toast;   // also used by the local game to show why a word was refused
  MP.startClock = () => {};   // clocks tick from server timestamps (see clockTick)
  MP.submitMove = async () => {
    if (!canAct()) return;
    const check = validatePlacement();                              // instant local feedback; the server re-validates everything
    if (typeof check === 'string') { showStatus(check, true); recallTiles(); return; }   // refused silently (no pop-up); the tiles go back to the rack
    if (placedTilesInTurn.some((p) => p.originalTile.isBlank && p.originalTile.letter === ' ')) return;
    await send({ type: 'move', placements: placedTilesInTurn.map((p) => ({ r: p.r, c: p.c, id: p.tileId, letter: p.originalTile.letter })) });
  };
  MP.swap = async () => {
    if (!canAct()) return;
    const rack = ownRackArray();
    const tileIds = tilesToSwapIndices.map((i) => rack[i] && rack[i].id).filter(Boolean);
    if (!tileIds.length) return;
    if (tileBag.length < 7) { toast(ERR.bag_too_small); return; }
    await send({ type: 'swap', tileIds });
  };
  MP.undo = async () => {
    if (!MP.view || !MP.view.lastMove || MP.busy || placedTilesInTurn.length) return;
    if (MP.view.lastMove.seat === MP.seat) await send({ type: 'undo' });
    else if (await send({ type: 'undo_request' })) toast(T.undoSent);
  };
  MP.pass = async () => { if (canAct() && !placedTilesInTurn.length) await send({ type: 'pass' }); };
  MP.togglePause = async () => { if (MP.active && MP.status === 'playing' && !gameEnded) await send({ type: gamePaused ? 'resume' : 'pause' }); };
  MP.setClock = async (ms) => {   // host only, before the first move: 5 / 10 / 25 minutes or 0 = no clock (silent: the timer itself changes)
    if (!MP.active || MP.status !== 'playing' || !MP.view || MP.seat !== 1 || MP.view.started || MP.view.ended || MP.view.turnNo !== 0) return;
    await send({ type: 'set_clock', ms: ms * 1000 }, true);
  };
  MP.toggleValidation = async () => {   // word-list / spelling check on or off for the whole room (the opponent is told)
    if (!MP.active || MP.status !== 'playing' || !MP.view || gameEnded) return;
    const on = MP.view.validation === false;
    await send({ type: 'set_validation', on });   // silent: the red dot on the menu button shows the state
  };
  MP.toggleQuran = async () => {   // Quran mode (only words of the Quran) on or off for the whole room, only before the first move (the opponent is told)
    if (!MP.active || MP.status !== 'playing' || !MP.view || gameEnded || MP.view.started || MP.view.ended || MP.view.turnNo !== 0) return;
    await send({ type: 'set_quran', on: !MP.view.quran });
  };
  MP.toggleTurnLimit = async () => {   // host only, before the first move
    if (!MP.active || MP.status !== 'playing' || !MP.view || MP.view.ended) return;
    await send({ type: 'set_limit', on: !MP.view.turnLimit });
  };
  MP.surrender = async () => { if (MP.active && MP.status === 'playing' && !gameEnded) await send({ type: 'surrender' }); };
  MP.newGame = async () => {
    if (MP.status === 'closed') { clearSession(); location.reload(); return; }
    if (gameEnded) await send({ type: 'new_game' }); else toast(ERR.game_not_over);
  };

  /* ---------------- hooks called from the original code ---------------- */
  MP.afterUpdateUI = () => {
    if (!MP.active) return;
    const dis = (id, v) => { const b = $(id); if (b) b.disabled = v; };
    const live = MP.status === 'playing' && !!MP.view;
    if (!canAct()) ['submit-move', 'reset-move', 'swap-tiles', 'pass-turn'].forEach((id) => dis(id, true));
    if (!gameEnded && !(isSwappingMode && canAct())) { /* original rules already enabled/disabled the rest for a live turn */ }
    dis('undo-last-move', !(live && lastMoveData && !placedTilesInTurn.length && !gameEnded && !gamePaused && !MP.busy));
    dis('pause-game', !live || gameEnded || MP.busy);
    dis('surrender-game', !live || gameEnded || MP.busy);
    dis('new-game', !gameEnded || MP.busy);
    if (!MP.applying) scheduleDraft();
  };

  /* ---------------- opponent's tentative tiles ---------------- */
  const ALLOWED_LETTERS = () => new Set([' ', ...ARABIC_TILES.map((t) => t.letter)]);
  function scheduleDraft() {
    const sig = JSON.stringify(placedTilesInTurn.map((p) => [p.r, p.c, p.tileId, p.originalTile.letter]));
    if (sig === MP.lastDraftSig) return;
    MP.lastDraftSig = sig;
    if (MP.view && MP.view.watch && sub && sub.sendWatchDraft) {          // watchers see the tiles being placed, a bit faster than the opponent
      clearTimeout(MP.watchDraftTimer);
      MP.watchDraftTimer = setTimeout(() => {
        if (!sub || !MP.view || !MP.view.watch) return;
        sub.sendWatchDraft({ game: MP.view.game, turnNo: MP.view.turnNo, seat: MP.seat, tiles: placedTilesInTurn.map((p) => ({ r: p.r, c: p.c, l: p.originalTile.letter, v: p.originalTile.isBlank ? 0 : p.originalTile.value })) });
      }, 50);
    }
    clearTimeout(MP.draftTimer);
    MP.draftTimer = setTimeout(() => {
      if (!sub || !MP.view) return;
      sub.sendDraft({
        game: MP.view.game, turnNo: MP.view.turnNo,
        tiles: placedTilesInTurn.map((p) => ({ r: p.r, c: p.c, id: p.tileId, letter: p.originalTile.letter, value: p.originalTile.value, isBlank: !!p.originalTile.isBlank })),
      });
    }, 120);
  }
  function onDraft(p) {
    const v = MP.view;
    if (!v || !p || v.current === MP.seat || p.game !== v.game || p.turnNo !== v.turnNo || !Array.isArray(p.tiles)) return;   // only the player on turn can be arranging
    const letters = ALLOWED_LETTERS();
    const tiles = [];
    for (const t of p.tiles.slice(0, 7)) {
      if (!t || !Number.isInteger(t.r) || !Number.isInteger(t.c) || t.r < 0 || t.r > 14 || t.c < 0 || t.c > 14) continue;
      if (typeof t.id !== 'string' || !/^[\w-]{1,24}$/.test(t.id) || !letters.has(t.letter) || !Number.isInteger(t.value) || t.value < 0 || t.value > 10) continue;
      if (boardState[t.r][t.c]) continue;
      tiles.push({ r: t.r, c: t.c, id: t.id, letter: t.letter, value: t.value, isBlank: !!t.isBlank });
    }
    MP.draft = tiles.length ? tiles : null;
    renderBoard();                                                  // repaints; MP.paintDraft runs at the end of renderBoard
  }
  MP.paintDraft = () => {
    if (!MP.active || !MP.draft) return;
    const board = $('game-board');
    MP.draft.forEach((t) => {
      const sq = board.querySelector(`.square[data-r="${t.r}"][data-c="${t.c}"]`);
      if (!sq || sq.classList.contains('has-tile')) return;
      sq.classList.add('has-tile', 'mp-draft');
      sq.innerHTML = createTileHtml({ id: t.id, letter: t.letter, value: t.value, isBlank: t.isBlank });
    });
  };

  /* ------------------------------------------------------------------ */
  /* Connection: realtime subscription, presence, polling, recovery      */
  /* ------------------------------------------------------------------ */
  const setNet = (ok) => { if (MP.net !== ok) { MP.net = ok; refresh(); } };

  async function connect() {
    if (!MP.active || !MP.code || !MP.seat) return;
    if (sub) { sub.close(); sub = null; }
    MP.viewers = 0;
    try {
      sub = await transport.subscribe(MP.code, MP.seat, { onPing, onDraft, onPresence, onStatus, onChat, onViewers });
    } catch (e) { MP.connected = false; refresh(); setTimeout(() => { if (!MP.connected) connect(); }, 4000); }
  }
  function onStatus(ok) {
    const was = MP.connected; MP.connected = ok;
    if (ok && was === false) resync();
    if (!ok) setTimeout(() => { if (MP.connected === false) connect(); }, 6000);   // supabase-js retries too; this is the safety net
    refresh();
  }
  function onPing(p) { if (p && Number(p.v) > MP.version) resync(); }
  function onViewers(n) {
    const more = n > (MP.viewers || 0); MP.viewers = n;
    if (more && placedTilesInTurn.length) { MP.lastDraftSig = null; scheduleDraft(); }   // a new watcher gets the tiles already lying there
    refresh();
  }
  function onPresence(set) {
    const opp = MP.seat === 1 ? 2 : 1, was = MP.oppOnline;
    MP.oppOnline = set.has(opp);
    if (MP.oppOnline) MP.oppSeen = true;
    if (!MP.oppOnline && was) MP.oppGoneAt = Date.now();
    if (MP.presenceSynced && was !== MP.oppOnline && MP.status === 'playing') {
      toast(MP.oppOnline ? T.oppBack : T.oppGone);
      if (MP.oppOnline) { if (window.gameSound) window.gameSound('notice'); }                       // opponent is back
      else setTimeout(() => { if (!MP.oppOnline && MP.active && window.gameSound) window.gameSound('notice'); }, 2500);   // opponent left (not for a one-second network blink)
    }
    MP.presenceSynced = true;
    refresh();
    if (!MP.oppOnline) setTimeout(refresh, GRACE_MS + 500);
  }

  /** Fetches the authoritative state. A request that arrives while a fetch is running queues exactly one more, so no update is ever missed. */
  async function resync() {
    if (!MP.active || !MP.code) return;
    if (MP.syncing) { MP.syncAgain = true; return; }
    MP.syncing = true;
    try {
      do {
        MP.syncAgain = false;
        apply(await api('GET', `/api/rooms?code=${encodeURIComponent(MP.code)}&since=${MP.version}`));
      } while (MP.syncAgain);
    } catch (e) { if (e.status === 404 || e.status === 403 || e.status === 410) sessionLost(e); }
    finally { MP.syncing = false; }
  }
  function startBackgroundTimers() {
    if (MP.timersOn) return; MP.timersOn = true;
    setInterval(clockTick, 500);
    const poll = () => { resync(); setTimeout(poll, MP.connected !== true ? 3000 : MP.status === 'waiting' ? 4000 : 15000); };   // safety net: heals a missed ping; fast if realtime is down
    setTimeout(poll, 4000);
    window.addEventListener('online', () => { setNet(true); resync(); if (MP.connected === false) connect(); });
    window.addEventListener('offline', () => setNet(false));
    // iPhone silently kills the live connection while the app is away, so after a longer absence it is rebuilt at once and the game is re-read twice (now and 2.5 s later)
    let hiddenAt = 0;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
      resync();
      const away = hiddenAt ? Date.now() - hiddenAt : 0; hiddenAt = 0;
      if (MP.connected === false || (away > 15000 && MP.active && MP.code && MP.seat)) connect();
      setTimeout(() => { if (MP.active) resync(); }, 2500);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Rooms                                                               */
  /* ------------------------------------------------------------------ */
  const saveSession = () => { try { localStorage.setItem(SESSION_KEY, JSON.stringify({ code: MP.code })); } catch (_) {} };
  const clearSession = () => { try { localStorage.removeItem(SESSION_KEY); } catch (_) {} };
  const readSession = () => { try { const s = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null'); return s && /^[A-Z0-9]{6}$/.test(s.code) ? s : null; } catch (_) { return null; } };

  function sessionLost(e) {
    clearSession();
    toast(ERR[e && (e.data && e.data.error || e.message)] || T.closed);
    setTimeout(() => location.reload(), 1800);                       // back to the normal game (and its "resume" prompt)
  }

  function enter(resp, opts = {}) {
    MP.active = true; MP.seat = resp.seat; MP.code = resp.code; MP.version = -1; MP.view = null; MP.lastEventNo = 0; MP.wasWaiting = false;
    document.body.classList.add('mp-online', 'mp-seat-' + resp.seat);
    saveSession();
    const rm = $('resume-modal'); if (rm) rm.classList.add('hidden');
    apply(resp);
    connect();
    startBackgroundTimers();
    loadChat();
    if (resp.status === 'playing' && !opts.keepOpen) setTimeout(closeModal, 700);
    refresh();
  }

  // a name is required before a room is created or joined (empty or only spaces is not a name)
  function needName() {
    const inp = $('mp-name');
    if ((inp.value || '').trim()) { inp.removeAttribute('aria-invalid'); inp.classList.remove('mp-need'); return false; }
    setModalError(T.nameRequired);
    inp.setAttribute('aria-invalid', 'true'); inp.classList.remove('mp-need'); void inp.offsetWidth; inp.classList.add('mp-need');
    // Refocus only if the field lost focus, and never let the browser scroll for it: a refocus on every press made Android tablets pan the page and the whole box jumped.
    if (document.activeElement !== inp) { try { inp.focus({ preventScroll: true }); } catch (_) { try { inp.focus(); } catch (__) {} } }
    return true;
  }
  async function createRoom() {
    if (needName()) return;
    await roomCall(() => api('POST', '/api/rooms', { op: 'create', name: nameValue() }));
  }
  async function joinRoom(code) {
    if (needName()) return;
    await roomCall(() => api('POST', '/api/rooms', { op: 'join', code, name: nameValue() }));
  }
  async function roomCall(fn) {
    setModalBusy(true); setModalError('');
    try { await loadTransport(); const resp = await fn(); enter(resp, { keepOpen: false }); if (resp && resp.status === 'playing' && resp.seat === 2) { if (window.gameCue) window.gameCue('welcome'); else if (window.gameSound) window.gameSound('notice'); } }   // the player who just joined hears it too
    catch (e) { console.error('[multiplayer]', e); setModalError(errText(e)); setDiag(diagOf(e)); }
    finally { setModalBusy(false); }
  }
  async function leaveRoom() {
    setModalBusy(true);
    try { await api('POST', '/api/rooms', { op: 'leave', code: MP.code }, 2); } catch (_) { /* leaving locally is enough */ }
    clearSession();
    location.reload();
  }

  async function resumeSavedSession(s) {
    MP.active = true; MP.code = s.code; MP.status = 'connecting';
    document.body.classList.add('mp-online');
    refresh(); updateUI(false);
    for (;;) {
      try {
        await loadTransport();
        const resp = await api('GET', `/api/rooms?code=${encodeURIComponent(s.code)}`);
        enter(resp, { keepOpen: true });
        if (resp && resp.status === 'playing' && window.gameSound) window.gameSound('notice');   // I came back to the room
        return;
      } catch (e) {
        if (e.status === 404 || e.status === 403 || e.status === 410) { sessionLost(e); return; }
        await sleep(3000);
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* UI                                                                  */
  /* ------------------------------------------------------------------ */
  let toastTimer = null;
  function toast(msg, ms) {
    const el = $('mp-toast'); if (!el || !msg) return;
    el.textContent = msg; el.classList.add('mp-on');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove('mp-on'), ms || 3200);
  }
  const nameValue = () => { const v = ($('mp-name').value || '').trim().slice(0, 14); try { localStorage.setItem(NAME_KEY, v); } catch (_) {} return v; };
  const setModalError = (m) => { const e = $('mp-error'); if (e) e.textContent = m || ''; if (!m) setDiag(''); };
  const setDiag = (m) => { const e = $('mp-diag'); if (e) e.textContent = m || ''; };
  const setModalBusy = (b) => { ['mp-create', 'mp-join', 'mp-leave', 'mp-copy'].forEach((id) => { const e = $(id); if (e) e.disabled = b; }); };
  const openModal = () => { $('mp-modal').classList.add('mp-open'); refresh(); };
  const closeModal = () => { $('mp-modal').classList.remove('mp-open'); };

  function buildUI() {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <button id="mp-chip" type="button" aria-live="polite"><span class="mp-dot"></span><span class="mp-chip-text"></span><span class="mp-eyes mp-hidden"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg><b></b></span></button>
      <div id="mp-toast" role="status" aria-live="polite"></div>
      <div id="mp-modal" role="dialog" aria-modal="true" aria-labelledby="mp-title"><div id="mp-card">
        <h2><span id="mp-title">${T.title}</span><button id="mp-close" class="mp-x" type="button" aria-label="close">✕</button></h2>
        <div id="mp-lobby">
          <label for="mp-name">${T.yourName}</label>
          <input id="mp-name" type="text" maxlength="14" autocomplete="off" spellcheck="false" dir="auto">
          <div class="mp-row"><button id="mp-create" class="mp-btn" type="button">${T.create}</button></div>
          <h3>${T.code}</h3>
          <input id="mp-code" class="mp-code-input" type="text" maxlength="12" inputmode="text" autocomplete="off" autocorrect="off" autocapitalize="characters" spellcheck="false" enterkeyhint="go" placeholder="••••••" aria-label="${T.code}">
          <div class="mp-row"><button id="mp-join" class="mp-btn mp-alt" type="button">${T.join}</button></div>
        </div>
        <div id="mp-room" class="mp-hidden">
          <h3>${T.code}</h3>
          <div id="mp-code-show" class="mp-code-display" dir="ltr"></div>
          <div class="mp-row"><button id="mp-copy" class="mp-btn" type="button">${T.copy}</button><button id="mp-share" class="mp-btn mp-alt" type="button">${T.share}</button></div>
          <ul id="mp-players" class="mp-players"></ul>
          <p id="mp-status" class="mp-status"></p>
          <details><summary>${T.moves}</summary><ol id="mp-history" class="mp-history"></ol></details>
          <div class="mp-row"><button id="mp-leave" class="mp-btn mp-danger" type="button">${T.leave}</button></div>
        </div>
        <div id="mp-error" class="mp-error" role="alert"></div>
        <div id="mp-diag" class="mp-diag" dir="ltr"></div>
      </div></div>
      <div id="mp-undo-modal" role="dialog" aria-modal="true"><div id="mp-undo-card" class="mp-undo-card"></div></div>`;
    while (wrap.firstChild) document.body.appendChild(wrap.firstChild);

    try { $('mp-name').value = localStorage.getItem(NAME_KEY) || ''; } catch (_) {}
    $('mp-close').onclick = closeModal;
    $('mp-modal').addEventListener('click', (e) => { if (e.target.id === 'mp-modal') closeModal(); });
    $('mp-chip').onclick = openModal;
    buildWatchDialog();
    const card = $('mp-undo-card');
    card.style.cssText = 'width:min(100%,360px);padding:18px;border-radius:16px;background:#2b3220;color:#f1eed8;border:1px solid rgba(232,197,108,.5);direction:ltr;text-align:center;font-family:system-ui,sans-serif;text-transform:lowercase';
    card.innerHTML = `<p style="margin:0 0 12px;font-weight:700">${T.undoAsk}</p><div class="mp-row" id="mp-undo-row" style="display:flex;gap:8px"></div>`;
    const mk = (txt, accept, color) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = txt; b.style.cssText = `flex:1;min-height:44px;border:0;border-radius:11px;font-weight:800;color:#fff;background:${color};cursor:pointer`; b.onclick = () => { $('mp-undo-modal').classList.remove('mp-open'); send({ type: 'undo_respond', accept }); }; return b; };
    $('mp-undo-row').append(mk(T.yes, true, '#5b7a2c'), mk(T.no, false, '#a33a2f'));
    $('mp-create').onclick = createRoom;
    // Pressing create / join with no name: keep the keyboard and focus exactly where they are (stops the blur -> refocus flicker that moved the box).
    ['mp-create', 'mp-join'].forEach((id) => $(id).addEventListener('mousedown', (e) => {
      const a = document.activeElement;
      if (!($('mp-name').value || '').trim() && a && a.tagName === 'INPUT' && a.closest('#mp-modal')) e.preventDefault();
    }));
    $('mp-name').addEventListener('input', () => { const i = $('mp-name'); if ((i.value || '').trim() && i.classList.contains('mp-need')) { i.classList.remove('mp-need'); i.removeAttribute('aria-invalid'); setModalError(''); } });
    // Room code field. Android keyboards (Gboard, Tecno/Transsion keyboards ...) type through a "composing" word; rewriting the field on
    // every key while a word is composing makes them drop or repeat letters, so the code could not be finished. The field is only
    // cleaned when no word is being composed (and again when composing ends / the field loses focus); the code is also cleaned before it is sent.
    const codeIn = $('mp-code');
    const cleanCode = (v) => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
    const fixCode = () => {
      const v = codeIn.value, c = cleanCode(v);
      if (v !== c) { codeIn.value = c; try { codeIn.setSelectionRange(c.length, c.length); } catch (_) {} }
    };
    $('mp-join').onclick = () => joinRoom(cleanCode(codeIn.value));
    codeIn.addEventListener('input', (e) => { if (e.isComposing) return; fixCode(); });
    codeIn.addEventListener('compositionend', () => setTimeout(fixCode, 0));
    codeIn.addEventListener('blur', fixCode);
    codeIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') joinRoom(cleanCode(codeIn.value)); });
    $('mp-copy').onclick = copyCode;
    $('mp-share').onclick = shareCode;
    let armed = null;
    $('mp-leave').onclick = () => {
      if (!armed) { $('mp-leave').textContent = T.confirmLeave; armed = setTimeout(() => { armed = null; $('mp-leave').textContent = T.leave; }, 4000); return; }
      clearTimeout(armed); leaveRoom();
    };
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeModal(); });
  }

  async function copyCode() {
    const code = MP.code; if (!code) return;
    try { await navigator.clipboard.writeText(code); }
    catch (_) { const t = document.createElement('textarea'); t.value = code; document.body.appendChild(t); t.select(); try { document.execCommand('copy'); } catch (__) {} t.remove(); }
    toast(T.copied);
  }
  function shareCode() {
    const url = location.origin + location.pathname + '?room=' + MP.code;
    const text = 'join my arabic scrabble game – room code: ' + MP.code;
    if (navigator.share) navigator.share({ title: 'arabic scrabble', text, url }).catch(() => {});
    else { try { navigator.clipboard.writeText(text + '\n' + url); toast(T.copied); } catch (_) {} }
  }

  /** Re-renders everything derived from MP state: chip, dialog, names. */
  function refresh() {
    try { window.paintValidation && window.paintValidation(); } catch (_) {}
    try { if (window.MPChat) window.MPChat.refresh(); } catch (_) {}
    try { syncWatchButton(); } catch (_) {}
    const chip = $('mp-chip'); if (!chip) return;
    // ---- what to say about connection ----
    let state = 'wait', text = T.connecting;
    const myConn = !MP.net ? 'offline' : MP.connected === false ? 'reconnecting' : 'online';
    if (MP.active && MP.view) {
      if (myConn === 'offline') { state = 'bad'; text = T.offline; }
      else if (myConn === 'reconnecting') { state = 'wait'; text = T.reconnecting; }
      else if (MP.status === 'waiting') { state = 'wait'; text = T.waiting; }
      else if (MP.status === 'closed') { state = 'bad'; text = T.closed; }
      else if (MP.oppOnline) { state = 'ok'; text = T.oppOn; }
      else { state = Date.now() - MP.oppGoneAt < GRACE_MS && MP.oppSeen ? 'wait' : 'bad'; text = state === 'wait' ? T.oppRecon : (MP.oppSeen ? T.oppLong : T.oppOff); }
    } else if (MP.active) { state = myConn === 'offline' ? 'bad' : 'wait'; text = myConn === 'offline' ? T.offline : T.connecting; }
    chip.dataset.state = state;
    chip.querySelector('.mp-chip-text').textContent = text;
    chip.classList.toggle('mp-compact', state === 'ok' && MP.status === 'playing');   // healthy game: just the green dot
    chip.title = text;
    const eyes = chip.querySelector('.mp-eyes'), showEyes = MP.active && watchOn();
    eyes.classList.toggle('mp-hidden', !showEyes);
    if (showEyes) { eyes.querySelector('b').textContent = String(MP.viewers || 0); chip.title = text + ' · ' + (MP.viewers || 0) + ' watching'; }

    // ---- names on the rack cards (set through .value, never as HTML) ----
    if (MP.active) [1, 2].forEach((n) => { const i = $('player-' + n + '-name'); if (i && !i.matches(':focus')) i.value = MP.names[n] || 'Player ' + n; });

    // ---- dialog ----
    const inRoom = MP.active && MP.code && MP.seat;
    $('mp-lobby').classList.toggle('mp-hidden', !!inRoom);
    $('mp-room').classList.toggle('mp-hidden', !inRoom);
    if (!inRoom) return;
    $('mp-code-show').textContent = MP.code;
    const opp = MP.seat === 1 ? 2 : 1;
    const ul = $('mp-players'); ul.innerHTML = '';
    [1, 2].forEach((seat) => {
      const li = document.createElement('li');
      let on = '0';
      if (seat === MP.seat) on = myConn === 'online' ? '1' : myConn === 'reconnecting' ? 'w' : '0';
      else on = MP.seated < 2 ? 'w' : MP.oppOnline ? '1' : '0';
      li.dataset.on = on;
      li.innerHTML = '<span class="mp-dot"></span><span class="mp-pname"></span>';
      li.querySelector('.mp-pname').textContent = `${T.player} ${seat} – ${MP.names[seat] || ''}${seat === MP.seat ? ' (' + T.you + ')' : ''}`;
      ul.appendChild(li);
    });
    $('mp-status').textContent = MP.seated < 2 ? T.waiting : text;
    const hist = $('mp-history'); hist.innerHTML = '';
    ((MP.view && MP.view.history) || []).slice(-25).reverse().forEach((h) => {
      const li = document.createElement('li');
      const who = MP.names[h.seat] || '';
      li.textContent = h.type === 'move' ? `${who}: ${(h.words || []).join(', ')} (+${h.score})` : h.type === 'pass' ? `${who}: ${T.pass}` : h.type === 'swap' ? `${who}: ${T.swap} ${h.count}` : h.type === 'undo' ? `${who}: ${T.undone}` : T.ended;
      hist.appendChild(li);
    });
  }

  /* ------------------------------------------------------------------ */
  /* Watch link: either player switches it on, anyone with the link can watch */
  /* (read-only: board, scores, clocks; never a rack, never the bag)     */
  /* ------------------------------------------------------------------ */
  const canShare = () => MP.active && !!MP.seat && MP.status === 'playing' && !!MP.view;
  const watchUrl = () => location.origin + location.pathname + '?watch=' + MP.code;
  const watchOn = () => !!(MP.view && MP.view.watch);

  function paintWatchDialog() {
    const m = $('mp-watch-modal'); if (!m) return;
    if (!canShare()) { m.classList.remove('mp-open'); return; }
    const on = watchOn();
    const sw = $('mp-watch-switch'); sw.setAttribute('aria-checked', on ? 'true' : 'false'); sw.classList.toggle('mp-on', on);
    $('mp-watch-linkbox').classList.toggle('mp-hidden', !on);
    $('mp-watch-url').textContent = on ? watchUrl() : '';
    if (!MP.watchMsg) $('mp-watch-foot').textContent = on ? T.watchFootOn : T.watchFootOff;
  }
  /** The hidden real button is what the round-menu circle presses: it exists for both players of a live online game. */
  function syncWatchButton() {
    const b = $('watch-link-button'); if (!b) return;
    if (canShare()) b.style.removeProperty('display'); else b.style.setProperty('display', 'none', 'important');
    paintWatchDialog();
  }
  function buildWatchDialog() {
    const wrap = document.createElement('div');
    wrap.innerHTML = `
      <div id="mp-watch-modal" role="dialog" aria-modal="true" aria-labelledby="mp-watch-title"><div id="mp-watch-card">
        <h2><span id="mp-watch-title">${T.watchTitle}</span><button id="mp-watch-close" class="mp-x" type="button" aria-label="close">✕</button></h2>
        <p class="mp-wnote">${T.watchNote}</p>
        <button id="mp-watch-switch" class="mp-wswitch" type="button" role="switch" aria-checked="false"><span>${T.watching}</span><span class="mp-wtrack"><span class="mp-wknob"></span></span></button>
        <div id="mp-watch-linkbox" class="mp-hidden">
          <div id="mp-watch-url" class="mp-wurl" dir="ltr"></div>
          <div class="mp-row"><button id="mp-watch-copy" class="mp-btn" type="button">${T.watchCopy}</button><button id="mp-watch-share" class="mp-btn mp-alt" type="button">${T.share}</button></div>
        </div>
        <p id="mp-watch-foot" class="mp-wfoot"></p>
      </div></div>`;
    while (wrap.firstChild) document.body.appendChild(wrap.firstChild);
    const close = () => $('mp-watch-modal').classList.remove('mp-open');
    $('mp-watch-close').onclick = close;
    $('mp-watch-modal').addEventListener('click', (e) => { if (e.target.id === 'mp-watch-modal') close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    const say = (txt) => { MP.watchMsg = true; $('mp-watch-foot').textContent = txt; setTimeout(() => { MP.watchMsg = false; paintWatchDialog(); }, 2200); };
    $('mp-watch-switch').onclick = async () => {
      if (!canShare() || MP.busy) return;
      const ok = await send({ type: 'set_watch', on: !watchOn() }, true);
      if (!ok) say(T.watchFail);
      paintWatchDialog();
    };
    $('mp-watch-copy').onclick = async () => {
      if (!canShare() || !watchOn()) return;
      const url = watchUrl();
      try { await navigator.clipboard.writeText(url); }
      catch (_) { const t = document.createElement('textarea'); t.value = url; document.body.appendChild(t); t.select(); try { document.execCommand('copy'); } catch (__) {} t.remove(); }
      say(T.watchCopied);
    };
    $('mp-watch-share').onclick = () => {
      if (!canShare() || !watchOn()) return;
      const url = watchUrl(), text = 'watch my arabic scrabble game live';
      if (navigator.share) navigator.share({ title: 'arabic scrabble', text, url }).catch(() => {});
      else { try { navigator.clipboard.writeText(text + '\n' + url); say(T.watchCopied); } catch (_) {} }
    };
    const real = $('watch-link-button');
    if (real) real.addEventListener('click', () => { if (canShare()) { paintWatchDialog(); $('mp-watch-modal').classList.add('mp-open'); } });
  }

  /* ---------------- the watcher's screen (opened with ?watch=CODE) ---------------- */
  const BOARD_LAYOUT = [   // same table as engine.js: 0 plain, 1 double letter, 2 triple letter, 3 double word, 4 triple word, 5 centre
    [4,0,0,1,0,0,0,4,0,0,0,1,0,0,4],[0,3,0,0,0,2,0,0,0,2,0,0,0,3,0],[0,0,3,0,0,0,1,0,1,0,0,0,3,0,0],[1,0,0,3,0,0,0,1,0,0,0,3,0,0,1],
    [0,0,0,0,3,0,0,0,0,0,3,0,0,0,0],[0,2,0,0,0,2,0,0,0,2,0,0,0,2,0],[0,0,1,0,0,0,1,0,1,0,0,0,1,0,0],[4,0,0,1,0,0,0,5,0,0,0,1,0,0,4],
    [0,0,1,0,0,0,1,0,1,0,0,0,1,0,0],[0,2,0,0,0,2,0,0,0,2,0,0,0,2,0],[0,0,0,0,3,0,0,0,0,0,3,0,0,0,0],[1,0,0,3,0,0,0,1,0,0,0,3,0,0,1],
    [0,0,3,0,0,0,1,0,1,0,0,0,3,0,0],[0,3,0,0,0,2,0,0,0,2,0,0,0,3,0],[4,0,0,1,0,0,0,4,0,0,0,1,0,0,4]];
  const REASONS = { rack_empty: 'a player used all their tiles', passes: 'six turns in a row without points', time_expired: 'a player ran out of time', surrender: 'a player surrendered' };

  function startWatcher(code) {
    document.documentElement.classList.add('mp-watching');
    document.body.classList.remove('td-on');   // the game's own 3D belongs to the game screen; this page has its own
    const root = document.createElement('div'); root.id = 'mp-watch'; root.setAttribute('role', 'main');
    root.innerHTML = `
      <div class="mw-wrap">
        <div class="mw-top"><span class="mw-title">${T.watchingRoom} <b id="mw-code" dir="ltr"></b></span><span class="mw-badge mw-hidden" id="mw-viewers"></span><span class="mw-badge" id="mw-badge">${T.connecting}</span></div>
        <div id="mw-msg" class="mw-msg mw-hidden" role="status"></div>
        <div id="mw-game">
          <div class="mw-players">
            <div class="mw-p" id="mw-p1"><div class="mw-name"></div><div class="mw-score">0</div><div class="mw-clock"></div></div>
            <div class="mw-p" id="mw-p2"><div class="mw-name"></div><div class="mw-score">0</div><div class="mw-clock"></div></div>
          </div>
          <div id="mw-boardhost"></div>
          <p class="mw-last" id="mw-last" dir="auto"></p>
          <p class="mw-info" id="mw-info"></p>
          <div class="mw-note">${T.watchOnly}</div>
        </div>
        <div class="mw-foot"><button id="mw-theme" type="button"></button><button id="mw-water" type="button"></button><button id="mw-3d" type="button"></button><button id="mw-sound" type="button"></button><button id="mw-leave" type="button">${T.watchLeave}</button></div>
      </div>`;
    document.body.appendChild(root);
    const q = (id) => document.getElementById(id);
    q('mw-code').textContent = code;

    // The board is built from the game's own markup (same squares, Arabic labels and tile look), so every theme styles it exactly like the real board.
    // It deliberately has the same id as the game's board: the game's theme styles are written for #game-board. (The real board stays hidden under this screen.)
    const MULT = { 0: ['sq-normal', ''], 1: ['sq-dl', 'حرف ×٢'], 2: ['sq-tl', 'حرف ×٣'], 3: ['sq-dw', 'كلمة ×٢'], 4: ['sq-tw', 'كلمة ×٣'], 5: ['sq-star', ''] };
    const board = document.createElement('div'); board.id = 'game-board'; board.className = 'board my-2'; board.setAttribute('aria-label', 'game board');
    const cells = [];
    for (let r = 0; r < 15; r++) for (let c = 0; c < 15; c++) {
      const [cls, label] = MULT[BOARD_LAYOUT[r][c]];
      const d = document.createElement('div'); d.className = 'square ' + cls + ' relative'; d.dataset.r = r; d.dataset.c = c; d.dataset.sig = '';
      if (label) d.innerHTML = '<span class="square-text">' + label + '</span>';
      d._base = d.innerHTML; board.appendChild(d); cells.push(d);
    }
    q('mw-boardhost').appendChild(board);
    // the same letter / score / label sizes the game sets on its own board (so the letters are exactly the size they have in the game)
    const syncMetrics = () => {
      try {
        const cs = getComputedStyle(board);
        const cell = Math.max(0, (board.offsetWidth - ((parseFloat(cs.borderLeftWidth) || 0) + (parseFloat(cs.borderRightWidth) || 0))) / 15);
        if (!Number.isFinite(cell) || cell <= 0) return;
        const cl = (v, lo, hi) => Math.min(hi, Math.max(lo, v)), px = (v) => Math.round(v) + 'px';   // whole pixels, exactly like the game
        board.style.setProperty('--board-tile-letter-size', px(cl(cell * 0.56, 5, 400)));
        board.style.setProperty('--board-tile-score-size', px(cl(cell * 0.2, 4, 200)));
        board.style.setProperty('--board-square-label-size', px(cl(cell * 0.16, 3, 100)));
        board.classList.toggle('compact-board-tiles', cell < 23);
      } catch (_) {}
    };
    syncMetrics(); window.addEventListener('resize', syncMetrics); window.addEventListener('mw-board', syncMetrics); window.addEventListener('load', syncMetrics); setTimeout(syncMetrics, 300);
    try { new ResizeObserver(syncMetrics).observe(board); } catch (_) {}
    // colours follow the theme the game is using on this device
    const syncTheme = () => {
      try {
        let cs = getComputedStyle(document.body);
        const clear = (v) => !v || v === 'rgba(0, 0, 0, 0)' || v === 'transparent';
        if (clear(cs.backgroundColor) && cs.backgroundImage === 'none') cs = getComputedStyle(document.documentElement);
        const st = root.style;
        st.backgroundColor = clear(cs.backgroundColor) ? '' : cs.backgroundColor; st.backgroundImage = cs.backgroundImage === 'none' ? '' : cs.backgroundImage;
        st.backgroundSize = cs.backgroundSize; st.backgroundPosition = cs.backgroundPosition; st.backgroundRepeat = cs.backgroundRepeat;
        st.color = getComputedStyle(document.body).color;
      } catch (_) {}
    };
    syncTheme(); window.addEventListener('load', syncTheme); setTimeout(syncTheme, 600);
    try { new MutationObserver(syncTheme).observe(document.body, { attributes: true, attributeFilter: ['class'] }); } catch (_) {}
    const W = { version: -1, view: null, names: { 1: 'player 1', 2: 'player 2' }, skew: 0, lastEvent: 0, seen: false, timer: 0, stopped: false, rt: false, polling: false, again: false, ghost: null };

    const setMsg = (txt, badge) => { root.classList.toggle('mw-nogame', !!txt); const m = q('mw-msg'); m.textContent = txt || ''; m.classList.toggle('mw-hidden', !txt); q('mw-game').classList.toggle('mw-hidden', !!txt); if (badge) q('mw-badge').textContent = badge; };
    const mmss = (s) => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');

    function tick() {
      const v = W.view; if (!v) return;
      const t = Date.now() + W.skew;
      const running = v.started && !v.paused && !v.ended && !v.noClock && v.turnStartedAt != null;
      const el = running ? Math.max(0, t - v.turnStartedAt) : 0;
      [1, 2].forEach((s) => {
        const rem = Math.max(0, Math.ceil((v.clocks[s] - (running && v.current === s ? el : 0)) / 1000));
        q('mw-p' + s).querySelector('.mw-clock').textContent = v.noClock ? T.noClock : mmss(rem);
      });
    }
    setInterval(tick, 500);

    function render() {
      const v = W.view; if (!v) return;
      [1, 2].forEach((s) => {
        const p = q('mw-p' + s);
        p.querySelector('.mw-name').textContent = W.names[s] || ('player ' + s);
        p.querySelector('.mw-score').textContent = String(v.scores[s]);
        p.classList.toggle('mw-turn', !v.ended && v.current === s);
      });
      const sig = new Array(225).fill('');
      v.board.forEach((t) => { sig[t.r * 15 + t.c] = t.letter + '|' + (t.isBlank ? 0 : t.value); });
      const lw = new Set(Array.isArray(v.lastWord) ? v.lastWord.map(([r, c]) => r * 15 + c) : []);
      for (let i = 0; i < 225; i++) {
        const d = cells[i];
        if (d.dataset.sig !== sig[i]) {
          d.dataset.sig = sig[i];
          if (sig[i]) {
            const k = sig[i].lastIndexOf('|'), l = sig[i].slice(0, k), val = sig[i].slice(k + 1);
            d.classList.add('has-tile');
            d.innerHTML = '<div class="tile"><div class="tile-content"><span class="tile-letter"></span><span class="tile-score"></span></div></div>';
            d.querySelector('.tile-letter').textContent = l === ' ' ? '' : l; d.querySelector('.tile-score').textContent = val;
          } else { d.classList.remove('has-tile'); d.innerHTML = d._base; }
        }
        const ring = d.querySelector('.mw-ring'), want = lw.has(i) && !!sig[i];
        if (want && !ring) { const e = document.createElement('i'); e.className = 'mw-ring'; d.appendChild(e); }
        else if (!want && ring) ring.remove();
      }
      root._lastWord = Array.isArray(v.lastWord) ? v.lastWord.map(([r, c]) => ({ r, c })) : null;
      if (root._like3d) root._like3d();
      // what happened last
      const h = Array.isArray(v.history) && v.history.length ? v.history[v.history.length - 1] : null;
      const who = (s) => W.names[s] || ('player ' + s);
      let last = T.noWords;
      if (h) {
        if (h.type === 'move') last = who(h.seat) + ' ' + T.played + ' \u2068' + (h.words || []).join(' · ') + '\u2069 (+' + h.score + ')';   // the isolate keeps the Arabic word from flipping the text around it
        else if (h.type === 'pass') last = who(h.seat) + ' ' + T.passed;
        else if (h.type === 'swap') last = who(h.seat) + ' ' + T.swapped;
        else if (h.type === 'undo') last = who(h.seat) + ' ' + T.undone;
        else if (h.type === 'end') last = T.gameOver;
      }
      q('mw-last').textContent = last;
      const bits = [T.bag + ': ' + v.bagCount];
      if (v.paused && !v.ended) bits.push(T.paused);
      if (v.quran) bits.push(T.quranMode);
      if (v.turnLimit) bits.push('1 minute turns');
      if (v.validation === false) bits.push(T.checkOff);
      if (v.ended) {
        const r = v.result || {};
        bits.push(T.gameOver + (r.reason ? ' – ' + (REASONS[r.reason] || r.reason) : ''));
        bits.push(r.winner ? (W.names[r.winner] || 'player ' + r.winner) + ' ' + T.won : T.tie);
      }
      q('mw-info').textContent = bits.join(' · ');
      q('mw-badge').textContent = v.ended ? T.gameOver : v.paused ? T.paused : (W.status === 'closed' ? T.roomClosed : T.live);
      tick();
    }

    function sounds(v) {
      const ev = v.event; if (!ev) return;
      if (!W.seen) { W.lastEvent = ev.no; return; }
      if (ev.no <= W.lastEvent) return;
      W.lastEvent = ev.no;
      if (!window.gameSound) return;
      if (ev.type === 'move') window.gameSound('word', Array.isArray(v.lastWord) ? v.lastWord.length : 4);
      else if (ev.type === 'undo') window.gameSound('undo');
      else if (ev.type === 'pass' || ev.type === 'swap') window.gameSound('notice');
    }

    // ghost tiles: what the player on turn is placing right now, drawn like the opponent's ghost tiles in the game
    const GHOST = '<div class="tile"><div class="tile-content"><span class="tile-letter"></span><span class="tile-score"></span></div></div>';
    const clearGhosts = () => { cells.forEach((d) => { if (d._ghost) { d._ghost = false; d.classList.remove('has-tile', 'mp-draft'); d.innerHTML = d._base; } }); W.ghost = null; };
    const paintGhosts = (tiles) => {
      clearGhosts();
      tiles.forEach(({ r, c, l, v }) => {
        const d = cells[r * 15 + c]; if (!d || d.dataset.sig) return;
        d._ghost = true; d.classList.add('has-tile', 'mp-draft'); d.innerHTML = GHOST;
        d.querySelector('.tile-letter').textContent = l === ' ' ? '' : l; d.querySelector('.tile-score').textContent = l ? String(v) : '';
      });
      W.ghost = tiles;
    };
    function onDraft(p) {
      const v = W.view;
      if (!v || v.ended || v.paused || !p || p.game !== v.game || p.turnNo !== v.turnNo || p.seat !== v.current || !Array.isArray(p.tiles)) return;   // only the player on turn can be arranging
      const tiles = [];
      for (const t of p.tiles.slice(0, 7)) if (t && Number.isInteger(t.r) && Number.isInteger(t.c) && t.r >= 0 && t.r < 15 && t.c >= 0 && t.c < 15) {
        const ok = typeof t.l === 'string' && ALLOWED_LETTERS().has(t.l) && Number.isInteger(t.v) && t.v >= 0 && t.v <= 10;
        tiles.push({ r: t.r, c: t.c, l: ok ? t.l : '', v: ok ? t.v : 0 });
      }
      paintGhosts(tiles);
    }
    function onPing(p) { if (p && Number(p.v) > W.version) { clearTimeout(W.timer); poll(); } }   // a move (or the host switching watching off) happened: fetch it right now

    const next = (ms) => { if (!W.stopped) { clearTimeout(W.timer); W.timer = setTimeout(poll, document.hidden ? Math.max(ms, 10000) : ms); } };
    async function poll() {
      if (W.polling) { W.again = true; return; }
      W.polling = true;
      let delay = W.rt ? 5000 : 1000;   // live channel connected: it tells us instantly, the timer is only a safety net; otherwise ask every second
      try {
        const res = await fetch('/api/rooms?code=' + encodeURIComponent(code) + '&watch=1&since=' + W.version, { cache: 'no-store' });
        let data = null; try { data = await res.json(); } catch (_) {}
        if (res.ok && data) {
          if (data.serverNow) W.skew = data.serverNow - Date.now();
          W.status = data.status || W.status;
          if (!data.unchanged && data.view) {
            W.version = data.version; W.names = data.names || W.names; W.view = data.view;
            setMsg('');
            sounds(data.view); W.seen = true;
            clearGhosts();   // a new position arrived: the ghosts are over
            render();
          } else if (W.view) { setMsg(''); render(); }
        } else {
          const e = data && data.error;
          if (e === 'watch_off') { clearGhosts(); W.version = -1; W.view = null; W.seen = false; setMsg(T.watchOffMsg, T.waiting2); delay = 5000; }
          else if (e === 'room_not_found') { setMsg(T.watchNotFound, T.notFound); W.stopped = true; }
          else if (e === 'room_expired') { setMsg(T.watchExpired, T.roomClosed); W.stopped = true; }
          else { q('mw-badge').textContent = T.reconnecting; delay = 4000; }
        }
      } catch (_) { q('mw-badge').textContent = T.reconnecting; delay = 4000; }
      W.polling = false;
      if (W.again) { W.again = false; poll(); return; }
      next(delay);
    }
    // live channel (Supabase Realtime, public read-only): pings and ghost tiles arrive instantly. If it cannot connect, the page simply keeps asking every second.
    (async () => {
      try {
        const res = await fetch('/api/config', { cache: 'no-store' }); const cfg = await res.json();
        if (!cfg || cfg.mode !== 'supabase' || !cfg.url || !cfg.anonKey) return;
        if (!window.supabase) await loadScript('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/dist/umd/supabase.min.js');
        const sb = window.supabase.createClient(cfg.url, cfg.anonKey, { auth: { persistSession: false, autoRefreshToken: false, storageKey: 'arabicScrabble.watch.auth' }, realtime: { params: { eventsPerSecond: 20 } } });
        let me = '';
        try { me = sessionStorage.getItem('arabicScrabble.watch.id') || ''; } catch (_) {}
        if (!me) { me = 'w-' + Math.random().toString(36).slice(2, 10); try { sessionStorage.setItem('arabicScrabble.watch.id', me); } catch (_) {} }
        const ch = sb.channel('watch:' + code, { config: { private: false, broadcast: { self: false }, presence: { key: me } } });
        const paintViewers = () => { const n = viewerCount(ch), el = q('mw-viewers'); el.textContent = n + ' watching'; el.classList.toggle('mw-hidden', !n); };
        ch.on('presence', { event: 'sync' }, paintViewers);
        ch.on('broadcast', { event: 'ping' }, (m) => onPing((m && m.payload) || {}))
          .on('broadcast', { event: 'draft' }, (m) => onDraft((m && m.payload) || {}))
          .subscribe((status) => { const ok = status === 'SUBSCRIBED'; if (ok) { try { ch.track({ at: Date.now() }); } catch (_) {} } if (ok !== W.rt) { W.rt = ok; if (ok && !W.stopped) { clearTimeout(W.timer); poll(); } } });
      } catch (_) { W.rt = false; }
    })();
    document.addEventListener('visibilitychange', () => { if (!document.hidden && !W.stopped) { clearTimeout(W.timer); poll(); } });
    window.addEventListener('online', () => { if (!W.stopped) { clearTimeout(W.timer); poll(); } });

    const paintSound = () => { q('mw-sound').textContent = (window.gameSoundEnabled && window.gameSoundEnabled()) ? T.soundOn : T.soundOff; };
    q('mw-sound').onclick = () => { const b = $('sound-toggle-button'); if (b) b.click(); paintSound(); };
    q('mw-leave').onclick = () => { location.href = location.pathname; };
    paintSound();

    // a watcher picks the theme and switches the pond (animation + its water sound) on or off, right here; the choice is kept on this device like in the game
    const THEME_NAMES = { light: 'army', pop: 'water', andalus: 'andalusian', heavenhell: 'HEAVEN & HELL' };
    const paintTheme = () => { const P = window.__themePick; q('mw-theme').textContent = 'theme: ' + (P ? (THEME_NAMES[P.cur()] || P.cur()) : '–'); };
    const paintWater = () => { q('mw-water').textContent = 'pond: ' + (document.body.classList.contains('water-on') ? 'on' : 'off'); };
    q('mw-theme').onclick = () => {
      const P = window.__themePick; if (!P || !P.list.length) return;
      P.set(P.list[(P.list.indexOf(P.cur()) + 1) % P.list.length]);     // next theme; leaving the hidden circle theme starts again at the first one
      paintTheme(); setTimeout(() => { paintTheme(); syncTheme(); }, 60);
    };
    q('mw-water').onclick = () => { const b = $('water-toggle-button'); if (b) b.click(); setTimeout(paintWater, 80); };
    paintTheme(); paintWater();
    watch3d(root, board, q('mw-boardhost'), q('mw-3d'));
    try { new MutationObserver(() => { paintTheme(); paintWater(); }).observe(document.body, { attributes: true, attributeFilter: ['class'] }); } catch (_) {}

    if (code.length !== 6) { setMsg(T.watchBadLink, T.notFound); W.stopped = true; return; }
    poll();
  }

  /** 3D for the watch page: the board lies on a wooden table. Drag to turn and tilt; pinch or wheel to zoom; two fingers also move it.
   *  The camera glides towards where the fingers ask. In 3D the board is always laid out at one fixed size (BASE) and only shrunk or grown
   *  as a picture, so letters and points never move on their tiles, whatever the screen, its direction or the zoom. */
  function watch3d(root, board, host, button) {
    const KEY = 'arabicScrabble.watch.3d', HOME = { rx: 40, rz: 0, s: 1, x: 0, y: 0 }, KEYS = ['rx', 'rz', 's', 'x', 'y'];
    let BASE = 600, on = false, want = Object.assign({}, HOME), cur = Object.assign({}, HOME), frame = 0, then = 0, size = 0, lift = 0, mid = { x: 0, y: 0 };
    try { on = localStorage.getItem(KEY) !== '0'; } catch (_) {}   // 3D is the way this page opens
    const table = document.createElement('div'); table.className = 'mw-table'; table.setAttribute('aria-hidden', 'true'); host.insertBefore(table, board);
    const foot = button.parentNode, home = document.createElement('button'); home.id = 'mw-home'; home.type = 'button'; home.textContent = 'reset view'; foot.insertBefore(home, foot.firstChild);
    // full screen: real full screen where the browser has it; iPhone browsers do not let a page do it, so say how to hide the bars there
    const full = document.createElement('button'); full.id = 'mw-full'; full.type = 'button'; foot.insertBefore(full, foot.lastElementChild);
    const doc = document.documentElement, isFull = () => !!(document.fullscreenElement || document.webkitFullscreenElement);
    const paintFull = () => { full.textContent = isFull() ? 'exit full screen' : 'full screen'; full.title = full.textContent; full.setAttribute('aria-label', full.textContent); };
    const hint = () => {
      let h = root.querySelector('.mw-hint'); if (h) h.remove();
      h = document.createElement('div'); h.className = 'mw-hint'; h.setAttribute('role', 'status');
      h.textContent = 'this browser does not let a page go full screen. on iphone: tap aA or ⋯ in the address bar, then hide toolbar';
      h.onclick = () => h.remove(); root.appendChild(h); setTimeout(() => h.remove(), 9000);
    };
    full.onclick = () => {
      try {
        const out = isFull(), fn = out ? (document.exitFullscreen || document.webkitExitFullscreen) : (doc.requestFullscreen || doc.webkitRequestFullscreen || doc.webkitRequestFullScreen);
        if (!fn) return hint();
        const p = fn.call(out ? document : doc, out ? undefined : { navigationUI: 'hide' });
        if (p && p.catch) p.catch(hint);
      } catch (_) { hint(); }
    };
    ['fullscreenchange', 'webkitfullscreenchange'].forEach((t) => document.addEventListener(t, paintFull));
    paintFull();
    const live = () => on && !root.classList.contains('mw-nogame');
    const clamp = (o) => {
      o.rx = Math.max(0, Math.min(60, o.rx)); o.s = Math.max(0.7, Math.min(3, o.s));
      const lim = size * o.s / 2; o.x = Math.max(-lim, Math.min(lim, o.x)); o.y = Math.max(-lim, Math.min(lim, o.y));
    };
    // zoom and move come before the perspective: the picture only gets bigger or slides, its shape never warps
    const camera = (o) => 'translate(' + o.x.toFixed(2) + 'px,' + o.y.toFixed(2) + 'px) scale(' + o.s.toFixed(4) + ') perspective(1400px) rotateX(' + o.rx.toFixed(2) + 'deg) rotateZ(' + o.rz.toFixed(2) + 'deg)';
    const draw = () => { const t = camera(cur), k = (size / BASE).toFixed(5); board.style.setProperty('transform', t + ' scale3d(' + k + ',' + k + ',' + k + ')', 'important'); table.style.transform = t + ' translateZ(-16px)'; };
    const step = (now) => {
      const k = 1 - Math.exp(-Math.max(1, Math.min(50, now - then)) / (pts.size ? 30 : 110)); then = now;
      let far = 0;
      KEYS.forEach((n) => { const d = want[n] - cur[n]; cur[n] += d * k; far = Math.max(far, Math.abs(n === 's' ? d * 500 : d)); });
      if (far < 0.15) Object.assign(cur, want);
      draw();
      if (far >= 0.15 || pts.size) frame = requestAnimationFrame(step);
      else { frame = 0; rest = setTimeout(() => host.removeAttribute('data-moving'), 160); }
    };
    let rest = 0;
    const go = () => { clamp(want); clearTimeout(rest); host.setAttribute('data-moving', ''); if (!frame) { then = performance.now(); frame = requestAnimationFrame(step); } };
    const box = (el, x, y, w, h) => { el.style.setProperty('left', x + 'px', 'important'); el.style.setProperty('top', y + 'px', 'important'); el.style.setProperty('width', w + 'px', 'important'); el.style.setProperty('height', h + 'px', 'important'); };
    /* the board is sized so that the whole table, seen from the home view, just fits the free space */
    const fit = () => {
      if (!live()) return;
      const W = host.clientWidth, H = host.clientHeight; if (!W || !H) return;
      const before = size; size = Math.min(W, H);
      // the board is laid out as wide as the game's own board on this device (the same whichever way it is held): same thickness, same tiles
      BASE = Math.max(360, Math.min(700, Math.min(window.innerWidth, window.innerHeight) - 10));
      for (let i = 0; i < 4; i++) {
        const pad = size * 0.08, x = (W - size) / 2, y = (H - size) / 2;
        box(table, x - pad, y - pad, size + 2 * pad, size + 2 * pad);
        table.style.transform = camera(HOME) + ' translateZ(-16px)';
        const r = table.getBoundingClientRect(); if (!r.width) break;
        const f = Math.min(W / r.width, H / r.height) * 0.97;
        if (Math.abs(f - 1) < 0.01) break;
        size = Math.floor(size * f);
      }
      // perspective makes the near half look bigger than the far half: slide the scene so what is seen sits in the middle
      if (before) [want, cur].forEach((o) => { o.x *= size / before; o.y *= size / before; });
      const x = (W - size) / 2, pad = size * 0.08;
      table.style.transform = camera(HOME) + ' translateZ(-16px)';
      const r = table.getBoundingClientRect(), o = host.getBoundingClientRect();
      lift = (o.top + H / 2) - (r.top + r.height / 2);
      const y = (H - size) / 2 + lift;
      box(board, (W - BASE) / 2, (H - BASE) / 2 + lift, BASE, BASE); box(table, x - pad, y - pad, size + 2 * pad, size + 2 * pad);
      draw();
      window.dispatchEvent(new Event('mw-board'));
    };
    /* the dock wears the colours the theme gives the game's own menu button and player card */
    const dress = () => {
      const fab = $('menu-fab-button'), card = $('player-1-area'); if (!fab || !card) return;
      const f = getComputedStyle(fab), c = getComputedStyle(card);
      const paint = (cs) => (cs.backgroundImage !== 'none' ? cs.backgroundImage : cs.backgroundColor);
      foot.style.setProperty('--dk-bg', paint(c)); foot.style.setProperty('--dk-btn', paint(f)); foot.style.setProperty('--dk-ink', f.color); foot.style.setProperty('--dk-line', f.borderTopColor);
    };
    const marks = () => Array.from(foot.children).forEach((b) => { const t = b.textContent; b.title = t; b.setAttribute('aria-label', t); b.toggleAttribute('data-off', /off$/.test(t)); });
    new MutationObserver(marks).observe(foot, { childList: true, subtree: true, characterData: true });
    /* The board's look in 3D is not written here: the game's own 3D rules are read from the page and applied to this board as well. */
    let borrowed = false, settle = 0;
    const borrow = () => {
      if (borrowed) return;
      const split = (sel) => { const out = []; let depth = 0, from = 0; for (let i = 0; i < sel.length; i++) { const c = sel[i]; if (c === '(') depth++; else if (c === ')') depth--; else if (c === ',' && !depth) { out.push(sel.slice(from, i)); from = i + 1; } } out.push(sel.slice(from)); return out; };
      let css = '';
      const read = (rules) => Array.from(rules || []).forEach((r) => {
        if (r.selectorText) {
          if (r.selectorText.indexOf('body.td-on') < 0) return;
          const parts = split(r.selectorText).filter((p) => p.indexOf('body.td-on') >= 0 && p.indexOf('#game-board') >= 0 && p.indexOf('.td-seat') < 0);
          if (parts.length) css += parts.map((p) => p.trim().replace('body.td-on', 'body').replace('#game-board', '#mp-watch.mw-3d #game-board')).join(',') + '{' + r.style.cssText + '}\n';
        } else if (r.media && r.cssRules) { const before = css; css = ''; read(r.cssRules); css = before + (css ? '@media ' + r.media.mediaText + '{' + css + '}\n' : ''); }
      });
      Array.from(document.styleSheets).forEach((sheet) => { try { read(sheet.cssRules); } catch (_) {} });   // a sheet from another site cannot be read, and holds none of these
      if (!css) return;
      const el = document.createElement('style'); el.id = 'mw-borrowed-3d'; el.textContent = css; document.head.appendChild(el); borrowed = true;
    };
    const likeTheGame = () => {
      if (!live()) return;
      if (window.__tdEdges) window.__tdEdges(board);                                                       // side walls and their colours
      if (window.__tdFaces) window.__tdFaces(board, document.querySelector('#rack-1 .tile:not(.tile-hidden)'));   // letter and point as on a rack tile
      if (window.setLastWord) window.setLastWord(root._lastWord || null, false);
    };
    root._like3d = likeTheGame;
    const set = () => {
      root.classList.toggle('mw-3d', on); button.textContent = '3D: ' + (on ? 'on' : 'off');
      marks();
      if (!on) {
        cancelAnimationFrame(frame); frame = 0;
        ['transform', 'left', 'top', 'width', 'height'].forEach((n) => board.style.removeProperty(n));
        board.querySelectorAll(':scope > .td-side, :scope > .last-word-outline').forEach((n) => n.remove());
        board.querySelectorAll('.square.lw-tile').forEach((n) => n.classList.remove('lw-tile'));
        window.dispatchEvent(new Event('mw-board')); return;
      }
      borrow(); dress(); fit(); likeTheGame();
      clearTimeout(settle); settle = setTimeout(likeTheGame, 500);   // colours and letter sizes once more, when the theme has settled
    };
    button.onclick = () => { on = !on; want = Object.assign({}, HOME); cur = Object.assign({}, HOME); try { localStorage.setItem(KEY, on ? '1' : '0'); } catch (_) {} set(); };
    home.onclick = () => { want = Object.assign({}, HOME, { rz: Math.round(cur.rz / 360) * 360 }); go(); };
    let due = 0;
    const later = () => { clearTimeout(due); due = setTimeout(set, 120); };
    new MutationObserver(later).observe(document.body, { attributes: true, attributeFilter: ['class'] });
    new MutationObserver(later).observe(root, { attributes: true, attributeFilter: ['class'] });   // the game screen appearing or going away
    try { new ResizeObserver(() => fit()).observe(host); } catch (_) { window.addEventListener('resize', fit); }

    const pts = new Map(); let last = null, tap = 0;
    const pair = () => { const [a, b] = Array.from(pts.values()); return { d: Math.hypot(b.x - a.x, b.y - a.y) || 1, a: Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
    let fling = { x: 0, y: 0, t: 0 }, two = false;   // speed of the last one-finger move; whether this touch has been a two-finger one
    const centre = () => { const r = host.getBoundingClientRect(); mid = { x: r.left + r.width / 2, y: r.top + r.height / 2 + lift }; };
    // zoom towards the point under the fingers (or the mouse): that point stays where it is
    const zoom = (f, px, py) => { const s = Math.max(0.7, Math.min(3, want.s * f)), r = s / want.s; want.x = px - mid.x - (px - mid.x - want.x) * r; want.y = py - mid.y - (py - mid.y - want.y) * r; want.s = s; if (s <= 1) { want.x *= 0.8; want.y *= 0.8; } };
    host.addEventListener('pointerdown', (e) => {
      if (!live()) return;
      try { host.setPointerCapture(e.pointerId); } catch (_) {}
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); centre();
      Object.assign(want, cur); fling = { x: 0, y: 0, t: 0 };   // a finger put down stops the glide where it is
      if (pts.size === 1) two = false; else two = true;
      if (pts.size === 2) last = pair();
      if (pts.size === 1) { const now = Date.now(); if (now - tap < 300) home.onclick(); tap = now; }
    });
    host.addEventListener('pointermove', (e) => {
      const p = pts.get(e.pointerId); if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y; p.x = e.clientX; p.y = e.clientY;
      if (Math.abs(dx) + Math.abs(dy) > 2) tap = 0;
      if (pts.size === 1 && !two) {
        want.rz -= dx * 0.35; want.rx -= dy * 0.25;
        const now = performance.now(), dt = Math.max(8, now - (fling.t || now - 16)); fling = { x: dx / dt * 0.6 + fling.x * 0.4, y: dy / dt * 0.6 + fling.y * 0.4, t: now };
      } else if (pts.size === 2) {
        const n = pair(); zoom(n.d / last.d, n.x, n.y); want.x += n.x - last.x; want.y += n.y - last.y;
        want.rz += ((n.a - last.a + 540) % 360) - 180; last = n;
      }
      go();
    });
    const up = (e) => {
      if (!pts.delete(e.pointerId) || pts.size) return;
      if (!two && e.type === 'pointerup' && performance.now() - fling.t < 80) { want.rz -= fling.x * 40; want.rx -= fling.y * 25; }
      fling = { x: 0, y: 0, t: 0 }; go();
    };
    host.addEventListener('pointerup', up); host.addEventListener('pointercancel', up); host.addEventListener('lostpointercapture', up);
    host.addEventListener('wheel', (e) => { if (!live()) return; e.preventDefault(); centre(); zoom(Math.exp(-Math.max(-120, Math.min(120, e.deltaY)) * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX, e.clientY); go(); }, { passive: false });
    // no page zoom underneath (iPhone)
    root.addEventListener('touchmove', (e) => { if (live() && e.cancelable) e.preventDefault(); }, { passive: false });
    document.addEventListener('gesturestart', (e) => { if (live()) e.preventDefault(); }, { passive: false });
    set();
  }

  /* ------------------------------------------------------------------ */
  /* Boot                                                                */
  /* ------------------------------------------------------------------ */
  function boot() {
    buildUI();
    const btn = $('mp-online-button');
    if (btn) btn.addEventListener('click', openModal);
    const support = $('support-button');
    if (support) support.addEventListener('click', () => { window.open('https://saweria.co/axegav', '_blank', 'noopener'); });

    // names: online they come from the room, and cannot be edited by double-tap
    const origName = window.playerName;
    window.playerName = (n) => (MP.active ? MP.names[n === 2 ? 2 : 1] : origName(n));
    const cont = $('player-racks-container');
    if (cont) ['pointerup', 'dblclick', 'keydown', 'contextmenu', 'touchend'].forEach((t) => cont.addEventListener(t, (e) => { if (MP.active && e.target.closest && e.target.closest('.player-name-input')) e.stopPropagation(); }, true));

    // opened with ?watch=CODE: this device only watches (never joins, never resumes a saved room)
    const wq = new URLSearchParams(location.search).get('watch');
    if (wq !== null) { startWatcher(String(wq).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6)); window.MP_READY = true; return; }

    const link = new URLSearchParams(location.search).get('room');
    if (link) {
      history.replaceState(null, '', location.pathname);
      $('mp-code').value = link.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
      if (!readSession()) openModal();
    }
    const s = readSession();
    if (s) resumeSavedSession(s);
    window.MP_READY = true;
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true }); else boot();
})();
