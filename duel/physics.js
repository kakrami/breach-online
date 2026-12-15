import { Ray, Sphere, Vector3 } from '../vendor/three.core.min.js';

// Static geometry queries are synchronous. Reuse their scratch vectors in
// both the room and browser. Return a fraction of the finite segment.
const ray = new Ray();
const hit = new Vector3();
const body = new Sphere(new Vector3(), 0.48);

export function firstBox(boxes, x, y, z, dx, dy, dz) {
  ray.origin.set(x, y, z);
  const length = ray.direction.set(dx, dy, dz).length();
  if (length) ray.direction.divideScalar(length);
  let nearest = Infinity;
  for (const box of boxes) {
    // Ray.intersectBox returns the exit face for an interior origin.
    if (box.containsPoint(ray.origin)) return 0;
    if (length && ray.intersectBox(box, hit)) {
      const t = ray.origin.distanceTo(hit) / length;
      if (t <= 1) nearest = Math.min(nearest, t);
    }
  }
  return nearest;
}

// Transform the segment into the avatar's local space. Its vertical
// radius is twice its horizontal radius, so halving Y gives a sphere.
export function firstPlayer(target, x, y, z, dx, dy, dz) {
  ray.origin.set(x - target.x, (y - target.y - 0.92) / 2, z - target.z);
  if (body.containsPoint(ray.origin)) return 0;
  const length = ray.direction.set(dx, dy / 2, dz).length();
  if (!length) return Infinity;
  ray.direction.divideScalar(length);
  if (!ray.intersectSphere(body, hit)) return Infinity;
  const t = ray.origin.distanceTo(hit) / length;
  return t <= 1 ? t : Infinity;
}
