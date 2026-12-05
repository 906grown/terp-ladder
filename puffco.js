// Terp Ladder - Puffco Bluetooth protocol + heat-curve session runner (browser + Node).
// Created by TeejTimes and 906grown. Unofficial tool; never leave a device heating unattended.
// Port of puffco_ramp.py. Protocol details come from community reverse-engineering
// (PuffcoBLE, puffco-py, puffco-lorax-decode, puffsn0w).

export const LORAX_SERVICE = "e276967f-ea8a-478a-a92e-d78f5dd15dd5";
export const LEGACY_SERVICE = "06caf9c0-74d3-454f-9be9-e30cd999c17a";
export const CHAR_VERSION = "05434bca-cc7f-4ef6-bbb3-b1c520b9800c";
export const CHAR_COMMAND = "60133d5c-5727-4f2c-9697-d842c5292a3c";
export const CHAR_REPLY = "8dc5ec05-8f7d-45ad-99db-3fbde65dbd9c";
const LORAX_KEY = b64("ZMZFYlbyb1scoSc3pd1x+w==");

const OP_GET_ACCESS_SEED = 0x00, OP_UNLOCK_ACCESS = 0x01, OP_READ_SHORT = 0x10, OP_WRITE_SHORT = 0x11;

export const P = {
  FW_API: "/p/sys/fw/api", STATE: "/p/app/stat/id", LIVE_TEMP: "/p/app/htr/temp", ALT_LIVE_TEMP: "/p/htr/temp",
  TARGET: "/p/app/htr/ttag", TCMD: "/p/htr/tcmd", CYCLE_TEMP: "/p/app/thc/temp", OFFSET: "/p/app/tmpo",
  ACTIVE_SLOT: "/p/app/hcs", MODE: "/p/app/mc", BATTERY: "/p/bat/soc", NAME: "/u/sys/name",
  CLOCK: "/p/app/stat/elap", BOOST_TEMP: "/u/app/bst/temp", BOOST_TIME: "/u/app/bst/time",
  CHAMBER: "/p/htr/chmt",
  slotTemp: (i) => `/u/app/hc/${i}/temp`, slotTime: (i) => `/u/app/hc/${i}/time`,
  slotVapor: (i) => `/u/app/hc/${i}/intn`,
};
export const MODE_START = 7, MODE_ABORT = 8, MODE_BOOST = 9;
export const STATE_NAMES = { 3: "off", 4: "sleep", 5: "idle", 6: "temp select", 7: "preheat", 8: "heating", 9: "fade", 13: "bonding" };
const STATE_ACTIVE = 8;

export const ABS_MIN_F = 400, ABS_MAX_F = 620;   // range for curve points (same as the Puffco app)
export const BOOST_MAX_F = 640;                   // hard cap with boosts added, like the Puffco
// How fast the Proxy's heater can climb, measured from real session CSVs (12/3): about 20°F/s up to
// ~480°F, slowing to about 10°F/s near 600°F (a 400->600 climb took ~13 s, not 10).
export const MAX_CLIMB_FPS = 20;             // the fastest anywhere (low temperatures)
export function climbRateAt(f) { return f <= 480 ? 20 : f >= 600 ? 10 : 20 - (f - 480) * 10 / 120; }
/** Highest temperature the heater can reach starting from f0 within dt seconds. */
export function maxReach(f0, dt) {
  let f = f0;
  for (let t = 0; t < dt - 1e-9; t += 0.05) { f += climbRateAt(f) * Math.min(0.05, dt - t); if (f >= ABS_MAX_F) return ABS_MAX_F; }
  return f;
}
/** Seconds the heater needs to climb from f0 to f1. */
export function climbTime(f0, f1) {
  let s = 0;
  for (let f = f0; f < f1 - 1e-9; f += 1) s += Math.min(1, f1 - f) / climbRateAt(f);
  return s;
}
/** How hard a segment pushes the heater: 1 = as fast as it can climb there (0 for flat or falling). */
export function climbLoad(f0, f1, dt) { return f1 > f0 ? (dt > 0 ? climbTime(f0, f1) / dt : Infinity) : 0; }
export const STEEP_LOAD = 0.75;              // above this a segment shows red ("near heater max")
/** Lower any point that climbs faster than the heater can (only ever lowers). */
export function limitClimb(pts) {
  let changed = false;
  for (let i = 1; i < pts.length; i++) {
    const cap = maxReach(pts[i - 1][1], Math.max(0, pts[i][0] - pts[i - 1][0]));
    if (pts[i][1] > cap + 1e-9) { pts[i] = [pts[i][0], Math.floor(cap)]; changed = true; }
  }
  return changed;
}
export const BOOST_AMOUNT_MAX_F = 36;
export const BOOST_TIME_MIN_S = 5, BOOST_TIME_MAX_S = 60;
export const MAX_SESSION_S = 120;          // the Proxy ends sessions early if its timer is set above this
const OFFSET_MAX_C = 20.0;
const BOOST_STEP_F = 9.0;
const BOOST_DETECT_F = 6;    // device target this far above what we sent = a boost happened
const BOOST_SETTLE_S = 10;   // no boost detection this long after the curve starts
const TIME_MARGIN_S = 2;     // end a little before the Puffco's own 120 s limit
const DEVICE_SLACK_S = 10;   // Puffco timer = curve + hold + this, so a lost link ends heating soon after
const COMP_MAX_F = 80;       // most Puffco-held boost heat the app will subtract
const DEVICE_KEEP_S = 5;     // stretch the Puffco timer when it would end less than this after the app
const DEVICE_EARLY_S = 4;    // the Proxy's own timer can start a few seconds before it reports "heating" (12/4 CSV)
export const VAPOR_LEVELS = { smooth: 0.0, bold: 0.5, intense: 1.0, extreme: 1.5 };
export const DEFAULT_CURVE = { name: "Full-Spectrum Marathon", units: "F", vapor: "keep",
  points: [[0, 430], [45, 515], [90, 600]] };

// ------------------------------------------------------------------ small helpers
function b64(s) {
  if (typeof atob === "function") return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
  return new Uint8Array(Buffer.from(s, "base64"));
}
export const fToC = (f) => (f - 32) * 5 / 9;
export const cToF = (c) => c * 9 / 5 + 32;
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => performance.now() / 1000;
export const hex = (u8) => (u8 ? Array.from(u8.slice(0, 4), (b) => b.toString(16).padStart(2, "0")).join("") : "-");

