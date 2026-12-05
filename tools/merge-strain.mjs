// Blend a Strain Library submission into an existing entry so the library keeps ONE entry per strain + type.
//   node tools/merge-strain.mjs <existing.json> <submission.json>
// existing.json: { name, points, vapor, submissions } (submissions = how many tested curves it's already built from)
// submission.json: the "entry_json" line from the submission email.
// Both curves are sampled every second and compared. Close (average gap <= 15°F): the result is a weighted
// average (the existing entry counts as `submissions` curves), simplified back to a few points, and kept
// within what the heater can climb. Far apart (> 30°F): no blend; decide by testing both. In between: blend,
// but test before publishing.
import fs from "fs";
import { validateCurve, limitClimb } from "../puffco.js";

const [a, b] = process.argv.slice(2).map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
if (!a || !b) { console.error("usage: node tools/merge-strain.mjs existing.json submission.json"); process.exit(1); }
const at = (pts, t) => {                     // curve temperature at time t (holds the last point)
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (t <= pts[i][0]) { const [t0, f0] = pts[i - 1], [t1, f1] = pts[i]; return f0 + (f1 - f0) * (t - t0) / (t1 - t0); }
  return pts.at(-1)[1];
};
const len = Math.round((a.points.at(-1)[0] * (a.submissions || 1) + b.points.at(-1)[0]) / ((a.submissions || 1) + 1));
const T = Math.max(a.points.at(-1)[0], b.points.at(-1)[0]);
let gap = 0; for (let t = 0; t <= T; t++) gap += Math.abs(at(a.points, t) - at(b.points, t)); gap /= T + 1;
const w = a.submissions || 1;
// stretch both to the averaged length so their shapes line up, then average
const avg = [];
for (let t = 0; t <= len; t++) {
  const ta = t / len * a.points.at(-1)[0], tb = t / len * b.points.at(-1)[0];
  avg.push([t, (at(a.points, ta) * w + at(b.points, tb)) / (w + 1)]);
}
// simplify (Ramer-Douglas-Peucker, 2°F tolerance) so the curve stays easy to edit
const rdp = (pts, eps) => {
  if (pts.length < 3) return pts;
  const [t0, f0] = pts[0], [t1, f1] = pts.at(-1); let best = 0, k = 0;
  for (let i = 1; i < pts.length - 1; i++) { const d = Math.abs(pts[i][1] - (f0 + (f1 - f0) * (pts[i][0] - t0) / (t1 - t0))); if (d > best) { best = d; k = i; } }
  return best <= eps ? [pts[0], pts.at(-1)] : [...rdp(pts.slice(0, k + 1), eps).slice(0, -1), ...rdp(pts.slice(k), eps)];
};
const points = rdp(avg, 2).map(([t, f]) => [t, Math.round(f / 5) * 5]);
limitClimb(points);
const out = validateCurve({ name: a.name, vapor: a.vapor, points });
const verdict = gap <= 15 ? "CLOSE - blended" : gap <= 30 ? "SOMEWHAT DIFFERENT - blended, test before publishing" : "FAR APART - not blended; test both and keep the better one";
console.log(`Average gap between the curves: ${gap.toFixed(1)}°F -> ${verdict}`);
if (a.vapor !== b.vapor) console.log(`Vapor modes differ (${a.vapor} vs ${b.vapor}); keeping ${a.vapor} unless testing says otherwise.`);
if (gap <= 30) console.log(JSON.stringify({ name: a.name, vapor: a.vapor, submissions: w + 1, points: out.points }));
