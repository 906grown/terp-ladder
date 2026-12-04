// node test/extendproxy.mjs - one EXTEND still runs to the end even when the Puffco ignores the
// mid-session timer stretch (seen on a real Proxy 12/4: the session ended a few seconds early)
import { Puffco, Runner, validateCurve } from "../puffco.js";
import { SimProxy } from "../sim.js";
const sim = new SimProxy({ followCycle: true });
const p = new Puffco(sim, () => {}); await p.unlock(); p._clockRate = 200; p._clockFromCache = true;
const curve = validateCurve({ name: "t", vapor: "keep", points: [[0, 500], [10, 520]] });
const r = new Runner(p, curve, { slot: 4, tail: 10, preferMethod: "cycle", boostF: 10, boostS: 15 }, () => {});
r.extendDeviceTimer = async () => false;   // the Puffco won't lengthen its timer
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const script = (async () => {
  while (r.curveStartEl === null) await sleep(100);
  await sleep(14000);                     // in the hold
  await r.boostDevice("extend");
})();
const t0 = performance.now();
let outcome; try { outcome = await r.run(); } finally { await r.cleanup(); }
await script;
const dur = (performance.now() - t0) / 1000;
console.log("outcome", outcome, "| session", dur.toFixed(0), "s");
const ok = outcome === "finished" && dur > 10 + 10 + 15;
console.log(ok ? "PASS" : "FAIL"); process.exit(ok ? 0 : 1);