function dv(u8) { return new DataView(u8.buffer, u8.byteOffset, u8.byteLength); }
function f32(u8) { return dv(u8).getFloat32(0, true); }
function i32(u8) { return dv(u8).getInt32(0, true); }
function u32(u8) { return dv(u8).getUint32(0, true); }
function packF32(v) { const b = new Uint8Array(4); dv(b).setFloat32(0, v, true); return b; }
function packI32(v) { const b = new Uint8Array(4); dv(b).setInt32(0, Math.round(v), true); return b; }
function concat(...arrs) {
  const out = new Uint8Array(arrs.reduce((n, a) => n + a.length, 0));
  let o = 0; for (const a of arrs) { out.set(a, o); o += a.length; }
  return out;
}
const enc8 = (s) => new TextEncoder().encode(s);

// ------------------------------------------------------------------ value encodings
export const ENC_F32 = "float32 C", ENC_I32_10 = "int32 C x10";

export function decodeTemp(raw) {
  if (!raw || raw.length < 4) return [null, null];
  const fv = f32(raw);
  if (fv >= 15 && fv <= 450) return [fv, ENC_F32];
  const iv = i32(raw);
  if (iv >= 150 && iv <= 4500) return [iv / 10, ENC_I32_10];
  return [null, null];
}
export function encodeTemp(c, enc) { return enc === ENC_I32_10 ? packI32(c * 10) : packF32(c); }

export function decodeDeltaEnc(raw) {
  if (!raw || raw.length < 4) return null;
  const f = f32(raw); if (f >= 0.5 && f <= 60) return ENC_F32;
  const i = i32(raw); if (i >= 5 && i <= 600) return ENC_I32_10;
  return null;
}

// Session times: Peak Pro uses seconds; Proxy firmware counts ticks of its own clock (100/200/1000 per s).
export const TIME_ENCODINGS = [["float32 s", "f", 1], ["int32 s", "i", 1], ["int32 s x10", "i", 10],
  ["int32 ticks 100/s", "i", 100], ["int32 ticks 200/s", "i", 200], ["int32 ticks 1000/s", "i", 1000]];
const CLOCK_RATES = [1, 10, 100, 200, 1000];

export function fittingTimeEncodings(raws) {
  raws = raws.filter((r) => r && r.length >= 4);
  const out = [];
  for (const [name, fmt, sc] of TIME_ENCODINGS) {
    const vals = raws.map((r) => (fmt === "f" ? f32(r) : i32(r)) / sc);
    if (vals.length && vals.every((v) => v >= 10 && v <= 300)) out.push(name);
  }
  return out;
}
export function decodeSeconds(raw, enc) {
  const e = TIME_ENCODINGS.find((t) => t[0] === enc);
  if (!e || !raw || raw.length < 4) return null;
  return (e[1] === "f" ? f32(raw) : i32(raw)) / e[2];
}
export function encodeSeconds(s, enc) {
  const e = TIME_ENCODINGS.find((t) => t[0] === enc);
  return e[1] === "f" ? packF32(s * e[2]) : packI32(s * e[2]);
}

const VAPOR_ENCODINGS = [["f32", "f", 1], ["x10", "i", 10], ["x100", "i", 100]];
export function detectVaporEnc(raws) {
  raws = raws.filter((r) => r && r.length >= 4);
  for (const [name, fmt, sc] of VAPOR_ENCODINGS) {
    const vals = raws.map((r) => (fmt === "f" ? f32(r) : i32(r)) / sc);
    if (vals.length && vals.every((v) => Object.values(VAPOR_LEVELS).some((lv) => Math.abs(v - lv) < 0.01))) return name;
  }
  return null;
}
export function encodeVapor(level, enc) {
  const e = VAPOR_ENCODINGS.find((t) => t[0] === enc) || VAPOR_ENCODINGS[0];
  return e[1] === "f" ? packF32(level * e[2]) : packI32(level * e[2]);
}
export function vaporName(raw, enc) {
  const e = VAPOR_ENCODINGS.find((t) => t[0] === enc);
  if (!e || !raw || raw.length < 4) return "?";
  const v = (e[1] === "f" ? f32(raw) : i32(raw)) / e[2];
  const k = Object.keys(VAPOR_LEVELS).find((k) => Math.abs(VAPOR_LEVELS[k] - v) < 0.01);
  return k ? k[0].toUpperCase() + k.slice(1) : String(v);
}

// ------------------------------------------------------------------ curves
export function validateCurve(curve) {
  const units = (curve.units || "F").toUpperCase();
  let pts = curve.points.map(([t, v]) => [Number(t), Number(v)]).sort((a, b) => a[0] - b[0]);
  if (units === "C") pts = pts.map(([t, v]) => [t, cToF(v)]);
  if (pts.length < 2) throw new Error("A curve needs at least 2 points.");
  if (pts[0][0] !== 0) pts.unshift([0, pts[0][1]]);
  for (const [, v] of pts) {
    if (v < ABS_MIN_F || v > ABS_MAX_F) throw new Error(`Point ${Math.round(v)}°F is outside the safe range ${ABS_MIN_F}-${ABS_MAX_F}°F.`);
  }
  if (pts[pts.length - 1][0] > MAX_SESSION_S) throw new Error(`Curve is ${pts[pts.length - 1][0]}s long; the Puffco allows at most ${MAX_SESSION_S}s.`);
  limitClimb(pts);   // never climb faster than the heater can
  const steep = [];
  for (let i = 1; i < pts.length; i++) {
    const [t0, v0] = pts[i - 1], [t1, v1] = pts[i];
    if (climbLoad(v0, v1, t1 - t0) > STEEP_LOAD) steep.push(`${t0}-${t1}s`);
  }
  return { ...curve, units: "F", points: pts, steep };
}
export function setpointAt(curve, t) {
  const pts = curve.points;
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) {
    const [t0, v0] = pts[i - 1], [t1, v1] = pts[i];
    if (t >= t0 && t <= t1) return t1 === t0 ? v0 : v0 + (v1 - v0) * (t - t0) / (t1 - t0);
  }
  return pts[pts.length - 1][1];
}

// ------------------------------------------------------------------ device (Lorax over any transport)
// transport: { write(bytes), onNotify(cb), readVersion(), disconnect(), get connected }
export class Puffco {
  constructor(transport, log = () => {}) {
    this.t = transport;
    this.log = log;
    this.seq = 0;
    this.pending = new Map();
    this.chain = Promise.resolve();
    this.apiSeries = null;
    this._clockRate = null;
    this._tempPath = null;
    transport.onNotify((data) => this._onReply(data));
  }
  get connected() { return this.t.connected; }
  defaultEnc() { return this.apiSeries === 1 ? ENC_I32_10 : ENC_F32; }

