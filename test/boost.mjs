// node test/boost.mjs - start speed with a saved clock rate, and a button boost mid-curve is kept
import { Puffco, Runner, validateCurve, P } from "../puffco.js";
import { SimProxy } from "../sim.js";

const overshoot = +(process.argv[2] || 0), pressAt = process.argv[3] === "nopress" ? null : 14;
const sim = new SimProxy({ followCycle: true, overshootF: overshoot, overshootDelayS: +(process.argv[4] || 0) });
const logs = [];
const t0 = performance.now(), since = () => ((performance.now() - t0) / 1000).toFixed(1) + "s";
const log = (m) => { logs.push(m); console.log(since(), m); };
const p = new Puffco(sim, log);
await p.unlock();
p._clockRate = 200; p._clockFromCache = true;   // what the app does after the first connect
const curve = validateCurve({ name: "t", units: "F", vapor: "keep", points: [[0, 430], [20, 470], [40, 480]] });
const r = new Runner(p, curve, { slot: 4, tail: 3, preferMethod: "cycle" }, log);
let heatingAt = null, boosted = false;
const origWrite = sim.write.bind(sim);
sim.write = async (pkt) => { if (pkt[2] === 0x11 && new TextDecoder().decode(pkt).includes("/p/app/mc") && pkt.at(-1) === 7 && heatingAt === null) heatingAt = since(); return origWrite(pkt); };
// press the Puffco's button twice (a boost) 8 s into the curve
const iv = setInterval(() => {
  if (pressAt !== null && !boosted && r.curveStartEl !== null && r.rows.length && r.rows.at(-1).phase === "ramp" && performance.now() - t0 > (r.curveStartEl + pressAt) * 1000) {
    boosted = true; sim.baseC += 10; sim.boostTicks = (sim.boostTicks || 0) + 15 * 200; console.log(since(), "** button boost (+18°F, +15s) **");
  }
}, 100);
let outcome;
try { outcome = await r.run(); } finally { clearInterval(iv); await r.cleanup(); }
const rampRows = r.rows.filter((x) => x.phase !== "preheat");
const lastRows = rampRows.slice(-5).map((x) => `${x.el}s sp ${x.sp} dev ${x.dev}`);
console.log("\nheat command sent at", heatingAt, "| outcome", outcome, "| method", r.method, "| extraTemp", Math.round(r.extraTemp), "| extraTime", r.extraTime);
console.log("last rows:", lastRows.join(" | "));
const want = pressAt === null ? 0 : 18;
const ok = heatingAt && parseFloat(heatingAt) < 3 && Math.abs(r.extraTemp - want) < 1 && r.extraTime === (pressAt === null ? 0 : 15) && outcome === "finished";
console.log(ok ? "PASS" : "FAIL"); process.exit(ok ? 0 : 1);
