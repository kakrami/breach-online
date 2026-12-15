import { Box3, Vector3 } from '../vendor/three.core.min.js';
import { firstBox, firstPlayer } from '../duel/physics.js';
export const LIMIT = 16,
  RADIUS = 0.38,
  EYE = 1.58;
// Each block defines the rendered shape, traversable top, and sight obstruction.
const box = (x, z, w, d, h, color) => ({ x, z, w, d, h, color });
export const blocks = [
  box(-5, 0, 2.4, 6, 3.3, 0xf3ede0),
  box(5, 0, 2.4, 6, 3.3, 0xf3ede0),
  box(-9, 7, 6, 2, 2.7, 0x264b5b),
  box(9, -7, 6, 2, 2.7, 0x264b5b),
  box(-10, -6, 3, 3, 1.3, 0xf39559),
  box(10, 6, 3, 3, 1.3, 0xf39559),
  box(-2.6, 6, 2.2, 2, 0.45, 0x4b666f),
  box(2.6, -6, 2.2, 2, 0.45, 0x4b666f),
  box(-12, 0, 3, 2, 2.4, 0xb8cbc6),
  box(12, 0, 3, 2, 2.4, 0xb8cbc6),
  box(-5, -11, 3, 2, 2, 0x839d9d),
  box(5, 11, 3, 2, 2, 0x839d9d),
];
export const bounds = blocks.map(
  ({ x, z, w, d, h }) => new Box3(new Vector3(x - w / 2, 0, z - d / 2), new Vector3(x + w / 2, h, z + d / 2)),
);
const foot = new Vector3(),
  closest = new Vector3();
export function floorAt(x, z) {
  foot.set(x, 0, z);
  for (const box of bounds) {
    if (x < box.min.x - RADIUS || x > box.max.x + RADIUS || z < box.min.z - RADIUS || z > box.max.z + RADIUS)
      continue;
    if (box.clampPoint(foot, closest).distanceToSquared(foot) < RADIUS ** 2) return box.max.y;
  }
  return 0;
}

export function lineOfSight(a, b) {
  return firstBox(bounds, a.x, a.y + EYE, a.z, b.x - a.x, b.y - a.y, b.z - a.z) >= 1;
}
export function tracePulse(p, target) {
  const c = Math.cos(p.pitch),
    y = p.y + EYE;
  const dx = -Math.sin(p.yaw) * c * 54,
    dy = Math.sin(p.pitch) * 54,
    dz = -Math.cos(p.yaw) * c * 54;
  const block = firstBox(bounds, p.x, y, p.z, dx, dy, dz);
  if (target) {
    const contact = firstPlayer(target, p.x, y, p.z, dx, dy, dz);
    if (contact <= 1 && contact <= block) return { kind: 'tag' };
  }

  // Static floor and perimeter only provide scenery feedback. The block
  // test above remains the sole cover rule for scoring.
  const floor = dy < 0 ? -y / dy : Infinity;
  const edge = Math.min(
    dx ? (Math.sign(dx) * LIMIT - p.x) / dx : Infinity,
    dz ? (Math.sign(dz) * LIMIT - p.z) / dz : Infinity,
  );
  const t = Math.min(floor, block, edge);
  if (t > 1 || (t === edge && y + t * dy > 3)) return { kind: 'miss' };
  const at = [p.x + t * dx, y + t * dy, p.z + t * dz].map((n) => Math.round(n * 1000) / 1000);
  return { kind: t === floor ? 'floor' : 'wall', at };
}
export function beam(p, target) {
  return tracePulse(p, target).kind === 'tag';
}