  _onReply(data) {
    if (data.length < 3) return;
    const seq = data[0] | (data[1] << 8);
    const p = this.pending.get(seq);
    if (p) { this.pending.delete(seq); p.resolve([data[2], data.slice(3)]); }
  }

  _cmd(opcode, body = new Uint8Array(0), timeout = 2500) {
    // commands go out one at a time, like the official app
    const run = async () => {
      if (!this.connected) throw new Error("Not connected");
      this.seq = (this.seq + 1) & 0xffff;
      const seq = this.seq;
      const reply = new Promise((resolve, reject) => {
        this.pending.set(seq, { resolve });
        setTimeout(() => { if (this.pending.delete(seq)) reject(new Error("timeout")); }, timeout);
      });
      await this.t.write(concat(new Uint8Array([seq & 0xff, seq >> 8, opcode]), body));
      return reply;
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => {});
    return p;
  }

  async unlock() {
    try { await this.t.readVersion(); } catch (e) { /* triggers bonding on some platforms */ }
    const [st, seed] = await this._cmd(OP_GET_ACCESS_SEED);
    if (st !== 0 || seed.length < 16) throw new Error(`Handshake failed (status ${st}). Firmware may be unsupported.`);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", concat(LORAX_KEY, seed.slice(0, 16))));
    const [st2] = await this._cmd(OP_UNLOCK_ACCESS, digest.slice(0, 16));
    if (st2 !== 0) throw new Error(`Unlock rejected (status ${st2}). Firmware may be unsupported.`);
    const raw = await this.read(P.FW_API, 4);
    if (raw && raw.length >= 4) this.apiSeries = u32(raw) >>> 16;
    this.log(`Connected and unlocked${this.apiSeries === 1 ? " (Proxy)" : this.apiSeries === 0 ? " (Peak Pro)" : ""}.`);
  }

  async read(path, maxLen = 64) {
    const body = concat(new Uint8Array([0, 0, maxLen & 0xff, maxLen >> 8]), enc8(path));
    try { const [st, data] = await this._cmd(OP_READ_SHORT, body); return st === 0 ? data : null; }
    catch (e) { return null; }
  }
  async write(path, value) {
    const body = concat(new Uint8Array([0, 0, 0]), enc8(path), new Uint8Array([0]), value);
    try { const [st] = await this._cmd(OP_WRITE_SHORT, body); return st === 0; }
    catch (e) { return false; }
  }
  async readTemp(path) { return decodeTemp(await this.read(path, 4)); }
  async state() { const r = await this.read(P.STATE, 1); return r && r.length ? r[0] : null; }
  async liveTempC() {
    const paths = this._tempPath ? [this._tempPath] : [P.LIVE_TEMP, P.ALT_LIVE_TEMP];
    for (const p of paths) {
      const [c] = await this.readTemp(p);
      if (c !== null && c > 0) { this._tempPath = p; return c; }
    }
    return null;
  }
  async battery() {
    const r = await this.read(P.BATTERY, 4);
    if (!r || r.length < 4) return null;
    return this.apiSeries === 1 ? i32(r) / 100 : f32(r);
  }
  async name() {
    const r = await this.read(P.NAME, 32);
    if (!r) return "";
    const end = r.indexOf(0);
    return new TextDecoder().decode(end >= 0 ? r.slice(0, end) : r).trim();
  }
  async dabs() {
    for (const path of ["/p/app/odom/0/nc", "/p/app/info/dtot"]) {
      const r = await this.read(path, 4);
      if (r && r.length >= 4) {
        const fv = f32(r); if (fv >= 1 && fv < 1e6 && Number.isInteger(fv)) return fv;
        const iv = u32(r); if (iv < 1e6) return iv;
      }
    }
    return null;
  }
  async chamber() { const r = await this.read(P.CHAMBER, 1); return r && r.length ? r[0] : null; }

  /** Time the device clock: 1, 10, 100, 200 or 1000 ticks/s (same answer twice in a row). */
  clockRate() {
    if (this._clockRate) return Promise.resolve(this._clockRate);
    if (!this._clockPromise) this._clockPromise = this._measureClock().finally(() => { this._clockPromise = null; });
    return this._clockPromise;
  }
  async _measureClock() {
    this.log("Timing the Puffco's clock (one-time, about 10 s)…");
    const answers = [];
    for (let k = 0; k < 4; k++) {
      const r1 = await this.read(P.CLOCK, 4), t1 = now();
      await sleep(4000);
      const r2 = await this.read(P.CLOCK, 4), t2 = now();
      if (!r1 || !r2 || r1.length < 4 || r2.length < 4) { this.log("  clock not readable"); return null; }
      let v1 = f32(r1), v2 = f32(r2);
      if (!(v1 > 1e-3 && v1 < 1e7 && v2 > 0 && v2 < 1e7)) { v1 = u32(r1); v2 = u32(r2); }
      const rate = (v2 - v1) / (t2 - t1);
      if (rate <= 0) { answers.push(null); continue; }
      const nearest = CLOCK_RATES.reduce((a, b) => (Math.abs(Math.log(rate / b)) < Math.abs(Math.log(rate / a)) ? b : a));
      this.log(`  clock: ${rate.toFixed(1)} ticks/s → ${nearest}/s`);
      answers.push(nearest);
      if (answers.length >= 2 && answers.at(-1) === answers.at(-2)) { this._clockRate = nearest; this._clockFromCache = false; return nearest; }
    }
    return null;
  }
}

