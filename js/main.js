// ============================================================
// 雲海之上 — 玉山日出 互動牆引擎(展場模擬版)
//
// 架構重點:輸入抽象層。畫面引擎只認三種「正規化事件」:
//   presence {x, y}   — 有人在牆前的位置(0~1)
//   stroke   {points} — 一段畫畫手勢的軌跡
//   tap      {x, y}   — 一次觸碰
// 模擬時由滑鼠/觸控發出這些事件;正式展場由感測器橋接程式
// (LiDAR / 深度攝影機 → WebSocket)發出「一模一樣」的事件,
// 引擎完全不用改。網址加 ?ws=ws://host:port 即可接上感測器。
// ============================================================

const canvas = document.getElementById("wall");
const ctx = canvas.getContext("2d");
const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let W = 0, H = 0, DPR = 1;

// ---------- 工具 ----------
function mulberry32(seed) {
  return function () {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const lerp = (a, b, k) => a + (b - a) * k;

function lerpColor(c1, c2, k) {
  return [
    Math.round(lerp(c1[0], c2[0], k)),
    Math.round(lerp(c1[1], c2[1], k)),
    Math.round(lerp(c1[2], c2[2], k)),
  ];
}

const rgb = (c, a = 1) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

// ---------- 色彩腳本:破曉 → 日出(浮世繪的暮藍與曙色)----------
const SKY_PREDAWN = [[24, 31, 58], [60, 74, 107], [201, 141, 107]];
const SKY_MORNING = [[157, 184, 207], [217, 196, 176], [242, 217, 176]];
const SUN_COLOR = [246, 216, 168];

// 山稜由遠到近
const RIDGES = [
  { depth: 0.10, baseY: 0.52, amp: 0.050, seed: 11, far: [183, 194, 208], near: [199, 208, 220] },
  { depth: 0.22, baseY: 0.58, amp: 0.075, seed: 23, far: [143, 160, 181], near: [120, 138, 162], yushan: true },
  { depth: 0.40, baseY: 0.68, amp: 0.080, seed: 37, far: [95, 115, 144], near: [76, 95, 124] },
  { depth: 0.65, baseY: 0.78, amp: 0.085, seed: 51, far: [61, 79, 107], near: [47, 63, 90] },
  { depth: 1.00, baseY: 0.90, amp: 0.070, seed: 77, far: [38, 51, 74], near: [28, 38, 58] },
];
const PARALLAX_MAX = 26; // 視差最大位移(CSS px)

let ridgeCanvases = [];

// 玉山主峰側影:主峰 + 東峰的肩線
function yushanPeak(u) {
  const main = Math.exp(-Math.pow((u - 0.46) / 0.045, 2)) * 1.0;
  const east = Math.exp(-Math.pow((u - 0.56) / 0.035, 2)) * 0.55;
  const shoulder = Math.exp(-Math.pow((u - 0.36) / 0.08, 2)) * 0.35;
  return main + east + shoulder;
}

function buildRidges() {
  ridgeCanvases = RIDGES.map((r) => {
    const pad = Math.ceil(PARALLAX_MAX * r.depth * DPR) + 4;
    const w = W + pad * 2;
    const off = document.createElement("canvas");
    off.width = w;
    off.height = H;
    const c = off.getContext("2d");
    const rnd = mulberry32(r.seed);
    const ph = [rnd() * 7, rnd() * 7, rnd() * 7];

    c.beginPath();
    c.moveTo(0, H);
    for (let x = 0; x <= w; x += 3) {
      const u = x / w;
      let y = r.baseY
        - r.amp * (0.55 * Math.sin(u * 4.2 + ph[0]) + 0.3 * Math.sin(u * 9.7 + ph[1]) + 0.15 * Math.sin(u * 23 + ph[2]));
      if (r.yushan) y -= 0.16 * yushanPeak(u);
      c.lineTo(x, y * H);
    }
    c.lineTo(w, H);
    c.closePath();

    const g = c.createLinearGradient(0, (r.baseY - r.amp - 0.18) * H, 0, H);
    g.addColorStop(0, rgb(r.far));
    g.addColorStop(1, rgb(r.near));
    c.fillStyle = g;
    c.fill();
    return { canvas: off, pad };
  });
}

// ---------- 場景狀態 ----------
const presence = { x: 0.5, y: 0.6, tx: 0.5, ty: 0.6, active: false, last: 0 };
let clouds = [];
let sparkles = [];
let strokes = [];   // {pts:[{x,y}], alpha, live}
let birds = [];     // {pts, lens, total, s, speed, phase, dir, alive, alpha, free:{x,y,vx,vy}}
let blossoms = [];  // {x, y, t, petals:[{ang, dist, speed, rot, size}]}

function initScene() {
  const rnd = mulberry32(2026);
  clouds = Array.from({ length: 16 }, (_, i) => ({
    x: rnd() * 1.2 - 0.1,
    y: 0.52 + rnd() * 0.34,
    rx: 0.10 + rnd() * 0.16,
    ry: 0.030 + rnd() * 0.035,
    vx: (0.004 + rnd() * 0.010) * (rnd() > 0.25 ? 1 : -1),
    a: 0.35 + rnd() * 0.4,
    front: i % 3 === 0, // 三分之一的雲飄在近山前
    ox: 0,
  }));
  sparkles = Array.from({ length: 36 }, () => ({
    x: rnd(), y: 0.35 + rnd() * 0.55,
    vy: 0.004 + rnd() * 0.008,
    ph: rnd() * 7,
  }));
}

// ---------- 正規化事件:引擎的唯一入口 ----------
function onPresence(x, y) {
  presence.tx = x;
  presence.ty = y;
  presence.active = true;
  presence.last = performance.now();
}

function onStroke(points) {
  if (points.length < 6) return;
  strokes.push({ pts: points.map((p) => ({ x: p.x, y: p.y })), t0: performance.now() / 1000 });
  spawnBirds(points);
  Audio.flutter();
}

function onTap(x, y) {
  const rnd = Math.random;
  blossoms.push({
    x, y, t0: performance.now() / 1000,
    petals: Array.from({ length: 10 }, (_, i) => ({
      ang: (i / 10) * Math.PI * 2 + rnd() * 0.4,
      dist: 0.012 + rnd() * 0.05,
      speed: 0.5 + rnd() * 0.7,
      rot: rnd() * Math.PI,
      size: 0.5 + rnd() * 0.6,
    })),
  });
  Audio.pluck();
}

// ---------- 滑鼠 / 觸控 → 事件(模擬感測器)----------
let drag = null;

canvas.addEventListener("pointermove", (e) => {
  onPresence(e.clientX / innerWidth, e.clientY / innerHeight);
  if (drag) {
    const p = { x: e.clientX / innerWidth, y: e.clientY / innerHeight };
    const lastP = drag[drag.length - 1];
    if (Math.hypot(p.x - lastP.x, p.y - lastP.y) > 0.004) drag.push(p);
  }
});

canvas.addEventListener("pointerdown", (e) => {
  drag = [{ x: e.clientX / innerWidth, y: e.clientY / innerHeight }];
});

window.addEventListener("pointerup", (e) => {
  if (!drag) return;
  if (drag.length >= 6) onStroke(drag);
  else onTap(e.clientX / innerWidth, e.clientY / innerHeight);
  drag = null;
});

// ---------- 吸引模式:?demo=1,閒置時自動演示(展場 attract mode)----------
if (new URLSearchParams(location.search).has("demo")) {
  const playDemo = () => {
    const x0 = 0.2 + Math.random() * 0.25;
    const y0 = 0.3 + Math.random() * 0.25;
    const span = 0.3 + Math.random() * 0.25;
    const pts = Array.from({ length: 26 }, (_, i) => {
      const t = i / 25;
      return { x: x0 + t * span, y: y0 - Math.sin(t * Math.PI) * 0.16 };
    });
    onStroke(pts);
    setTimeout(() => onTap(0.3 + Math.random() * 0.5, 0.5 + Math.random() * 0.25), 1600);
  };
  setTimeout(playDemo, 2200);
  setInterval(playDemo, 18000);
}

// ---------- WebSocket 橋接:正式展場的感測器入口 ----------
const wsUrl = new URLSearchParams(location.search).get("ws");
if (wsUrl) {
  const ws = new WebSocket(wsUrl);
  ws.onmessage = (m) => {
    try {
      const ev = JSON.parse(m.data);
      if (ev.type === "presence") onPresence(ev.x, ev.y);
      else if (ev.type === "stroke") onStroke(ev.points);
      else if (ev.type === "tap") onTap(ev.x, ev.y);
    } catch (_) { /* 忽略格式錯誤的訊息 */ }
  };
}

// ---------- 鳥群:沿筆跡飛行,然後散入天際 ----------
function spawnBirds(pts) {
  const path = pts.map((p) => ({ x: p.x * W, y: p.y * H }));
  const lens = [0];
  for (let i = 1; i < path.length; i++) {
    lens.push(lens[i - 1] + Math.hypot(path[i].x - path[i - 1].x, path[i].y - path[i - 1].y));
  }
  const total = lens[lens.length - 1];
  if (total < 20) return;
  const n = Math.min(14, Math.max(5, Math.round(total / (60 * DPR))));
  const t0 = performance.now() / 1000;
  for (let i = 0; i < n; i++) {
    birds.push({
      path, lens, total, t0,
      s0: -i * (total / n) * 0.5,
      speed: (130 + Math.random() * 90) * DPR,
      phase: Math.random() * 7,
      exit: null, // 飛離筆跡末端後的解析自由飛行
    });
  }
}

function pointAt(b, s) {
  const { path, lens } = b;
  if (s <= 0) return { ...path[0] };
  let i = 1;
  while (i < lens.length && lens[i] < s) i++;
  if (i >= lens.length) return { ...path[path.length - 1] };
  const k = (s - lens[i - 1]) / (lens[i] - lens[i - 1] || 1);
  return {
    x: lerp(path[i - 1].x, path[i].x, k),
    y: lerp(path[i - 1].y, path[i].y, k),
  };
}

// ---------- 音景:Web Audio 合成,不需任何音檔 ----------
const Audio = (() => {
  let ac = null, master = null, on = false;
  let chirpTimer = null, cricketTimer = null;

  function init() {
    ac = new (window.AudioContext || window.webkitAudioContext)();
    master = ac.createGain();
    master.gain.value = 0.5;
    master.connect(ac.destination);

    // 風:白噪音 + 低通,音量緩慢起伏
    const len = ac.sampleRate * 4;
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const noise = ac.createBufferSource();
    noise.buffer = buf; noise.loop = true;
    const lp = ac.createBiquadFilter();
    lp.type = "lowpass"; lp.frequency.value = 320;
    const windGain = ac.createGain();
    windGain.gain.value = 0.05;
    const lfo = ac.createOscillator();
    const lfoGain = ac.createGain();
    lfo.frequency.value = 0.07; lfoGain.gain.value = 0.03;
    lfo.connect(lfoGain).connect(windGain.gain);
    noise.connect(lp).connect(windGain).connect(master);
    noise.start(); lfo.start();

    scheduleChirp(); scheduleCricket();
  }

  // 鳥鳴:短促的下滑頻 FM 啁啾,2~4 聲一組
  function chirp(t0, f0) {
    const o = ac.createOscillator(), g = ac.createGain();
    o.frequency.setValueAtTime(f0, t0);
    o.frequency.exponentialRampToValueAtTime(f0 * 0.6, t0 + 0.09);
    g.gain.setValueAtTime(0, t0);
    g.gain.linearRampToValueAtTime(0.12, t0 + 0.015);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + 0.12);
    o.connect(g).connect(master);
    o.start(t0); o.stop(t0 + 0.14);
  }

  function scheduleChirp() {
    if (!on) return;
    const t = ac.currentTime + 0.05;
    const f = 2200 + Math.random() * 1800;
    const n = 2 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) chirp(t + i * 0.16, f * (1 + i * 0.04));
    chirpTimer = setTimeout(scheduleChirp, 2500 + Math.random() * 5000);
  }

  // 蟲鳴:高頻短脈衝的規律顫音
  function scheduleCricket() {
    if (!on) return;
    const t0 = ac.currentTime + 0.05;
    for (let i = 0; i < 6; i++) {
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = "triangle";
      o.frequency.value = 5200;
      const t = t0 + i * 0.045;
      g.gain.setValueAtTime(0.018, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.03);
      o.connect(g).connect(master);
      o.start(t); o.stop(t + 0.04);
    }
    cricketTimer = setTimeout(scheduleCricket, 1300 + Math.random() * 1800);
  }

  return {
    toggle() {
      if (!ac) init();
      on = !on;
      if (on) { ac.resume(); scheduleChirp(); scheduleCricket(); }
      else { clearTimeout(chirpTimer); clearTimeout(cricketTimer); }
      return on;
    },
    // 觸碰綻花:箏弦般的撥音
    pluck() {
      if (!on) return;
      const t = ac.currentTime;
      const o = ac.createOscillator(), g = ac.createGain();
      o.type = "triangle";
      o.frequency.setValueAtTime(660 + Math.random() * 220, t);
      g.gain.setValueAtTime(0.14, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 1.1);
      o.connect(g).connect(master);
      o.start(t); o.stop(t + 1.2);
    },
    // 鳥群起飛:一陣翅膀的撲簌
    flutter() {
      if (!on) return;
      const t = ac.currentTime;
      const len = ac.sampleRate * 0.4;
      const buf = ac.createBuffer(1, len, ac.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        d[i] = (Math.random() * 2 - 1) * (Math.sin((i / len) * Math.PI * 9) > 0 ? 1 : 0.15);
      }
      const src = ac.createBufferSource();
      src.buffer = buf;
      const bp = ac.createBiquadFilter();
      bp.type = "bandpass"; bp.frequency.value = 900;
      const g = ac.createGain();
      g.gain.setValueAtTime(0.10, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.4);
      src.connect(bp).connect(g).connect(master);
      src.start(t);
    },
  };
})();

