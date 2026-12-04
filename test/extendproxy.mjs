// node test/extendproxy.mjs - fail-safe when the Puffco ignores the timer stretch and keeps reading
// "heating" after its timer ends (both seen on a real Proxy 12/4):
//  1) the Puffco timer never runs past the app's plan + slack (no runaway if Bluetooth drops)
//  2) the app notices the heater stopped even though the state still says heating, and flags it
//  3) next session (noTimerExtend) EXTEND only uses time the Puffco timer already has, so it ends on the app
import { Puffco, Runner, validateCurve, P } from "../puffco.js";
import { SimProxy } from "../sim.js";
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const curve = validateCurve({ name: "t", vapor: "keep", points: [[0, 500], [10, 520]] });
async function session(noTimerExtend) {
  const sim = new SimProxy({ followCycle: true, ignoreTimerBoost: true, staleState: true });
  const p = new Puffco(sim, () => {}); await p.unlock(); p._clockRate = 200; p._clockFromCache = true;
  const r = new Runner(p, curve, { slot: 4, tail: 10, preferMethod: "cycle", boostF: 10, boostS: 15, noTimerExtend }, () => {});
  const script = (async () => { while (r.curveStartEl === null) await sleep(100); await sleep(14000); return await r.boostDevice("extend"); })();
  let outcome; try { outcome = await r.run(); } finally { await r.cleanup(); }
  const ext = await script;
  const timerS = r.sessionS;   // what the Puffco timer was set to for this session
  const bowlF = sim.bowlC * 9 / 5 + 32;
  return { outcome, endedEarly: r.endedEarly, extended: ext && Math.round(ext.time), timerS, heatingAfter: sim.baseC !== null, bowlF: Math.round(bowlF), endAt: r.endAt };
}
const a = await session(false), b = await session(true);
console.log("first :", JSON.stringify(a)); console.log("second:", JSON.stringify(b));
const ok = a.timerS <= a.endAt + 10 && a.outcome === "device-ended" && a.endedEarly && !a.heatingAfter
  && b.outcome === "finished" && b.extended < 15 && !b.endedEarly && !b.heatingAfter;
console.log(ok ? "PASS" : "FAIL"); process.exit(ok ? 0 : 1);