// ------------------------------------------------------------------ session runner
export class Runner {
  /** opts: { slot (1-4), tail (s), startWindow (F), interval (s) } */
  constructor(p, curve, opts, log = () => {}) {
    this.p = p; this.curve = curve; this.log = log;
    this.slot = (opts.slot || 4) - 1;
    this.tail = opts.tail ?? 10;
    this.startWindow = opts.startWindow ?? 10;
    this.interval = opts.interval ?? 1.0;
    this.preferMethod = opts.preferMethod || null;
    this.boostF = Number.isFinite(opts.boostF) ? Math.max(0, Math.min(BOOST_AMOUNT_MAX_F, opts.boostF)) : null;
    this.boostS = Number.isFinite(opts.boostS) ? Math.max(BOOST_TIME_MIN_S, Math.min(BOOST_TIME_MAX_S, opts.boostS)) : null;
    this.forceWriteUntil = 0;
    this.boosts = [];   // each boost: { temp, time } so the last one can be undone
    this.appBoostAt = -1e9; this.devBias = null; this.onBoost = null; this.prevDev = null; this.lastDetect = -1e9; this._boostDeltaF = null; this._boostSecs = null; this.curveSp = null;
    // The Proxy keeps its own boosts on top of whatever target we send. comp is how much of that we
    // subtract so the bowl follows curve + the app's boosts only (never negative: it only ever removes heat).
    this.baseBias = null; this.comp = 0; this.nativeBoosted = false; this.lastWritten = null;
    this.tCurve0 = null; this.deviceStartT = null; this.sessionS = MAX_SESSION_S; this.deviceAdded = 0;
    // noTimerExtend: this Puffco ignored the timer stretch before, so never plan past its own timer
    this.timerExtendBroken = !!opts.noTimerExtend; this.extendFails = 0; this.endedEarly = false; this.nullDev = 0;
    this.backup = new Map();
    this.method = null; this.enc = {}; this.baseC = null;
    this.rows = []; this.curveStartEl = null;
    this.boostReady = false; this.boostTried = false; this.lastBoost = 0; this.downWarned = false;
    this.endAt = null; this.extraTime = 0; this.extraTemp = 0; this.peakF = null;
    this.stopReq = false; this._wake = null;
    this.outcome = null;
  }

  stop() { this.stopReq = true; if (this._wake) this._wake(); }
  _nap(ms) { return new Promise((r) => { this._wake = r; setTimeout(r, ms); }); }
  timeLeft(curveT) { return this.endAt === null ? null : this.endAt + this.extraTime - curveT; }

  async backupSlot() {
    const p = this.p, s = this.slot;
    for (const [key, path] of [["temp", P.slotTemp(s)], ["time", P.slotTime(s)]]) {
      const raw = await p.read(path, 8);
      if (!raw) throw new Error(`Couldn't read ${path}; not touching the device.`);
      this.backup.set(key, [path, raw.slice(0, 4)]);
    }
    const [c, enc] = decodeTemp(this.backup.get("temp")[1]);
    this.enc.slot = enc || p.defaultEnc();
    const timeRaws = [];
    for (let i = 0; i < 4; i++) timeRaws.push(await p.read(P.slotTime(i), 8));
    this.log("Profile times (raw): " + timeRaws.map(hex).join("  "));
    const fits = fittingTimeEncodings(timeRaws);
    let rate = await p.clockRate();
    if (rate !== null && p._clockFromCache && fits.length && !TIME_ENCODINGS.some((t) => t[2] === rate && fits.includes(t[0]))) {
      this.log("  saved clock speed doesn't match this device; measuring again");
      p._clockRate = null; p._clockFromCache = false; rate = await p.clockRate();
    }
    if (rate !== null) {
      const byRate = TIME_ENCODINGS.filter((t) => t[2] === rate && fits.includes(t[0])).map((t) => t[0]);
      const anyRate = TIME_ENCODINGS.filter((t) => t[2] === rate && t[1] === "i").map((t) => t[0]);
      this.enc.time = byRate[0] || anyRate[0] || null;
      if (fits.length && !fits.includes(this.enc.time)) this.log(`  note: clock says ${rate}/s but profile times suggest ${fits}`);
    } else if (fits.length === 1) this.enc.time = fits[0];
    else this.enc.time = null;
    if (!this.enc.time) throw new Error("Couldn't work out how this device stores session time; not heating.");
    const old = decodeSeconds(this.backup.get("time")[1], this.enc.time);
    this.log(`Slot ${s + 1} backed up: ${c ? Math.round(cToF(c)) + "°F" : "?"} / ${Math.round(old)}s [${this.enc.slot}, ${this.enc.time}]`);
  }

  async applyVapor() {
    let want = (this.curve.vapor || "keep").toLowerCase();
    if (want === "keep") return;
    if (!(want in VAPOR_LEVELS)) { this.log(`Unknown vapor mode '${want}'; leaving it.`); return; }
    if (want === "extreme" && (await this.p.chamber()) !== 2) { this.log("Extreme needs a 3DXL chamber; using Intense."); want = "intense"; }
    const path = P.slotVapor(this.slot);
    const raw = await this.p.read(path, 8);
    if (!raw || raw.length < 4) { this.log("This firmware doesn't expose vapor modes; skipping."); return; }
    this.backup.set("vapor", [path, raw.slice(0, 4)]);
    const raws = [];
    for (let i = 0; i < 4; i++) raws.push(await this.p.read(P.slotVapor(i), 8));
    const enc = detectVaporEnc(raws) || "f32";
    const ok = await this.p.write(path, encodeVapor(VAPOR_LEVELS[want], enc));
    const back = await this.p.read(path, 8);
    this.log(`Vapor mode ${want[0].toUpperCase() + want.slice(1)}: ${ok ? "set" : "REFUSED"} (was ${vaporName(raw, enc)}, reads back ${vaporName(back, enc)}) [${enc}]`);
  }

  /** Set the Puffco's own boost step to the amount picked in the app, so a double-click on the
   *  Puffco and the app's BOOST button do the same thing. Restored afterwards with the slot. */
  async applyBoostAmount() {
    // keep the originals so the timer-extend trick and cleanup can always put them back
    if (!this.backup.has("bst_time")) { const r0 = await this.p.read(P.BOOST_TIME, 8); if (r0 && r0.length >= 4) this.backup.set("bst_time", [P.BOOST_TIME, r0.slice(0, 4)]); }
    if (this.boostF === null) return;
    const raw = await this.p.read(P.BOOST_TEMP, 8);
    const enc = decodeDeltaEnc(raw) || this.p.defaultEnc();
    if (!raw || raw.length < 4) { this.log("Boost amount: not readable on this firmware; using the Puffco's own."); return; }
    this.backup.set("bst_temp", [P.BOOST_TEMP, raw.slice(0, 4)]);
    this.enc.bst = enc;
    const ok = await this.p.write(P.BOOST_TEMP, encodeTemp(this.boostF * 5 / 9, enc));
    if (ok) this._boostDeltaF = this.boostF;
    this.log(`Boost amount +${this.boostF}°F: ${ok ? "set" : "REFUSED"}`);
    if (this.boostS !== null && this.enc.time) {
      const rawS = await this.p.read(P.BOOST_TIME, 8);
      if (rawS && rawS.length >= 4) {
        if (!this.backup.has("bst_time")) this.backup.set("bst_time", [P.BOOST_TIME, rawS.slice(0, 4)]);
        const okS = await this.p.write(P.BOOST_TIME, encodeSeconds(this.boostS, this.enc.time));
        if (okS) this._boostSecs = this.boostS;
        this.log(`Boost time +${this.boostS}s: ${okS ? "set" : "REFUSED"}`);
      }
    }
  }
  undoBoost() {
    const b = this.boosts.pop();
    if (!b) return null;
    this.extraTemp = Math.max(0, this.extraTemp - b.temp);
    this.extraTime = Math.max(0, this.extraTime - b.time);
    this.log(`Boost undone: -${Math.round(b.temp)}°F, -${Math.round(b.time)}s`);
    return b;
  }

