// Rewards: a short animation when the last to-do of the day is ticked.
// Page only. Tap anywhere to dismiss. Rotates through a shuffled cycle kept in localStorage.
(function () {
  const RED = '#B3261E', CREAM = '#F7F0E1', INK = '#1B1D21', GOLD = '#FFC93C';
  const css = `
.rw{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;overflow:hidden;cursor:pointer;-webkit-tap-highlight-color:transparent}
.rw *{pointer-events:none}
.rw-dim{background:rgba(20,20,20,.55);animation:rwFade .35s ease-out}
.rw-out{animation:rwOut .4s ease-in forwards}
.rw-hint{position:absolute;bottom:calc(18px + env(safe-area-inset-bottom));left:0;right:0;text-align:center;font:600 12px Inter,system-ui,sans-serif;letter-spacing:.08em;color:rgba(255,255,255,.7)}
@keyframes rwFade{from{opacity:0}to{opacity:1}}
@keyframes rwOut{to{opacity:0}}
@keyframes rwStar{0%{transform:scale(.1) rotate(-40deg);opacity:0}15%{opacity:1}60%{transform:scale(7) rotate(20deg);opacity:1}100%{transform:scale(9) rotate(30deg);opacity:0}}
@keyframes rwPunch{0%{transform:translateX(-120vw) rotate(-10deg)}35%{transform:translateX(-120vw)}52%{transform:translateX(0) scale(1.6) rotate(8deg)}60%{transform:translateX(-6vw) scale(1.5)}100%{transform:translateX(-140vw) scale(1)}}
@keyframes rwShake{0%,48%,70%,100%{transform:none}52%{transform:translate(-10px,6px)}56%{transform:translate(9px,-7px)}60%{transform:translate(-7px,-4px)}64%{transform:translate(6px,5px)}}
@keyframes rwPow{0%,50%{transform:scale(0);opacity:0}58%{transform:scale(1.3) rotate(-8deg);opacity:1}70%{transform:scale(1) rotate(-8deg)}90%{opacity:1}100%{opacity:0}}
@keyframes rwTick{from{transform:translateX(100vw)}to{transform:translateX(-100%)}}
@keyframes rwStamp{0%{transform:scale(3.5) rotate(-18deg);opacity:0}30%{transform:scale(1) rotate(-12deg);opacity:1}34%{transform:scale(1.06) rotate(-12deg)}40%,85%{transform:scale(1) rotate(-12deg);opacity:1}100%{opacity:0}}
@keyframes rwRise{0%{transform:translateY(60vh) scale(.6);opacity:0}35%{transform:translateY(0) scale(1.15);opacity:1}45%,85%{transform:translateY(0) scale(1)}100%{transform:translateY(-10vh);opacity:0}}
@keyframes rwShine{0%,40%{transform:translateX(-160%) skewX(-20deg)}70%,100%{transform:translateX(260%) skewX(-20deg)}}
@keyframes rwRocket{0%{transform:translate(-30vw,70vh) rotate(0deg)}100%{transform:translate(40vw,-90vh) rotate(0deg)}}
@keyframes rwTrail{0%{opacity:.9;transform:scale(.4)}100%{opacity:0;transform:scale(2.2)}}
@keyframes rwDraw{from{stroke-dashoffset:var(--len)}to{stroke-dashoffset:0}}
@keyframes rwPop{0%{transform:scale(.3);opacity:0}25%{transform:scale(1.08);opacity:1}35%,85%{transform:scale(1)}100%{transform:scale(1.04);opacity:0}}
@keyframes rwCard{0%{transform:translateY(24px) scale(.96);opacity:0}10%,90%{transform:none;opacity:1}100%{transform:translateY(-12px);opacity:0}}
@keyframes rwThumb{0%{transform:translateY(80vh) rotate(-30deg)}30%{transform:translateY(0) rotate(10deg)}38%{transform:rotate(-6deg)}46%,80%{transform:rotate(0) scale(1)}86%{transform:scale(1.15)}100%{transform:translateY(80vh) scale(1)}}
@keyframes rwSun{0%{transform:translateY(40vh);opacity:.2}50%,85%{transform:translateY(0);opacity:1}100%{opacity:0}}
@keyframes rwRays{to{transform:rotate(360deg)}}
.rw-word{font:900 64px/1 Inter,system-ui,sans-serif;letter-spacing:.02em}
.rw-card{width:min(84vw,360px);border-radius:28px;background:${CREAM};color:${INK};padding:34px 28px 28px;box-shadow:0 20px 60px rgba(0,0,0,.35);text-align:center}
.rw-card .v{font:500 24px/1.35 Georgia,"Times New Roman",serif}
.rw-card .r{margin-top:16px;font:700 13px Inter,system-ui,sans-serif;letter-spacing:.14em;color:${RED};text-transform:uppercase}
.rw-card .a{margin-top:18px;padding-top:16px;border-top:1px solid rgba(27,29,33,.15);font:600 15px/1.4 Inter,system-ui,sans-serif;color:#45474C}
.rw-card .top{font:700 11px Inter,system-ui,sans-serif;letter-spacing:.18em;color:#8A8578;margin-bottom:16px}
`;
  function addCSS() { if (document.getElementById('rw-css')) return; const s = document.createElement('style'); s.id = 'rw-css'; s.textContent = css; document.head.appendChild(s); }
  const STAR = (c) => '<svg viewBox="0 0 24 24" width="100%" height="100%"><path fill="' + c + '" d="M12 2.6l2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.5l-5.9 3.1 1.2-6.5L2.5 9.5l6.6-.9z"/></svg>';

  let cur = null;
  function overlay(dim) {
    close(true); addCSS();
    const o = document.createElement('div'); o.className = 'rw' + (dim ? ' rw-dim' : '');
    o.setAttribute('role', 'dialog'); o.setAttribute('aria-label', 'Day complete. Tap to close.');
    o.addEventListener('click', () => close());
    document.body.appendChild(o); cur = { o, timers: [], raf: 0 }; return o;
  }
  function close(now) {
    if (!cur) return; const c = cur; cur = null;
    c.timers.forEach(clearTimeout); cancelAnimationFrame(c.raf);
    if (now) { c.o.remove(); return; }
    c.o.classList.add('rw-out'); setTimeout(() => c.o.remove(), 420);
  }
  function after(ms) { if (cur) cur.timers.push(setTimeout(() => close(), ms)); }
  function hint(o) { o.insertAdjacentHTML('beforeend', '<div class="rw-hint">TAP TO CLOSE</div>'); }

  // Particle canvas for confetti and fireworks.
  function particles(o, kind, ms) {
    const cv = document.createElement('canvas'); const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = innerWidth, H = innerHeight; cv.width = W * dpr; cv.height = H * dpr;
    cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    o.appendChild(cv); const g = cv.getContext('2d'); g.scale(dpr, dpr);
    const cols = [GOLD, '#FF6B5A', '#3DD6D0', '#8BE36A', '#B58CFF', '#5AA9FF', '#FF9F43', '#FFFFFF'];
    let ps = []; const t0 = performance.now(); let nextBurst = 0;
    const burst = (x, y, n, sp) => { for (let i = 0; i < n; i++) { const a = Math.random() * Math.PI * 2, v = sp * (0.4 + Math.random() * 0.8);
      ps.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, c: cols[i % cols.length], life: 1, r: kind === 'confetti' ? 4 + Math.random() * 4 : 2.2, rot: Math.random() * 6, vr: (Math.random() - .5) * .3 }); } };
    if (kind === 'confetti') { burst(W * .2, H * .75, 90, 13); burst(W * .8, H * .75, 90, 13); }
    const step = (now) => {
      const t = now - t0; if (!cur) return;
      if (kind === 'fireworks' && t > nextBurst && t < ms - 1200) { burst(W * (.2 + Math.random() * .6), H * (.18 + Math.random() * .35), 70, 6); nextBurst = t + 450 + Math.random() * 300; }
      g.clearRect(0, 0, W, H);
      ps = ps.filter((p) => p.life > 0 && p.y < H + 30);
      for (const p of ps) {
        p.vy += kind === 'confetti' ? 0.32 : 0.07; p.vx *= kind === 'confetti' ? 0.985 : 0.97; p.vy *= kind === 'confetti' ? 0.985 : 0.97;
        p.x += p.vx; p.y += p.vy; p.rot += p.vr; p.life -= kind === 'confetti' ? 0.004 : 0.012;
        g.globalAlpha = Math.max(p.life, 0); g.fillStyle = p.c;
        if (kind === 'confetti') { g.save(); g.translate(p.x, p.y); g.rotate(p.rot); g.fillRect(-p.r, -p.r / 2, p.r * 2, p.r); g.restore(); }
        else { g.beginPath(); g.arc(p.x, p.y, p.r, 0, Math.PI * 2); g.fill(); }
      }
      g.globalAlpha = 1; cur.raf = requestAnimationFrame(step);
    };
    cur.raf = requestAnimationFrame(step);
  }

  const ticker = (text, ms, bg, fg) => () => {
    const o = overlay(true);
    o.innerHTML = '<div style="position:absolute;left:0;right:0;top:50%;transform:translateY(-50%);background:' + bg + ';padding:22px 0;box-shadow:0 10px 40px rgba(0,0,0,.3)">' +
      '<div style="display:inline-block;white-space:nowrap;font:800 40px/1.1 Inter,system-ui,sans-serif;color:' + fg + ';animation:rwTick ' + ms + 'ms linear forwards">' + text + '</div></div>';
    hint(o); after(ms);
  };
  const card = (v, r, a) => () => {
    const o = overlay(true);
    o.innerHTML = '<div class="rw-card" style="animation:rwCard 8s ease-in-out forwards"><div class="top">DAY COMPLETE</div><div class="v">“' + v + '”</div><div class="r">' + r + '</div>' + (a ? '<div class="a">' + a + '</div>' : '') + '</div>';
    hint(o); after(8000);
  };

  const BANK = [
    { name: 'Gold star grows over the screen', run() { const o = overlay(false); o.innerHTML = '<div style="width:90px;height:90px;animation:rwStar 3.6s cubic-bezier(.2,.7,.2,1) forwards;filter:drop-shadow(0 0 18px rgba(255,201,60,.8))">' + STAR(GOLD) + '</div>'; after(3600); } },
    { name: 'Boxing glove punches the screen', run() { const o = overlay(true); o.style.animation = 'rwFade .3s ease-out, rwShake 3.2s linear';
      o.innerHTML = '<div style="position:absolute;font-size:130px;animation:rwPunch 3.2s cubic-bezier(.3,.1,.2,1) forwards">🥊</div><div class="rw-word" style="position:absolute;top:22%;color:' + GOLD + ';-webkit-text-stroke:3px #1B1D21;animation:rwPow 3.2s ease-out forwards">POW!</div>'; after(3200); } },
    { name: 'Ticker: Well done, thou good and faithful servant', run: ticker('★ DAY COMPLETE ★ Well done, thou good and faithful servant. — Matthew 25:21 ★', 9000, INK, GOLD) },
    { name: 'Confetti burst', run() { const o = overlay(false); particles(o, 'confetti', 4500); o.insertAdjacentHTML('beforeend', '<div class="rw-word" style="position:relative;color:#FFF;text-shadow:0 4px 20px rgba(0,0,0,.45);animation:rwPop 4.5s ease-out forwards">All done!</div>'); after(4500); } },
    { name: 'Fireworks', run() { const o = overlay(true); o.style.background = 'rgba(8,10,24,.85)'; particles(o, 'fireworks', 5500); hint(o); after(5500); } },
    { name: 'DONE stamp slams down', run() { const o = overlay(true); o.innerHTML = '<div class="rw-word" style="font-size:88px;color:' + RED + ';border:8px solid ' + RED + ';border-radius:18px;padding:6px 26px;background:rgba(247,240,225,.92);animation:rwStamp 3.2s ease-out forwards">DONE</div>'; after(3200); } },
    { name: 'Trophy rises with a shine', run() { const o = overlay(true); o.innerHTML = '<div style="position:relative;overflow:hidden;font-size:150px;line-height:1;animation:rwRise 4.2s cubic-bezier(.2,.8,.2,1) forwards">🏆<span style="position:absolute;top:0;bottom:0;left:0;width:40%;background:linear-gradient(90deg,transparent,rgba(255,255,255,.75),transparent);animation:rwShine 4.2s ease-in-out forwards"></span></div><div style="position:absolute;bottom:24%;font:800 26px Inter,system-ui,sans-serif;color:#FFF;animation:rwPop 4.2s ease-out forwards">Champion of the day</div>'; after(4200); } },
    { name: 'Rocket launch', run() { const o = overlay(true); const r = document.createElement('div'); r.style.cssText = 'position:absolute;font-size:110px;animation:rwRocket 3.4s cubic-bezier(.5,0,.8,.4) forwards'; r.textContent = '🚀'; o.appendChild(r);
      for (let i = 0; i < 14; i++) cur.timers.push(setTimeout(() => { if (!cur) return; const b = r.getBoundingClientRect(); const p = document.createElement('div'); p.style.cssText = 'position:absolute;left:' + (b.left + 10) + 'px;top:' + (b.bottom - 20) + 'px;width:40px;height:40px;border-radius:50%;background:radial-gradient(#FFF,#FF9F43 60%,transparent 70%);animation:rwTrail .9s ease-out forwards'; o.appendChild(p); }, 150 + i * 190));
      o.insertAdjacentHTML('beforeend', '<div style="position:absolute;top:18%;font:800 28px Inter,system-ui,sans-serif;color:#FFF;animation:rwPop 3.4s ease-out forwards">Liftoff. Day complete.</div>'); after(3400); } },
    { name: 'Giant check mark draws itself', run() { const o = overlay(true); o.innerHTML = '<svg viewBox="0 0 120 120" width="240" height="240" style="animation:rwPop 3.2s ease-out forwards"><circle cx="60" cy="60" r="54" fill="#1F7A4D"/><path d="M34 62l17 17 36-38" fill="none" stroke="#FFF" stroke-width="11" stroke-linecap="round" stroke-linejoin="round" style="--len:90;stroke-dasharray:90;stroke-dashoffset:90;animation:rwDraw .8s .5s ease-out forwards"/></svg>'; after(3200); } },
    { name: 'Thumbs up pops in', run() { const o = overlay(true); o.innerHTML = '<div style="font-size:150px;line-height:1;animation:rwThumb 3.4s cubic-bezier(.3,.8,.3,1) forwards">👍</div>'; after(3400); } },
    { name: 'Sunrise over the day', run() { const o = overlay(false); o.style.background = 'linear-gradient(#2A4B8C,#FF9F43 75%,#FFC93C)'; o.style.animation = 'rwFade .5s ease-out';
      o.innerHTML = '<div style="position:relative;width:220px;height:220px;animation:rwSun 5s ease-out forwards"><div style="position:absolute;inset:-80px;background:repeating-conic-gradient(rgba(255,255,255,.28) 0 10deg,transparent 10deg 30deg);border-radius:50%;animation:rwRays 12s linear infinite"></div><div style="position:absolute;inset:0;border-radius:50%;background:#FFE08A;box-shadow:0 0 60px #FFF3C4"></div></div><div style="position:absolute;top:13%;left:24px;right:24px;text-align:center;font:700 22px Inter,system-ui,sans-serif;color:#FFF;text-shadow:0 2px 12px rgba(0,0,0,.3);animation:rwPop 5s ease-out forwards">They are new every morning: great is thy faithfulness. \u2014 Lamentations 3:23</div>'; hint(o); after(5000); } },
    { name: 'Ticker: Whatsoever thy hand findeth to do', run: ticker('★ Whatsoever thy hand findeth to do, do it with thy might. — Ecclesiastes 9:10 ★', 10000, RED, '#FFF') },
    { name: 'Verse card: Colossians 3:23', run: card('And whatsoever ye do, do it heartily, as to the Lord, and not unto men.', 'Colossians 3:23', 'I do my work with all my heart, for the Lord.') },
    { name: 'Verse card: Galatians 6:9', run: card('And let us not be weary in well doing: for in due season we shall reap, if we faint not.', 'Galatians 6:9', 'I keep sowing. The harvest comes in its season.') },
    { name: 'Verse card: Proverbs 13:4', run: card('The soul of the diligent shall be made fat.', 'Proverbs 13:4', 'My diligence is not wasted.') },
    { name: 'Verse card: Psalm 90:12', run: card('So teach us to number our days, that we may apply our hearts unto wisdom.', 'Psalm 90:12', 'I spent today on what matters.') },
    { name: 'Verse card: Proverbs 16:3', run: card('Commit thy works unto the LORD, and thy thoughts shall be established.', 'Proverbs 16:3', 'I give today’s work to the Lord.') },
    { name: 'Verse card: James 1:5', run: card('If any of you lack wisdom, let him ask of God, that giveth to all men liberally, and upbraideth not; and it shall be given him.', 'James 1:5', 'I ask God for wisdom, and He gives it.') },
  ];

  // Preview order: verse cards spread among the others.
  const ORDER = [0, 12, 1, 2, 13, 3, 4, 14, 5, 6, 15, 7, 10, 16, 8, 11, 17, 9];
  const list = ORDER.map((i) => BANK[i]);
  const isVerse = (n) => /^Verse card/.test(list[n].name);

  // A shuffled cycle where two verse cards never play back to back, even across a reshuffle.
  function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
  function makeCycle(last) {
    const verses = shuffle(list.map((_, i) => i).filter(isVerse));
    const others = shuffle(list.map((_, i) => i).filter((i) => !isVerse(i)));
    if (last != null && others[0] === last) others.push(others.shift());
    // Gaps around the others: slot 0 is before the first one. Skip slot 0 when the last cycle ended on a verse card.
    const slots = shuffle(Array.from({ length: others.length + 1 }, (_, i) => i).filter((i) => !(i === 0 && last != null && isVerse(last)))).slice(0, verses.length);
    const out = [];
    for (let g = 0; g <= others.length; g++) { if (slots.includes(g)) out.push(verses.pop()); if (g < others.length) out.push(others[g]); }
    return out;
  }
  const SKEY = 'dash2027.rewards2';
  function nextIndex() {
    let s; try { s = JSON.parse(localStorage.getItem(SKEY) || 'null'); } catch (e) { s = null; }
    if (!s || !Array.isArray(s.order) || s.order.length !== list.length || s.i >= s.order.length) {
      const last = s && Array.isArray(s.order) && s.order.length === list.length ? s.order[s.order.length - 1] : null;
      s = { order: makeCycle(last), i: 0 };
    }
    const n = s.order[s.i]; s.i++;
    try { localStorage.setItem(SKEY, JSON.stringify(s)); } catch (e) {}
    return n;
  }
  function play(n) { const r = list[n]; if (r) r.run(); return r; }
  window.Rewards = { list, play, next() { return play(nextIndex()); }, close };
})();
