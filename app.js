// Terp Ladder web app - UI. Created by TeejTimes and 906grown.
import { Puffco, Runner, WebBluetoothTransport, validateCurve, setpointAt, DEFAULT_CURVE, LORAX_SERVICE,
  LEGACY_SERVICE, MAX_SESSION_S, MAX_CLIMB_FPS, limitClimb, maxReach, climbLoad, STEEP_LOAD, ABS_MIN_F, ABS_MAX_F, BOOST_MAX_F, STATE_NAMES, cToF, P, detectVaporEnc, vaporName } from "./puffco.js";
const PLOT_MAX_F = BOOST_MAX_F;   // graph shows up to 640°F so boosted heat stays visible
import { SimProxy } from "./sim.js";

const $ = (id) => document.getElementById(id);
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const C = { bg: css("--bg"), card: css("--card"), hi: css("--hi"), plot: css("--plot"), border: css("--border"),
  grid: css("--grid"), text: css("--text"), dim: css("--dim"), muted: css("--muted"), accent: css("--accent"),
  curve: css("--curve"), sel: css("--sel"), steep: css("--steep"), fast: css("--fast"), target: css("--target"), now: css("--now"),
  fill: "#132237" };
const T_MAX = MAX_SESSION_S, T_VIEW = 90;
// Curve slope colors (°F per second): blue = the bowl follows smoothly, yellow = fast (the bowl may lag
// or overshoot a little), red = near the fastest the Proxy can heat there. Faster climbs aren't allowed.
const FAST_FPS = 3;
const segColor = (f0, f1, dt) => climbLoad(f0, f1, dt) > STEEP_LOAD ? C.steep : dt > 0 && (f1 - f0) / dt > FAST_FPS ? C.fast : C.curve;
const store = {
  get(k, d) { try { const v = localStorage.getItem("hs." + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem("hs." + k, JSON.stringify(v)); } catch (e) {} },
};

// ------------------------------------------------------------------ state
const S = {
  device: null, transport: null, p: null, demo: false, busy: false, releasedForSwitch: false,
  status: {}, runner: null, running: false, lastRows: null, wakeLock: null, audio: null,
  alertReady: false, alertWarn: false, counted: false,
  curveName: null, points: DEFAULT_CURVE.points.map((p) => [...p]), vapor: "keep",
  sel: null, drag: null, view: T_VIEW, hover: null,
};

// ------------------------------------------------------------------ log / toast / dialogs
function log(msg) {
  const el = $("log");
  el.textContent += msg + "\n";
  if (el.textContent.length > 60000) el.textContent = el.textContent.slice(-40000);
  el.scrollTop = el.scrollHeight;
  $("last").textContent = msg;
}
let toastT = null;
function toast(msg, kind = "ok") {
  const t = $("toast"); t.textContent = msg; t.className = "show " + (kind === "ok" ? "" : kind);
  clearTimeout(toastT); toastT = setTimeout(() => (t.className = ""), 3000);
}
function dialog(title, text, { input = null, ok = "OK", cancel = "Cancel" } = {}) {
  return new Promise((resolve) => {
    const d = $("dlg");
    $("dlgT").textContent = title; $("dlgP").textContent = text;
    const inp = $("dlgIn"); inp.hidden = input === null; if (input !== null) inp.value = input;
    $("dlgYes").textContent = ok; $("dlgNo").textContent = cancel; $("dlgNo").hidden = cancel === null;
    const done = (v) => { d.close(); $("dlgYes").onclick = $("dlgNo").onclick = null; resolve(v); };
    $("dlgYes").onclick = () => done(input !== null ? inp.value : true);
    $("dlgNo").onclick = () => done(input !== null ? null : false);
    d.showModal(); if (input !== null) setTimeout(() => inp.select(), 50);
  });
}

// ------------------------------------------------------------------ alerts / wake lock
function beep(n) {
  if (!$("optAlerts").checked) return;
  try { navigator.vibrate && navigator.vibrate(Array.from({ length: n * 2 - 1 }, (_, i) => (i % 2 ? 110 : 160))); } catch (e) {}
  try {
    const ac = S.audio || (S.audio = new (window.AudioContext || window.webkitAudioContext)());
    for (let i = 0; i < n; i++) {
      const o = ac.createOscillator(), g = ac.createGain(), t = ac.currentTime + i * 0.28;
      o.frequency.value = 1400; o.connect(g); g.connect(ac.destination);
      g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.25, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16); o.start(t); o.stop(t + 0.18);
    }
  } catch (e) {}
}
async function wake(on) {
  try {
    if (on && $("optWake").checked && "wakeLock" in navigator && !S.wakeLock) {
      S.wakeLock = await navigator.wakeLock.request("screen");
      S.wakeLock.addEventListener("release", () => (S.wakeLock = null));
    } else if (!on && S.wakeLock) { await S.wakeLock.release(); S.wakeLock = null; }
  } catch (e) {}
}

// ------------------------------------------------------------------ connection
function connected() { return !!(S.p && S.p.connected); }

function deviceKey() { return S.demo ? "demo" : (S.device && (S.device.id || S.device.name)) || "puffco"; }
async function openTransport(transport, label) {
  S.transport = transport;
  const p = new Puffco(transport, log);
  await p.unlock();
  S.p = p;
  S.status = {};
  // The Puffco's clock speed never changes, so remember it per device instead of timing it on every START
  const key = deviceKey();
  const savedRate = store.get("clock." + key, null);
  if (savedRate) { p._clockRate = savedRate; p._clockFromCache = true; }
  poll(true);
  if (!savedRate) setTimeout(() => { if (S.p === p && p.connected && !S.running)
    p.clockRate().then((r) => { if (r) store.set("clock." + key, r); }).catch(() => {}); }, 1500);
  toast(`Connected to ${label}`);
  $("phase").textContent = "Ready. Pick or draw a curve, then press START.";
}

// ---- Tester counter: each browser counts once, the first time it connects a real Puffco ----
const COUNTER_URL = "https://abacus.jasoncameron.dev";
const COUNTER_KEY = "terp-ladder-906grown/testers";
function showTesters(n) {
  const el = $("testers");
  if (!el) return;
  n = Number(n);
  if (!Number.isFinite(n) || n < 1) { el.hidden = true; return; }
  el.textContent = `${n.toLocaleString()} ${n === 1 ? "tester" : "testers"}`;
  el.hidden = false;
}
async function counterCall(kind) {
  try {
    const r = await fetch(`${COUNTER_URL}/${kind}/${COUNTER_KEY}`, { cache: "no-store" });
    if (!r.ok) return null;
    const d = await r.json();
    return d && d.value != null ? d.value : null;
  } catch (e) { return null; }
}
async function loadTesters() { showTesters(await counterCall("get")); }
async function countTester() {
  if (store.get("testerCounted", false)) return;
  const v = await counterCall("hit");
  if (v != null) { store.set("testerCounted", true); showTesters(v); }
}

async function connect({ chooser = false, all = false } = {}) {
  if (S.busy || connected()) return;
  if (S.demo) return connectDemo();
  if (!navigator.bluetooth) {
    showNotice("This browser can't use Bluetooth. Use Chrome on Android, or Chrome / Edge on a computer. On iPhone, use the Bluefy browser.");
    return;
  }
  S.busy = true; S.waitStart = performance.now(); S.waitLabel = "Connecting"; render();
  try {
    let device = chooser ? null : S.device;
    if (!device && !chooser && navigator.bluetooth.getDevices) {
      try {
        const saved = store.get("deviceId", null);
        const known = (await navigator.bluetooth.getDevices()).filter((d) => d.id === saved);
        if (known.length) device = known[0];
      } catch (e) {}
    }
    if (!device) {
      log(all ? "Opening the list of all nearby Bluetooth devices…" : "Opening Chrome's device list…");
      const savedName = store.get("deviceName", "");
      const opts = all ? { acceptAllDevices: true, optionalServices: [LORAX_SERVICE, LEGACY_SERVICE] } : {
        filters: [{ services: [LORAX_SERVICE] }, { namePrefix: "Puffco" }, { namePrefix: "Proxy" }, { namePrefix: "Peak" },
          ...(savedName ? [{ name: savedName }] : [])],
        optionalServices: [LORAX_SERVICE, LEGACY_SERVICE] };
      device = await navigator.bluetooth.requestDevice(opts);
    }
    S.device = device;
    store.set("deviceId", device.id); store.set("deviceName", device.name || "");
    if (!device._hsListener) {
      device.addEventListener("gattserverdisconnected", () => { log("Bluetooth link closed."); render(); });
      device._hsListener = true;
    }
    log(`Connecting to ${device.name || "Puffco"}…`);
    const tr = new WebBluetoothTransport(device);
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try { await tr.open(); lastErr = null; break; }
      catch (e) { lastErr = e; if (/control service|old firmware/.test(e.message)) break; log(`Attempt ${attempt + 1} failed (${e.message}); retrying…`); await new Promise((r) => setTimeout(r, 1200)); }
    }
    if (lastErr) throw lastErr;
    await openTransport(tr, device.name || "your Puffco");
    if (connected()) countTester();
  } catch (e) {
    log(`Connect: ${e.name}: ${e.message}`);
    if (e.name === "NotFoundError") {
      await dialog(all ? "No device picked" : "Didn't see your Puffco?",
        (all ? "" : "If you renamed it (like “Gandolf”), it may not show in the short list - use “Scan all devices” under the Connect button.\n\n") +
        "If the list was empty or closed by itself, check on the phone:\n" +
        "• Bluetooth is on and Location is on (Android needs Location for Bluetooth scanning)\n" +
        "• Settings → Apps → Chrome → Permissions: allow “Nearby devices” and “Location”\n" +
        "• You're using Chrome (other browsers like Opera can't reach the Puffco)\n" +
        "• The Puffco is awake (press its button)\n" +
        "• The Puffco app is fully closed: swipe it away from recent apps (or Settings → Apps → Puffco → Force stop). Minimizing isn't enough.\n" +
        "• Phone's Bluetooth settings: the Puffco isn't shown as “Connected” to something else", { cancel: null });
    } else if (e.name === "SecurityError") {
      await dialog("Chrome blocked the scan", "Chrome only opens the device list straight after a tap. Tap Connect (or Scan all devices) again.", { cancel: null });
    } else {
      log(`Connect failed: ${e.message}`);
      await dialog("Couldn't connect", `${e.message}\n\nCheck that:\n• The Puffco is awake (press its button)\n• The Puffco app is fully closed: swipe it away from recent apps, don't just minimize it\n• You're using Chrome\n\nThen try again.`, { cancel: null });
    }
  } finally { S.busy = false; render(); }
}

async function connectDemo() {
  S.demo = true; S.busy = true; S.waitStart = performance.now(); S.waitLabel = "Starting demo"; render();
  try {
    if (!S.sim) S.sim = new SimProxy({ followCycle: true });
    S.sim.connected = true;
    log("Demo mode: a simulated Puffco Proxy (nothing is heating).");
    await openTransport(S.sim, "the demo Proxy");
  } finally { S.busy = false; render(); }
}