  async restoreSlot() {
    if (!this.backup.size || !this.p.connected) return;
    let ok = true;
    for (const [path, raw] of this.backup.values()) ok = (await this.p.write(path, raw)) && ok;
    this.log(ok ? "Slot and boost settings restored." : "WARNING: couldn't restore the slot; check it in the Puffco app.");
  }

  // ---- steering
  async _prepare(m) {
    if (m === "offset" || m === "offset-alt") {
      let enc = this.p.defaultEnc();
      if (m === "offset-alt") enc = enc === ENC_I32_10 ? ENC_F32 : ENC_I32_10;
      this.enc.offset = enc; this.baseC = fToC(this.curve.points[0][1]); return true;
    }
    if (m === "cycle") { const [, enc] = await this.p.readTemp(P.CYCLE_TEMP); this.enc.cycle = enc || this.p.defaultEnc(); return true; }
    if (m === "slot") return true;
    if (m === "boost") return this._prepareBoost();
    return false;
  }
  async _prepareBoost() {
    if (this.boostReady) return true;
    const rawT = await this.p.read(P.BOOST_TEMP, 8), rawS = await this.p.read(P.BOOST_TIME, 8);
    if (!rawT || !rawS) { this.log("  boost settings not readable"); return false; }
    const encT = this.enc.bst || decodeDeltaEnc(rawT), encS = this.enc.time || fittingTimeEncodings([rawS])[0];
    if (!encT || !encS) { this.log(`  boost settings in an unknown format (${hex(rawT)} / ${hex(rawS)})`); return false; }
    if (!this.backup.has("bst_temp")) this.backup.set("bst_temp", [P.BOOST_TEMP, rawT.slice(0, 4)]);
    if (!this.backup.has("bst_time")) this.backup.set("bst_time", [P.BOOST_TIME, rawS.slice(0, 4)]);
    let ok = await this.p.write(P.BOOST_TEMP, encodeTemp(BOOST_STEP_F * 5 / 9, encT));
    ok = (await this.p.write(P.BOOST_TIME, encodeSeconds(5, encS))) && ok;
    this.boostReady = ok;
    if (ok) this.log(`  boost step set to ${BOOST_STEP_F}°F / 5s [${encT}, ${encS}]`);
    return ok;
  }
  async _boostToward(f) {
    const t = now();
    if (t - this.lastBoost < 1.2) return true;
    const dev = await this.deviceTargetF();
    if (dev === null) return false;
    if (f - dev >= BOOST_STEP_F * 0.7) { this.lastBoost = t; return this.p.write(P.MODE, new Uint8Array([MODE_BOOST])); }
    if (dev - f > BOOST_STEP_F && !this.downWarned) { this.downWarned = true; this.log("  note: boost steps only go up; downhill parts can't be followed"); }
    return true;
  }
  async setTarget(f) {
    const c = fToC(f), m = this.method;
    if (m === "cycle") return this.p.write(P.CYCLE_TEMP, encodeTemp(c, this.enc.cycle));
    if (m === "slot") return this.p.write(P.slotTemp(this.slot), encodeTemp(c, this.enc.slot));
    if (m === "offset" || m === "offset-alt") {
      const off = Math.max(0, Math.min(OFFSET_MAX_C, c - this.baseC));
      const ok = await this.p.write(P.OFFSET, encodeTemp(off, this.enc.offset));
      if (c - this.baseC > OFFSET_MAX_C) {
        if (!this.boostTried) {
          this.boostTried = true;
          this.log(`  offset maxed at ${Math.round(cToF(this.baseC) + OFFSET_MAX_C * 9 / 5)}°F; continuing with boost steps`);
          await this._prepareBoost();
        }
        if (this.boostReady) return this._boostToward(f);
      }
      return ok;
    }
    if (m === "boost") return this._boostToward(f);
    return false;
  }
  async _undo(m) {
    if (m === "offset" || m === "offset-alt") await this.p.write(P.OFFSET, encodeTemp(0, this.enc.offset));
    else if (m === "cycle" || m === "slot") await this.setTarget(this.curve.points[0][1]);
  }
  async deviceTargetF() {
    for (const path of [P.TCMD, P.TARGET]) { const [c] = await this.p.readTemp(path); if (c !== null) return cToF(c); }
    return null;
  }
  async pickMethod() {
    const first = this.curve.points[0][1];
    const order = ["cycle", "offset", "offset-alt", "slot", "boost"];
    if (this.preferMethod && order.includes(this.preferMethod)) order.unshift(...order.splice(order.indexOf(this.preferMethod), 1));
    for (const m of order) {
      if (!(await this._prepare(m))) { this.log(`  method '${m}': not available`); continue; }
      this.method = m;
      const delta = m === "boost" ? BOOST_STEP_F : 30;
      const before = await this.deviceTargetF();
      if (!(await this.setTarget(Math.min(first + delta, ABS_MAX_F)))) { this.log(`  method '${m}': write refused`); continue; }
      let after = null;
      for (const tEnd = now() + 2; now() < tEnd;) {   // check every 0.25 s instead of always waiting 2 s
        await sleep(250);
        after = await this.deviceTargetF();
        if (before !== null && after !== null && after - before >= delta * 0.6) break;
      }
      if (before === null || after === null) { this.log(`  using method '${m}' (can't read device target; trusting it)`); return true; }
      if (after - before >= delta * 0.6) {
        this.log(`  method '${m}' works: device target ${Math.round(before)}°F → ${Math.round(after)}°F`);
        if (m !== "boost") await this.setTarget(first);
        return true;
      }
      this.log(`  method '${m}': device target ${Math.round(before)}°F → ${Math.round(after)}°F (ignored)`);
      await this._undo(m);
    }
    this.method = null;
    return false;
  }

  async cleanup() {
    if (!this.p.connected) return;
    try { if (this.method === "offset" || this.method === "offset-alt") await this.p.write(P.OFFSET, encodeTemp(0, this.enc.offset)); } catch (e) {}
    await this.restoreSlot();
  }

