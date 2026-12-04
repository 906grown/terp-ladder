// Simulated Puffco Proxy that speaks the Lorax protocol over a fake transport (for tests + demo mode).
import { P, cToF, fToC } from "./puffco.js";

const i32 = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setInt32(0, Math.round(v), true); return b; };
const f32 = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setFloat32(0, v, true); return b; };
const u32 = (v) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, v >>> 0, true); return b; };
const rdI = (b) => new DataView(b.buffer, b.byteOffset, 4).getInt32(0, true);

export class SimProxy {
  constructor({ followCycle = true, ticksPerSec = 200, speed = 1, overshootF = 0, overshootDelayS = 0, proxyBoost = false, reportOffsetF = 0, ignoreTimerBoost = false, staleState = false } = {}) {
    // ignoreTimerBoost: boosts don't lengthen its timer. staleState: when its timer ends the heater stops
    // but the state keeps reading "heating" (both seen on a real Proxy 12/4).
    this.ignoreTimerBoost = ignoreTimerBoost; this.staleState = staleState;
    // proxyBoost: like the real Proxy, a Puffco boost stays on top of whatever target the app sends.
    // reportOffsetF: the real Proxy reports its target this much above where the bowl settles.
    this.proxyBoost = proxyBoost; this.reportOffsetC = reportOffsetF * 5 / 9; this.boostOffC = 0;
    this.overshootF = overshootF; this.overshootDelayS = overshootDelayS;   // like the real Proxy: target reads high right as heating starts, then settles
    this.followCycle = followCycle; this.tps = ticksPerSec; this.speed = speed;
    this.t0 = performance.now(); this.connected = true; this.cb = null;
    this.v = new Map();
    for (let i = 0; i < 4; i++) {
      this.v.set(P.slotTemp(i), i32(fToC([450, 500, 545, 545][i]) * 10));
      this.v.set(P.slotTime(i), i32(45 * ticksPerSec));
      this.v.set(P.slotVapor(i), f32(0.5));
    }
    this.v.set(P.FW_API, u32(1 << 16));
    this.v.set(P.STATE, new Uint8Array([5]));
    this.v.set(P.BATTERY, i32(8700));
    this.v.set(P.NAME, new TextEncoder().encode("Gandolf\0"));
    this.v.set("/p/app/odom/0/nc", u32(101));
    this.v.set(P.CHAMBER, new Uint8Array([3]));
    this.v.set(P.BOOST_TEMP, i32(100)); this.v.set(P.BOOST_TIME, i32(15 * ticksPerSec));
    this.v.set(P.OFFSET, i32(0)); this.v.set(P.ACTIVE_SLOT, new Uint8Array([0]));
    this.bowlC = 30; this.baseC = null; this.boosts = 0; this.started = null; this.lastStep = performance.now();
  }
  secs() { return (performance.now() - this.t0) / 1000 * this.speed; }
  onNotify(cb) { this.cb = cb; }
  async readVersion() { return new Uint8Array([1]); }
  disconnect() { this.connected = false; }
  targetC() {
    if (this.baseC === null) return null;
    return this.baseC + this.boostOffC + this.boosts * rdI(this.v.get(P.BOOST_TEMP)) / 10;
  }
  overshootC() {
    if (!this.overshootF || this.readyAt === undefined) return 0;
    const dt = this.secs() - this.readyAt - this.overshootDelayS;
    return dt < 0 ? 0 : this.overshootF * 5 / 9 * Math.exp(-dt / 6);
  }
  step() {
    const nowMs = performance.now(), dt = (nowMs - this.lastStep) / 1000 * this.speed; this.lastStep = nowMs;
    const tgt = this.targetC();
    const goal = tgt === null ? 25 : tgt;
    this.bowlC += (goal - this.bowlC) * Math.min(1, dt * (tgt === null ? 0.05 : 0.45));
    const st = this.v.get(P.STATE)[0];
    if (st === 7 && tgt !== null && Math.abs(tgt - this.bowlC) < 3) this.v.set(P.STATE, new Uint8Array([8]));
    if (this.started !== null && st === 8) {
      const limitTicks = rdI(this.v.get(P.slotTime(this.v.get(P.ACTIVE_SLOT)[0])));
      if ((this.secs() - this.readyAt) * this.tps > limitTicks + (this.boostTicks || 0)) { this.timerEndedAt = this.secs(); this._end(this.staleState); }
    }
    if (st === 8 && this.readyAt === undefined) this.readyAt = this.secs();
  }
  _end(keepState = false) { if (!keepState) this.v.set(P.STATE, new Uint8Array([5])); this.baseC = null; this.boosts = 0; this.boostTicks = 0; this.boostOffC = 0; this.started = null; this.readyAt = undefined; }
  async write(pkt) {
    if (!this.connected) throw new Error("disconnected");
    const seq = pkt[0] | (pkt[1] << 8), op = pkt[2], body = pkt.slice(3);
    let status = 0, data = new Uint8Array(0);
    this.step();
    if (op === 0x00) data = new Uint8Array(16).map((_, i) => i * 7);
    else if (op === 0x01) data = new Uint8Array(0);
    else if (op === 0x10) {
      const path = new TextDecoder().decode(body.slice(4));
      if (path === P.CLOCK) data = u32(Math.floor(this.secs() * this.tps));
      else if (path === P.LIVE_TEMP) data = i32(this.bowlC * 10);
      else if (path === P.TCMD || path === P.TARGET) { const t = this.targetC(); if (t === null) status = 1; else data = i32((t + this.overshootC() + this.reportOffsetC) * 10); }
      else if (this.v.has(path)) data = this.v.get(path);
      else status = 1;
    } else if (op === 0x11) {
      let i = 3; while (body[i] !== 0) i++;
      const path = new TextDecoder().decode(body.slice(3, i)), val = body.slice(i + 1);
      this.v.set(path, val);
      if (path === P.MODE) {
        if (val[0] === 7) { this.v.set(P.STATE, new Uint8Array([7])); this.started = this.secs();
          this.baseC = rdI(this.v.get(P.slotTemp(this.v.get(P.ACTIVE_SLOT)[0]))) / 10; this.boosts = 0; }
        else if (val[0] === 8) this._end();
        else if (val[0] === 9 && this.baseC !== null) { if (this.proxyBoost) this.boostOffC += rdI(this.v.get(P.BOOST_TEMP)) / 10; else this.baseC += rdI(this.v.get(P.BOOST_TEMP)) / 10; if (!this.ignoreTimerBoost) this.boostTicks = (this.boostTicks || 0) + rdI(this.v.get(P.BOOST_TIME)); }
      }
      if (path === P.CYCLE_TEMP && this.baseC !== null) {
        if (this.followCycle) this.baseC = rdI(val) / 10; else status = 2;
      }
    }
    const reply = new Uint8Array(3 + data.length);
    reply[0] = seq & 0xff; reply[1] = seq >> 8; reply[2] = status; reply.set(data, 3);
    setTimeout(() => this.cb && this.cb(reply), 5);
  }
}