function disconnect(reason = "") {
  if (S.running) return;
  if (S.transport) S.transport.disconnect();
  S.p = null; S.transport = null; S.status = {};
  if (reason) log(reason);
  render();
}

// release the Puffco when the user switches to another app, and grab it back on return
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    if (connected() && !S.running && !S.demo && $("optRelease").checked) {
      S.releaseTimer = setTimeout(() => {
        if (document.visibilityState === "hidden" && !S.running && connected()) {
          S.releasedForSwitch = true; disconnect("Let go of the Puffco while you're in another app.");
        }
      }, 1500);
    } else if (S.running) log("Heads-up: keep Terp Ladder open during a session; some phones pause apps in the background.");
  } else {
    clearTimeout(S.releaseTimer);
    if (S.running) wake(true);
    if (S.releasedForSwitch && !connected()) { S.releasedForSwitch = false; log("Welcome back - reconnecting…"); connect(); }
  }
});

// ------------------------------------------------------------------ idle polling
let pollBusy = false;
async function poll(first = false) {
  if (!connected() || S.running || pollBusy) return;
  pollBusy = true;
  try {
    const p = S.p, s = S.status;
    const c = await p.liveTempC();
    s.temp = c === null ? null : cToF(c);
    s.st = await p.state();
    s.bat = await p.battery();
    if (first || s.name === undefined) { s.name = await p.name(); s.chamber = await p.chamber(); renderVapor(); }
    if (first || !s.dabsAt || Date.now() - s.dabsAt > 30000) { s.dabs = await p.dabs(); s.dabsAt = Date.now(); }
    // which vapor mode the borrowed slot is on, for curves set to "Keep"
    const slot = +$("optSlot").value - 1;
    if (first || s.vaporSlot !== slot || !s.vaporAt || Date.now() - s.vaporAt > 15000) {
      const raws = [];
      for (let i = 0; i < 4; i++) raws.push(await p.read(P.slotVapor(i), 8));
      const enc = detectVaporEnc(raws);
      const name = enc && raws[slot] ? vaporName(raws[slot], enc) : null;
      s.vaporSlot = slot; s.vaporAt = Date.now();
      if (name !== s.slotVapor) { s.slotVapor = name && name !== "?" ? name : null; renderVapor(); onCurveChange(); }
    }
  } catch (e) {} finally { pollBusy = false; }
}
setInterval(poll, 2000);

// ------------------------------------------------------------------ curves
// Built-in curves, in folders. Samples = general-purpose curves (the first two test sets; a few climbs in
// the second set arrive 0.5-2 s later than drawn so they fit the Proxy's heater). Strain Library = curves
// made and tested for a specific concentrate, each with its own vapor mode. Meant to grow (community later).
const PRESET_GROUPS = {
  "Strain Library": ["Gelato Spritz Sugar", "OG Kush Live Resin", "Headband x Sub Zero Live Rosin"],
  "Samples": ["Low to High", "Terp Climb", "Low-Temp Terpene Savor", "Cold Start Accelerator", "Late Bloomer", "Full-Spectrum Marathon", "High-Heat Finisher", "Double-Boost Curve", "Micro-Creep", "Stair Step", "The Terp Ladder", "The Monoterpene Soak", "The S-Curve", "Cold-Start Rocket", "Two-Stage Flavor & Finish", "The Slow Burn Marathon", "The Exponential Kick", "Cannabinoid Deep Dive", "Three-Step Staircase", "Quick Terp Tease"],
};
// Strain Library entries are an encyclopedia: one entry per strain + concentrate type. Each has a short
// flavor journey (no temperatures) and how many tested submissions its curve is built from (averaged).
const STRAIN_META = {
  "Gelato Spritz Sugar": {
    "strain": "Gelato Spritz",
    "type": "Sugar",
    "submissions": 1
  },
  "OG Kush Live Resin": {
    "strain": "OG Kush",
    "type": "Live resin",
    "submissions": 1
  },
  "Headband x Sub Zero Live Rosin": {
    "strain": "Headband x Sub Zero",
    "type": "Live rosin",
    "submissions": 1
  }
};
// A dab only counts toward submitting when the exact curve (points + vapor) finished cleanly on a real Puffco.
var TESTS_TO_SUBMIT = 5;
function curveKey(pts) { return JSON.stringify(pts.map((p) => [Math.round(p[0] * 2) / 2, Math.round(p[1])])); }
(function migrateCurveKeys() {   // older keys were [vapor, points]; merge them onto the points-only key
  for (const k of ["testRuns", "submitted"]) {
    const m = store.get(k, {}), out = {}; let changed = false;
    for (const [key, v] of Object.entries(m)) {
      let nk = key; try { const a = JSON.parse(key); if (typeof a[0] === "string") { nk = JSON.stringify(a[1]); changed = true; } } catch (e) {}
      out[nk] = k === "testRuns" ? (out[nk] || 0) + v : (out[nk] || v);
    }
    if (changed) store.set(k, out);
  }
})();
// Hold at the end is part of a curve. Strain Library curves end on their peak; the hold is set here.
const DEFAULT_HOLD = 10, HOLD_STEP = 5;
const PRESET_HOLD = {"Gelato Spritz Sugar": 10, "OG Kush Live Resin": 12, "Headband x Sub Zero Live Rosin": 10};
// earlier versions of these curves ended with a flat stretch instead of a hold; copies saved that way get updated
const PRESET_OLD = {"Gelato Spritz Sugar": [[0, 450], [15, 450], [35, 490], [52, 525], [65, 565], [75, 565]], "OG Kush Live Resin": [[0, 460], [12, 460], [32, 500], [40, 500], [55, 540], [66, 575], [78, 575]], "Headband x Sub Zero Live Rosin": [[0, 440], [18, 440], [38, 475], [48, 475], [62, 515], [74, 560], [84, 560]]};
(function migrateTrimmedStrains() {   // Strain Library curves lost their flat end (now a hold): move their counts
  const key = (pts) => JSON.stringify(pts.map((p) => [Math.round(p[0] * 2) / 2, Math.round(p[1])]));
  for (const k of ["testRuns", "dabRuns", "demoRuns"]) {
    const m = store.get(k, null); if (!m) continue; let changed = false;
    for (const old of Object.values(PRESET_OLD)) { const o = key(old), n = key(old.slice(0, -1)); if (m[o]) { m[n] = (m[n] || 0) + m[o]; delete m[o]; changed = true; } }
    if (changed) store.set(k, m);
  }
})();
// vapor mode a built-in comes with (others start on the last mode you used)
const PRESET_VAPOR = {"Gelato Spritz Sugar": "smooth", "OG Kush Live Resin": "bold", "Headband x Sub Zero Live Rosin": "smooth"};
const PRESET_NOTES = {
  "Gelato Spritz Sugar": "Opens bright with citrus and floral top notes, settles into a sweet, creamy middle with a touch of spice, then finishes warm to clean out the bowl.",
  "OG Kush Live Resin": "Starts with lemon and pine, lingers on an earthy, peppery core, then builds into heavy gas with a clean-out finish.",
  "Headband x Sub Zero Live Rosin": "Starts cool and citrusy, eases into a creamy, sweet middle, then turns to diesel and pepper with a gentle clean-out.",
  "The Terp Ladder": "Hits 8 distinct boiling-point rungs with fast, vertical climbs between flat flavor holds.",
  "The Monoterpene Soak": "Targets delicate, volatile terpenes (Myrcene, Limonene, Pinene) below 430F before clearing.",
  "The S-Curve": "Starts slow, accelerates rapidly through middle boiling points, and levels off smoothly.",
  "Cold-Start Rocket": "Mirrors a traditional torch cold-start: low puddle melt then max-speed climb to clouds.",
  "Two-Stage Flavor & Finish": "Splits the session into a low-temp tasting plateau and a high-temp extraction plateau.",
  "The Slow Burn Marathon": "Uses the full 2-minute limit with a linear, steady climb of ~1.6F per second.",
  "The Exponential Kick": "Hangs in the low 400s for two-thirds of the session, then exponentially curves up.",
  "Cannabinoid Deep Dive": "Focuses on spicier terpenes (Caryophyllene, Humulene) and full cannabinoid activation.",
  "Three-Step Staircase": "Simplified ladder with three generous 20-second plateaus for easy draw pacing.",
  "Quick Terp Tease": "Short, punchy curve for smaller dabs capturing low-temp flavor and a warm finish."
};
const PRESETS = {
  "Gelato Spritz Sugar": [[0, 450], [15, 450], [35, 490], [52, 525], [65, 565]],
  "OG Kush Live Resin": [[0, 460], [12, 460], [32, 500], [40, 500], [55, 540], [66, 575]],
  "Headband x Sub Zero Live Rosin": [[0, 440], [18, 440], [38, 475], [48, 475], [62, 515], [74, 560]],
  "Low to High": [[0, 430], [25, 480], [50, 530], [75, 570], [100, 600]],
  "Terp Climb": [[0, 440], [15, 440], [35, 480], [45, 480], [75, 540], [90, 570], [100, 585]],
  "Low-Temp Terpene Savor": [[0, 420], [30, 455], [60, 490]],
  "Cold Start Accelerator": [[0, 400], [50, 540], [70, 540]],
  "Late Bloomer": [[0, 460], [30, 460], [60, 550]],
  "Full-Spectrum Marathon": [[0, 430], [45, 515], [90, 600]],
  "High-Heat Finisher": [[0, 510], [40, 610], [60, 610]],
  "Double-Boost Curve": [[0, 470], [25, 525], [45, 525], [65, 580], [80, 580]],
  "Micro-Creep": [[0, 490], [30, 505], [60, 520]],
  "Stair Step": [[0, 450], [8, 450], [22, 490], [29, 490], [43, 530], [50, 530], [62, 565], [70, 565], [82, 600], [90, 600]],
  "The Terp Ladder": [[0, 400], [6, 400], [7.5, 425], [18, 425], [19.5, 450], [30, 450], [31.5, 475], [42, 475], [43.5, 500], [54, 500], [55.5, 525], [66, 525], [68, 550], [78, 550], [82.5, 600], [90, 600]],
  "The Monoterpene Soak": [[0, 400], [30, 415], [45, 435], [55, 520], [75, 560]],
  "The S-Curve": [[0, 400], [15, 410], [25, 435], [35, 480], [45, 535], [55, 575], [65, 595], [80, 600]],
  "Cold-Start Rocket": [[0, 400], [12, 410], [24, 600], [45, 600]],
  "Two-Stage Flavor & Finish": [[0, 420], [30, 420], [38, 560], [65, 560]],
  "The Slow Burn Marathon": [[0, 400], [30, 450], [60, 500], [90, 550], [120, 600]],
  "The Exponential Kick": [[0, 400], [20, 405], [35, 420], [45, 455], [52, 515], [60, 600]],
  "Cannabinoid Deep Dive": [[0, 450], [20, 465], [45, 495], [65, 535], [85, 580]],
  "Three-Step Staircase": [[0, 415], [20, 415], [24, 490], [44, 490], [50.5, 585], [70, 585]],
  "Quick Terp Tease": [[0, 410], [15, 430], [24, 575], [40, 575]],
};
const PRESETS_VERSION = 10;
const RENAMED = { "Low to high 430-600": "Low to High", "Stair step 450-600": "Stair Step", "Terp Climb 440-585": "Terp Climb",
  "Sesquiterpene & Cannabinoid Deep Dive": "Cannabinoid Deep Dive", "The S-Curve Sommelier": "The S-Curve" };
