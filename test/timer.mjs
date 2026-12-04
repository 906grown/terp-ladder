// node test/timer.mjs - the Puffco's own timer stays just ahead of the app's planned end (lost-link safety)
import { Puffco, Runner, validateCurve, P } from "../puffco.js";
import { SimProxy } from "../sim.js";
const sim = new SimProxy({ followCycle: true });
const p = new Puffco(sim, () => {}); await p.unlock(); p._clockRate = 200; p._clockFromCache = true;
const curve = validateCurve({ name: "t", vapor: "keep", points: [[0, 440], [30, 480], [45, 500]] });
const logs = [];
const r = new Runner(p, curve, { slot: 4, tail: 5, preferMethod: "cycle", boostF: 10, boostS: 20 }, (m) => { logs.push(m); if (/timer|Extend|Boost |link/.test(m)) console.log(m); });
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
const deviceLeft = () => { const lim = new DataView(sim.v.get(P.slotTime(3)).buffer).getInt32(0, true) + (sim.boostTicks || 0); return sim.readyAt === undefined ? null : (lim / sim.tps) - (sim.secs() - sim.readyAt); };
const appLeft = () => r.timeLeft(performance.now() / 1000 - r.tCurve0);
const checks = [];
const script = (async () => {
  while (r.curveStartEl === null) await sleep(100);
  await sleep(15000); checks.push(["start", appLeft(), deviceLeft()]);
  await r.boostDevice("extend"); await sleep(7000); checks.push(["after extend", appLeft(), deviceLeft()]);
  await r.boostDevice("extend"); await r.boostDevice("boost"); await sleep(7000); checks.push(["after 2 more", appLeft(), deviceLeft()]);
})();
let outcome; try { outcome = await r.run(); } finally { await r.cleanup(); }
await script;
for (const [k, a, d] of checks) console.log(k.padEnd(13), "app left", a.toFixed(0), "s | Puffco timer left", d.toFixed(0), "s | gap", (d - a).toFixed(0), "s");
const maxSp = Math.max(...r.rows.map((x) => x.sp)), bst = new DataView(sim.v.get(P.BOOST_TEMP).buffer).getInt32(0, true);
const ok = outcome === "finished" && checks.every(([, a, d]) => d - a >= 0 && d - a <= 35) && bst === 100 && maxSp <= 520 + 1;
console.log("outcome", outcome, "| max target", maxSp, "| boost temp restored", bst === 100, ok ? "\nPASS" : "\nFAIL"); process.exit(ok ? 0 : 1);
