export function segmentAabbFirstT(x1, y1, z1, x2, y2, z2, minX, maxX, minY, maxY, minZ, maxZ) {
  let lo = 0,
    hi = 1;
  const p = [x1, y1, z1],
    d = [x2 - x1, y2 - y1, z2 - z1],
    mn = [minX, minY, minZ],
    mx = [maxX, maxY, maxZ];
  for (let i = 0; i < 3; i += 1) {
    if (Math.abs(d[i]) < 1e-10) {
      if (p[i] < mn[i] || p[i] > mx[i]) return null;
      continue;
    }
    let a = (mn[i] - p[i]) / d[i],
      b = (mx[i] - p[i]) / d[i];
    if (a > b) [a, b] = [b, a];
    lo = Math.max(lo, a);
    hi = Math.min(hi, b);
    if (lo > hi) return null;
  }
  return lo >= 0 && lo <= 1 ? lo : null;
}

export function segmentCylinderFirstT(x1, y1, z1, x2, y2, z2, cx, cz, radius, minY, maxY) {
  const ox = x1 - cx,
    oz = z1 - cz,
    dx = x2 - x1,
    dz = z2 - z1,
    dy = y2 - y1;
  let radialLo = 0,
    radialHi = 1;
  const a = dx * dx + dz * dz,
    b = 2 * (ox * dx + oz * dz),
    c = ox * ox + oz * oz - radius * radius;
  if (a <= 1e-12) {
    if (c > 0) return null;
  } else {
    const disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    const root = Math.sqrt(disc);
    let t1 = (-b - root) / (2 * a),
      t2 = (-b + root) / (2 * a);
    if (t1 > t2) [t1, t2] = [t2, t1];
    radialLo = Math.max(0, t1);
    radialHi = Math.min(1, t2);
    if (radialLo > radialHi) return null;
  }
  let yLo = 0,
    yHi = 1;
  if (Math.abs(dy) < 1e-12) {
    if (y1 < minY || y1 > maxY) return null;
  } else {
    let t1 = (minY - y1) / dy,
      t2 = (maxY - y1) / dy;
    if (t1 > t2) [t1, t2] = [t2, t1];
    yLo = Math.max(0, t1);
    yHi = Math.min(1, t2);
    if (yLo > yHi) return null;
  }
  const lo = Math.max(radialLo, yLo),
    hi = Math.min(radialHi, yHi);
  return lo <= hi ? lo : null;
}

function clipLessEqual(lo, hi, a0, ad, bound) {
  if (Math.abs(ad) < 1e-12) return a0 <= bound ? [lo, hi] : null;
  const t = (bound - a0) / ad;
  if (ad > 0) hi = Math.min(hi, t);
  else lo = Math.max(lo, t);
  return lo <= hi ? [lo, hi] : null;
}

export function segmentPyramidFirstT(x1, y1, z1, x2, y2, z2, cx, cz, baseWidth, height, minY, maxY) {
  if (!(baseWidth > 0) || !(height > 0)) return null;
  const dx = x2 - x1,
    dy = y2 - y1,
    dz = z2 - z1;
  let lo = 0,
    hi = 1;
  if (Math.abs(dy) < 1e-12) {
    if (y1 < minY || y1 > maxY) return null;
  } else {
    let a = (minY - y1) / dy,
      b = (maxY - y1) / dy;
    if (a > b) [a, b] = [b, a];
    lo = Math.max(lo, a);
    hi = Math.min(hi, b);
    if (lo > hi) return null;
  }
  const k = baseWidth / (2 * height),
    c = baseWidth / 2 + k * minY;
  const planes = [
    [x1 + k * y1, dx + k * dy, cx + c],
    [-x1 + k * y1, -dx + k * dy, -cx + c],
    [z1 + k * y1, dz + k * dy, cz + c],
    [-z1 + k * y1, -dz + k * dy, -cz + c],
  ];
  for (const [a0, ad, bound] of planes) {
    const clipped = clipLessEqual(lo, hi, a0, ad, bound);
    if (!clipped) return null;
    [lo, hi] = clipped;
  }
  return lo >= 0 && lo <= 1 ? lo : null;
}

export function segmentEllipsoidFirstT(x1, y1, z1, x2, y2, z2, cx, cy, cz, rx, ry, rz) {
  const dx = (x2 - x1) / rx,
    dy = (y2 - y1) / ry,
    dz = (z2 - z1) / rz;
  const ox = (x1 - cx) / rx,
    oy = (y1 - cy) / ry,
    oz = (z1 - cz) / rz;
  const a = dx * dx + dy * dy + dz * dz;
  const b = 2 * (ox * dx + oy * dy + oz * dz);
  const c = ox * ox + oy * oy + oz * oz - 1;
  if (c <= 0) return 0;
  if (a <= 1e-12) return null;
  const disc = b * b - 4 * a * c;
  if (disc < 0) return null;
  const root = Math.sqrt(disc),
    t1 = (-b - root) / (2 * a),
    t2 = (-b + root) / (2 * a);
  if (t1 >= 0 && t1 <= 1) return t1;
  if (t2 >= 0 && t2 <= 1) return t2;
  return null;
}

