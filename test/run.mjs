// node test/run.mjs [cycle|boost]  - run a full session against the simulated Proxy
import { Puffco, Runner, validateCurve, decodeSeconds, P } from "../puffco.js";
import { SimProxy } from "../sim.js";

const mode = process.argv[2] || "cycle";
const sim = new SimProxy({ followCycle: mode === "cycle" });
const logs = [];
const log = (m) => { logs.push(m); console.log(m); };
const p = new Puffco(sim, log);
await p.unlock();
const curve = validateCurve({ name: "t", units: "F", vapor: "intense", points: [[0, 430], [10, 470], [20, 520]] });
const r = new Runner(p, curve, { slot: 4, tail: 3 }, log);
let outcome;
try { outcome = await r.run(); } finally { await r.cleanup(); }
const last = r.rows.at(-1);
console.log("\nOUTCOME", outcome, "| method", r.method, "| last row", JSON.stringify(last));
const t = sim.v.get(P.slotTime(3));
console.log("slot 4 time restored:", decodeSeconds(t, "int32 ticks 200/s"), "s | vapor restored:",
  new DataView(sim.v.get(P.slotVapor(3)).buffer).getFloat32(0, true));
const ramped = r.rows.filter((x) => x.phase === "ramp" && x.dev !== null);
const err = ramped.length ? Math.max(...ramped.map((x) => Math.abs(x.dev - x.sp))) : null;
console.log("rows", r.rows.length, "| max |device target - curve| during ramp:", err);
process.exit(outcome === "finished" ? 0 : 1);
