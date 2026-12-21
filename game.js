/* Comet Tether: an original neon arcade game. No external assets. */
(() => {
'use strict';

// ---------- Tunables ----------
const CFG = {
  adsEnabled: false,      // keep false for Basic Launch; set true for Full Launch
  reviveCooldown: 180,    // seconds between two "watch ad to revive" offers
  maxHp: 3,
  headR: 13, moonR: 11,
  rest: 55, hotAt: 92, maxLen: 250, spring: 26, drag: 0.9,
  headSpeed: 950, keySpeed: 540,
  comboTime: 2.4,
  step: 1 / 120,
  sdkUrl: 'https://sdk.crazygames.com/crazygames-sdk-v3.js'
};
const TAU = Math.PI * 2;
const COLORS = { drifter: '#ff4fd8', dasher: '#ff9a3d', splitter: '#9dff5a', mini: '#9dff5a', mine: '#ff4d6d' };
const POWERS = {
  overdrive: { color: '#ffd84a', label: 'OVERDRIVE', time: 7 },
  shield:    { color: '#38f5ff', label: 'SHIELD',    time: 0 },
  slow:      { color: '#b28cff', label: 'SLOW TIME', time: 6 },
  magnet:    { color: '#9dff5a', label: 'MAGNET',    time: 9 },
  nova:      { color: '#ffffff', label: 'NOVA',      time: 0 }
};

const $ = id => document.getElementById(id);
const canvas = $('game');
const ctx = canvas.getContext('2d', { alpha: false });
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
const debug = /[?&]debug\b/.test(location.search);

// ---------- Storage (SDK data module when available, else localStorage) ----------
const memory = {};
let sdk = null;
const store = {
  get(key) {
    try { if (sdk && sdk.data) { const v = sdk.data.getItem(key); if (v !== null) return v; } } catch (e) { /* module disabled */ }
    try { const v = localStorage.getItem(key); if (v !== null) return v; } catch (e) { /* storage blocked */ }
    return memory[key] ?? null;
  },
  set(key, value) {
    memory[key] = String(value);
    try { if (sdk && sdk.data) sdk.data.setItem(key, String(value)); } catch (e) { /* module disabled */ }
    try { localStorage.setItem(key, String(value)); } catch (e) { /* storage blocked */ }
  }
};
let best = Number(store.get('cometTether.best')) || 0;
let userMuted = store.get('cometTether.muted') === '1';

// ---------- Audio (synthesised, no files) ----------
const audio = {
  ac: null, master: null, platformMuted: false, adPlaying: false, last: {},
  unlock() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    if (!this.ac) {
      this.ac = new AC();
      this.master = this.ac.createGain();
      this.master.connect(this.ac.destination);
      this.apply();
    }
    if (this.ac.state !== 'running') this.ac.resume().catch(() => {});
  },
  get muted() { return userMuted || this.platformMuted || this.adPlaying; },
  apply() { if (this.master) this.master.gain.value = this.muted ? 0 : 0.5; },
  tone(freq, end, dur, type = 'sine', vol = 0.2, delay = 0) {
    if (!this.ac || this.muted || this.ac.state !== 'running') return;
    const t = this.ac.currentTime + delay, o = this.ac.createOscillator(), g = this.ac.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(30, end), t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(this.master);
    o.start(t); o.stop(t + dur + 0.02);
    o.onended = () => { o.disconnect(); g.disconnect(); };
  },
  play(name, n = 0) {
    const now = performance.now();
    if (now - (this.last[name] || 0) < 45) return; // avoid stacking
    this.last[name] = now;
    if (name === 'slice') this.tone(330 * Math.pow(1.06, Math.min(n, 20)), 900, 0.12, 'triangle', 0.22);
    else if (name === 'gem') this.tone(1100, 1600, 0.07, 'sine', 0.1);
    else if (name === 'hit') { this.tone(220, 45, 0.35, 'sawtooth', 0.3); this.tone(90, 40, 0.3, 'square', 0.2); }
    else if (name === 'power') [523, 659, 784, 1047].forEach((f, i) => this.tone(f, f, 0.14, 'square', 0.09, i * 0.06));
    else if (name === 'warn') this.tone(440, 220, 0.2, 'square', 0.06);
    else if (name === 'over') [392, 311, 233, 155].forEach((f, i) => this.tone(f, f * 0.95, 0.25, 'triangle', 0.2, i * 0.14));
    else if (name === 'start') this.tone(200, 900, 0.3, 'triangle', 0.2);
  }
};

// ---------- CrazyGames SDK wrapper (everything is optional) ----------
const platform = {
  playing: false,       // what the game wants reported
  reported: false,      // what the SDK has been told
  init() {
    if (/[?&]nosdk\b/.test(location.search)) return;
    const s = document.createElement('script');
    s.src = CFG.sdkUrl;
    s.async = true;
    s.onload = async () => {
      try {
        const S = window.CrazyGames && window.CrazyGames.SDK;
        if (!S) return;
        await S.init();
        if (S.environment === 'disabled') return; // foreign domain: calls would throw
        sdk = S;
        this.safe(() => S.game.loadingStart());
        this.safe(() => {
          audio.platformMuted = !!S.game.settings.muteAudio;
          S.game.addSettingsChangeListener(st => { audio.platformMuted = !!st.muteAudio; audio.apply(); updateIcons(); });
        });
        audio.apply(); updateIcons();
        const cloudBest = Number(store.get('cometTether.best')) || 0;
        best = Math.max(best, cloudBest);
        store.set('cometTether.best', best);
        showBest();
        this.safe(() => S.game.loadingStop());
        this.sync();
      } catch (e) { console.info('CrazyGames SDK unavailable:', (e && e.message) || e); }
    };
    s.onerror = () => console.info('CrazyGames SDK not loaded; running standalone.');
    document.head.appendChild(s);
  },
  safe(fn) { try { fn(); } catch (e) { console.info('SDK call skipped:', (e && e.message) || e); } },
  sync() {
    if (!sdk || this.playing === this.reported) return;
    this.reported = this.playing;
    this.safe(() => this.playing ? sdk.game.gameplayStart() : sdk.game.gameplayStop());
  },
  gameplay(on) { this.playing = on; this.sync(); },
  celebrate() { if (sdk) this.safe(() => sdk.game.happytime()); },
  // type: 'midgame' | 'rewarded'. done(true) only when the ad finished.
  ad(type, done) {
    if (!sdk) { done(false); return; }
    let settled = false, started = false, timer = 0;
    const finish = ok => {
      if (settled) return;
      settled = true; clearTimeout(timer);
      audio.adPlaying = false; audio.apply();
      $('adBlocker').classList.add('hidden');
      done(ok);
    };
    $('adBlocker').classList.remove('hidden');
    timer = setTimeout(() => { if (!started) finish(false); }, 8000); // never soft-lock
    try {
      sdk.ad.requestAd(type, {
        adStarted: () => { started = true; clearTimeout(timer); audio.adPlaying = true; audio.apply(); },
        adFinished: () => finish(true),
        adError: () => finish(false)
      });
    } catch (e) { finish(false); }
  }
};

// ---------- Canvas, sprites, background ----------
let W = 0, H = 0, scale = 1, dpr = 1, dprCap = 2;
const glowCache = {};
function glow(color) {
  if (glowCache[color]) return glowCache[color];
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d'), grad = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grad.addColorStop(0, color); grad.addColorStop(0.25, color + 'aa'); grad.addColorStop(1, color + '00');
  g.fillStyle = grad; g.fillRect(0, 0, 128, 128);
  return (glowCache[color] = c);
}
const drawGlow = (x, y, r, color, a = 1) => {
  ctx.globalAlpha = a;
  ctx.drawImage(glow(color), x - r, y - r, r * 2, r * 2);
  ctx.globalAlpha = 1;
};

let bg = null;
const stars = Array.from({ length: 110 }, () => ({ x: Math.random(), y: Math.random(), z: rand(0.2, 1), t: rand(0, TAU) }));
function buildBackground() {
  bg = document.createElement('canvas');
  bg.width = Math.max(1, Math.round(innerWidth / 2)); bg.height = Math.max(1, Math.round(innerHeight / 2));
  const g = bg.getContext('2d');
  g.fillStyle = '#070518'; g.fillRect(0, 0, bg.width, bg.height);
  [[0.2, 0.25, '#3a1a8c'], [0.85, 0.7, '#7a1463'], [0.65, 0.1, '#0c4a78'], [0.1, 0.9, '#123a6e']].forEach(([x, y, col]) => {
    const r = Math.max(bg.width, bg.height) * 0.55;
    const grad = g.createRadialGradient(x * bg.width, y * bg.height, 0, x * bg.width, y * bg.height, r);
    grad.addColorStop(0, col + 'b0'); grad.addColorStop(1, col + '00');
    g.fillStyle = grad; g.fillRect(0, 0, bg.width, bg.height);
  });
}

function resize() {
  const cw = Math.max(1, innerWidth), ch = Math.max(1, innerHeight);
  dpr = Math.min(window.devicePixelRatio || 1, dprCap);
  canvas.width = Math.round(cw * dpr); canvas.height = Math.round(ch * dpr);
  const oldW = W, oldH = H;
  scale = Math.min(cw, ch) / 640;
  W = cw / scale; H = ch / scale;
  if (oldW && G) { // keep everything in proportion after rotation / resize
    const fx = W / oldW, fy = H / oldH;
    [G.head, G.moon, G.target, ...G.enemies, ...G.gems, ...G.pickups].forEach(o => { o.x *= fx; o.y *= fy; });
  }
  buildBackground();
}

// ---------- State ----------
let G = null;
let state = 'menu'; // menu | play | pause | over | ad
let runs = 0;

const particles = Array.from({ length: 360 }, () => ({ life: 0 }));
let pIndex = 0;
function burst(x, y, color, n, speed = 300) {
  for (let i = 0; i < n; i++) {
    const p = particles[pIndex = (pIndex + 1) % particles.length], a = rand(0, TAU), s = rand(speed * 0.2, speed);
    p.x = x; p.y = y; p.vx = Math.cos(a) * s; p.vy = Math.sin(a) * s;
    p.life = p.max = rand(0.25, 0.7); p.color = color; p.size = rand(2, 5);
  }
}
let texts = [], rings = [];
const popText = (x, y, str, color, size = 22) => {
  texts.push({ x: clamp(x, 80, W - 80), y: clamp(y, 100, H - 30), str, color, size, life: 0.9 });
  if (texts.length > 24) texts.shift();
};
const ring = (x, y, color, max) => rings.push({ x, y, color, r: 10, max, life: 1 });

function newRun() {
  const cx = W / 2, cy = H / 2;
  G = {
    t: 0, score: 0, shown: -1, hp: CFG.maxHp, inv: 0, combo: 0, comboT: 0, maxCombo: 0,
    head: { x: cx, y: cy }, moon: { x: cx - CFG.rest, y: cy, vx: 0, vy: 260 },
    target: { x: cx, y: cy },
    enemies: [], gems: [], pickups: [], queue: [],
    powers: { overdrive: 0, slow: 0, magnet: 0 }, shield: false,
    nextWave: 3.2, wave: 0, nextPower: 9, shake: 0, flash: 0, hitStop: 0,
    hot: false, revived: false, record: false, banner: 'SWING TO LIGHT YOUR TETHER', bannerT: 3.5
  };
  texts = []; rings = [];
  particles.forEach(p => p.life = 0);
  // The opening hook: a ring of slow shards begging to be sliced.
  for (let i = 0; i < 12; i++) {
    const a = i / 12 * TAU;
    spawn('drifter', cx + Math.cos(a) * 215, cy + Math.sin(a) * 215, { warn: 0.25, speed: 22 });
  }
}

function spawn(type, x, y, opt = {}) {
  const r = { drifter: 14, dasher: 16, splitter: 22, mini: 11, mine: 19 }[type];
  G.enemies.push({
    type, x: clamp(x, r, W - r), y: clamp(y, r, H - r), r, vx: opt.vx || 0, vy: opt.vy || 0,
    speed: opt.speed || rand(55, 80) + Math.min(G.t * 0.55, 85),
    warn: opt.warn ?? 0.8, spin: rand(0, TAU), mode: 0, timer: rand(0.6, 1.4), dead: false,
    ttl: type === 'mine' ? rand(8, 12) : 0
  });
}

// A point on the screen edge or inside it, never close to the player.
function safePoint(margin = 40, minDist = 230) {
  let x = 0, y = 0, far = -1;
  for (let i = 0; i < 12; i++) {
    const px = rand(margin, W - margin), py = rand(margin + 50, H - margin), d = Math.hypot(px - G.head.x, py - G.head.y);
    if (d > far) { far = d; x = px; y = py; }
    if (d >= minDist) break;
  }
  return { x, y };
}

const PATTERNS = [
  { min: 0, name: 'SWARM', run(k) { for (let i = 0; i < 4 + k; i++) { const p = safePoint(); spawn('drifter', p.x, p.y); } } },
  { min: 1, name: 'WALL', run(k) {
    const vertical = Math.random() < 0.5, fromStart = (vertical ? G.head.x : G.head.y) > (vertical ? W : H) / 2;
    const span = vertical ? H : W, n = Math.floor(span / 62), gap = Math.floor(rand(1, Math.max(2, n - 3)));
    for (let i = 0; i < n; i++) {
      if (i >= gap && i < gap + 2) continue;
      const along = (i + 0.5) * span / n, edge = fromStart ? 20 : (vertical ? W : H) - 20, v = (fromStart ? 1 : -1) * (80 + k * 6);
      spawn('drifter', vertical ? edge : along, vertical ? along : edge, { vx: vertical ? v : 0, vy: vertical ? 0 : v, warn: 1.1 });
    }
  } },
  { min: 2, name: 'CHARGERS', run(k) { for (let i = 0; i < 1 + Math.ceil(k / 2); i++) { const p = safePoint(30, 280); spawn('dasher', p.x, p.y); } } },
  { min: 3, name: 'SPLITTERS', run(k) { for (let i = 0; i < 2 + Math.floor(k / 3); i++) { const p = safePoint(); spawn('splitter', p.x, p.y); } } },
  { min: 4, name: 'VOID FIELD', run(k) {
    for (let i = 0; i < Math.min(3 + Math.floor(k / 2), 8); i++) { const p = safePoint(50, 190); spawn('mine', p.x, p.y, { warn: 1.3 }); }
    for (let i = 0; i < 3; i++) { const p = safePoint(); spawn('drifter', p.x, p.y); }
  } },
  { min: 5, name: 'CLOSING RING', run(k) {
    const n = Math.min(10 + k, 18), R = 250, gap = Math.floor(rand(0, n));
    for (let i = 0; i < n; i++) {
      if (i === gap || i === (gap + 1) % n) continue;
      const a = i / n * TAU, x = G.head.x + Math.cos(a) * R, y = G.head.y + Math.sin(a) * R;
      if (x < 0 || y < 0 || x > W || y > H) continue;
      spawn('drifter', x, y, { vx: -Math.cos(a) * 60, vy: -Math.sin(a) * 60, warn: 1.1 });
    }
  } }
];

function nextWave() {
  const n = ++G.wave, k = Math.min(Math.floor(G.t / 18) + 1, 10);
  const open = PATTERNS.filter(p => p.min < n);
  // Introduce each pattern once in order, then mix.
  const pat = n <= PATTERNS.length ? PATTERNS[n - 1] : open[Math.floor(Math.random() * open.length)];
  pat.run(k);
  if (n > 7 && Math.random() < Math.min(0.75, (G.t - 50) / 100)) PATTERNS[Math.random() < 0.5 ? 0 : 2].run(Math.ceil(k / 2));
  G.banner = 'WAVE ' + n + '  ·  ' + pat.name; G.bannerT = 1.6;
  G.nextWave = Math.max(2.1, 5.4 - G.t * 0.028);
  audio.play('warn');
}

// ---------- Gameplay ----------
function addScore(base, x, y, color) {
  const mult = 1 + Math.min(7, Math.floor(G.combo / 4));
  G.score += base * mult;
  if (x !== undefined) popText(x, y, '+' + base * mult, color, 18 + mult);
}

function kill(e) {
  if (e.dead) return;
  e.dead = true;
  G.combo++; G.comboT = CFG.comboTime; G.maxCombo = Math.max(G.maxCombo, G.combo);
  addScore(e.type === 'dasher' ? 25 : e.type === 'splitter' ? 20 : 10, e.x, e.y, COLORS[e.type]);
  burst(e.x, e.y, COLORS[e.type], 12);
  ring(e.x, e.y, COLORS[e.type], 50);
  if (G.gems.length < 60) G.gems.push({ x: e.x, y: e.y, vx: rand(-90, 90), vy: rand(-90, 90), life: 6 });
  if (e.type === 'splitter') {
    for (const s of [-1, 1]) spawn('mini', e.x + s * 26, e.y, { warn: 0, vx: s * 230, vy: rand(-120, 120), speed: 120 });
  }
  if (G.combo % 8 === 0) {
    popText(G.head.x, G.head.y - 55, G.combo + ' CHAIN!', '#ffd84a', 34);
    G.hitStop = 0.06; G.shake = Math.max(G.shake, 7); G.score += G.combo * 5;
  }
  audio.play('slice', G.combo);
}

function hurt(x, y) {
  if (G.inv > 0 || state !== 'play') return;
  if (G.shield) { G.shield = false; popText(G.head.x, G.head.y - 40, 'SHIELD BROKEN', '#38f5ff', 24); }
  else { G.hp--; G.combo = 0; renderHearts(); }
  G.inv = 1.6; G.shake = 16; G.flash = 0.35; G.hitStop = 0.1;
  burst(x, y, '#ffffff', 30, 420);
  ring(G.head.x, G.head.y, '#ff4d6d', 170);
  G.enemies.forEach(e => { if (Math.hypot(e.x - G.head.x, e.y - G.head.y) < 150) { e.dead = true; burst(e.x, e.y, COLORS[e.type], 6); } });
  audio.play('hit');
  if (navigator.vibrate && navigator.userActivation && navigator.userActivation.hasBeenActive) navigator.vibrate(60);
  if (G.hp <= 0) gameOver();
}

function collect(kind) {
  const p = POWERS[kind];
  popText(G.head.x, G.head.y - 45, p.label, p.color, 30);
  ring(G.head.x, G.head.y, p.color, 130);
  if (kind === 'shield') G.shield = true;
  else if (kind === 'nova') {
    G.flash = 0.3; G.shake = 12; ring(G.head.x, G.head.y, '#ffffff', Math.max(W, H));
    G.enemies.slice().forEach(e => { if (e.type === 'mine') e.dead = true; else kill(e); });
  } else G.powers[kind] = p.time;
  audio.play('power');
}

// Distance from point to the tether segment.
function segDist(px, py, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy || 1;
  const t = clamp(((px - a.x) * dx + (py - a.y) * dy) / l2, 0, 1);
  return Math.hypot(px - a.x - dx * t, py - a.y - dy * t);
}

const keys = new Set();
function update(dt) {
  if (G.hitStop > 0) { G.hitStop -= dt; return; }
  G.t += dt;
  const head = G.head, moon = G.moon, tg = G.target;

  // Player movement
  const kx = (keys.has('ArrowRight') || keys.has('KeyD') ? 1 : 0) - (keys.has('ArrowLeft') || keys.has('KeyA') ? 1 : 0);
  const ky = (keys.has('ArrowDown') || keys.has('KeyS') ? 1 : 0) - (keys.has('ArrowUp') || keys.has('KeyW') ? 1 : 0);
  if (kx || ky) {
    const n = Math.hypot(kx, ky);
    tg.x = head.x + kx / n * CFG.keySpeed * dt; tg.y = head.y + ky / n * CFG.keySpeed * dt;
  }
  tg.x = clamp(tg.x, CFG.headR, W - CFG.headR); tg.y = clamp(tg.y, CFG.headR, H - CFG.headR);
  let dx = tg.x - head.x, dy = tg.y - head.y, d = Math.hypot(dx, dy);
  if (d > 0.01) {
    const move = Math.min(d, Math.min(CFG.headSpeed, d * 16 + (kx || ky ? CFG.keySpeed : 0)) * dt);
    head.x += dx / d * move; head.y += dy / d * move;
  }

  // Tether physics: an elastic line with a swinging moon
  dx = head.x - moon.x; dy = head.y - moon.y; d = Math.hypot(dx, dy) || 1;
  if (d > CFG.rest) {
    const f = (d - CFG.rest) * CFG.spring * dt;
    moon.vx += dx / d * f; moon.vy += dy / d * f;
  }
  const damp = Math.exp(-CFG.drag * dt);
  moon.vx *= damp; moon.vy *= damp;
  moon.x += moon.vx * dt; moon.y += moon.vy * dt;
  dx = moon.x - head.x; dy = moon.y - head.y; d = Math.hypot(dx, dy) || 1;
  if (d > CFG.maxLen) { moon.x = head.x + dx / d * CFG.maxLen; moon.y = head.y + dy / d * CFG.maxLen; d = CFG.maxLen; }
  if (moon.x < CFG.moonR || moon.x > W - CFG.moonR) { moon.vx *= -0.8; moon.x = clamp(moon.x, CFG.moonR, W - CFG.moonR); }
  if (moon.y < CFG.moonR || moon.y > H - CFG.moonR) { moon.vy *= -0.8; moon.y = clamp(moon.y, CFG.moonR, H - CFG.moonR); }
  const over = G.powers.overdrive > 0;
  G.hot = over || d > CFG.hotAt;

  // Timers
  G.inv = Math.max(0, G.inv - dt);
  G.bannerT -= dt;
  for (const k in G.powers) G.powers[k] = Math.max(0, G.powers[k] - dt);
  if (G.comboT > 0) { G.comboT -= dt; if (G.comboT <= 0) G.combo = 0; }
  const et = dt * (G.powers.slow > 0 ? 0.42 : 1); // enemy time

  // Waves and power-ups
  G.nextWave -= et;
  const alive = G.enemies.reduce((n, e) => n + (e.type !== 'mine'), 0);
  if (G.t > 2 && alive === 0) G.nextWave = Math.min(G.nextWave, 0.5);
  if (G.nextWave <= 0 && G.enemies.length < 55) nextWave();
  G.nextPower -= dt;
  if (G.nextPower <= 0) {
    G.nextPower = rand(10, 15);
    const kinds = Object.keys(POWERS).filter(k => !(k === 'shield' && G.shield));
    const p = safePoint(60, 160);
    G.pickups.push({ x: p.x, y: p.y, kind: kinds[Math.floor(Math.random() * kinds.length)], life: 9 });
  }

  // Enemies
  const bladeW = over ? 16 : 7;
  for (const e of G.enemies.slice()) {
    if (e.dead) continue;
    e.spin += et * (e.type === 'mine' ? 0.8 : 2.4);
    if (e.warn > 0) { e.warn -= et; continue; }
    const hx = head.x - e.x, hy = head.y - e.y, hd = Math.hypot(hx, hy) || 1;
    if (e.type === 'dasher') {
      e.timer -= et;
      if (e.mode === 0) { // approach
        e.x += hx / hd * e.speed * 0.4 * et; e.y += hy / hd * e.speed * 0.4 * et;
        if (e.timer <= 0) { e.mode = 1; e.timer = 0.75; e.vx = hx / hd; e.vy = hy / hd; }
      } else if (e.mode === 1) { // telegraph
        if (e.timer <= 0) { e.mode = 2; e.timer = 0.6; }
      } else { // dash
        e.x += e.vx * 560 * et; e.y += e.vy * 560 * et;
        if (e.timer <= 0 || e.x < e.r || e.x > W - e.r || e.y < e.r || e.y > H - e.r) { e.mode = 0; e.timer = rand(1, 1.8); }
      }
    } else if (e.type === 'mine') {
      e.ttl -= et;
      if (e.ttl <= 0) { e.dead = true; burst(e.x, e.y, COLORS.mine, 8, 150); continue; }
    } else {
      const steer = 1 - Math.exp(-((e.vx || e.vy) && e.type === 'drifter' ? 0.12 : 2) * et);
      e.vx += (hx / hd * e.speed - e.vx) * steer; e.vy += (hy / hd * e.speed - e.vy) * steer;
      e.x += e.vx * et; e.y += e.vy * et;
    }
    e.x = clamp(e.x, e.r, W - e.r); e.y = clamp(e.y, e.r, H - e.r);

    if (e.type !== 'mine') {
      const moonHit = Math.hypot(e.x - moon.x, e.y - moon.y) < e.r + CFG.moonR + (over ? 8 : 0) && G.hot;
      if (moonHit || (G.hot && segDist(e.x, e.y, head, moon) < e.r + bladeW)) { kill(e); continue; }
    }
    if (Math.hypot(e.x - head.x, e.y - head.y) < e.r * 0.8 + CFG.headR) {
      if (e.type !== 'mine') { e.dead = true; burst(e.x, e.y, COLORS[e.type], 10); }
      if (G.inv <= 0) { if (e.type === 'mine') e.dead = true; hurt(e.x, e.y); }
      if (state !== 'play') return;
    }
  }
  G.enemies = G.enemies.filter(e => !e.dead);

  // Stardust
  const magnet = G.powers.magnet > 0 ? 420 : 75;
  for (const g of G.gems) {
    g.life -= dt;
    const gx = head.x - g.x, gy = head.y - g.y, gd = Math.hypot(gx, gy) || 1;
    if (gd < magnet) { g.vx += gx / gd * 2200 * dt; g.vy += gy / gd * 2200 * dt; }
    const f = Math.exp(-3 * dt); g.vx *= f; g.vy *= f;
    g.x = clamp(g.x + g.vx * dt, 6, W - 6); g.y = clamp(g.y + g.vy * dt, 6, H - 6);
    if (gd < CFG.headR + 12) { g.life = 0; addScore(5); audio.play('gem'); burst(g.x, g.y, '#ffd84a', 3, 120); }
  }
  G.gems = G.gems.filter(g => g.life > 0);

  for (const p of G.pickups) {
    p.life -= dt;
    if (Math.hypot(p.x - head.x, p.y - head.y) < 32) { p.life = 0; collect(p.kind); }
  }
  G.pickups = G.pickups.filter(p => p.life > 0);

  if (!G.record && best > 0 && G.score > best) {
    G.record = true; popText(head.x, head.y - 70, 'NEW RECORD!', '#ffd84a', 34); platform.celebrate(); audio.play('power');
  }
}

function updateFx(dt) {
  for (const p of particles) {
    if (p.life <= 0) continue;
    p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.94; p.vy *= 0.94;
  }
  for (const t of texts) { t.life -= dt; t.y -= 40 * dt; }
  texts = texts.filter(t => t.life > 0);
  for (const r of rings) { r.life -= dt * 2.2; r.r += (r.max - r.r) * Math.min(1, dt * 9); }
  rings = rings.filter(r => r.life > 0);
  if (G) { G.shake = Math.max(0, G.shake - dt * 40); G.flash = Math.max(0, G.flash - dt); }
}

// ---------- Rendering ----------
function polygon(x, y, r, sides, rot, inner) {
  ctx.beginPath();
  const n = inner ? sides * 2 : sides;
  for (let i = 0; i < n; i++) {
    const a = rot + i / n * TAU, rr = inner && i % 2 ? r * inner : r;
    ctx.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
  }
  ctx.closePath();
}

function drawBackground(time) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(bg, 0, 0, canvas.width, canvas.height);
  ctx.setTransform(dpr * scale, 0, 0, dpr * scale, 0, 0);
  ctx.fillStyle = '#cfe8ff';
  for (const s of stars) {
    const y = ((s.y + time * 0.012 * s.z) % 1) * H;
    ctx.globalAlpha = 0.25 + 0.5 * s.z * (0.6 + 0.4 * Math.sin(time * 2 + s.t));
    ctx.fillRect(s.x * W, y, s.z * 2.6, s.z * 2.6);
  }
  // Slowly drifting hex rings give the sky depth.
  ctx.strokeStyle = '#8b6cff'; ctx.lineWidth = 1.5;
  for (let i = 0; i < 6; i++) {
    const k = ((time * 0.05 + i / 6) % 1);
    ctx.globalAlpha = 0.16 * Math.sin(k * Math.PI);
    polygon(W / 2, H / 2, 40 + k * Math.max(W, H) * 0.75, 6, time * 0.05 + i * 0.2); ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function drawTether(head, moon, hot, over, time) {
  ctx.lineCap = 'round';
  ctx.globalCompositeOperation = 'lighter';
  const color = over ? '#ffd84a' : '#ff4fd8';
  ctx.beginPath(); ctx.moveTo(head.x, head.y); ctx.lineTo(moon.x, moon.y);
  if (hot) {
    ctx.strokeStyle = color; ctx.globalAlpha = 0.25; ctx.lineWidth = over ? 38 : 20; ctx.stroke();
    ctx.globalAlpha = 0.9; ctx.lineWidth = (over ? 12 : 6) + Math.sin(time * 30); ctx.stroke();
    ctx.globalAlpha = 1; ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2; ctx.stroke();
  } else {
    ctx.strokeStyle = '#8d7fc4'; ctx.globalAlpha = 0.6; ctx.lineWidth = 2; ctx.setLineDash([5, 8]); ctx.stroke(); ctx.setLineDash([]);
  }
  ctx.globalAlpha = 1;
  drawGlow(moon.x, moon.y, hot ? 36 : 22, over ? '#ffd84a' : '#ff4fd8');
  ctx.fillStyle = '#fff3fb'; ctx.beginPath(); ctx.arc(moon.x, moon.y, CFG.moonR * 0.75, 0, TAU); ctx.fill();
  ctx.globalCompositeOperation = 'source-over';
}

function drawEnemy(e) {
  const c = COLORS[e.type];
  if (e.warn > 0) { // harmless warning marker
    ctx.strokeStyle = c; ctx.lineWidth = 2; ctx.globalAlpha = 0.7;
    ctx.beginPath(); ctx.arc(e.x, e.y, e.r + e.warn * 22, 0, TAU); ctx.stroke();
    ctx.globalAlpha = 0.3; polygon(e.x, e.y, e.r * 0.7, 3, e.spin); ctx.stroke(); ctx.globalAlpha = 1;
    return;
  }
  if (e.type === 'dasher' && e.mode === 1) {
    ctx.strokeStyle = c; ctx.globalAlpha = 0.45; ctx.lineWidth = 3; ctx.setLineDash([12, 10]);
    ctx.beginPath(); ctx.moveTo(e.x, e.y); ctx.lineTo(e.x + e.vx * 336, e.y + e.vy * 336); ctx.stroke();
    ctx.setLineDash([]); ctx.globalAlpha = 1;
  }
  drawGlow(e.x, e.y, e.r * 2.3, c, 0.65);
  ctx.lineWidth = 3; ctx.strokeStyle = c; ctx.fillStyle = e.type === 'mine' ? '#22020d' : '#160a2e';
  if (e.type === 'drifter') polygon(e.x, e.y, e.r * 1.15, 3, e.spin);
  else if (e.type === 'dasher') polygon(e.x, e.y, e.r * 1.25, 4, e.mode ? Math.atan2(e.vy, e.vx) : e.spin, 0);
  else if (e.type === 'mine') polygon(e.x, e.y, e.r * 1.3, 9, e.spin, 0.55);
  else polygon(e.x, e.y, e.r * 1.1, 6, e.spin);
  ctx.fill(); ctx.stroke();
  ctx.fillStyle = e.type === 'mine' ? c : '#ffffff';
  ctx.beginPath(); ctx.arc(e.x, e.y, e.r * 0.22, 0, TAU); ctx.fill();
}

function label(str, x, y, size, color, alpha = 1) {
  ctx.globalAlpha = alpha;
  ctx.font = '900 ' + size + 'px "Segoe UI", system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.lineWidth = 5; ctx.strokeStyle = '#0b0624'; ctx.strokeText(str, x, y);
  ctx.fillStyle = color; ctx.fillText(str, x, y);
  ctx.globalAlpha = 1;
}

const demo = { head: { x: 0, y: 0 }, moon: { x: 0, y: 0 } };
function render(time) {
  drawBackground(time);
  if (!G || state === 'menu') { // animated title-screen orbit
    const r = Math.min(W, H) * 0.4;
    demo.head.x = W / 2 + Math.cos(time * 1.1) * r; demo.head.y = H / 2 + Math.sin(time * 1.1) * r;
    demo.moon.x = W / 2 + Math.cos(time * 1.1 - 0.75) * r * 1.08; demo.moon.y = H / 2 + Math.sin(time * 1.1 - 0.75) * r * 1.08;
    drawTether(demo.head, demo.moon, true, false, time);
    drawGlow(demo.head.x, demo.head.y, 46, '#38f5ff');
    for (let i = 0; i < 9; i++) {
      const a = i / 9 * TAU - time * 0.25;
      drawEnemy({ type: ['drifter', 'splitter', 'dasher'][i % 3], x: W / 2 + Math.cos(a) * r * 1.3, y: H / 2 + Math.sin(a) * r * 1.3, r: 15, warn: 0, spin: time * 2 + i, mode: 0 });
    }
    return;
  }
  ctx.save();
  if (G.shake > 0 && state === 'play') ctx.translate(rand(-G.shake, G.shake) * 0.6, rand(-G.shake, G.shake) * 0.6);

  for (const g of G.gems) {
    if (g.life < 1.5 && (g.life * 10 | 0) % 2) continue;
    drawGlow(g.x, g.y, 14, '#ffd84a'); ctx.fillStyle = '#fff6c4'; polygon(g.x, g.y, 6, 4, time * 4); ctx.fill();
  }
  for (const p of G.pickups) {
    if (p.life < 2.5 && (p.life * 8 | 0) % 2) continue;
    const c = POWERS[p.kind].color, bob = Math.sin(time * 4) * 4;
    drawGlow(p.x, p.y + bob, 42, c, 0.7);
    ctx.strokeStyle = c; ctx.lineWidth = 3; ctx.fillStyle = '#100a30';
    polygon(p.x, p.y + bob, 18, 6, time); ctx.fill(); ctx.stroke();
    label(p.kind === 'nova' ? '✱' : p.kind[0].toUpperCase() + (p.kind === 'slow' ? 'T' : ''), p.x, p.y + bob + 5, 15, c);
    label(POWERS[p.kind].label, p.x, p.y + bob + 36, 13, c);
  }
  for (const e of G.enemies) drawEnemy(e);
  drawTether(G.head, G.moon, G.hot, G.powers.overdrive > 0, time);

  const blink = G.inv > 0 && (G.inv * 12 | 0) % 2;
  if (!blink) {
    ctx.globalCompositeOperation = 'lighter';
    drawGlow(G.head.x, G.head.y, 38, '#38f5ff');
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = '#eaffff'; ctx.beginPath(); ctx.arc(G.head.x, G.head.y, CFG.headR, 0, TAU); ctx.fill();
    ctx.fillStyle = '#10305a'; ctx.beginPath(); ctx.arc(G.head.x, G.head.y, 4, 0, TAU); ctx.fill();
  }
  if (G.shield) {
    ctx.strokeStyle = '#38f5ff'; ctx.lineWidth = 3; polygon(G.head.x, G.head.y, 26, 6, -time * 2); ctx.stroke();
  }

  ctx.globalCompositeOperation = 'lighter';
  for (const p of particles) {
    if (p.life <= 0) continue;
    ctx.globalAlpha = p.life / p.max; ctx.fillStyle = p.color;
    ctx.fillRect(p.x - p.size / 2, p.y - p.size / 2, p.size, p.size);
  }
  for (const r of rings) {
    ctx.globalAlpha = Math.max(0, r.life); ctx.strokeStyle = r.color; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(r.x, r.y, r.r, 0, TAU); ctx.stroke();
  }
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = 1;
  for (const t of texts) label(t.str, t.x, t.y, t.size, t.color, Math.min(1, t.life * 2));
  ctx.restore();

  // In-canvas HUD: combo, timers, wave banner
  const mult = 1 + Math.min(7, Math.floor(G.combo / 4));
  if (G.combo > 1) {
    label('x' + mult + '  ·  ' + G.combo + ' chain', W / 2, H - 40, 26, '#ffd84a');
    ctx.fillStyle = '#ffd84a'; ctx.fillRect(W / 2 - 60, H - 28, 120 * Math.max(0, G.comboT / CFG.comboTime), 5);
  }
  let row = 0;
  for (const k in G.powers) {
    if (G.powers[k] > 0) label(POWERS[k].label + ' ' + Math.ceil(G.powers[k]), W / 2, H - 76 - row++ * 26, 18, POWERS[k].color);
  }
  if (G.bannerT > 0 && state === 'play') label(G.banner, W / 2, Math.max(150, H * 0.2), 24, '#ffffff', Math.min(1, G.bannerT));
  if (G.flash > 0) { ctx.globalAlpha = G.flash; ctx.fillStyle = '#ff2a6d'; ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; }
}

// ---------- UI and flow ----------
const ICONS = {
  on: '<svg viewBox="0 0 24 24"><path d="M3 9v6h4l5 5V4L7 9zm13-.5v7a4.5 4.5 0 0 0 0-7zM14 3v2a7 7 0 0 1 0 14v2a9 9 0 0 0 0-18z"/></svg>',
  off: '<svg viewBox="0 0 24 24"><path d="M3 9v6h4l5 5V4L7 9zm11 0 2-1.5 2.5 3L21 7.5 22.5 9 20 12l2.5 3-1.5 1.5-2.5-3-2.5 3L14 15l2.5-3z"/></svg>',
  pause: '<svg viewBox="0 0 24 24"><path d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>'
};
function updateIcons() {
  $('muteBtn').innerHTML = userMuted || audio.platformMuted ? ICONS.off : ICONS.on;
  $('muteBtn').setAttribute('aria-label', userMuted ? 'Unmute sound' : 'Mute sound');
}
function renderHearts() {
  $('hearts').innerHTML = Array.from({ length: CFG.maxHp }, (_, i) => `<i class="${i < G.hp ? '' : 'off'}"></i>`).join('');
}
function showBest() {
  $('startBest').textContent = $('overBest').textContent = best.toLocaleString('en-US');
  $('hudBest').textContent = Math.max(best, G ? G.score : 0).toLocaleString('en-US');
}
function screen(id) {
  for (const s of ['startScreen', 'pauseScreen', 'overScreen', 'helpScreen']) $(s).classList.toggle('hidden', s !== id);
  $('hud').classList.toggle('hidden', id === 'startScreen' || state === 'menu');
  $('pauseBtn').classList.toggle('hidden', state !== 'play');
}

let helpOpen = false;
function openHelp() {
  if (helpOpen || state === 'ad') return;
  if (state === 'play') pause(true); // never let the run continue behind the help
  helpOpen = true;
  screen('helpScreen');
  $('helpScreen').scrollTop = 0;
}
function closeHelp() {
  if (!helpOpen) return;
  helpOpen = false;
  screen({ menu: 'startScreen', pause: 'pauseScreen', over: 'overScreen' }[state]);
}

function start() {
  if (state === 'play' || state === 'ad') return;
  audio.unlock();
  keys.clear(); pointer.id = null;
  newRun();
  runs++;
  state = 'play';
  screen(null); renderHearts(); showBest();
  if (document.activeElement) document.activeElement.blur();
  platform.gameplay(true);
  audio.play('start');
}

function pause(manual) {
  if (state !== 'play') return;
  state = 'pause';
  keys.clear(); pointer.id = null;
  screen('pauseScreen');
  // CrazyGames handles focus loss itself, so only report deliberate pauses.
  if (manual) platform.gameplay(false);
}

function resume() {
  if (state !== 'pause') return;
  audio.unlock();
  state = 'play';
  G.target.x = G.head.x; G.target.y = G.head.y;
  G.inv = Math.max(G.inv, 0.6);
  screen(null);
  if (document.activeElement) document.activeElement.blur();
  platform.gameplay(true);
}

let overAt = 0, reviveOfferedAt = -Infinity;
function gameOver() {
  state = 'over';
  overAt = performance.now();
  platform.gameplay(false);
  audio.play('over');
  const isBest = G.score > best;
  if (isBest) { best = G.score; store.set('cometTether.best', best); }
  showBest();
  $('finalScore').textContent = G.score.toLocaleString('en-US');
  $('newBest').classList.toggle('hidden', !isBest);
  $('overTime').textContent = Math.floor(G.t / 60) + ':' + String(Math.floor(G.t % 60)).padStart(2, '0');
  $('overCombo').textContent = G.maxCombo;
  // Optional rewarded revive: only when ads are on, once per run, and not too often.
  const offer = CFG.adsEnabled && !!sdk && !G.revived && G.t > 20 && overAt - reviveOfferedAt >= CFG.reviveCooldown * 1000;
  if (offer) reviveOfferedAt = overAt;
  $('reviveBtn').classList.toggle('hidden', !offer);
  $('reviveBtn').disabled = false;
  $('adNote').textContent = '';
  screen('overScreen');
}

function playAgain() {
  if (state !== 'over' || performance.now() - overAt < 450) return; // stops accidental taps
  // CrazyGames: offer a rewarded revive OR a midgame ad at a break, never both.
  const offeredRevive = !$('reviveBtn').classList.contains('hidden');
  if (CFG.adsEnabled && sdk && !offeredRevive && runs >= 2 && G.t > 30) {
    state = 'ad';
    platform.ad('midgame', () => { state = 'over'; start(); });
  } else start();
}

function revive() {
  if (state !== 'over' || G.revived) return;
  state = 'ad';
  $('reviveBtn').disabled = true;
  platform.ad('rewarded', ok => {
    if (!ok) {
      state = 'over';
      $('adNote').textContent = 'No ad available right now. You can still play again.';
      return;
    }
    G.revived = true; G.hp = 2; G.inv = 3; G.combo = 0;
    G.enemies = []; G.nextWave = 2; G.target.x = G.head.x; G.target.y = G.head.y;
    state = 'pause'; // let the player get ready before resuming
    screen('pauseScreen');
    popText(G.head.x, G.head.y - 50, 'REVIVED!', '#9dff5a', 36);
    renderHearts();
  });
}

function toggleMute() {
  userMuted = !userMuted;
  store.set('cometTether.muted', userMuted ? '1' : '0');
  audio.unlock(); audio.apply(); updateIcons();
}

// ---------- Input ----------
const pointer = { id: null, x: 0, y: 0 };
canvas.addEventListener('pointerdown', e => {
  window.focus(); audio.unlock();
  if (state !== 'play') return;
  if (e.pointerType !== 'mouse' && pointer.id === null) {
    pointer.id = e.pointerId; pointer.x = e.clientX; pointer.y = e.clientY;
    G.target.x = G.head.x; G.target.y = G.head.y;
  }
});
addEventListener('pointermove', e => {
  if (state !== 'play') return;
  if (e.pointerType === 'mouse') { G.target.x = e.clientX / scale; G.target.y = e.clientY / scale; }
  else if (e.pointerId === pointer.id) { // relative drag keeps the finger off the comet
    G.target.x = clamp(G.target.x + (e.clientX - pointer.x) / scale * 1.35, 0, W);
    G.target.y = clamp(G.target.y + (e.clientY - pointer.y) / scale * 1.35, 0, H);
    pointer.x = e.clientX; pointer.y = e.clientY;
  }
});
const release = e => { if (e.pointerId === pointer.id) pointer.id = null; };
addEventListener('pointerup', e => { release(e); audio.unlock(); });
addEventListener('pointercancel', release);
addEventListener('touchend', () => audio.unlock(), { passive: true });

addEventListener('keydown', e => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  if (e.repeat || e.ctrlKey || e.metaKey || e.altKey || state === 'ad') return;
  if (e.code === 'KeyM') toggleMute();
  else if (helpOpen) {
    if (['KeyH', 'Space', 'Enter', 'Escape'].includes(e.code)) { e.preventDefault(); closeHelp(); }
    return;
  }
  else if (e.code === 'KeyH') openHelp();
  else if (e.code === 'KeyP') { if (state === 'play') pause(true); else resume(); }
  else if (e.code === 'Space' || e.code === 'Enter') {
    e.preventDefault();
    if (state === 'menu') start(); else if (state === 'pause') resume(); else if (state === 'over') playAgain();
  } else if (e.code === 'KeyR' && state === 'over') playAgain();
  keys.add(e.code);
});
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('wheel', e => { if (state === 'play') e.preventDefault(); }, { passive: false });
addEventListener('contextmenu', e => e.preventDefault());
addEventListener('blur', () => { keys.clear(); pause(false); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { pause(false); if (audio.ac) audio.ac.suspend().catch(() => {}); }
  else if (audio.ac) audio.ac.resume().catch(() => {});
});
addEventListener('resize', resize);

$('playBtn').addEventListener('click', start);
$('helpBtn').addEventListener('click', e => { e.currentTarget.blur(); if (helpOpen) closeHelp(); else openHelp(); });
$('helpCloseBtn').addEventListener('click', closeHelp);
$('resumeBtn').addEventListener('click', resume);
$('restartBtn').addEventListener('click', () => { if (state === 'pause') { platform.gameplay(false); start(); } });
$('againBtn').addEventListener('click', playAgain);
$('reviveBtn').addEventListener('click', revive);
$('muteBtn').addEventListener('click', e => { toggleMute(); e.currentTarget.blur(); });
$('pauseBtn').addEventListener('click', () => pause(true));

// ---------- Main loop: fixed timestep, so 60 Hz and 165 Hz play identically ----------
let last = performance.now(), acc = 0, slow = 0, shownScore = 0;
const perf = { fps: 60, frames: 0, since: performance.now() };
function frame(now) {
  requestAnimationFrame(frame);
  const elapsed = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  perf.frames++;
  if (now - perf.since > 1000) {
    perf.fps = perf.frames * 1000 / (now - perf.since); perf.frames = 0; perf.since = now;
    // Drop render resolution on weak devices.
    slow = state === 'play' && perf.fps < 45 ? slow + 1 : 0;
    if (slow >= 3 && dprCap > 1) { dprCap = Math.max(1, dprCap - 0.5); slow = 0; resize(); }
  }
  if (state === 'play') {
    acc += elapsed;
    while (acc >= CFG.step && state === 'play') { update(CFG.step); acc -= CFG.step; }
  } else acc = 0;
  if (state !== 'pause') updateFx(elapsed);
  if (G && G.score !== G.shown) {
    G.shown = G.score;
    const el = $('score');
    el.textContent = G.score.toLocaleString('en-US');
    if (G.score > shownScore) { el.classList.remove('bump'); requestAnimationFrame(() => el.classList.add('bump')); }
    shownScore = G.score;
    if (G.score > best) $('hudBest').textContent = G.score.toLocaleString('en-US');
  }
  render(now / 1000);
}

resize();
$('pauseBtn').innerHTML = ICONS.pause;
updateIcons();
showBest();
platform.init();
requestAnimationFrame(frame);

// Test hook, active only with ?debug in the URL.
if (debug) window.__ct = { get G() { return G; }, get state() { return state; }, get best() { return best; }, perf, step(n) { for (let i = 0; i < n && state === 'play'; i++) update(CFG.step); }, spawn, collect, size: () => ({ W, H, scale }) };
})();
