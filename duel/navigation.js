import { bounds, LIMIT, RADIUS } from '../duel/arena.js';
import { STEP_HEIGHT } from '../duel/motion.js';
import { firstBox } from '../duel/physics.js';

export const distance = (a, b) => Math.hypot(b.x - a.x, b.z - a.z);
const walls = bounds.filter((b) => b.max.y > STEP_HEIGHT).map((b) => b.clone().expandByScalar(RADIUS));
export function walkable(a, b) {
  return (
    Math.max(Math.abs(b.x), Math.abs(b.z)) <= LIMIT - RADIUS &&
    firstBox(walls, a.x, 0, a.z, b.x - a.x, 0, b.z - a.z) === Infinity
  );
}

// Static visibility graph. Leave enough space to round a waypoint without
// clipping the corner. Only practice initializes this small distance table.
function build() {
  const nodes = [];
  for (const w of walls)
    for (const x of [w.min.x - 0.3, w.max.x + 0.3])
      for (const z of [w.min.z - 0.3, w.max.z + 0.3]) {
        const p = { x, z };
        if (walkable(p, p)) nodes.push(p);
      }
  const costs = nodes.map((a) => nodes.map((b) => (walkable(a, b) ? distance(a, b) : Infinity)));
  for (const k of costs.keys())
    for (const row of costs)
      for (const j of costs.keys()) {
        row[j] = Math.min(row[j], row[k] + costs[k][j]);
      }
  return { nodes, costs };
}
let graph;
export function nextStop(a, b) {
  if (walkable(a, b)) return b;
  const { nodes, costs } = (graph ??= build());
  // The movement capsule can enter the rounded tip of a corner. The
  // conservative square used by the graph would reject every outbound edge.
  if (!walkable(a, a)) return nodes.reduce((near, p) => (distance(a, p) < distance(a, near) ? p : near));
  const start = nodes.map((n) => (walkable(a, n) ? distance(a, n) : Infinity));
  const end = nodes.map((n) => (walkable(n, b) ? distance(n, b) : Infinity));
  // A destination can be on a raised platform or very close to a corner.
  if (!end.some(Number.isFinite)) {
    const gaps = nodes.map((n) => distance(n, b));
    end[gaps.indexOf(Math.min(...gaps))] = 0;
  }
  let best = Infinity,
    stop;
  for (const [i, first] of start.entries()) {
    if (!Number.isFinite(first) || first < 0.14) continue;
    for (const [j, last] of end.entries()) {
      const cost = first + costs[i][j] + last;
      if (cost < best) {
        best = cost;
        stop = nodes[i];
      }
    }
  }
  return stop;
}