// Three.js starts a cylinder on +Z, turning toward +X. Bushes have eight
// longitude slices, so their angular planes have the same orientation.
function polygon(sides, topRatio = 1, yaw = 0, rings = 1) {
  const normals = Array.from({ length: sides }, (_, i) => {
    const a = yaw + ((2 * i + 1) * Math.PI) / sides;
    return { x: Math.sin(a), z: Math.cos(a) };
  });
  return { sides, topRatio, yaw, rings, normals, apothem: Math.cos(Math.PI / sides) };
}
export const COVER = {
  rock: polygon(7, 0.62, 0.4),
  trunk: polygon(8, 0.72),
  crown: polygon(9, 0),
  bush: polygon(8, 1, 0, 6),
  round: polygon(14),
};
const bushOffsets = [
  [0, 0, 1],
  [-0.55, 0, 0.72],
  [0.55, 0.08, 0.68],
  [0, 0.48, 0.63],
];

// One set of transforms feeds both the rendered batches and the collision grid.
export function naturalParts(o, base) {
  const part = (shape, y, r, sy, x = o.x, z = o.z) => ({
    shape,
    x,
    y,
    z,
    ry: COVER[shape].yaw,
    sx: r,
    sy,
    sz: r,
  });
  if (o.type === 'tree')
    return [
      part('trunk', base + o.h * 0.32, o.r, o.h * 0.64),
      part('crown', base + o.h * 0.62, o.r * 3, o.h * 0.48),
      part('crown', base + o.h * 0.83, o.r * 2.35, o.h * 0.4),
    ];
  if (o.type === 'bush')
    return bushOffsets.map(([ox, oz, scale]) => {
      const r = o.r * scale * 0.72;
      return part('bush', base + o.h * 0.42, r, r * 0.62, o.x + ox * o.r * 0.45, o.z + oz * o.r * 0.45);
    });
  return [part('rock', base + o.h / 2, o.r, o.h)];
}

// The convex shell is the intersection of the planes of its horizontal
// bands. Compute slopes and normal lengths once when the grid is built.
export function coverPlanes(shape, radius, height) {
  const { apothem, normals, topRatio, rings } = COVER[shape];
  const bands = [];
  let y = 0,
    w = rings === 1 ? radius * apothem : 0;
  for (let i = 1; i <= rings; i++) {
    const angle = (Math.PI * i) / rings;
    const nextY = i === rings ? height : height * (1 - Math.cos(angle)) * 0.5;
    const nextW = radius * apothem * (rings === 1 ? topRatio : i === rings ? 0 : Math.sin(angle));
    const slope = (w - nextW) / (nextY - y);
    bands.push({ slope, extent: w + slope * y, length: Math.hypot(1, slope) });
    y = nextY;
    w = nextW;
  }
  return { normals, bands };
}

export function segmentCoverFirstT(x1, y1, z1, x2, y2, z2, entry, r = 0) {
  const { baseY, maxY, obstacle, cover } = entry;
  const x = x1 - obstacle.x,
    z = z1 - obstacle.z,
    y = y1 - baseY;
  const dx = x2 - x1,
    dy = y2 - y1,
    dz = z2 - z1;
  let lo = 0,
    hi = 1;
  if (Math.abs(dy) < 1e-10) {
    if (y1 < baseY - r || y1 > maxY + r) return null;
  } else {
    const bottom = (baseY - r - y1) / dy,
      top = (maxY + r - y1) / dy;
    lo = Math.max(lo, Math.min(bottom, top));
    hi = Math.min(hi, Math.max(bottom, top));
    if (lo > hi) return null;
  }
  for (const band of cover.bands) {
    const bound = band.extent + band.length * r - band.slope * y;
    for (const n of cover.normals) {
      const gap = bound - x * n.x - z * n.z,
        delta = dx * n.x + dz * n.z + dy * band.slope;
      if (Math.abs(delta) < 1e-10) {
        if (gap < -1e-9) return null;
        continue;
      }
      if (delta > 0) hi = Math.min(hi, gap / delta);
      else lo = Math.max(lo, gap / delta);
      if (lo > hi + 1e-9) return null;
    }
  }
  return Math.min(lo, 1);
}