// presets dropped because they climb faster than the heater can follow (removed only if never edited)
const RETIRED = {
  "Classic Step-Up": [[0, 450], [20, 450], [35, 530], [60, 530]],
  "Three-Tier Staircase": [[0, 440], [20, 440], [30, 500], [50, 500], [60, 560], [90, 560]],
  "Quick Ramp & Long Hold": [[0, 480], [20, 560], [60, 560]],
};
// Built-in curves can't be deleted or overwritten. If an older version let someone save over
// one, their version is kept as "<name> (my edit)" and the original comes back.
const isBuiltIn = (name) => !!name && Object.prototype.hasOwnProperty.call(PRESETS, name);
const sameCurve = (a, b) => !!a && !!b && JSON.stringify(a.points) === JSON.stringify(b.points);   // vapor isn't part of a curve
function freeName(c, base, curve) {
  let name = base.slice(0, 48), i = 2;
  while ((c[name] && !(curve && sameCurve(c[name], curve))) || isBuiltIn(name)) name = `${base.replace(/\)$/, "")} ${i++})`.slice(0, 48);
  return name;
}
let builtInsChecked = false;
function curves() {
  let c = store.get("curves", null);
  if (!c) c = {};
  if (!builtInsChecked) {
    builtInsChecked = true;
    let changed = false;
    for (const [name, points] of Object.entries(PRESETS)) {
      const orig = { points, vapor: PRESET_VAPOR[name] || "keep", hold: PRESET_HOLD[name] ?? DEFAULT_HOLD };
      if (c[name] && PRESET_OLD[name] && JSON.stringify(c[name].points) === JSON.stringify(PRESET_OLD[name])) { c[name] = orig; changed = true; }
      if (c[name] && c[name].hold === undefined && sameCurve(c[name], orig)) { c[name] = orig; changed = true; }
      if (c[name] && !sameCurve(c[name], orig)) { c[freeName(c, `${name} (my edit)`, c[name])] = c[name]; changed = true; }
      if (!c[name] || !sameCurve(c[name], orig)) { c[name] = orig; changed = true; }
    }
    if (changed && store.get("presetsVersion", 0) >= PRESETS_VERSION) store.set("curves", c);
  }
  if (store.get("presetsVersion", 0) < PRESETS_VERSION) {
    for (const [from, to] of Object.entries(RENAMED)) {
      if (c[from] && !c[to]) { c[to] = c[from]; delete c[from]; }
      else if (c[from] && sameCurve(c[from], c[to])) delete c[from];   // old copy of a renamed built-in
    }
    for (const [name, points] of Object.entries(RETIRED))
      if (c[name] && JSON.stringify(c[name].points) === JSON.stringify(points)) delete c[name];
    for (const [name, points] of Object.entries(PRESETS)) if (!c[name]) c[name] = { points, vapor: PRESET_VAPOR[name] || "keep" };
    store.set("curves", c); store.set("presetsVersion", PRESETS_VERSION);
  }
  return c;
}
function saveCurves(c) { store.set("curves", c); }
function refreshCurveSel(select) {
  const sel = $("curveSel"), c = curves();
  const opt = (n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`;
  const mine = Object.keys(c).filter((n) => !isBuiltIn(n)).sort();
  sel.innerHTML = '<option value="">(unsaved curve)</option>' +
    (mine.length ? `<optgroup label="My curves">${mine.map(opt).join("")}</optgroup>` : "") +
    Object.entries(PRESET_GROUPS).map(([g, names]) => `<optgroup label="${escapeHtml(g)}">${names.filter((n) => c[n]).map(opt).join("")}</optgroup>`).join("");
  sel.value = select ?? S.curveName ?? "";
  buildCurveMenu(mine, c);
}
// Curve picker with collapsible folders (a plain <select> can't fold its groups). It drives the hidden
// #curveSel so everything else keeps working the same way.
function buildCurveMenu(mine, c) {
  const open = store.get("folders", { "My curves": true }), cur = $("curveSel").value;
  const groups = [["My curves", mine], ...Object.entries(PRESET_GROUPS).map(([g, names]) => [g, names.filter((n) => c[n])])];
  $("curveMenu").innerHTML = groups.filter(([, names]) => names.length).map(([g, names]) =>
    `<details data-g="${escapeHtml(g)}"${open[g] || names.includes(cur) ? " open" : ""}><summary>${escapeHtml(g)} (${names.length})</summary>` +
    names.map((n) => `<button type="button" class="item${n === cur ? " on" : ""}" data-n="${escapeHtml(n)}"><span>${escapeHtml(n)}</span>${badgeHtml(curveBadge(n, c[n].points, vaporFor(n, c[n].vapor)))}</button>`).join("") + "</details>").join("");
  $("curvePickName").textContent = cur || "(unsaved curve)";
}
// The picker opens as a pop-up in the middle of the screen, wherever you are on the page.
function closeCurveMenu() { if ($("pickDlg").open) $("pickDlg").close(); $("curvePick").setAttribute("aria-expanded", "false"); }
function openCurveMenu() {
  if (S.running) return;
  refreshCurveSel(); $("pickDlg").showModal(); $("curvePick").setAttribute("aria-expanded", "true");
  const on = $("curveMenu").querySelector(".item.on"); if (on) on.scrollIntoView({ block: "center" });
}
$("curvePick").onclick = openCurveMenu;
$("curveTitle").onclick = openCurveMenu;   // tap the curve name above the graph to switch curves
$("pickClose").onclick = closeCurveMenu;
$("pickDlg").addEventListener("click", (e) => { if (e.target === $("pickDlg")) closeCurveMenu(); });   // tap outside the box
$("pickDlg").addEventListener("close", () => $("curvePick").setAttribute("aria-expanded", "false"));
$("curveMenu").addEventListener("click", (e) => {
  const b = e.target.closest(".item"); if (!b) return;
  $("curveSel").value = b.dataset.n; $("curveSel").dispatchEvent(new Event("change")); closeCurveMenu();
  if (e.target.closest("[data-submit]")) openSubmit();   // the green Submit badge
});
$("curveMenu").addEventListener("toggle", (e) => {
  const d = e.target; if (!d.dataset || !d.dataset.g) return;
  const open = store.get("folders", { "My curves": true }); open[d.dataset.g] = d.open; store.set("folders", open);
}, true);
function escapeHtml(s) { return s.replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch])); }
function holdOf(c, name) { return Number.isFinite(c && c.hold) ? c.hold : PRESET_HOLD[name] ?? (+$("optTail").value || DEFAULT_HOLD); }
$("holdDn").onclick = () => { S.hold = Math.max(0, (S.hold ?? DEFAULT_HOLD) - HOLD_STEP); onCurveChange(); };
$("holdUp").onclick = () => { S.hold = Math.min(MAX_SESSION_S - S.points.at(-1)[0], (S.hold ?? DEFAULT_HOLD) + HOLD_STEP); onCurveChange(); };
function loadCurve(name) {
  const c = curves()[name];
  if (!c) { S.curveName = null; return; }
  S.curveName = name; S.points = c.points.map((p) => [...p]); S.vapor = vaporFor(name, c.vapor); S.sel = null;
  S.hold = holdOf(c, name);
  renderVapor(); onCurveChange();
}
async function saveCurve(ask = false) {
  if (S.running) return;
  let name = S.curveName;
  const builtIn = isBuiltIn(name);
  if (ask || !name || builtIn) {
    const msg = builtIn && !ask ? `“${name}” is a built-in curve and can't be changed. Save your version under a new name:` : "Name for this curve:";
    name = await dialog("Save curve", msg, { input: builtIn ? `${name} (my edit)` : name || "", ok: "Save" });
    if (!name) return;
    name = name.trim().slice(0, 40);
    if (!name) return;
    if (isBuiltIn(name)) { await dialog("Name taken", `“${name}” is a built-in curve. Please pick a different name.`, { cancel: null }); return; }
    if (curves()[name] && name !== S.curveName && !(await dialog("Replace?", `“${name}” already exists. Replace it?`, { ok: "Replace" }))) return;
  }
  const c = curves(); c[name] = { points: S.points.map((p) => [Math.round(p[0]), Math.round(p[1])]), vapor: S.vapor, hold: S.hold };
  saveCurves(c); S.curveName = name; refreshCurveSel(name); onCurveChange(); toast(`Saved “${name}”`);
}
async function deleteCurve() {
  const name = S.curveName; if (!name) return;
  if (isBuiltIn(name)) { toast("Built-in curves can't be deleted", "warn"); return; }
  if (!(await dialog("Delete curve", `Delete “${name}”?`, { ok: "Delete" }))) return;
  const c = curves(); delete c[name]; saveCurves(c); S.curveName = null; refreshCurveSel(""); onCurveChange(); toast(`Deleted “${name}”`, "warn");
}
function b64url(s) { return btoa(unescape(encodeURIComponent(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); }
function unb64url(s) { s = s.replace(/-/g, "+").replace(/_/g, "/"); return decodeURIComponent(escape(atob(s))); }
async function shareCurve() {
  const name = S.curveName || "Shared curve";
  const payload = b64url(JSON.stringify({ n: name, v: S.vapor, h: S.hold, p: S.points.map((p) => [Math.round(p[0]), Math.round(p[1])]) }));
  const url = location.origin + location.pathname + "#c=" + payload;
  try {
    if (navigator.share) { await navigator.share({ title: `Terp Ladder curve: ${name}`, url }); return; }
  } catch (e) { if (e.name === "AbortError") return; }
  try { await navigator.clipboard.writeText(url); toast("Link copied - open it on your other device"); }
  catch (e) { await dialog("Share link", url, { cancel: null }); }
}
async function importFromHash() {
  const m = location.hash.match(/#c=([\w-]+)/);
  if (!m) return;
  history.replaceState(null, "", location.pathname);
  try {
    const d = JSON.parse(unb64url(m[1]));
    const curve = validateCurve({ points: d.p, vapor: d.v });
    let name = (d.n || "Shared curve").slice(0, 40);
    if (await dialog("Import curve?", `Add “${name}” (${curve.points.at(-1)[0]} s, ${curve.points[0][1]}→${Math.max(...curve.points.map((p) => p[1]))}°F) to your library?`, { ok: "Import" })) {
      const c = curves(), cv = { points: d.p, vapor: d.v || "keep", hold: Number.isFinite(d.h) ? d.h : DEFAULT_HOLD };
      if (c[name] && !sameCurve(c[name], cv) || isBuiltIn(name) && !sameCurve(c[name], cv)) name = freeName(c, `${name} (shared)`, cv);
      c[name] = cv; saveCurves(c);
      refreshCurveSel(name); loadCurve(name); toast(`Imported “${name}”`);
    }
  } catch (e) { toast("That curve link is broken", "err"); }
}
function exportAll() {
  const blob = new Blob([JSON.stringify({ app: "Terp Ladder", curves: curves() }, null, 2)], { type: "application/json" });
  const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "terp-ladder-curves.json"; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
async function importFile(file) {
  try {
    const data = JSON.parse(await file.text());
    let incoming = data.curves || {};
    if (data.points) incoming = { [data.name || file.name.replace(/\.json$/i, "")]: { points: data.points, vapor: data.vapor || "keep" } };
    const c = curves(); let n = 0;
    for (const [name0, cv0] of Object.entries(incoming)) {
      try {
        validateCurve(cv0);
        const cv = { points: cv0.points, vapor: cv0.vapor || "keep", hold: Number.isFinite(cv0.hold) ? cv0.hold : DEFAULT_HOLD };
        const name = isBuiltIn(name0) && !sameCurve(c[name0], cv) ? freeName(c, `${name0} (imported)`, cv) : name0;
        if (isBuiltIn(name)) continue;   // identical to the built-in already
        c[name] = cv; n++;
      } catch (e) {}
    }
    saveCurves(c); refreshCurveSel(); toast(`Imported ${n} curve${n === 1 ? "" : "s"}`);
  } catch (e) { toast("Couldn't read that file", "err"); }
}

// ------------------------------------------------------------------ vapor
const VAPOR = [["smooth", "Smooth"], ["bold", "Bold"], ["intense", "Intense"], ["extreme", "Extreme"]];
// Vapor mode is remembered per curve (built-ins too, which can't be saved over). A curve with no remembered
// mode gets its own saved one, or else the last mode you used.
function lastVapor() {
  const v = store.get("lastVapor", null);
  if (v && v !== "keep") return v;
  const s = (S.status && S.status.slotVapor || "").toLowerCase();
  return ["smooth", "bold", "intense", "extreme"].includes(s) ? s : "smooth";
}
// Vapor mode is a personal setting, not part of a curve: whatever you last picked stays selected for every curve.
function vaporFor() { return lastVapor(); }
function renderVapor() {
  const seg = $("vaporSeg"), show3dxl = S.status.chamber === 2;
  if (S.vapor === "extreme" && !show3dxl && connected()) S.vapor = "intense";
  seg.innerHTML = "";
  for (const [k, label] of VAPOR) {
    if (k === "extreme" && !show3dxl) continue;
    const b = document.createElement("button");
    b.className = "btn" + (S.vapor === k ? " on" : ""); b.textContent = label; b.disabled = S.running;
    b.onclick = () => {
      S.vapor = k; store.set("lastVapor", k);
      renderVapor(); onCurveChange();
    };
    seg.appendChild(b);
  }
  if (S.vapor === "keep") S.vapor = vaporFor(S.curveName, null);
  $("vaporHint").textContent = `Same as ${S.vapor[0].toUpperCase() + S.vapor.slice(1)} in the Puffco app${S.vapor === "extreme" ? " (3DXL chamber only)" : ""}.`;
}

// ------------------------------------------------------------------ graph editor
const G = $("graph"), gx = G.getContext("2d");
const M = { l: 44, r: 12, t: 14, b: 26 };
function gsize() {
  const r = G.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  if (G.width !== Math.round(r.width * dpr) || G.height !== Math.round(r.height * dpr)) {
    G.width = Math.round(r.width * dpr); G.height = Math.round(r.height * dpr);
  }
  gx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return [r.width, r.height];
}
const tx = (t) => M.l + t / S.view * (G.clientWidth - M.l - M.r);
const fy = (f) => M.t + (PLOT_MAX_F - f) / (PLOT_MAX_F - ABS_MIN_F) * (G.clientHeight - M.t - M.b);
const xt = (x) => (x - M.l) / (G.clientWidth - M.l - M.r) * S.view;
const yf = (y) => PLOT_MAX_F - (y - M.t) / (G.clientHeight - M.t - M.b) * (PLOT_MAX_F - ABS_MIN_F);

function rrect(x, y, w, h, r) { gx.beginPath(); gx.roundRect ? gx.roundRect(x, y, w, h, r) : gx.rect(x, y, w, h); }
function drawGraph() {
  const [w, h] = gsize();
  const rows = S.liveRows || [];
  const latest = Math.max(S.nowT || 0, ...rows.map((r) => r.t));
  if (S.drag === null) {
    const need = Math.max(latest + 15, S.points.at(-1)[0] + (S.hold ?? DEFAULT_HOLD) + (S.running && S.runner ? S.runner.extraTime || 0 : 0) + 5);
    S.view = Math.max(T_VIEW, Math.ceil(need / 10) * 10);
  }
  const x0 = M.l, x1 = w - M.r, y0 = M.t, y1 = h - M.b, pts = S.points;
  gx.clearRect(0, 0, w, h);
  // area under curve
  gx.beginPath(); gx.moveTo(tx(pts[0][0]), y1);
  for (const [t, f] of pts) gx.lineTo(tx(t), fy(f));
  gx.lineTo(tx(pts.at(-1)[0]), y1); gx.closePath(); gx.fillStyle = C.fill; gx.fill();
  // grid
  gx.font = "11px system-ui, sans-serif"; gx.lineWidth = 1;
  for (let f = ABS_MIN_F; f <= PLOT_MAX_F; f += 20) {
    const y = fy(f); gx.strokeStyle = C.grid; gx.beginPath(); gx.moveTo(x0, y); gx.lineTo(x1, y); gx.stroke();
    gx.fillStyle = C.muted; gx.textAlign = "right"; gx.textBaseline = "middle"; gx.fillText(`${f}°`, x0 - 6, y);
  }
  if (S.view > T_MAX) { gx.fillStyle = "#171a22"; gx.fillRect(tx(T_MAX), y0, x1 - tx(T_MAX), y1 - y0); }
  const step = S.view <= 100 ? 10 : 20;
  gx.textAlign = "center"; gx.textBaseline = "top";
  for (let t = 0; t <= S.view; t += step) {
    const x = tx(t); gx.strokeStyle = C.grid; gx.beginPath(); gx.moveTo(x, y0); gx.lineTo(x, y1); gx.stroke();
    gx.fillStyle = C.muted; gx.fillText(`${t}s`, x, y1 + 6);
  }
  // live traces
  const line = (arr, color, width, dash) => {
    if (arr.length < 2) return;
    gx.strokeStyle = color; gx.lineWidth = width; gx.setLineDash(dash || []); gx.lineJoin = gx.lineCap = "round";
    gx.beginPath(); arr.forEach(([t, f], i) => (i ? gx.lineTo(tx(t), fy(f)) : gx.moveTo(tx(t), fy(f)))); gx.stroke(); gx.setLineDash([]);
  };
  line(rows.filter((r) => r.bowl !== null).map((r) => [r.t, r.bowl]), C.accent, 3);
  if (S.nowT !== null && S.nowT !== undefined && S.nowT >= 0) {
    const x = tx(S.nowT); gx.strokeStyle = C.now; gx.lineWidth = 2; gx.beginPath(); gx.moveTo(x, y0); gx.lineTo(x, y1); gx.stroke();
    rrect(x - 17, y0 + 2, 34, 16, 6); gx.fillStyle = C.now; gx.fill();
    gx.fillStyle = C.bg; gx.font = "bold 10px system-ui"; gx.textBaseline = "middle"; gx.fillText("now", x, y0 + 10);
  }
  // curve
  gx.lineWidth = 3; gx.lineCap = "round";
  for (let i = 1; i < pts.length; i++) {
    const [t0, f0] = pts[i - 1], [t1, f1] = pts[i];
    gx.strokeStyle = t1 > t0 ? segColor(f0, f1, t1 - t0) : C.curve;
    gx.beginPath(); gx.moveTo(tx(t0), fy(f0)); gx.lineTo(tx(t1), fy(f1)); gx.stroke();
  }
  gx.setLineDash([2, 4]); gx.lineWidth = 2; gx.strokeStyle = C.curve; gx.beginPath();
  const extra = S.running && S.runner ? S.runner.extraTime || 0 : 0;   // EXTEND/BOOST time stretches the hold
  const holdEnd = Math.min(T_MAX, pts.at(-1)[0] + (S.hold ?? DEFAULT_HOLD) + extra);   // dashes end exactly when the session does
  gx.moveTo(tx(pts.at(-1)[0]), fy(pts.at(-1)[1])); gx.lineTo(tx(holdEnd), fy(pts.at(-1)[1])); gx.stroke(); gx.setLineDash([]);
  if (holdEnd > pts.at(-1)[0]) { gx.lineWidth = 2; gx.beginPath(); gx.moveTo(tx(holdEnd), fy(pts.at(-1)[1]) - 6); gx.lineTo(tx(holdEnd), fy(pts.at(-1)[1]) + 6); gx.stroke(); }
  // points (labels skip when they'd collide with a neighbour; the selected one always shows)
  const labelBoxes = [];
  pts.forEach(([t, f], i) => {
    const x = tx(t), y = fy(f), on = i === S.sel;
    if (on) { gx.fillStyle = "#3a3218"; gx.beginPath(); gx.arc(x, y, 14, 0, 7); gx.fill(); }
    gx.fillStyle = C.plot; gx.strokeStyle = on ? C.sel : C.curve; gx.lineWidth = 2.5;
    gx.beginPath(); gx.arc(x, y, 7.5, 0, 7); gx.fill(); gx.stroke();
    gx.fillStyle = on ? C.sel : "#fff"; gx.beginPath(); gx.arc(x, y, 3.5, 0, 7); gx.fill();
    const label = `${Math.round(f)}°` + (on ? `  ${Math.round(t)}s` : "");
    gx.font = "bold 11px system-ui"; const tw = gx.measureText(label).width;
    let lx = i === 0 ? x + 18 : x; lx = Math.min(Math.max(lx, x0 + tw / 2 + 6), x1 - tw / 2 - 6);
    const box = [lx - tw / 2 - 6, y - 29, lx + tw / 2 + 6, y - 11];
    const clash = labelBoxes.some((bx) => box[0] < bx[2] + 2 && box[2] > bx[0] - 2 && box[1] < bx[3] && box[3] > bx[1]);
    if (clash && !on) return;
    labelBoxes.push(box);
    rrect(box[0], box[1], tw + 12, 18, 6); gx.fillStyle = on ? C.sel : C.hi; gx.fill();
    gx.fillStyle = on ? C.bg : C.text; gx.textAlign = "center"; gx.textBaseline = "middle"; gx.fillText(label, lx, y - 20);
  });
  gx.strokeStyle = C.border; gx.lineWidth = 1; gx.strokeRect(x0 + 0.5, y0 + 0.5, x1 - x0, y1 - y0);
  // hover readout (mouse)
  if (S.hover && S.drag === null) {
    const [hx] = S.hover;
    if (hx >= x0 && hx <= x1) {
      const t = xt(hx), cf = setpointAt({ points: S.points }, t);
      gx.strokeStyle = C.border; gx.setLineDash([2, 3]); gx.beginPath(); gx.moveTo(hx, y0); gx.lineTo(hx, y1); gx.stroke(); gx.setLineDash([]);
      let txt = `${Math.round(t)}s · curve ${Math.round(cf)}°F`;
      const near = rows.filter((r) => r.bowl !== null).reduce((a, r) => (!a || Math.abs(r.t - t) < Math.abs(a.t - t) ? r : a), null);
      if (near && Math.abs(near.t - t) < 2) txt += ` · bowl ${near.bowl}°F`;
      gx.font = "bold 11px system-ui"; const tw = gx.measureText(txt).width;
      rrect(x1 - tw - 22, y0 + 6, tw + 16, 20, 7); gx.fillStyle = C.hi; gx.fill();
      gx.fillStyle = C.text; gx.textAlign = "left"; gx.textBaseline = "middle"; gx.fillText(txt, x1 - tw - 14, y0 + 16);
    }
  }
}

function hit(x, y) {
  let best = null, bd = 22;
  S.points.forEach(([t, f], i) => { const d = Math.hypot(tx(t) - x, fy(f) - y); if (d < bd) { best = i; bd = d; } });
  return best;
}
function setPoint(i, t, f, fine = false) {
  const pts = S.points, stepF = fine ? 1 : 5;
  f = Math.max(ABS_MIN_F, Math.min(ABS_MAX_F, Math.round(f / stepF) * stepF));
  if (i === 0) t = 0;
  else { const lo = pts[i - 1][0] + 1, hi = i + 1 < pts.length ? pts[i + 1][0] - 1 : T_MAX; t = Math.max(lo, Math.min(hi, Math.round(t))); }
  const r = climbRange(pts[i - 1], [t, f], pts[i + 1]);
  if (!r) return;   // that spot would need a climb faster than the heater can do; keep the point where it was
  pts[i] = [t, Math.max(r[0], Math.min(r[1], f))]; onCurveChange();
}
/** Temperatures allowed at [t, f] so neither neighbouring segment climbs faster than the heater can. */
function climbRange(prev, [t, f], next) {
  let lo = ABS_MIN_F, hi = ABS_MAX_F;
  if (prev) hi = Math.min(hi, Math.floor(maxReach(prev[1], t - prev[0])));
  if (next) {
    const dt = next[0] - t;
    if (maxReach(hi, dt) < next[1]) return null;   // even the highest allowed spot can't reach the next point
    let a = lo, b = hi;                               // lowest temperature that can still reach the next point
    if (maxReach(a, dt) < next[1]) { while (b - a > 1) { const m = (a + b) >> 1; if (maxReach(m, dt) >= next[1]) b = m; else a = m; } lo = b; }
  }
  return lo <= hi ? [lo, hi] : null;
}
function addPointAt(t, f) {
  t = Math.round(t);
  if (t <= 0 || t > T_MAX || S.points.some((p) => Math.abs(p[0] - t) < 1)) return false;
  f = Math.max(ABS_MIN_F, Math.min(ABS_MAX_F, Math.round(f / 5) * 5));
  const k = S.points.findIndex((p) => p[0] > t), r = climbRange(S.points[(k < 0 ? S.points.length : k) - 1], [t, f], k < 0 ? null : S.points[k]);
  if (!r) return false;
  f = Math.max(r[0], Math.min(r[1], f));
  S.points.push([t, f]); S.points.sort((a, b) => a[0] - b[0]);
  S.sel = S.points.findIndex((p) => p[0] === t); onCurveChange(); return true;
}
function deletePoint(i) {
  if (i === null || i === 0 || S.points.length <= 2) return false;
  S.points.splice(i, 1); S.sel = null; onCurveChange(); return true;
}
let lp = null, lastTap = { t: 0, x: 0, y: 0 };
// Swipes on the graph scroll the page, except when the finger starts on a point (then it drags the point).
G.addEventListener("touchstart", (e) => {
  if (S.running || e.touches.length !== 1) return;
  const r = G.getBoundingClientRect(), t = e.touches[0];
  if (hit(t.clientX - r.left, t.clientY - r.top) !== null) e.preventDefault();
}, { passive: false });
const pos = (e) => { const r = G.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
G.addEventListener("pointerdown", (e) => {
  if (S.running) return;
  const [x, y] = pos(e), i = hit(x, y);
  S.sel = i; S.drag = i; S.downAt = [x, y]; S.moved = false;
  if (i !== null) {
    G.setPointerCapture(e.pointerId);
    clearTimeout(lp);
    if (e.pointerType !== "mouse") lp = setTimeout(() => { if (!S.moved && deletePoint(i)) { S.drag = null; navigator.vibrate && navigator.vibrate(30); toast("Point removed", "warn"); } }, 600);
  } else {
    const now = performance.now();
    if (now - lastTap.t < 350 && Math.hypot(x - lastTap.x, y - lastTap.y) < 30) { addPointAt(xt(x), yf(y)); lastTap.t = 0; }
    else lastTap = { t: now, x, y };
  }
  onCurveChange();
});
G.addEventListener("pointermove", (e) => {
  const [x, y] = pos(e);
  if (e.pointerType === "mouse") { S.hover = [x, y]; G.style.cursor = !S.running && hit(x, y) !== null ? "grab" : "crosshair"; }
  if (S.drag === null || S.running) { if (e.pointerType === "mouse") drawGraph(); return; }
  if (Math.hypot(x - S.downAt[0], y - S.downAt[1]) > 5) { S.moved = true; clearTimeout(lp); }
  if (S.moved) setPoint(S.drag, xt(x), yf(y), e.shiftKey);
});
const endDrag = () => { clearTimeout(lp); S.drag = null; drawGraph(); };
G.addEventListener("pointerup", endDrag); G.addEventListener("pointercancel", endDrag);
G.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") { S.hover = null; drawGraph(); } });
G.addEventListener("contextmenu", (e) => { e.preventDefault(); if (!S.running) deletePoint(hit(...pos(e))); });
document.addEventListener("keydown", (e) => {
  if (e.target.closest("input, select, textarea, dialog")) return;
  if (e.key === "b" || e.key === "B") return boost();
  if (e.key === "Escape") return stop();
  if ((e.ctrlKey || e.metaKey) && e.key === "s") { e.preventDefault(); return saveCurve(); }
  if (S.sel === null || S.running) return;
  const [t, f] = S.points[S.sel], fine = e.shiftKey;
  const k = { ArrowUp: [0, fine ? 1 : 5], ArrowDown: [0, fine ? -1 : -5], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key];
  if (k) { e.preventDefault(); setPoint(S.sel, t + k[0], f + k[1], true); }
});

function vaporChip() {
  const t = S.vapor !== "keep" ? `vapor: ${S.vapor[0].toUpperCase() + S.vapor.slice(1)}`
    : connected() && S.status.slotVapor ? `vapor: ${S.status.slotVapor} (Puffco's)` : "vapor: Puffco's setting";
  if ($("chipVapor").textContent !== t) $("chipVapor").textContent = t;
}
function onCurveChange() {
  if (typeof renderSubmit === "function" && $("submitHint")) try { renderSubmit(); } catch (e) {}
  // curves loaded from older versions, files, links or the community can't climb faster than the heater
  if (limitClimb(S.points)) toast("Lowered part of this curve to what the Proxy's heater can actually climb", "warn");
  $("btnDelete").disabled = S.running || isBuiltIn(S.curveName);
  const pts = S.points, i = S.sel;
  $("ptT").textContent = i !== null && pts[i] ? `${Math.round(pts[i][0])} s` : "–";
  $("ptF").textContent = i !== null && pts[i] ? `${Math.round(pts[i][1])}°F` : "–";
  $("ptHint").textContent = i === null ? "Tap a point on the graph to edit it." : `Point ${i + 1} of ${pts.length}${i === 0 ? " · the start point stays at 0 s" : ""}`;
  let steepest = 0, load = 0;
  for (let k = 1; k < pts.length; k++) if (pts[k][0] > pts[k - 1][0]) {
    steepest = Math.max(steepest, (pts[k][1] - pts[k - 1][1]) / (pts[k][0] - pts[k - 1][0]));
    load = Math.max(load, climbLoad(pts[k - 1][1], pts[k][1], pts[k][0] - pts[k - 1][0]));
  }
  $("chipRange").textContent = `${Math.round(pts[0][1])}° → ${Math.round(Math.max(...pts.map((p) => p[1])))}°F`;
  $("chipLen").textContent = `${Math.round(pts.at(-1)[0])} s`;
  $("chipSteep").textContent = `max ${steepest.toFixed(1)}°/s`; $("chipSteep").className = "chip" + (load > STEEP_LOAD ? " warn" : steepest > FAST_FPS ? " fast" : "");
  vaporChip();
  $("curveTitle").textContent = S.curveName || "Untitled curve";
  $("curvePickName").textContent = S.curveName || "(unsaved curve)";
  $("curveNote").hidden = true;   // descriptions live behind the Info button now
  if (store.get("lastCurve", null) !== S.curveName) store.set("lastCurve", S.curveName);
  S.hold = Math.max(0, Math.min(S.hold ?? DEFAULT_HOLD, MAX_SESSION_S - S.points.at(-1)[0]));   // curve + hold fit in 120 s
  $("holdV").textContent = `${S.hold} s`;
  $("holdDn").disabled = S.running || S.hold <= 0; $("holdUp").disabled = S.running || S.points.at(-1)[0] + S.hold + 1 > MAX_SESSION_S;
  store.set("working", { name: S.curveName, points: S.points, vapor: S.vapor, hold: S.hold }); // reopen exactly where you left off
  drawGraph();
}
document.querySelectorAll(".stepper button").forEach((b) => b.addEventListener("click", () => {
  if (S.sel === null || S.running) return;
  const [k, d] = b.dataset.d.split(","), [t, f] = S.points[S.sel];
  setPoint(S.sel, t + (k === "t" ? +d : 0), f + (k === "f" ? +d : 0), true);
}));

// ------------------------------------------------------------------ gauge
const GA = $("gauge"), ga = GA.getContext("2d");
let gaugeKey = "";
function drawGauge(temp, target, l1, l2) {
  const key = [temp && Math.round(temp), target && Math.round(target), l1, l2].join("|");
  if (key === gaugeKey) return; gaugeKey = key;
  const dpr = window.devicePixelRatio || 1, w = 210, h = 182;
  GA.width = w * dpr; GA.height = h * dpr; ga.setTransform(dpr, 0, 0, dpr, 0, 0); ga.clearRect(0, 0, w, h);
  const cx = w / 2, cy = 100, r = 82, a0 = Math.PI * 0.75, span = Math.PI * 1.5;
  const frac = (f) => Math.max(0, Math.min(1, (f - 70) / (BOOST_MAX_F - 70)));
  ga.lineCap = "round"; ga.lineWidth = 13;
  ga.strokeStyle = C.hi; ga.beginPath(); ga.arc(cx, cy, r, a0, a0 + span); ga.stroke();
  if (temp !== null && temp !== undefined) {
    ga.strokeStyle = temp < 300 ? C.curve : temp < 450 ? C.sel : temp < 560 ? C.accent : C.steep;
    ga.beginPath(); ga.arc(cx, cy, r, a0, a0 + span * frac(temp)); ga.stroke();
  }
  if (target) {
    const a = a0 + span * frac(target);
    ga.strokeStyle = C.curve; ga.lineWidth = 3;
    ga.beginPath(); ga.moveTo(cx + (r - 13) * Math.cos(a), cy + (r - 13) * Math.sin(a)); ga.lineTo(cx + (r + 9) * Math.cos(a), cy + (r + 9) * Math.sin(a)); ga.stroke();
  }
  ga.textAlign = "center"; ga.textBaseline = "middle";
  ga.fillStyle = C.text; ga.font = "800 40px system-ui"; ga.fillText(temp === null || temp === undefined ? "--" : `${Math.round(temp)}°`, cx, cy - 6);
  ga.fillStyle = C.dim; ga.font = "600 12px system-ui"; ga.fillText(l1, cx, cy + 26);
  ga.fillStyle = target ? C.curve : C.dim; ga.font = "700 12px system-ui"; ga.fillText(l2, cx, cy + 44);
}

// ------------------------------------------------------------------ session
async function start() {
  if (!connected() || S.running) return;
  let curve;
  try { curve = validateCurve({ name: S.curveName || "Untitled", vapor: S.vapor, points: S.points }); }
  catch (e) { return dialog("Can't start", e.message, { cancel: null }); }
  const tail = Math.max(0, S.hold ?? DEFAULT_HOLD), len = curve.points.at(-1)[0];
  if (len + tail > MAX_SESSION_S)
    return dialog("Too long", `The Puffco allows at most ${MAX_SESSION_S} s per session.\n\nYour curve is ${len} s plus ${tail} s hold. Shorten one so they add up to ${MAX_SESSION_S} s or less.`, { cancel: null });
  const peak = Math.max(...curve.points.map((p) => p[1]));
  const vap = S.vapor === "keep" ? "" : ` in ${S.vapor[0].toUpperCase() + S.vapor.slice(1)} mode`;
  const ok = await dialog(S.demo ? "Start demo session?" : "Start heating?",
    `Preheat to ${curve.points[0][1]}°F, follow the curve to ${peak}°F over ${len} s, then hold ${tail} s${vap}.` +
    (curve.steep.length ? "\n\nSome parts climb near the Proxy's top heating speed (red on the graph), so the bowl may lag a little there." : "") +
    (S.demo ? "" : "\n\nGlass on and carb cap ready?"), { ok: "Start" });
  if (!ok) return;
  try { (S.audio || (S.audio = new (window.AudioContext || window.webkitAudioContext)())).resume(); } catch (e) {}
  S.runner = new Runner(S.p, curve, { slot: +$("optSlot").value, tail, preferMethod: store.get("method." + deviceKey(), null), boostF: +$("optBoost").value, boostS: +$("optBoostTime").value, noTimerExtend: store.get("noTimerExtend." + deviceKey(), false) }, log);
  S.runKey = S.demo ? null : curveKey(S.points, S.vapor);   // demo sessions don't count as real-world tests
  S.dabKey = curveKey(S.points, S.vapor); S.dabDemo = !!S.demo; S.runBuiltIn = isUnchangedBuiltIn(S.curveName, S.points);
  S.runner.onBoost = () => { toast("Boost added - the curve continues hotter"); render(); };
  S.running = true; S.alertReady = S.alertWarn = S.counted = false; S.liveRows = []; S.nowT = null; S.sel = null;
  $("phase").textContent = "Getting ready…"; $("btnCsv").hidden = true;
  wake(true); render();
  let outcome = "error";
  try { outcome = await S.runner.run(); if (S.runner.endedEarly) { store.set("noTimerExtend." + deviceKey(), true); } }
  catch (e) { log(`Session error: ${e.message}`); try { await S.p.write("/p/app/mc", new Uint8Array([8])); } catch (e2) {} }
  finally {
    try { await S.runner.cleanup(); } catch (e) { log(`Restore problem: ${e.message}`); }
    if (S.runner.method) store.set("method." + deviceKey(), S.runner.method);
    if (S.p && S.p._clockRate && !S.p._clockFromCache) store.set("clock." + deviceKey(), S.p._clockRate);
    S.lastRows = S.runner.rows; S.running = false; wake(false); beep(3);
    if (outcome === "finished") addDabRun(S.dabKey, S.dabDemo);
    if (outcome === "finished" && S.runKey && !S.runner.usedBoost) {
      const n = addTestRun(S.runKey);
      if (n === TESTS_TO_SUBMIT && !S.runBuiltIn && !store.get("submitted", {})[S.runKey]) setTimeout(() => toast(`Tested ${TESTS_TO_SUBMIT} times! You can now submit this curve to the Strain Library.`), 1800);
    }
    renderSubmit();
    $("btnCsv").hidden = !S.lastRows.length;
    const msg = { finished: "Session finished", stopped: "Stopped", "device-ended": "The Puffco ended the session",
      "link-lost": "Bluetooth link lost", "no-readings": "Stopped: no readings" }[outcome] || "Session ended";
    toast(S.runner && S.runner.endedEarly ? "The Puffco wouldn't take the extra time. From now on EXTEND/BOOST stay inside its own timer." : msg, outcome === "finished" ? "ok" : "warn");
    $("phase").textContent = outcome === "finished" ? "Done. The orange line shows what the bowl actually did." : msg + ".";
    render();
  }
}
function boost() {
  const r = S.runner;
  if (!S.running || !r || r.curveStartEl === null) return;
  r.boostDevice("boost").then((b) => {
    if (!b) toast(`Already at the ${MAX_SESSION_S} s and ${BOOST_MAX_F}°F limits`, "warn");
    else toast(`Boost: +${Math.round(b.temp)}°F, +${Math.round(b.time)} s` + (b.temp < +$("optBoost").value || b.time < +$("optBoostTime").value ? " (limit reached)" : ""), "warn");
    render();
  });
}
function extend() {
  const r = S.runner;
  if (!S.running || !r || r.curveStartEl === null) return;
  r.boostDevice("extend").then((b) => {
    if (!b) toast(`Already at the ${MAX_SESSION_S} s limit`, "warn");
    else toast(`Extended +${Math.round(b.time)} s (same temperature)` + (b.time < +$("optBoostTime").value ? " - limit reached" : ""));
    render();
  });
}
function unboost() {
  const r = S.runner;
  if (!S.running || !r) return;
  const b = r.undoBoost();
  toast(b ? `Boost undone (-${Math.round(b.temp)}°F)` : "No boost to undo", b ? "ok" : "warn"); render();
}
function stop() { if (S.running && S.runner) { $("phase").textContent = "Stopping…"; S.runner.stop(); } }
function countSession() {
  const st = store.get("stats", { sessions: 0, days: {} }), d = new Date().toISOString().slice(0, 10);
  st.sessions++; st.days[d] = (st.days[d] || 0) + 1; store.set("stats", st);
}
function downloadCsv() {
  const rows = S.lastRows || [];
  const csv = "seconds,phase,curve_F,sent_F,device_target_F,bowl_F,state\n" + rows.map((r) => [r.el, r.phase, r.sp, r.sent ?? "", r.dev ?? "", r.bowl ?? "", r.st ?? ""].join(",")).join("\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
  a.download = `terp-ladder-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-")}.csv`; a.click();
}

// ------------------------------------------------------------------ render loop
function render() {
  vaporChip();
  if (S._badgeDemo !== !!S.demo) { S._badgeDemo = !!S.demo; try { renderSubmit(); } catch (e) {} }   // demo shows its own counters
  const con = connected(), run = S.running, s = S.status;
  // header pill
  let dot = C.muted, txt = "Offline";
  if (S.busy) { dot = C.sel; txt = `${S.waitLabel}… ${Math.round((performance.now() - S.waitStart) / 1000)}s`; }
  else if (run) { dot = C.accent; txt = `${s.name || "Puffco"} · heating`; }
  else if (con) { dot = C.now; txt = `${s.name || (S.demo ? "Demo Proxy" : "Puffco")}`; }   // green dot = connected
  else if (S.releasedForSwitch) { txt = "Released for the Puffco app"; }
  $("dot").style.background = dot; $("conn").textContent = txt;
  const bat = con && s.bat !== null && s.bat !== undefined ? Math.round(s.bat) : null;
  $("batt").hidden = bat === null;
  if (bat !== null) { $("batt").querySelector("i").style.setProperty("--lvl", `${Math.max(0, Math.min(100, bat))}%`); $("battTxt").textContent = `${bat}%`; }
  // buttons
  $("btnConnect").hidden = con; $("btnDisconnect").hidden = !con;
  $("btnConnect").disabled = con || S.busy; $("btnConnect").textContent = S.device && !con ? "Reconnect" : "Connect";
  $("btnDisconnect").disabled = !con || run;
  $("btnStart").hidden = !con; $("btnStart").disabled = !con || run;
  const canBoost = run && S.runner && S.runner.curveStartEl !== null;
  $("btnBoost").disabled = $("barBoost").disabled = !(canBoost && (S.runner.roomTime() > 0 || S.runner.roomTemp() > 0));
  $("barExtend").disabled = !(canBoost && S.runner.roomTime() > 0);
  $("btnUnboost").disabled = $("barUnboost").disabled = !(canBoost && S.runner.boosts.length);
  $("btnStop").disabled = $("barStop").disabled = !run;
  for (const id of ["btnNew", "btnSave", "btnSaveAs", "btnAddPt", "btnDelPt", "btnImport", "btnSubmit", "curveSel", "curvePick", "optSlot", "optTail", "optWarn", "optBoost", "optBoostTime"]) $(id).disabled = run;
  $("holdDn").disabled = run || (S.hold ?? 0) <= 0; $("holdUp").disabled = run || S.points.at(-1)[0] + (S.hold ?? 0) + 1 > MAX_SESSION_S;
  $("btnDelete").disabled = run || isBuiltIn(S.curveName);
  $("demoHint").hidden = con || run;
  $("scanHint").hidden = con || run || S.busy;
  $("connectTip").hidden = con || run || S.demo;
  // stats
  const st = store.get("stats", { sessions: 0, days: {} });
  $("stLife").textContent = con && s.dabs !== null && s.dabs !== undefined ? s.dabs.toLocaleString() : "–";
  $("stToday").textContent = st.days[new Date().toISOString().slice(0, 10)] || 0;
  $("stTotal").textContent = st.sessions;
  // session
  const r = S.runner;
  if (run && r && r.rows.length) {
    const last = r.rows.at(-1), cs = r.curveStartEl;
    drawGauge(last.bowl, last.sp, last.phase.toUpperCase(), `curve ${last.sp}°F`);
    $("phase").textContent = { preheat: "Preheating to your first point…", ramp: `Following your curve · aiming for ${last.sp}°F`, hold: `Holding at ${last.sp}°F` }[last.phase] || last.phase;
    if (cs !== null) {
      if (!S.counted) { S.counted = true; countSession(); }
      if (!S.alertReady) { S.alertReady = true; beep(2); }
      const left = r.timeLeft(last.el - cs), warnS = +$("optWarn").value || 12;
      if (left <= warnS && !S.alertWarn) { S.alertWarn = true; beep(2); } else if (left > warnS + 2) S.alertWarn = false;
      $("count").textContent = `${Math.max(0, Math.round(left))} s left`; $("count").style.color = left <= warnS ? C.sel : C.text;
      // smooth countdown between 1 s readings; the bar drains toward the left as time runs out
      const leftNow = r.tCurve0 !== null ? r.timeLeft(performance.now() / 1000 - r.tCurve0) : left;
      const total = r.endAt + r.extraTime, frac = total > 0 ? Math.max(0, Math.min(1, leftNow / total)) : 0;
      $("barT").firstChild.textContent = `${Math.max(0, Math.ceil(leftNow))} s left`;
      setBarFill(frac, leftNow <= warnS ? "low" : "run");
      S.liveRows = r.rows.filter((x) => x.el >= cs).map((x) => ({ t: x.el - cs, bowl: x.bowl, dev: x.dev }));
      S.nowT = last.el - cs;
      $("barS").textContent = `${last.bowl ?? "--"}° now · ${last.phase === "hold" ? "holding" : "following curve"}`;
    } else {
      // preheat progress: from where the bowl started to the point where the curve takes over
      const b0 = r.rows.find((x) => x.bowl !== null)?.bowl, goal = r.curve.points[0][1] - r.startWindow;
      const frac = b0 === undefined || last.bowl === null || goal <= b0 ? 0 : Math.max(0, Math.min(1, (last.bowl - b0) / (goal - b0)));
      $("count").textContent = "preheating"; $("count").style.color = C.dim;
      $("barT").firstChild.textContent = `Preheating ${Math.round(frac * 100)}%`;
      $("barS").textContent = `${last.bowl ?? "--"}° now`;
      setBarFill(frac, "pre");
    }
    drawGraph();
  } else if (run) {
    drawGauge(null, null, "STARTING", ""); $("count").textContent = ""; $("barT").firstChild.textContent = "Starting…"; $("barS").textContent = ""; setBarFill(0, "pre");
  } else {
    drawGauge(con ? s.temp : null, null, con ? (STATE_NAMES[s.st] || "idle").toUpperCase() : "OFFLINE", "bowl temperature");
    $("count").textContent = "";
  }
  $("bar").classList.toggle("show", run);
}
function setBarFill(frac, kind) { const f = $("barFill"); f.style.width = `${(frac * 100).toFixed(1)}%`; f.className = kind; }
setInterval(render, 250);

function showNotice(msg) { const n = $("notice"); n.textContent = msg; n.classList.add("show"); }

// ------------------------------------------------------------------ wire up
$("btnConnect").onclick = () => connect({ chooser: false });
$("btnDisconnect").onclick = () => { S.releasedForSwitch = false; disconnect("Disconnected."); S.demo = false; };
$("btnStart").onclick = start;
$("btnBoost").onclick = $("barBoost").onclick = boost;
$("btnUnboost").onclick = $("barUnboost").onclick = unboost;
function showBoostSettings() {
  const f = $("optBoost").value, s = $("optBoostTime").value;
  $("optBoostV").textContent = `+${f}°F`; $("optBoostTimeV").textContent = `+${s} s`;
  $("barBoostV").textContent = `+${f}° +${s}s`; $("barExtendV").textContent = `+${s}s`;
}
$("barExtend").onclick = extend;
$("optBoost").addEventListener("input", showBoostSettings);
$("optBoostTime").addEventListener("input", showBoostSettings);
$("btnStop").onclick = $("barStop").onclick = stop;
$("scanAll").onclick = (e) => { e.preventDefault(); S.demo = false; S.device = null; connect({ chooser: true, all: true }); };
$("demoLink").onclick = (e) => { e.preventDefault(); S.demo = true; connectDemo(); };
$("curveSel").onchange = (e) => { if (e.target.value) loadCurve(e.target.value); else { S.curveName = null; onCurveChange(); } };
$("btnNew").onclick = () => { S.curveName = null; S.points = DEFAULT_CURVE.points.map((p) => [...p]); S.vapor = lastVapor(); S.hold = DEFAULT_HOLD; S.sel = null; refreshCurveSel(""); renderVapor(); onCurveChange(); };
$("btnSave").onclick = () => saveCurve(false);
$("btnSaveAs").onclick = () => saveCurve(true);
$("btnDelete").onclick = deleteCurve;
$("btnShare").onclick = shareCurve;
$("btnExport").onclick = exportAll;
$("btnImport").onclick = () => $("importFile").click();
$("importFile").onchange = (e) => { if (e.target.files[0]) importFile(e.target.files[0]); e.target.value = ""; };
$("btnAddPt").onclick = () => {
  if (S.running) return;
  const pts = S.points, i = S.sel ?? pts.length - 1;
  let t, f;
  if (i < pts.length - 1) { t = (pts[i][0] + pts[i + 1][0]) / 2; f = (pts[i][1] + pts[i + 1][1]) / 2; }
  else { t = Math.min(T_MAX, pts[i][0] + 10); f = pts[i][1]; }
  if (!addPointAt(t, f)) toast("No room for another point there", "warn");
};
$("btnDelPt").onclick = () => { if (!deletePoint(S.sel)) toast("Pick a point (not the first one) to remove", "warn"); };
$("btnCsv").onclick = (e) => { e.preventDefault(); downloadCsv(); };
for (const id of ["optSlot", "optTail", "optWarn", "optBoost", "optBoostTime", "optAlerts", "optWake", "optRelease"]) {
  const el = $(id), key = "opt." + id, saved = store.get(key, null);
  if (saved !== null) { if (el.type === "checkbox") el.checked = saved; else el.value = saved; }
  el.addEventListener("change", () => store.set(key, el.type === "checkbox" ? el.checked : el.value));
}
if (+$("optBoost").value < 1) $("optBoost").value = 1;   // older versions allowed +0; EXTEND covers that now
showBoostSettings();
window.addEventListener("resize", () => drawGraph());
window.addEventListener("beforeunload", (e) => { if (S.running) { e.preventDefault(); e.returnValue = ""; } });

loadTesters();

// ---- Community curves (approved list lives in community/curves.json in the repo) ----
const VAPOR_NAMES = { keep: "slot default", smooth: "Smooth", bold: "Bold", intense: "Intense", extreme: "Extreme" };
function curveSummary(pts, vapor) {
  return `${pts[0][1]}° → ${Math.max(...pts.map((p) => p[1]))}°F · ${pts.at(-1)[0]} s · vapor: ${VAPOR_NAMES[vapor] || "slot default"}`;
}
function sparkline(pts) {
  const fs = pts.map((p) => p[1]), mid = (Math.min(...fs) + Math.max(...fs)) / 2, span = Math.max(80, Math.max(...fs) - Math.min(...fs) + 30);
  const T = Math.max(30, pts.at(-1)[0]), lo = mid - span / 2, hi = mid + span / 2, W = 300, H = 44;
  const xy = pts.map(([t, f]) => `${(t / T * (W - 8) + 4).toFixed(1)},${(H - 4 - (Math.min(hi, Math.max(lo, f)) - lo) / (hi - lo) * (H - 8)).toFixed(1)}`).join(" ");
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline points="${xy}" fill="none" stroke="var(--curve)" stroke-width="2.5" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`;
}
async function loadCommunity() {
  const r = await fetch("community/curves.json", { cache: "no-cache" });
  if (!r.ok) throw new Error("HTTP " + r.status);
  const d = await r.json(), out = [];
  for (const c of (d && Array.isArray(d.curves) ? d.curves : [])) {
    try {
      if (!c || typeof c.name !== "string" || !c.name.trim()) continue;
      const vapor = VAPOR_NAMES[c.vapor] ? c.vapor : "keep";
      const pts = validateCurve({ name: c.name, vapor, points: c.points }).points.map((p) => [Math.round(p[0]), Math.round(p[1])]);
      out.push({ name: c.name.trim().slice(0, 40), author: typeof c.author === "string" ? c.author.slice(0, 40) : "", notes: typeof c.notes === "string" ? c.notes.slice(0, 300) : "", vapor, points: pts });
    } catch (e) {}
  }
  return out;
}
function addCommunityCurve(cc) {
  const lib = curves(), same = (a) => a && JSON.stringify(a.points) === JSON.stringify(cc.points) && (a.vapor || "keep") === cc.vapor;
  let name = cc.name;
  if (lib[name] && !same(lib[name])) { name = `${cc.name} (community)`.slice(0, 48); let i = 2; while (lib[name] && !same(lib[name])) name = `${cc.name} (community ${i++})`.slice(0, 48); }
  const existed = !!lib[name];
  lib[name] = { points: cc.points.map((p) => [...p]), vapor: cc.vapor }; saveCurves(lib);
  refreshCurveSel(name); loadCurve(name);
  toast(existed ? `“${name}” is already in your library` : `Added “${name}”`);
}
async function openCommunity() {
  const d = $("commDlg"), list = $("commList");
  list.innerHTML = '<div class="small">Loading…</div>'; d.showModal();
  let items;
  try { items = await loadCommunity(); }
  catch (e) { list.innerHTML = '<div class="small">Couldn\'t load community curves. Check your connection and try again.</div>'; return; }
  if (!items.length) { list.innerHTML = '<div class="small">No community curves yet. Make one you love and tap “Submit to community” to be the first!</div>'; return; }
  list.innerHTML = "";
  for (const cc of items) {
    const el = document.createElement("div"); el.className = "comm";
    el.innerHTML = `<b>${escapeHtml(cc.name)}</b><button class="btn blue">Add</button>` +
      (cc.author ? `<span class="by">by ${escapeHtml(cc.author)}</span>` : "") +
      `<span class="meta">${escapeHtml(curveSummary(cc.points, cc.vapor))}</span>` +
      (cc.notes ? `<span class="notes">${escapeHtml(cc.notes)}</span>` : "") + sparkline(cc.points);
    el.querySelector("button").onclick = () => { addCommunityCurve(cc); d.close(); };
    list.appendChild(el);
  }
}
// ---- Strain submissions only for real-world-tested curves ----
// A curve (its exact points + vapor mode) must finish TESTS_TO_SUBMIT full sessions on a real Puffco, with no
// edits and no BOOST/EXTEND, before "Submit a strain" appears. Any edit makes it a new curve that starts over.

function testRuns(key) { return (store.get("testRuns", {})[key]) || 0; }
// Every finished dab per curve (boosted ones too), shown as a counter on built-in and already-submitted curves.
// Demo-mode dabs go in their own count, so the demo can show counters without touching real ones.
function dabRuns(key) { const all = store.get(S.demo ? "demoRuns" : "dabRuns", null) ?? (S.demo ? {} : store.get("testRuns", {})); return all[key] || 0; }
function addDabRun(key, demo) {
  const k = demo ? "demoRuns" : "dabRuns", m = store.get(k, null) ?? (demo ? {} : { ...store.get("testRuns", {}) });
  m[key] = (m[key] || 0) + 1; const keys = Object.keys(m); if (keys.length > 300) delete m[keys[0]];
  store.set(k, m);
}
function addTestRun(key) {
  const m = store.get("testRuns", {}); m[key] = (m[key] || 0) + 1;
  const keys = Object.keys(m); if (keys.length > 300) delete m[keys[0]];   // keep it small
  store.set("testRuns", m); return m[key];
}
// Badge beside a curve's name: nothing until the 2nd clean dab, then 2/5 .. 4/5, then a green Submit at 5/5.
// After it's submitted (and for built-in curves, which can't be submitted) it shows your dab count instead.
function isUnchangedBuiltIn(name, pts) { return isBuiltIn(name) && !!curves()[name] && JSON.stringify(curves()[name].points) === JSON.stringify(pts); }
function curveBadge(name, pts, vapor) {
  const key = curveKey(pts, vapor);
  // built-in (and already-submitted) curves: a plain dab counter from the first dab (demo dabs counted separately)
  if (isUnchangedBuiltIn(name, pts) || (!S.demo && store.get("submitted", {})[key])) { const d = dabRuns(key); return d >= 1 ? { kind: "count", n: d } : null; }
  if (S.demo) return null;   // custom curves in demo mode: no hint of the submit easter egg
  const n = testRuns(key);
  if (n >= TESTS_TO_SUBMIT) return { kind: "submit", n };
  return n >= 2 ? { kind: "progress", n } : null;
}
function badgeHtml(b) {
  if (!b) return "";
  if (b.kind === "submit") return '<span class="badge go" data-submit="1">Submit</span>';
  if (b.kind === "progress") return `<span class="badge">${b.n}/${TESTS_TO_SUBMIT}</span>`;
  return `<span class="badge">${b.n} dab${b.n === 1 ? "" : "s"}</span>`;
}
function renderSubmit() {
  $("curveBadge").innerHTML = badgeHtml(curveBadge(S.curveName, S.points, S.vapor));
  $("btnSubmit").hidden = true; $("submitHint").hidden = true;
  const info = S.curveName && (PRESET_NOTES[S.curveName] || STRAIN_META[S.curveName]) && isUnchangedBuiltIn(S.curveName, S.points);
  $("btnInfo").hidden = !info;
}
$("curveBadge").addEventListener("click", (e) => { if (e.target.closest("[data-submit]")) { e.stopPropagation(); openSubmit(); } });
// Info: the curve's description (for Strain Library entries, its flavor journey) without cluttering the graph
$("btnInfo").onclick = () => {
  const n = S.curveName, m = STRAIN_META[n], runs = dabRuns(curveKey(S.points, S.vapor));
  $("infoTitle").textContent = n;
  $("infoMeta").textContent = m ? `${m.strain} · ${m.type}` + (m.submissions >= 2 ? ` · built from ${m.submissions} tested submissions` : "") : "Sample curve";
  $("infoDesc").textContent = PRESET_NOTES[n] || "";
  $("infoRuns").textContent = runs ? `You've finished ${runs} dab${runs === 1 ? "" : "s"} with this curve.` : "";
  $("infoDlg").showModal();
};
$("infoClose").onclick = () => $("infoDlg").close();
$("infoDlg").addEventListener("click", (e) => { if (e.target === $("infoDlg")) $("infoDlg").close(); });
function openSubmit() {
  if (S.running) return;
  const b = curveBadge(S.curveName, S.points, S.vapor);
  if (!b || b.kind !== "submit") return;   // only real-world-tested curves that aren't built in or already sent
  $("subExists").hidden = true;
  const d = $("subDlg");
  $("subStatus").textContent = ""; $("subYes").disabled = false;
  $("subIntro").textContent = `Sends the curve on your screen (${S.curveName || "unsaved curve"}) privately to the developers. Once it's tested and approved, it's added to the Strain Library for everyone.`;
  $("subAuthor").value = store.get("author", "");
  d.showModal();
}
async function sendSubmission() {
  const st = $("subStatus"), strain = $("subStrain").value.trim().slice(0, 40), ctype = $("subType").value;
  const name = `${strain} ${ctype === "Other" ? "" : ctype}`.trim().slice(0, 48);
  const author = $("subAuthor").value.trim().slice(0, 40), notes = $("subNotes").value.trim().slice(0, 300);
  const desc = $("subDesc").value.trim().slice(0, 200);
  if (!strain) { st.textContent = "Enter the strain name first."; return; }
  if (desc.length < 15) { st.textContent = "Add a short flavor journey (how it tastes from start to finish)."; return; }
  if (/\d{3}\s*°?\s*f?\b/i.test(desc)) { st.textContent = "Leave temperatures out of the flavor journey; the curve already has them."; return; }
  const key = curveKey(S.points, S.vapor);
  if (!FEEDBACK_URL) { st.textContent = "Submissions aren't switched on yet."; return; }
  let pts;
  try { pts = validateCurve({ name, vapor: S.vapor, points: S.points }).points.map((p) => [Math.round(p[0]), Math.round(p[1])]); }
  catch (e) { st.textContent = "This curve can't be sent: " + e.message; return; }
  store.set("author", author);
  const entry = { name, strain, concentrate: ctype, description: desc, author, notes, vapor: S.vapor, points: pts, hold: S.hold, tested_dabs: testRuns(key) };
  const link = location.origin + location.pathname + "#c=" + b64url(JSON.stringify({ n: name, v: S.vapor, h: S.hold, p: pts }));
  const data = new FormData();
  data.append("_subject", `Terp Ladder strain: ${strain} (${ctype})`);
  data.append("type", "Strain Library submission");
  data.append("strain", strain); data.append("concentrate", ctype); data.append("vapor", S.vapor);
  data.append("based_on", S.curveName || "(unsaved curve)");
  data.append("flavor_journey", desc);
  data.append("already_in_library", STRAIN_META[name] || PRESETS[name] ? "YES - compare and blend with the existing entry" : "no - new entry");
  data.append("tested_dabs", String(testRuns(key)));
  data.append("author", author || "(anonymous)"); data.append("other_notes", notes || "(none)");
  data.append("summary", curveSummary(pts, S.vapor));
  data.append("try_it_link", link);
  data.append("entry_json", JSON.stringify(entry));
  $("subYes").disabled = true; st.textContent = "Sending…";
  try {
    await sendForm(data);
    $("subDlg").close(); $("subNotes").value = ""; $("subStrain").value = ""; $("subDesc").value = "";
    const sm = store.get("submitted", {}); sm[key] = Date.now(); store.set("submitted", sm); renderSubmit();
    toast("Sent! Thanks for sharing your strain curve.");
  } catch (e) { st.textContent = e.overload ? OVERLOAD_MSG : "Couldn't send right now. Check your connection and try again."; $("subYes").disabled = false; }
}
$("btnCommunity").onclick = openCommunity;
$("btnSubmit").onclick = openSubmit;
$("commClose").onclick = () => $("commDlg").close();
$("subNo").onclick = () => $("subDlg").close();
$("subYes").onclick = sendSubmission;
renderSubmit();
function subCheckExisting() {
  if (!$("subYes").disabled) $("subStatus").textContent = "";
  const strain = $("subStrain").value.trim(), t = $("subType").value, want = `${strain} ${t === "Other" ? "" : t}`.trim().toLowerCase();
  const hit = Object.keys(STRAIN_META).find((n) => n.toLowerCase() === want);
  $("subExists").hidden = !hit;
  if (hit) $("subExists").textContent = `“${hit}” is already in the Strain Library. Your curve will be compared with it and, if it's close, blended in so the library keeps one entry per strain and type.`;
}
$("subStrain").addEventListener("input", subCheckExisting);
$("subType").addEventListener("change", subCheckExisting);

// ---- Private feedback form (Formspree: messages go to the developers' email) ----
const FEEDBACK_URL = "https://formspree.io/f/xwlojwpz";
// Formspree's free plan takes 50 messages a month. When it's full, say so plainly (only shown then).
const OVERLOAD_MSG = "Inbox Overload! Our inboxes are overflowing at the moment, so this message couldn't be sent. We're working to resolve this as fast as possible.";
async function sendForm(data) {
  const r = await fetch(FEEDBACK_URL, { method: "POST", body: data, headers: { Accept: "application/json" } });
  if (r.ok) return;
  let msg = ""; try { const d = await r.json(); msg = JSON.stringify(d); } catch (e) {}
  const err = new Error("HTTP " + r.status);
  err.overload = r.status === 402 || /limit|quota|exceed|upgrade/i.test(msg);
  throw err;
}
$("fbForm").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const st = $("fbStatus"), btn = $("fbSend");
  if (!FEEDBACK_URL) { st.textContent = "Feedback isn't switched on yet. Check back soon."; return; }
  if (!$("fbMsg").value.trim()) { st.textContent = "Please write a message first."; return; }
  const data = new FormData($("fbForm"));
  data.append("_subject", "Terp Ladder feedback");
  if ($("fbLog").checked) data.append("troubleshooting_log", $("log").textContent.slice(-6000) || "(empty)");
  data.append("app", "Terp Ladder (" + (navigator.userAgent.match(/Android|iPhone|Windows|Mac|Linux/) || ["unknown"])[0] + ")");
  btn.disabled = true; st.textContent = "Sending…";
  try {
    await sendForm(data);
    $("fbForm").reset();
    st.textContent = "Thanks! Your message was sent.";
  } catch (e) {
    st.textContent = e.overload ? OVERLOAD_MSG : "Couldn't send right now. Check your connection and try again.";
  } finally { btn.disabled = false; }
});
if (!navigator.bluetooth) showNotice("Bluetooth isn't available in this browser, so only the demo works here. Use Chrome on Android, or Chrome / Edge on a computer (on iPhone: the Bluefy browser).");
{ // reopen exactly where you left off: same curve, including edits you haven't saved yet
  const w = store.get("working", null), last = store.get("lastCurve", null);
  const okPts = w && Array.isArray(w.points) && w.points.length >= 2 && w.points.every((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite));
  if (okPts) {
    S.curveName = w.name && curves()[w.name] ? w.name : null;
    S.points = w.points.map((p) => [...p]); S.vapor = lastVapor(); S.sel = null;
    S.hold = Number.isFinite(w.hold) ? w.hold : holdOf(S.curveName && curves()[S.curveName], S.curveName);
    refreshCurveSel(S.curveName ?? ""); renderVapor(); onCurveChange();
  } else if (last && curves()[last]) { refreshCurveSel(last); loadCurve(last); }
  else { refreshCurveSel(""); renderVapor(); onCurveChange(); }
}
render();
importFromHash();
if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).then((reg) => reg.update()).catch(() => {});
  let reloaded = false;     // when a new version takes over, reload once so the new files show up
  navigator.serviceWorker.addEventListener("controllerchange", () => { if (!reloaded && !S.running) { reloaded = true; location.reload(); } });
}
