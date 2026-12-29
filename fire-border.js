/* "ممتاز" stamp: when a human move scores 25 or more, a stamp slams down on the middle of the board, once, in the style of the current theme
   (pirate = wooden plank with gold rope edge and doubloons, sky = night-sky plate with gold glow and sparkles, emerald = green plaque with double gold edge and gems, water = tile-shaped plate that drops in, academic = red teacher's ink stamp on parchment, girly = pink sticker with hearts, olive army = stencil plate with stars, horror = dripping blood).
   One level only: the same stamp for 25, 40, 60 and more. The circle and Andalusian themes have no stamp.
   Self-contained overlay (fixed, no pointer events, sits under the "+N" score popup). It only wraps window.showScorePopup, which the game already
   calls for every scored move (offline, vs computer and online). Any failure is swallowed: the game is never affected. */
(function () {
  'use strict';
  if (window.__fireBorder) return;      // (name kept from the earlier effects so nothing else changes)
  window.__fireBorder = true;

  var THRESHOLD = 25, SHOW = 2000, B = null, lastBox = null, cur = null, timer = 0;
  var FONT = '"Amiri","Scheherazade New","Noto Naskh Arabic","Traditional Arabic",serif';

  // the 15 x 15 squares themselves, found by row/column (the board also holds other layers); the last good measurement is kept
  function gridBox() {
    if (!B) return lastBox;
    var a = B.querySelector(':scope > .square[data-r="0"][data-c="0"]'), z = B.querySelector(':scope > .square[data-r="14"][data-c="14"]');
    if (!a || !z) return lastBox;
    var p = a.getBoundingClientRect(), q = z.getBoundingClientRect();
    var left = Math.min(p.left, q.left), top = Math.min(p.top, q.top), w = Math.max(p.right, q.right) - left, h = Math.max(p.bottom, q.bottom) - top;
    if (!(w > 0) || !(h > 0)) return lastBox;
    return (lastBox = { left: left, top: top, width: w, height: h });
  }
  function themeKey() {
    var c = document.body.classList;
    return c.contains('hh-mode') ? 'hh' : c.contains('jarvis-mode') ? 'jarvis' : c.contains('scratch-mode') ? 'chalk' : c.contains('girly-mode') ? 'girly' : c.contains('horror-mode') ? 'horror' : c.contains('academic-mode') ? 'academic' : c.contains('pop-mode') ? 'water' : c.contains('pirate-mode') ? 'pirate' : c.contains('sky-mode') ? 'sky' : c.contains('emerald-mode') ? 'emerald' : 'army';
  }

  // look of each theme: plate (the shape), word colour, ornament (small symbol each side), rotation, extra glow / drips
  var LOOK = {
    /* chalkboard: a slate with a rough double chalk frame, white word; slams down like the other stamps (slam, bounce, hold, fade, white impact ring) */
    chalk:    { rot: -4, ornament: '★', plate: 'background:url("data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A//www.w3.org/2000/svg%27%20viewBox%3D%270%200%20100%20100%27%20preserveAspectRatio%3D%27none%27%3E%3Cpath%20d%3D%27M3%206L30%203L62%205L97%204L96%2040L98%2070L96%2095L60%2097L34%2094L4%2096L5%2062L2%2034Z%27%20fill%3D%27%23141414%27/%3E%3Cg%20fill%3D%27none%27%20stroke%3D%27%23fff%27%20stroke-linejoin%3D%27round%27%20stroke-linecap%3D%27round%27%20vector-effect%3D%27non-scaling-stroke%27%3E%3Cpath%20d%3D%27M3%206L30%203L62%205L97%204L96%2040L98%2070L96%2095L60%2097L34%2094L4%2096L5%2062L2%2034Z%27%20stroke-width%3D%273%27%20vector-effect%3D%27non-scaling-stroke%27/%3E%3Cpath%20d%3D%27M6%2010L50%208L94%209L93%2052L94%2091L48%2090L7%2092L8%2048L5%207%27%20stroke-width%3D%271.2%27%20opacity%3D%27.6%27%20vector-effect%3D%27non-scaling-stroke%27/%3E%3C/g%3E%3C/svg%3E") center/100% 100% no-repeat;filter:drop-shadow(0 .08em .2em rgba(0,0,0,.6));',
                color: '#fff', shadow: '0 0 .02em #fff,.02em .02em 0 rgba(255,255,255,.35)', glow: '255,255,255', ring: '255,255,255', weight: 700 },
    academic: { rot: -8, ornament: '✦', plate: 'background:rgba(247,236,208,.95);border:.045em double #b3261e;border-radius:.18em;box-shadow:0 .08em .3em rgba(0,0,0,.45),inset 0 0 0 .02em rgba(179,38,30,.35);',
                color: '#b3261e', shadow: '0 0 .01em #b3261e,.02em .02em 0 rgba(120,20,14,.35)', glow: '179,38,30', ring: '179,38,30', weight: 700 },
    girly:    { rot: -6, ornament: '♥', plate: 'background:linear-gradient(160deg,#ff9fcb,#e2548f);border:.04em solid #fff;border-radius:.5em;box-shadow:0 .08em .3em rgba(150,30,90,.5),0 0 .5em rgba(255,176,212,.7);',
                color: '#fff', shadow: '0 .03em .06em rgba(150,30,90,.65)', glow: '255,176,212', ring: '255,176,212', weight: 700 },
    army:     { rot: 4,  ornament: '★', plate: 'background:rgba(60,72,34,.95);border:.035em dashed #dcdba0;border-radius:.1em;box-shadow:0 .08em .3em rgba(0,0,0,.5),inset 0 0 0 .05em rgba(60,72,34,.95),inset 0 0 0 .075em rgba(220,219,160,.55);',
                color: '#e8e6b2', shadow: '.025em .025em 0 rgba(20,26,8,.7)', glow: '168,232,108', ring: '168,232,108', weight: 700 },
    /* water: a tile-shaped plate (tile teal, flat maroon outline + a second ripple ring, tile corners) with a water drop each side; it falls in like a drop */
    water:    { rot: 0, ornament: 'DROP', plate: 'background:#22d3c5;border:.035em solid #6b2a38;border-radius:.16em;box-shadow:0 0 0 .05em #22d3c5,0 0 0 .085em #6b2a38,0 .12em .3em rgba(0,40,40,.4);',
                color: '#6b2a38', shadow: 'none', glow: '34,211,197', ring: '107,42,56', weight: 800 },
    /* heaven & hell: a gilded plaque split down the middle, ivory on the left and obsidian on the right, a star each side */
    hh:       { rot: -3, ornament: '✦', os: .4, pad: '.12em .3em .18em', plate: 'background:linear-gradient(90deg,#fbf0c8 0 50%,#240a0b 50% 100%);border:.05em solid #f3c85a;border-radius:.3em .3em .1em .1em;box-shadow:0 0 0 .03em #120405,0 .09em .32em rgba(0,0,0,.65),0 0 .5em rgba(243,180,60,.5);',
                color: '#f3b93a', shadow: '0 .02em 0 #2b0f02,0 0 .06em #2b0f02,0 0 .12em #2b0f02', glow: '243,190,70', ring: '243,190,70', weight: 800 },
    /* pirate: a weathered ship's plank (wood grain, nail heads in the corners, gold rope edge) with the word in treasure gold and a doubloon each side; slams like a cannon hit */
    pirate:   { rot: -3, svg: 'COIN', os: .38, pad: '.12em .24em .18em', plate: 'background:radial-gradient(circle at .1em .1em,#cdbb8a 0 .02em,#6a5a3a .024em,transparent .03em),radial-gradient(circle at calc(100% - .1em) .1em,#cdbb8a 0 .02em,#6a5a3a .024em,transparent .03em),radial-gradient(circle at .1em calc(100% - .1em),#cdbb8a 0 .02em,#6a5a3a .024em,transparent .03em),radial-gradient(circle at calc(100% - .1em) calc(100% - .1em),#cdbb8a 0 .02em,#6a5a3a .024em,transparent .03em),repeating-linear-gradient(92deg,rgba(0,0,0,0) 0 .08em,rgba(0,0,0,.2) .08em .092em),linear-gradient(180deg,#85562e,#5a3819 55%,#3f2610);border:.045em solid #e0b24a;border-radius:.1em;box-shadow:0 0 0 .02em #1d1108,0 .09em .32em rgba(0,0,0,.65),0 0 .45em rgba(240,190,80,.4),inset 0 0 0 .02em #1d1108,inset 0 0 .28em rgba(0,0,0,.6);',
                color: '#f6dc8c', shadow: '.03em .035em 0 #1d1108,0 0 .12em rgba(240,190,80,.55)', glow: '240,190,80', ring: '240,190,80', weight: 800 },
    /* sky: a night-sky plate (deep blue, soft light on top, golden edge and glow) with a sparkle each side */
    sky:      { rot: -4, ornament: '✦', os: .4, pad: '.12em .28em .18em', plate: 'background:radial-gradient(circle at 22% 18%,rgba(255,255,255,.2),transparent .5em),linear-gradient(160deg,#3a4fa0,#18214a);border:.035em solid #ffd06e;border-radius:.5em;box-shadow:0 .08em .3em rgba(8,12,40,.6),0 0 .55em rgba(255,208,110,.55),inset 0 0 .3em rgba(255,255,255,.14);',
                color: '#fff8e1', shadow: '0 0 .13em rgba(255,208,110,.95),0 .03em .06em rgba(8,12,40,.7)', glow: '255,208,110', ring: '255,208,110', weight: 700 },
    /* emerald: a deep green plaque with a double gold edge (like a jeweller's label) and a cut gem each side */
    emerald:  { rot: 3, svg: 'GEM', os: .38, pad: '.12em .24em .18em', plate: 'background:linear-gradient(160deg,#1a6a50,#0b3326);border:.045em double #d4af5f;border-radius:.14em;box-shadow:0 .08em .3em rgba(0,0,0,.55),0 0 .45em rgba(212,175,95,.35),inset 0 0 .3em rgba(0,0,0,.4),inset 0 .02em 0 rgba(255,255,255,.12);',
                color: '#f7f0da', shadow: '0 0 .01em #d4af5f,.02em .035em 0 rgba(4,24,17,.8)', glow: '212,175,95', ring: '212,175,95', weight: 700 },
    /* jarvis: a target lock, four corner brackets around the word over dark glass */
    jarvis:   { rot: 0, ornament: '⌖', os: .5, pad: '.12em .3em .18em', plate: 'background:linear-gradient(#38e1ff,#38e1ff) 0 0/.4em .05em,linear-gradient(#38e1ff,#38e1ff) 0 0/.05em .4em,linear-gradient(#38e1ff,#38e1ff) 100% 0/.4em .05em,linear-gradient(#38e1ff,#38e1ff) 100% 0/.05em .4em,linear-gradient(#38e1ff,#38e1ff) 0 100%/.4em .05em,linear-gradient(#38e1ff,#38e1ff) 0 100%/.05em .4em,linear-gradient(#38e1ff,#38e1ff) 100% 100%/.4em .05em,linear-gradient(#38e1ff,#38e1ff) 100% 100%/.05em .4em,rgba(2,14,24,.82);background-repeat:no-repeat;filter:drop-shadow(0 0 .12em rgba(56,225,255,.8));',
                color: '#ffb52e', shadow: '0 0 .14em rgba(255,181,46,.9)', glow: '56,225,255', ring: '56,225,255', weight: 700 },
    horror:   { rot: -5, ornament: 'SKULL', plate: 'background:rgba(16,3,3,.96);border:.035em solid #c42222;border-radius:.06em;box-shadow:0 0 .5em rgba(220,30,30,.55),inset 0 0 .35em rgba(160,10,10,.55);',
                color: '#ff4a38', shadow: '0 0 .12em #ff3a2a,0 0 .3em rgba(196,34,34,.8)', glow: '255,60,40', ring: '255,60,40', weight: 700 }
  };

  function remove() {
    if (timer) { clearTimeout(timer); timer = 0; }
    if (cur) { try { cur.remove(); } catch (_) {} cur = null; }
  }

  function play() {
    remove();
    B = document.getElementById('game-board'); if (!B || !document.body || !document.body.animate) return;
    lastBox = null;
    var box = gridBox(); if (!box) return;
    var key = themeKey(), L = LOOK[key];
    var lite = !!document.body.classList.contains('gfx-lite');
    var reduce = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    var fs = Math.max(34, Math.min(120, Math.round(box.width * 0.17)));     // stamp size follows the board
    if (key === 'water') fs = Math.round(fs * 0.6);                           // water theme: 40% smaller
    if (key === 'jarvis') fs = Math.round(fs * 0.75);                         // jarvis: 25% smaller
    if (key === 'chalk') fs = Math.round(fs * 0.55);                          // chalkboard: much smaller

    var wrap = document.createElement('div');
    wrap.setAttribute('aria-hidden', 'true');
    wrap.style.cssText = 'position:fixed;z-index:99980;pointer-events:none;margin:0;padding:0;opacity:0;will-change:transform,opacity;direction:rtl;' +
      'left:' + Math.round(box.left + box.width / 2) + 'px;top:' + Math.round(box.top + box.height / 2) + 'px;font-size:' + fs + 'px;line-height:1;';
    var plate = document.createElement('div');
    plate.style.cssText = L.plate + 'display:flex;align-items:center;gap:.22em;padding:' + (L.pad || '.12em .3em .18em') + ';white-space:nowrap;';
    var SKULL = '<svg viewBox="0 0 24 24" width="1em" height="1em" fill="currentColor" aria-hidden="true"><path fill-rule="evenodd" d="M12 2C7 2 3.5 5.6 3.5 10.2c0 2.7 1.2 4.7 3 6V20c0 .6.4 1 1 1h9c.6 0 1-.4 1-1v-3.8c1.8-1.3 3-3.3 3-6C20.5 5.6 17 2 12 2zM8.3 8.6a2.3 2.3 0 1 1 0 4.6 2.3 2.3 0 0 1 0-4.6zm7.4 0a2.3 2.3 0 1 1 0 4.6 2.3 2.3 0 0 1 0-4.6zM12 13.6l1.5 2.9h-3L12 13.6zM9.2 18v2.2h1.2V18H9.2zm2.2 0v2.2h1.2V18h-1.2zm2.2 0v2.2h1.2V18h-1.2z"/></svg>';
    var DROP = '<svg viewBox="0 0 100 100" width="1em" height="1em" aria-hidden="true"><path d="M50 8C50 8 22 42 22 62a28 28 0 0 0 56 0C78 42 50 8 50 8z" fill="currentColor"/><path d="M37 62a13 13 0 0 0 13 13" fill="none" stroke="#22d3c5" stroke-width="5" stroke-linecap="round" opacity=".7"/></svg>';
    var COIN = '<svg viewBox="0 0 100 100" width="1em" height="1em" aria-hidden="true"><circle cx="50" cy="50" r="46" fill="#e0b24a" stroke="#7a5412" stroke-width="6"/><circle cx="50" cy="50" r="32" fill="none" stroke="#7a5412" stroke-width="4" stroke-dasharray="6 5"/><path d="M50 28l6.5 14 15 1.8-11 10.3 3 15L50 61l-13.5 8.1 3-15-11-10.3 15-1.8z" fill="#7a5412"/></svg>';
    var GEM = '<svg viewBox="0 0 100 100" width="1em" height="1em" aria-hidden="true"><path d="M26 18h48l20 26-44 42L6 44z" fill="#d4af5f" stroke="#7a5d1c" stroke-width="5" stroke-linejoin="round"/><path d="M6 44h88M36 44l14 42 14-42-10-26M64 44 50 18 36 44" fill="none" stroke="#7a5d1c" stroke-width="4" stroke-linejoin="round"/></svg>';
    var orn = function () { var s = document.createElement('span'); if (L.svg) { s.innerHTML = L.svg === 'COIN' ? COIN : GEM; s.style.cssText = 'display:inline-flex;font-size:' + (L.os || .58) + 'em;filter:drop-shadow(0 .03em .05em rgba(0,0,0,.5));'; return s; } if (L.ornament === 'DROP') { s.innerHTML = DROP; s.style.cssText = 'display:inline-flex;font-size:.5em;color:' + L.color + ';'; return s; } if (L.ornament === 'SKULL') { s.innerHTML = SKULL; s.style.cssText = 'display:inline-flex;font-size:.55em;color:' + L.color + ';opacity:.9;filter:drop-shadow(0 0 .12em ' + L.color + ');'; } else { s.textContent = L.ornament; s.style.cssText = 'font-size:' + (L.os || .5) + 'em;color:' + L.color + ';opacity:.85;font-family:serif;'; } return s; };
    var word = document.createElement('span');
    word.textContent = 'ممتاز';
    word.style.cssText = 'font-family:' + FONT + ';font-weight:' + L.weight + ';color:' + L.color + ';text-shadow:' + L.shadow + ';letter-spacing:0;';
    plate.appendChild(orn()); plate.appendChild(word); plate.appendChild(orn());
    wrap.appendChild(plate);

    if (key === 'horror') {   // blood drips running down from the plate
      var drips = document.createElement('div'); drips.style.cssText = 'position:absolute;left:8%;right:8%;top:100%;height:0;';
      [[.1, .5], [.32, .8], [.55, .4], [.74, .95], [.9, .6]].forEach(function (d, i) {
        var e = document.createElement('i'); e.style.cssText = 'position:absolute;top:-1px;left:' + d[0] * 100 + '%;width:.07em;height:' + d[1] * .45 + 'em;background:linear-gradient(#c42222,#7a0a0a);border-radius:0 0 .05em .05em;transform-origin:top;';
        if (!reduce) e.animate([{ transform: 'scaleY(0)' }, { transform: 'scaleY(0)', offset: .25 }, { transform: 'scaleY(1)' }], { duration: 1300 + i * 120, easing: 'ease-out', fill: 'forwards' });
        drips.appendChild(e);
      });
      wrap.appendChild(drips);
    }
    document.body.appendChild(wrap); cur = wrap;

    var at = function (s, r) { return 'translate(-50%,-50%) rotate(' + r + 'deg) scale(' + s + ')'; };
    var r0 = L.rot, anim;
    if (reduce) {
      anim = wrap.animate([{ opacity: 0, transform: at(1, r0) }, { opacity: 1, transform: at(1, r0), offset: .15 }, { opacity: 1, transform: at(1, r0), offset: .8 }, { opacity: 0, transform: at(1, r0) }], { duration: SHOW, fill: 'forwards' });
    } else if (key === 'water') {   // falls in like a drop and settles with a small wobble (no ripples)
      anim = wrap.animate([
        { opacity: 0, transform: 'translate(-50%,-50%) translateY(-55%) scale(1.9)', offset: 0 },
        { opacity: 1, transform: 'translate(-50%,-50%) translateY(-30%) scale(1.5)', offset: .07 },
        { opacity: 1, transform: 'translate(-50%,-50%) translateY(4%) scale(.9)', offset: .17 },      // lands
        { opacity: 1, transform: 'translate(-50%,-50%) translateY(-2%) scale(1.05)', offset: .25 },
        { opacity: 1, transform: 'translate(-50%,-50%) translateY(0) scale(1)', offset: .33 },
        { opacity: 1, transform: 'translate(-50%,-50%) translateY(0) scale(1)', offset: .8 },
        { opacity: 0, transform: 'translate(-50%,-50%) translateY(3%) scale(1.04)', offset: 1 }
      ], { duration: SHOW, easing: 'ease-out', fill: 'forwards' });
    } else {
      anim = wrap.animate([
        { opacity: 0, transform: at(2.8, r0 - 14), offset: 0 },
        { opacity: 1, transform: at(2.2, r0 - 10), offset: .06 },
        { opacity: 1, transform: at(.9, r0), offset: .16 },                 // slam
        { opacity: 1, transform: at(1.08, r0 + 1.5), offset: .22 },        // bounce
        { opacity: 1, transform: at(1, r0), offset: .3 },
        { opacity: 1, transform: at(1, r0), offset: .8 },                  // hold
        { opacity: 0, transform: at(1.06, r0), offset: 1 }
      ], { duration: SHOW, easing: 'ease-out', fill: 'forwards' });
      if (!lite) {   // impact ring + glow flash at the moment of the slam
        var ring = document.createElement('div');
        ring.style.cssText = 'position:absolute;left:50%;top:50%;width:100%;height:100%;border-radius:50%;pointer-events:none;box-shadow:0 0 .35em rgba(' + L.ring + ',.9),inset 0 0 .35em rgba(' + L.ring + ',.6);opacity:0;';
        wrap.appendChild(ring);
        ring.animate([{ opacity: 0, transform: 'translate(-50%,-50%) scale(.6)', offset: 0 }, { opacity: .9, transform: 'translate(-50%,-50%) scale(.9)', offset: .16 }, { opacity: 0, transform: 'translate(-50%,-50%) scale(1.9)', offset: 1 }], { duration: 650, delay: 0, easing: 'ease-out', fill: 'forwards' });
      }
    }
    var mine = wrap; var done = function () { if (cur === mine) remove(); else { try { mine.remove(); } catch (_) {} } };
    anim.onfinish = done; anim.oncancel = done;
    timer = setTimeout(done, SHOW + 600);   // safety net: it can never stay on screen
  }

  function hook() {
    var orig = window.showScorePopup;
    if (typeof orig !== 'function' || orig.__fire) return !!(orig && orig.__fire);
    var wrapped = function (seat, points) {
      try {
        var p = Math.round(Number(points));
        // only human moves: the computer opponent drives the game with CPU.acting set; the circle theme has no stamp
        if (p >= THRESHOLD && !document.hidden && !(window.CPU && window.CPU.acting) && !document.body.classList.contains('circle-mode') && !document.body.classList.contains('andalus-mode')) play();
      } catch (_) {}
      return orig.apply(this, arguments);
    };
    wrapped.__fire = true;
    window.showScorePopup = wrapped;
    return true;
  }

  // the game defines showScorePopup in its own script: hook as soon as it exists
  if (!hook()) {
    var tries = 0, iv = setInterval(function () { if (hook() || ++tries > 100) clearInterval(iv); }, 100);
    window.addEventListener('load', function () { hook(); });
  }
  window.addEventListener('pagehide', remove);
})();