document.getElementById("audio-toggle").addEventListener("click", (e) => {
  const on = Audio.toggle();
  e.currentTarget.textContent = on ? "音 · ON" : "音 · OFF";
  e.currentTarget.setAttribute("aria-pressed", String(on));
});

// ---------- 主迴圈 ----------
const CYCLE = 150; // 日出循環秒數
let lastT = performance.now();

function frame(now) {
  const dt = Math.min((now - lastT) / 1000, 0.05);
  lastT = now;

  if (canvas.width !== Math.floor(innerWidth * DPR) || canvas.height !== Math.floor(innerHeight * DPR)) {
    resize();
  }

  // 日出相位:0 = 破曉,1 = 晨光(緩慢往返)
  const phase = reduceMotion ? 0.65 : (Math.sin((now / 1000 / CYCLE) * Math.PI * 2 - Math.PI / 2) + 1) / 2;

  presence.x = lerp(presence.x, presence.tx, 0.06);
  presence.y = lerp(presence.y, presence.ty, 0.06);
  if (now - presence.last > 4000) presence.active = false;

  drawSky(phase);
  drawSun(phase, now);
  drawRidgesAndClouds(dt, now);
  drawSparkles(now);
  drawStrokes(now);
  drawBirds(now);
  drawBlossoms(now);
  drawPresence(now);

  requestAnimationFrame(frame);
}

