// node test/undo.mjs - boost amount from the app, undo, and the 640°F cap
import { Puffco, Runner, validateCurve, P } from "../puffco.js";
import { SimProxy } from "../sim.js";
const sim = new SimProxy({ followCycle: true });
const log = (m) => console.log(m);
const p = new Puffco(sim, log); await p.unlock(); p._clockRate = 200; p._clockFromCache = true;
const curve = validateCurve({ name: "t", vapor: "keep", points: [[0, 560], [10, 600], [40, 600]] });
const r = new Runner(p, curve, { slot: 4, tail: 2, preferMethod: "cycle", boostF: 24 }, log);
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const script = (async () => {
  while (r.curveStartEl === null) await sleep(100);
  await sleep(12000); await r.boostDevice();              // app BOOST: +24°F
  await sleep(3000); const a = r.extraTemp, ta = r.extraTime;
  await r.boostDevice();                                   // second boost: capped at 640
  await sleep(3000); const b = r.extraTemp, lastSp = r.rows.at(-1).sp;
  r.undoBoost(); await sleep(2500); const c = r.extraTemp, spAfter = r.rows.at(-1).sp;
  return { a, ta, b, lastSp, c, spAfter };
})();
let outcome; try { outcome = await r.run(); } finally { await r.cleanup(); }
const s = await script;
const bst = new DataView(sim.v.get(P.BOOST_TEMP).buffer).getInt32(0, true);
console.log(JSON.stringify(s), "| boost temp restored to", bst / 10, "°C | outcome", outcome);
const ok = Math.abs(s.a - 24) < 1 && s.ta === 15 && Math.abs(s.b - 40) < 1 && s.lastSp === 640 && Math.abs(s.c - 24) < 1 && s.spAfter === 624 && bst === 100 && outcome === "finished";
console.log(ok ? "PASS" : "FAIL"); process.exit(ok ? 0 : 1);
