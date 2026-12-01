// node test/extend.mjs - EXTEND adds time without heat; boost time setting applied and restored
import { Puffco, Runner, validateCurve, P, decodeSeconds } from "../puffco.js";
import { SimProxy } from "../sim.js";
const sim = new SimProxy({ followCycle: true });
const log = (m) => console.log(m);
const p = new Puffco(sim, log); await p.unlock(); p._clockRate = 200; p._clockFromCache = true;
const curve = validateCurve({ name: "t", vapor: "keep", points: [[0, 500], [10, 520]] });
const r = new Runner(p, curve, { slot: 4, tail: 15, preferMethod: "cycle", boostF: 20, boostS: 25 }, log);
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const script = (async () => {
  while (r.curveStartEl === null) await sleep(100);
  await sleep(14000);                                  // in the hold phase (curve sp stays 520)
  const bstT = decodeSeconds(sim.v.get(P.BOOST_TIME), "int32 ticks 200/s");
  await r.boostDevice("extend"); await sleep(5000);
  const rows = r.rows.slice(-3).map((x) => [x.sp, x.dev]);
  return { bstT, rows, extraTemp: r.extraTemp, extraTime: r.extraTime };
})();
const t0 = performance.now();
let outcome; try { outcome = await r.run(); } finally { await r.cleanup(); }
const s = await script, dur = (performance.now() - t0) / 1000;
const restored = decodeSeconds(sim.v.get(P.BOOST_TIME), "int32 ticks 200/s");
console.log(JSON.stringify(s), "| session", dur.toFixed(0), "s | boost time restored to", restored, "s |", outcome);
const ok = s.bstT === 25 && s.extraTemp === 0 && s.extraTime === 25 && s.rows.every(([sp, dev]) => sp === 520 && Math.abs(dev - 520) <= 1) && restored === 15 && outcome === "finished" && dur > 10 + 15 + 25;
console.log(ok ? "PASS" : "FAIL"); process.exit(ok ? 0 : 1);