function drawSky(phase) {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, rgb(lerpColor(SKY_PREDAWN[0], SKY_MORNING[0], phase)));
  g.addColorStop(0.55, rgb(lerpColor(SKY_PREDAWN[1], SKY_MORNING[1], phase)));
  g.addColorStop(1, rgb(lerpColor(SKY_PREDAWN[2], SKY_MORNING[2], phase)));
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

function drawSun(phase, now) {
  const x = W * 0.62;
  const y = H * lerp(0.60, 0.26, phase);
  const r = H * 0.075;
  const halo = ctx.createRadialGradient(x, y, 0, x, y, r * 5);
  halo.addColorStop(0, rgb(SUN_COLOR, 0.35 + phase * 0.2));
  halo.addColorStop(1, rgb(SUN_COLOR, 0));
  ctx.fillStyle = halo;
  ctx.fillRect(x - r * 5, y - r * 5, r * 10, r * 10);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = rgb(SUN_COLOR, 0.92);
  ctx.fill();
}

function drawCloud(cl) {
  const x = (cl.x + cl.ox) * W;
  const y = cl.y * H;
  const rx = cl.rx * W, ry = cl.ry * H;
  const g = ctx.createRadialGradient(x, y, 0, x, y, rx);
  g.addColorStop(0, `rgba(247,243,236,${cl.a})`);
  g.addColorStop(1, "rgba(247,243,236,0)");
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(1, ry / rx);
  ctx.translate(-x, -y);
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(x, y, rx, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function drawRidgesAndClouds(dt, now) {
  // 雲的漂移與「讓路」:有人靠近時被輕輕推開,離開後彈回
  for (const cl of clouds) {
    cl.x += cl.vx * dt * (reduceMotion ? 0.3 : 1);
    if (cl.x > 1.25) cl.x = -0.25;
    if (cl.x < -0.25) cl.x = 1.25;
    let push = 0;
    if (presence.active) {
      const dx = cl.x + cl.ox - presence.x;
      const dy = cl.y - presence.y;
      const d2 = dx * dx + dy * dy * 2.5;
      push = Math.sign(dx || 1) * Math.exp(-d2 / 0.018) * 0.13;
    }
    cl.ox = lerp(cl.ox, push, 0.045);
  }

  const px = (presence.x - 0.5) * 2; // -1 ~ 1,山的視差
  for (let i = 0; i < RIDGES.length; i++) {
    const { canvas: off, pad } = ridgeCanvases[i];
    const shift = -px * PARALLAX_MAX * RIDGES[i].depth * DPR;
    ctx.drawImage(off, -pad + shift, 0);
    if (i === 2) for (const cl of clouds) if (!cl.front) drawCloud(cl); // 雲海主層
    if (i === 3) for (const cl of clouds) if (cl.front) drawCloud(cl);  // 近景雲
  }
}

function drawSparkles(now) {
  if (reduceMotion) return;
  ctx.fillStyle = "rgba(255,244,214,0.5)";
  for (const s of sparkles) {
    s.y -= s.vy * 0.016;
    if (s.y < 0.3) { s.y = 0.92; s.x = Math.random(); }
    const tw = (Math.sin(now * 0.002 + s.ph) + 1) / 2;
    ctx.globalAlpha = tw * 0.5;
    ctx.fillRect(s.x * W, s.y * H, 1.6 * DPR, 1.6 * DPR);
  }
  ctx.globalAlpha = 1;
}

function strokePath(pts) {
  ctx.beginPath();
  ctx.moveTo(pts[0].x * W, pts[0].y * H);
  for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x * W, pts[i].y * H);
}

function drawStrokes(now) {
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  // 畫到一半的墨線
  if (drag && drag.length > 1) {
    strokePath(drag);
    ctx.strokeStyle = "rgba(38,40,48,0.8)";
    ctx.lineWidth = 5 * DPR;
    ctx.stroke();
  }
  // 放手後的墨線淡出,交棒給鳥群(絕對時間驅動,不怕渲染中斷)
  strokes = strokes.filter((s) => now / 1000 - s.t0 < 1.7);
  for (const s of strokes) {
    const alpha = 0.9 - (now / 1000 - s.t0) * 0.55;
    if (alpha <= 0) continue;
    strokePath(s.pts);
    ctx.strokeStyle = `rgba(38,40,48,${alpha})`;
    ctx.lineWidth = 5 * DPR;
    ctx.stroke();
  }
}

function drawBirds(now) {
  ctx.strokeStyle = "rgba(35,44,62,0.9)";
  const tNow = now / 1000;
  const alive = [];
  for (const b of birds) {
    const s = b.s0 + (tNow - b.t0) * b.speed;
    let p = null, ang = 0, alpha = 1;

    if (s < b.total) {
      if (s > 0) {
        const q1 = pointAt(b, Math.max(0, s - 6));
        p = pointAt(b, s);
        ang = Math.atan2(p.y - q1.y, p.x - q1.x);
      }
      alive.push(b);
    } else {
      // 離開筆跡末端:解析式自由飛行(等加速上揚)
      if (!b.exit) {
        const p1 = pointAt(b, b.total - 6), p2 = pointAt(b, b.total);
        const a = Math.atan2(p2.y - p1.y, p2.x - p1.x);
        b.exit = {
          t: b.t0 + (b.total - b.s0) / b.speed,
          x: p2.x, y: p2.y,
          vx: Math.cos(a) * b.speed * 0.9 + (Math.random() - 0.5) * 40 * DPR,
          vy: Math.sin(a) * b.speed * 0.9 - (30 + Math.random() * 50) * DPR,
        };
      }
      const tf = tNow - b.exit.t;
      alpha = 1 - tf * 0.5;
      if (alpha > 0) {
        p = {
          x: b.exit.x + b.exit.vx * tf,
          y: b.exit.y + b.exit.vy * tf - 7 * DPR * tf * tf,
        };
        ang = Math.atan2(b.exit.vy - 14 * DPR * tf, b.exit.vx);
        alive.push(b);
      }
    }
    if (!p) continue;

    // 一隻鳥 = 兩道拍動的弧線
    const flap = Math.sin(now * 0.02 + b.phase) * 0.8;
    const sz = 7 * DPR;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(ang);
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.lineWidth = 1.6 * DPR;
    ctx.beginPath();
    ctx.moveTo(-sz, -sz * 0.5 * flap);
    ctx.quadraticCurveTo(-sz * 0.3, sz * 0.3 * flap, 0, 0);
    ctx.quadraticCurveTo(sz * 0.3, sz * 0.3 * flap, sz, -sz * 0.5 * flap);
    ctx.stroke();
    ctx.restore();
  }
  ctx.globalAlpha = 1;
  birds = alive;
}

function drawBlossoms(now) {
  blossoms = blossoms.filter((bl) => now / 1000 - bl.t0 < 1.6);
  for (const bl of blossoms) {
    const k = Math.min((now / 1000 - bl.t0) / 1.6, 1);
    const fade = 1 - Math.pow(k, 2);

    // 漣漪光環
    ctx.beginPath();
    ctx.arc(bl.x * W, bl.y * H, k * 90 * DPR, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(244,230,214,${0.5 * fade})`;
    ctx.lineWidth = 1.2 * DPR;
    ctx.stroke();

    // 玉山杜鵑:粉白花瓣綻開
    for (const pt of bl.petals) {
      const d = pt.dist * Math.pow(k, 0.6) * pt.speed;
      const x = bl.x * W + Math.cos(pt.ang) * d * W;
      const y = bl.y * H + Math.sin(pt.ang) * d * W - k * 14 * DPR;
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(pt.rot + k * 2);
      ctx.scale(1, 0.55);
      ctx.beginPath();
      ctx.arc(0, 0, 5.5 * DPR * pt.size * (0.4 + k), 0, Math.PI * 2);
      ctx.fillStyle = `rgba(238,206,214,${0.85 * fade})`;
      ctx.fill();
      ctx.restore();
    }
    ctx.beginPath();
    ctx.arc(bl.x * W, bl.y * H, 3 * DPR * (1 - k), 0, Math.PI * 2);
    ctx.fillStyle = `rgba(255,250,244,${fade})`;
    ctx.fill();
  }
}

function drawPresence(now) {
  if (!presence.active) return;
  const x = presence.x * W, y = presence.y * H;
  const r = 130 * DPR * (1 + Math.sin(now * 0.003) * 0.06);
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, "rgba(255,240,210,0.10)");
  g.addColorStop(1, "rgba(255,240,210,0)");
  ctx.fillStyle = g;
  ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

// ---------- 尺寸 ----------
function resize() {
  DPR = Math.min(devicePixelRatio || 1, 2);
  W = canvas.width = Math.floor(innerWidth * DPR);
  H = canvas.height = Math.floor(innerHeight * DPR);
  buildRidges();
}

window.addEventListener("resize", resize);
resize();
initScene();
requestAnimationFrame(frame);
