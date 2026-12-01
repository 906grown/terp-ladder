// node test/limits.mjs - spamming BOOST and EXTEND can't pass 640°F or 120 s, and the Puffco's own boost is only used at +1°F (to stretch its timer)
import { Puffco, Runner, validateCurve, P } from "../puffco.js";
import { SimProxy } from "../sim.js";
const sim = new SimProxy({ followCycle: true });
let deviceBoosts = 0, hotBoosts = 0;
const w0 = sim.write.bind(sim);
sim.write = async (pkt) => { if (pkt[2] === 0x11 && new TextDecoder().decode(pkt).includes("/p/app/mc") && pkt.at(-1) === 9) { deviceBoosts++; if (new DataView(sim.v.get(P.BOOST_TEMP).buffer).getInt32(0, true) > 6) hotBoosts++; } return w0(pkt); };
const p = new Puffco(sim, () => {}); await p.unlock(); p._clockRate = 200; p._clockFromCache = true;
const curve = validateCurve({ name: "t", vapor: "keep", points: [[0, 420], [30, 455], [60, 490]] });
const r = new Runner(p, curve, { slot: 4, tail: 10, preferMethod: "cycle", boostF: 36, boostS: 60 }, (m) => { if (/Boost|Extend|limit|timer/.test(m)) console.log(m); });
const sleep = (ms) => new Promise((res) => setTimeout(res, ms));
let t0 = null;
const spam = (async () => {
  while (r.curveStartEl === null) await sleep(50);
  t0 = performance.now();
  for (let i = 0; i < 12; i++) { await r.boostDevice(i % 3 === 2 ? "extend" : "boost"); await sleep(400); }
})();
let outcome; try { outcome = await r.run(); } finally { await r.cleanup(); }
await spam;
const curveSecs = (performance.now() - t0) / 1000;
const maxSp = Math.max(...r.rows.map((x) => x.sp)), maxDev = Math.max(...r.rows.map((x) => x.dev ?? 0));
console.log({ outcome, curveSecs: +curveSecs.toFixed(1), maxSp, maxDev, extraTemp: Math.round(r.extraTemp), extraTime: r.extraTime, deviceBoosts, hotBoosts });
const ok = outcome === "finished" && curveSecs <= 120 && maxSp <= 640 && maxDev <= 640 && hotBoosts === 0 && r.extraTemp <= 640 - 490 + 0.5 && r.extraTime === 120 - 2 - 70;
console.log(ok ? "PASS" : "FAIL"); process.exit(ok ? 0 : 1);