  /** The user's boost time in seconds (from the saved value if we changed it for boost steps). */
  async boostSecs() {
    if (this._boostSecs) return this._boostSecs;
    const saved = this.backup.get("bst_time");
    const raw = saved ? saved[1] : await this.p.read(P.BOOST_TIME, 8);
    const s = raw && this.enc.time ? decodeSeconds(raw, this.enc.time) : null;
    return s && s > 0 && s < 120 ? s : 15;
  }
  /** The user's boost temperature step in °F (from the saved value if we changed it for boost steps). */
  async boostDeltaF() {
    if (this._boostDeltaF !== null) return this._boostDeltaF;
    const saved = this.backup.get("bst_temp");
    const raw = saved ? saved[1] : await this.p.read(P.BOOST_TEMP, 8);
    const enc = decodeDeltaEnc(raw);
    const c = enc === ENC_F32 ? f32(raw) : enc === ENC_I32_10 ? i32(raw) / 10 : null;
    this._boostDeltaF = c ? Math.max(5, Math.min(60, c * 9 / 5)) : 15;
    return this._boostDeltaF;
  }
  /** Seconds (on the curve clock) until the Puffco's own timer runs out. */
  deviceEndTc() {
    if (this.tCurve0 === null) return null;
    // its timer starts around when it reports "heating", but on the Proxy it was seen ending ~3 s
    // before that estimate, so assume the earliest plausible start
    const start = Math.min(this.deviceStartT ?? this.tCurve0, this.tCurve0) - DEVICE_EARLY_S;
    return (start - this.tCurve0) + this.sessionS + this.deviceAdded;
  }
  /** Stretch the Puffco's own timer with one of its boosts set to +1°F (the smallest it allows),
   *  then put the boost settings back and re-send our temperature right away. */
  async extendDeviceTimer(secs) {
    if (!this.enc.time) return false;
    const encT = this.enc.bst || this.p.defaultEnc();
    const tempNow = this._boostDeltaF ?? null, timeNow = this._boostSecs ?? null;
    let ok = await this.p.write(P.BOOST_TEMP, encodeTemp(1 * 5 / 9, encT));
    ok = (await this.p.write(P.BOOST_TIME, encodeSeconds(secs, this.enc.time))) && ok;
    if (ok) {
      if (!this.backup.has("bst_temp")) { /* original already read in applyBoostAmount when available */ }
      ok = await this.p.write(P.MODE, new Uint8Array([MODE_BOOST]));
      if (ok) this.markNativeBoost(0);
    }
    this.forceWriteUntil = now() + 4; this.appBoostAt = now();
    // back to the session's boost settings so a double-click on the Puffco still does the normal boost
    if (tempNow !== null) await this.p.write(P.BOOST_TEMP, encodeTemp(tempNow * 5 / 9, encT));
    else if (this.backup.has("bst_temp")) await this.p.write(P.BOOST_TEMP, this.backup.get("bst_temp")[1]);
    if (timeNow !== null) await this.p.write(P.BOOST_TIME, encodeSeconds(timeNow, this.enc.time));
    else if (this.backup.has("bst_time")) await this.p.write(P.BOOST_TIME, this.backup.get("bst_time")[1]);
    if (ok) this.deviceAdded += secs;
    this.log(`Puffco timer ${ok ? "extended" : "COULDN'T be extended"} +${secs}s (via a +1°F boost)`);
    return ok;
  }

  /** kind "boost": hotter + longer. kind "extend": longer only, same temperature.
   *  The app sets the temperature itself; the Puffco's timer is stretched separately (see run()). */
  /** A Puffco boost happened (its own button, or one the app sent). From now on the Puffco holds extra
   *  heat we don't send, so start subtracting it. `expectF` is how much it probably added, so the very
   *  next write already accounts for it; the measured gap corrects it a second later. */
  markNativeBoost(expectF, adjust = true) {
    if (!this.nativeBoosted && this.baseBias === null && this.devBias !== null) this.baseBias = this.devBias;
    this.nativeBoosted = true;
    if (adjust && expectF > 0) this.comp = Math.min(COMP_MAX_F, this.comp + expectF);
  }
  /** Seconds that can still be added before the 120 s limit (from the start of the curve). */
  roomTime() {
    if (this.endAt === null) return 0;
    let cap = MAX_SESSION_S - TIME_MARGIN_S;
    // when the Puffco won't stretch its timer, only use time it already has (minus a safety margin)
    if (this.timerExtendBroken && this.deviceEndTc() !== null) cap = Math.min(cap, this.deviceEndTc() - TIME_MARGIN_S);
    return Math.max(0, Math.floor(cap - (this.endAt + this.extraTime)));
  }
  /** Degrees that can still be added before the 640°F cap. */
  roomTemp() { return this.curveSp === null ? 0 : Math.max(0, BOOST_MAX_F - (this.curveSp + this.extraTemp)); }
  async boostDevice(kind = "boost") {
    const secs = Math.min(await this.boostSecs(), this.roomTime());
    const bd = kind === "extend" ? 0 : await this.boostDeltaF();
    // the target is always clamped to 640°F, so later, hotter parts of the curve can't pass it either
    const add = Math.max(0, Math.min(bd, this.roomTemp()));
    if (secs <= 0 && add <= 0) { this.log(`${kind === "extend" ? "Extend" : "Boost"}: already at the ${MAX_SESSION_S}s / ${BOOST_MAX_F}°F limits`); return null; }
    const steer = this.method && this.method !== "boost" && !this.boostReady;
    // Only fall back to the Puffco's own boost when the app can't set the temperature itself.
    const ok = steer ? true : add > 0 ? await this.p.write(P.MODE, new Uint8Array([MODE_BOOST])) : true;
    if (!steer && add > 0 && ok) this.markNativeBoost(0, false);
    if (!steer && add > 0 && ok) this.deviceAdded += await this.boostSecs();
    this.forceWriteUntil = now() + 4;
    this.extraTime += secs; this.extraTemp += add; if (kind !== "extend") this.usedBoost = true;   // EXTEND keeps a dab "clean"
    this.boosts.push({ temp: add, time: secs });
    this.appBoostAt = now();   // so run() doesn't count the Puffco's matching jump a second time
    this.log(`${kind === "extend" ? "Extend" : "Boost"} ${ok ? "added" : "REFUSED"}: +${Math.round(add)}°F, +${Math.round(secs)}s`);
    return { temp: add, time: secs };
  }

