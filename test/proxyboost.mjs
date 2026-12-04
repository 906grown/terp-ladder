// node test/proxyboost.mjs [button|app] - like the 12/3 Proxy session: a Puffco boost stays on top of what the
// app sends. After UNDO the bowl must come back to the curve (it stayed ~15°F hot before the fix).
import { Puffco, Runner, validateCurve, P } from "../puffco.js";
import { SimProxy } from "../sim.js";
const kind = process.argv[2] || "button";
const sim = new SimProxy({ followCycle: true, proxyBoost: true, reportOffsetF: 15 });
const p = new Puffco(sim, () => {}); await p.unlock(); p._clockRate = 200; p._clockFromCache = true;
const curve = validateCurve({ name: "t", vapor: "keep", points: [[0, 465], [60, 465]] });
const r = new Runner(p, curve, { slot: 4, tail: 5, preferMethod: "cycle", boostF: 15, boostS: 10 }, (m) => { if (/oost|undone|holding|timer/.test(m)) console.log(m); });
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const bowl = () => Math.round(sim.bowlC * 9 / 5 + 32);
const out = {};
const script = (async () => {
  while (r.curveStartEl === null) await sleep(100);
  await sleep(15000); out.before = bowl();
  if (kind === "button") sim.boostOffC += 15 * 5 / 9; else await r.boostDevice("boost");   // double-click / app BOOST
  await sleep(10000); out.boosted = bowl();
  r.undoBoost(); await sleep(10000); out.afterUndo = bowl();
})();
let outcome; try { outcome = await r.run(); } finally { await r.cleanup(); }
await script;
console.log(kind, JSON.stringify(out), outcome);
const ok = Math.abs(out.before - 465) <= 3 && Math.abs(out.boosted - 480) <= 4 && Math.abs(out.afterUndo - 465) <= 4 && outcome === "finished";
console.log(ok ? "PASS" : "FAIL"); process.exit(ok ? 0 : 1);