  /** The Puffco ended on its own. If that was before the app's planned end with added time, its timer
   *  didn't stretch: flag it so the app never counts on that again for this Puffco. */
  _endedOnDevice(t, why) {
    const left = this.tCurve0 === null ? null : this.timeLeft(t - this.tCurve0);
    this.endedEarly = left !== null && left > 2 && this.deviceAdded > 0;
    this.log(`Session ended on the device (${why})` + (left !== null && left > 1 ? `, ${Math.round(left)}s before the app's planned end.` : "."));
    if (this.endedEarly) this.log("  The Puffco didn't take the extra time; EXTEND/BOOST time will stay inside its own timer from now on.");
    return (this.outcome = "device-ended");
  }

  /** Runs the whole session. Resolves with an outcome string. Always call cleanup() afterwards. */
  async run() {
    const p = this.p, pts = this.curve.points;
    const firstF = pts[0][1], length = pts.at(-1)[0];
    this.peakF = Math.max(...pts.map((x) => x[1]));
    if (length + this.tail > MAX_SESSION_S) {
      this.tail = Math.max(0, MAX_SESSION_S - length);
      this.log(`Hold shortened to ${this.tail}s so the session fits the ${MAX_SESSION_S}s limit.`);
    }
    // Safety: the Puffco's own timer only covers the curve + hold + a few seconds, so if Bluetooth drops
    // it shuts off soon after the planned end. EXTEND/BOOST stretch it only when needed (extendDeviceTimer).
    // Fail-safe: never give the Puffco timer more than this; added time only comes from extendDeviceTimer.
    const sessionS = Math.min(MAX_SESSION_S, Math.ceil(length + this.tail + DEVICE_SLACK_S));
    this.sessionS = sessionS; this.deviceAdded = 0;
    this.endAt = length + this.tail;

    await this.backupSlot();
    if (this.stopReq) return (this.outcome = "stopped");
    await p.write(P.slotTemp(this.slot), encodeTemp(fToC(firstF), this.enc.slot));
    await p.write(P.slotTime(this.slot), encodeSeconds(sessionS, this.enc.time));
    const check = await p.read(P.slotTime(this.slot), 8);
    this.log(`Session timer set to ${sessionS}s (device reads back ${check ? decodeSeconds(check, this.enc.time) : "?"}s)`);
    await p.write(P.ACTIVE_SLOT, new Uint8Array([this.slot]));
    await this.applyVapor();
    await this.applyBoostAmount();
    if (this.stopReq) return (this.outcome = "stopped");

    const baseline = await p.state();
    await p.write(P.MODE, new Uint8Array([MODE_START]));
    this.log(`Heating… [state before start: ${baseline}]`);
    let prevState = baseline, seenHeatingAt = null;
    const tStart = now();
    let tCurve0 = null, lastSent = null, lastOk = now(), methodChecked = false;

    while (true) {
      const t = now();
      if (this.stopReq) {
        if (p.connected) await p.write(P.MODE, new Uint8Array([MODE_ABORT]));
        this.log("Stopped. Heating off.");
        return (this.outcome = "stopped");
      }
      if (!p.connected) {
        const left = this.deviceEndTc() === null ? sessionS : Math.max(0, Math.round(this.deviceEndTc() - (t - this.tCurve0)));
        this.log(`Bluetooth link lost. The Puffco keeps its last temperature until its own timer ends (about ${left}s from now). Turn it off by hand if needed.`);
        return (this.outcome = "link-lost");
      }
      const st = await p.state();
      const liveC = await p.liveTempC();
      const liveF = liveC === null ? null : cToF(liveC);
      if (st !== null || liveC !== null) lastOk = t;
      else if (t - lastOk > 6) {
        this.log("No readings for 6 s; stopping the session to be safe.");
        await p.write(P.MODE, new Uint8Array([MODE_ABORT]));
        return (this.outcome = "no-readings");
      }

      if (tCurve0 === null) {
        const reached = liveF !== null && liveF >= firstF - this.startWindow;
        if (st === STATE_ACTIVE || reached || t - tStart > 60) {
          tCurve0 = t; this.tCurve0 = t;
          this.curveStartEl = t - tStart;
          if (!methodChecked) {
            this.log("Preheat done - finding how to steer the target:");
            methodChecked = true;
            if (!(await this.pickMethod())) {
              this.log(`This firmware didn't follow any target change. Holding ${firstF}°F; no ramp.`);
              this.method = null;
            }
          }
        }
      }
      if (st === STATE_ACTIVE && this.deviceStartT === null) this.deviceStartT = t;
      if (st !== null && st !== prevState) { this.log(`[device state ${prevState} → ${st} ${STATE_NAMES[st] || ""}]`); prevState = st; }
      if (st !== null && st !== baseline && seenHeatingAt === null) seenHeatingAt = t;
      if (st !== null && seenHeatingAt !== null && t - seenHeatingAt > 3 && (st === baseline || st === 3 || st === 4)) {
        return this._endedOnDevice(t, `state ${st} ${STATE_NAMES[st] || ""}`);
      }

      let phase = tCurve0 === null ? "preheat" : "ramp";
      let sp = firstF;
      if (tCurve0 !== null) {
        const tc = t - tCurve0;
        this.curveSp = setpointAt(this.curve, tc);
        // as the curve climbs, trim boosts that no longer fit under 640°F so UNDO always has an effect
        let over = this.curveSp + this.extraTemp - BOOST_MAX_F;
        for (let k = this.boosts.length - 1; over > 0 && k >= 0; k--) {
          const cut = Math.min(over, this.boosts[k].temp); this.boosts[k].temp -= cut; this.extraTemp -= cut; over -= cut;
        }
        sp = Math.min(BOOST_MAX_F, this.curveSp + this.extraTemp);
        // keep the Puffco's own timer just ahead of the app's planned end (EXTEND/BOOST added time)
        const short = this.endAt + this.extraTime + DEVICE_KEEP_S - this.deviceEndTc();
        if (short > 0 && !this.timerExtendBroken && t - (this.extendTriedAt ?? -1e9) > 5) {
          this.extendTriedAt = t;
          const want = Math.min(60, Math.max(5, Math.ceil((short + DEVICE_KEEP_S) / 5) * 5));
          const room = MAX_SESSION_S - (this.sessionS + this.deviceAdded);   // never past the Puffco's 120 s
          const ok = room <= 0 ? true : await this.extendDeviceTimer(Math.min(want, room));
          if (!ok && ++this.extendFails >= 2) {
            this.timerExtendBroken = true;
            this.log("  The Puffco wouldn't lengthen its timer; it may end the session a little early.");
          }
        }
        if (tc > length) {
          phase = "hold";
          if (tc > this.endAt + this.extraTime) {
            await p.write(P.MODE, new Uint8Array([MODE_ABORT]));
            this.log("Curve finished. Heating off.");
            return (this.outcome = "finished");
          }
        }
        // A boost (double-click on the Puffco, or the app's BOOST) raises the device target above
        // what we last sent. Keep that extra heat for the rest of the curve instead of overwriting it.
        // Safety: ignore the first seconds of the curve (the Proxy overshoots its target as heating
        // starts), only react to a sudden step since the last reading, and add at most one boost step.
        const settled = t - tCurve0 > BOOST_SETTLE_S;
        if (settled && this.method && this.method !== "boost" && !this.boostReady && lastSent !== null && this.prevDev !== null) {
          const dev0 = await this.deviceTargetF();
          const bd = await this.boostDeltaF();
          // dev0 is read before this tick's write, prevDev right after the last one, so any rise
          // between them came from the Puffco itself (a boost), not from our curve.
          const step = dev0 === null ? 0 : dev0 - this.prevDev;
          const appPressed = now() - this.appBoostAt < 4;   // the app's BOOST already added its heat
          if (!appPressed && step >= Math.max(BOOST_DETECT_F, bd * 0.6) && t - this.lastDetect > 1) {
            this.lastDetect = t;
            const add = Math.max(0, Math.min(bd, this.roomTemp()));
            this.forceWriteUntil = now() + 3;   // pull the Puffco's own boosted target back to ours
            this.markNativeBoost(bd);   // the Puffco now holds +bd of its own; take it back out of what we send
            this.extraTemp += add;
            sp = Math.min(BOOST_MAX_F, sp + add);
            { const full = await this.boostSecs(), secs = Math.min(full, this.roomTime()); this.deviceAdded += full; this.usedBoost = true; this.extraTime += secs; this.boosts.push({ temp: add, time: secs }); this.log(`Boost from the Puffco button: +${Math.round(add)}°F, +${Math.round(secs)}s`); }
            this.onBoost && this.onBoost();
          }
        }
        const steerable = this.method && this.method !== "boost" && !this.boostReady;
        const w = Math.round(steerable ? Math.max(ABS_MIN_F - 50, sp - this.comp) : sp);
        if (this.method && (!steerable || lastSent === null || this.lastWritten === null || Math.abs(w - this.lastWritten) >= 1 || t < this.forceWriteUntil)) {
          if (await this.setTarget(w)) { lastSent = sp; this.lastWritten = w; }
        }
      }
      this.lastSp = sp;
      const devT = await this.deviceTargetF();
      // how far the device target normally sits from what we send (so only real jumps count as boosts)
      if (tCurve0 !== null && devT !== null && this.lastWritten !== null) {
        const D = devT - this.lastWritten;   // how far above what we sent the Puffco is aiming right now
        this.devBias = this.devBias === null ? D : this.devBias * 0.7 + D * 0.3;
        // its normal gap (the Proxy reports a bit above where the bowl settles), learned before any Puffco boost
        if (!this.nativeBoosted && t - tCurve0 > BOOST_SETTLE_S - 2) this.baseBias = this.baseBias === null ? D : this.baseBias * 0.7 + D * 0.3;
        if (this.nativeBoosted && this.baseBias !== null && this.method && this.method !== "boost" && !this.boostReady) {
          const want = Math.max(0, Math.min(COMP_MAX_F, D - this.baseBias));
          if (Math.abs(want - this.comp) >= 3) {
            this.log(`  the Puffco is holding +${Math.round(want)}°F of its own boost; taking it back out of what we send`);
            this.comp = Math.round(want); this.forceWriteUntil = now() + 2;
          }
        }
      }
      if (tCurve0 !== null) this.prevDev = devT;
      // The Proxy can stop heating while its state still reads "heating" (12/4 CSV): no target and the
      // bowl dropping fast. Treat that as the session ending; send STOP too so it can't come back on.
      if (tCurve0 !== null) {
        const prev = this.rows.at(-1), falling = prev && prev.bowl !== null && liveF !== null && prev.bowl - liveF >= 8;
        this.nullDev = devT === null ? this.nullDev + 1 : 0;
        if (this.nullDev >= 2 && falling) {
          await p.write(P.MODE, new Uint8Array([MODE_ABORT]));
          return this._endedOnDevice(t, "heater turned off");
        }
      }
      const el = t - tStart;
      this.rows.push({ el: Math.round(el * 10) / 10, phase, sp: Math.round(sp), sent: this.lastWritten, dev: devT === null ? null : Math.round(devT),
        bowl: liveF === null ? null : Math.round(liveF), st });
      await this._nap(Math.max(100, (this.interval - (now() - t)) * 1000));
    }
  }
}

// ------------------------------------------------------------------ Web Bluetooth transport
export class WebBluetoothTransport {
  constructor(device) { this.device = device; this.server = null; this.cmdChar = null; this.verChar = null; this.cb = null; }
  get connected() { return !!(this.device.gatt && this.device.gatt.connected && this.cmdChar); }
  onNotify(cb) { this.cb = cb; }
  async open() {
    this.server = await this.device.gatt.connect();
    let svc;
    try { svc = await this.server.getPrimaryService(LORAX_SERVICE); }
    catch (e) {
      let legacy = false;
      try { await this.server.getPrimaryService(LEGACY_SERVICE); legacy = true; } catch (e2) {}
      this.device.gatt.disconnect();
      throw new Error(legacy ? "This Puffco is on old firmware. Update it in the Puffco app, then try again."
        : "Couldn't find the Puffco control service. Make sure this phone is paired with the Puffco (it is if the Puffco app has connected before), and that this is your Puffco.");
    }
    this.cmdChar = await svc.getCharacteristic(CHAR_COMMAND);
    this.verChar = await svc.getCharacteristic(CHAR_VERSION);
    const reply = await svc.getCharacteristic(CHAR_REPLY);
    reply.addEventListener("characteristicvaluechanged", (ev) => {
      const v = ev.target.value;
      if (this.cb) this.cb(new Uint8Array(v.buffer, v.byteOffset, v.byteLength).slice());
    });
    await reply.startNotifications();
  }
  async readVersion() { return this.verChar.readValue(); }
  async write(bytes) {
    if (this.cmdChar.writeValueWithoutResponse) await this.cmdChar.writeValueWithoutResponse(bytes);
    else await this.cmdChar.writeValue(bytes);
  }
  disconnect() { try { if (this.device.gatt.connected) this.device.gatt.disconnect(); } catch (e) {} this.cmdChar = null; }
}
