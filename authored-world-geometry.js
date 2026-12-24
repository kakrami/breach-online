import { createAuthoredWorldCollision } from './authored-world-collision.js';
import { resolveLadderAttachment, ladderPathClear, legacyLadderAttachment } from './movement-model.js';
import { supportProfile as canonicalSupportProfile, supportWeight } from './terrain-support.js';
import { roadSegments } from './road-path.js';
import { resolveAsset, ARCHITECTURAL_PROP_MIN, exactArchitecturalBase, devourableProp, devourablePropId } from './object-catalog.js';
const finite = (v, f = 0) => (Number.isFinite(Number(v)) ? Number(v) : f);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const clampNumber = (v, a, b, f) => clamp(finite(v, f), a, b);
const normalizeRot = (v) => {
  let r = finite(v) % 360;
  if (r < 0) r += 360;
  return r;
};
const rotatePoint = (x, z, cx, cz, rot) => {
  const a = (normalizeRot(rot) * Math.PI) / 180,
    c = Math.cos(a),
    ss = Math.sin(a),
    dx = x - cx,
    dz = z - cz;
  return { x: cx + dx * c - dz * ss, z: cz + dx * ss + dz * c };
};
const rotateVector = (x, z, rot) => {
  const a = (normalizeRot(rot) * Math.PI) / 180,
    c = Math.cos(a),
    ss = Math.sin(a);
  return { x: x * c - z * ss, z: x * ss + z * c };
};
const orientedAabb = (x, z, w, d, rot = 0) => {
  const a = (normalizeRot(rot) * Math.PI) / 180,
    c = Math.abs(Math.cos(a)),
    ss = Math.abs(Math.sin(a)),
    hx = (w / 2) * c + (d / 2) * ss,
    hz = (w / 2) * ss + (d / 2) * c;
  return { minX: x - hx, maxX: x + hx, minZ: z - hz, maxZ: z + hz };
};
const PROP_KIND_ALIASES = Object.freeze({
  car: 'burntCar',
  bus: 'burntBus',
  brokenwall: 'brokenWall',
  fueltank: 'fuelTank',
  pipebank: 'pipe',
  box: 'crate',
});
export const AUTHORED_ROAD_SURFACE_POLICY = Object.freeze({
  dirt: Object.freeze({
    priority: 10,
    renderOrder: 10,
    surfaceOffset: 0.014,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -2,
  }),
  alley: Object.freeze({
    priority: 20,
    renderOrder: 20,
    surfaceOffset: 0.014,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -3,
  }),
  service: Object.freeze({
    priority: 30,
    renderOrder: 30,
    surfaceOffset: 0.014,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -4,
  }),
  street: Object.freeze({
    priority: 40,
    renderOrder: 40,
    surfaceOffset: 0.014,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -5,
  }),
  sidewalk: Object.freeze({
    priority: 50,
    renderOrder: 50,
    surfaceOffset: 0.014,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -6,
  }),
  crosswalk: Object.freeze({
    priority: 60,
    renderOrder: 60,
    surfaceOffset: 0.014,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -7,
  }),
});
export const AUTHORED_ROAD_MARKING_POLICY = Object.freeze({
  renderOrder: 100,
  surfaceOffset: 0.02,
  polygonOffsetFactor: -2,
  polygonOffsetUnits: -16,
});
export function authoredRoadSurfacePolicy(kind = 'street') {
  return AUTHORED_ROAD_SURFACE_POLICY[String(kind)] || AUTHORED_ROAD_SURFACE_POLICY.street;
}
function canonicalPropKind(value) {
  const raw = String(value || '').trim();
  return PROP_KIND_ALIASES[raw] || raw || 'crate';
}
function sanitizeStaticBoxes(list) {
  const usedIds=new Set();
  return (Array.isArray(list) ? list : [])
    .map((o) => resolveAsset(o, 'prop'))
    .map((o, i) => ({
      id: (()=>{let id=String(o.id||`prop-${i+1}`);while(usedIds.has(id))id+= '-'+(i+1);usedIds.add(id);return id;})(),
      assetId: o.assetId,
      x: finite(o?.x),
      z: finite(o?.z),
      w: clampNumber(o?.w, ARCHITECTURAL_PROP_MIN, 80, 2),
      d: clampNumber(o?.d, ARCHITECTURAL_PROP_MIN, 80, 2),
      h: clampNumber(o?.h, 0.2, 40, 2),
      rot: normalizeRot(o?.rot),
      yOffset: clampNumber(o?.yOffset, -12, 30, 0),
      kind: canonicalPropKind(o?.kind),
      ...(exactArchitecturalBase(o) ? {exactBase:true} : {}),
      ...(o.kind==='slopedWall' ? {lean:clampNumber(o.lean,-8,8,1)} : {}),
      ...(o.kind==='stoneArch' ? { opening:clampNumber(o.opening,.35,.95,.72), spring:clampNumber(o.spring,.25,.86,.66), crown:clampNumber(o.crown,.05,.50,.22) } : {}),
    }));
}
function sanitizeRoads(list) {
  const kinds = new Set(['street', 'alley', 'service', 'dirt', 'sidewalk', 'crosswalk']);
  return (Array.isArray(list) ? list : []).map((o) => {
    let w = clampNumber(o?.w, 2, 600, 20),
      d = clampNumber(o?.d, 1, 40, 8),
      rot = normalizeRot(o?.rot);
    if (o?.rot == null && d > w) {
      [w, d] = [d, w];
      rot = 90;
    }
    return {
      ...(Array.isArray(o?.path) ? { path: o.path, smooth: !!o.smooth } : {}),
      kind: kinds.has(String(o?.kind)) ? String(o.kind) : 'street',
      x: finite(o?.x),
      z: finite(o?.z),
      w,
      d,
      rot,
    };
  });
}
function sanitizeBuildings(list) {
  return (Array.isArray(list) ? list : [])
    .map((o) => resolveAsset(o, 'building'))
    .map((b, i) => {
      const balcony = clampNumber(b?.balcony, 0, 10, 0),
        levels = Math.max(1, Math.min(8, Math.round(finite(b?.levels, 2))));
      return {
        id: String(b.id || `building-${i + 1}`),
        assetId: b.assetId,
        archetype: b.archetype,
        x: finite(b?.x),
        z: finite(b?.z),
        w: clampNumber(b?.w, 8, 80, 18),
        d: clampNumber(b?.d, 6, 80, 14),
        floorH: clampNumber(b?.floorH, 2.2, 5, 3.1),
        balcony,
        levels,
        rot: normalizeRot(b?.rot),
        yOffset: clampNumber(b?.yOffset, -12, 30, 0),
        ...(b?.tall || levels >= 4 ? { tall: true } : {}),
        style: String(b?.style || 'industrial'),
      };
    });
}
function sanitizeTerrainModifiers(list) {
  const kinds = new Set(['hill', 'valley', 'plateau', 'pit']);
  return (Array.isArray(list) ? list : []).map((o) => ({
    kind: kinds.has(String(o?.kind)) ? String(o.kind) : 'hill',
    x: finite(o?.x),
    z: finite(o?.z),
    radius: clampNumber(o?.radius, 3, 100, 16),
    height: clampNumber(o?.height, -24, 30, o?.kind === 'valley' || o?.kind === 'pit' ? -3 : 3),
  }));
}
function sanitizeAuthoredHeightfield(raw, arena) {
  if (!raw || typeof raw !== 'object') return null;
  const size = Math.max(9, Math.min(257, Math.round(finite(raw.size, 0)))),
    extent = clampNumber(raw.extent, 20, arena, arena),
    values = Array.isArray(raw.values) ? raw.values : null;
  if (!values || values.length !== size * size) return null;
  return Object.freeze({ size, extent, values: Object.freeze(values.map((v) => clampNumber(v, -30, 30, 0))) });
}
function sampleAuthoredHeightfield(hf, x, z) {
  if (!hf) return 0;
  const n = hf.size,
    e = hf.extent,
    u = clamp(((finite(x) + e) / (e * 2)) * (n - 1), 0, n - 1),
    v = clamp(((finite(z) + e) / (e * 2)) * (n - 1), 0, n - 1),
    x0 = Math.floor(u),
    z0 = Math.floor(v),
    x1 = Math.min(n - 1, x0 + 1),
    z1 = Math.min(n - 1, z0 + 1),
    tx = u - x0,
    tz = v - z0,
    a = hf.values[z0 * n + x0],
    b = hf.values[z0 * n + x1],
    c = hf.values[z1 * n + x0],
    d = hf.values[z1 * n + x1];
  return (a * (1 - tx) + b * tx) * (1 - tz) + (c * (1 - tx) + d * tx) * tz;
}
function sanitizeAuthoredMaterials(raw, arena) {
  if (!raw || typeof raw !== 'object') return null;
  const size = Math.max(9, Math.min(257, Math.round(finite(raw.size, 0)))),
    extent = clampNumber(raw.extent, 20, arena, arena),
    values = Array.isArray(raw.values) ? raw.values : null;
  if (!values || values.length !== size * size) return null;
  return Object.freeze({
    size,
    extent,
    values: Object.freeze(values.map((v) => Math.max(0, Math.min(9, Math.round(finite(v, 0)))))),
  });
}
function sampleAuthoredMaterial(surface, x, z) {
  if (!surface) return 0;
  const n = surface.size,
    e = surface.extent,
    u = clamp(((finite(x) + e) / (e * 2)) * (n - 1), 0, n - 1),
    v = clamp(((finite(z) + e) / (e * 2)) * (n - 1), 0, n - 1),
    ix = Math.max(0, Math.min(n - 1, Math.round(u))),
    iz = Math.max(0, Math.min(n - 1, Math.round(v)));
  return surface.values[iz * n + ix] || 0;
}
function sanitizeElevation(list) {
  const kinds = new Set(['platform', 'ramp', 'stairs', 'overpass']);
  return (Array.isArray(list) ? list : [])
    .map((o) => resolveAsset(o, 'elevation'))
    .map((o) => ({
      assetId: o.assetId,
      kind: kinds.has(String(o?.kind)) ? String(o.kind) : 'platform',
      x: finite(o?.x),
      z: finite(o?.z),
      w: clampNumber(o?.w, 2, 80, 8),
      d: clampNumber(o?.d, o.kind==='stairs' ? .75 : 2, 100, 10),
      rise: clampNumber(o?.rise, 0.2, 24, 3),
      ...(o.kind === 'stairs' && Number.isFinite(+o.steps) ? {steps: Math.round(clampNumber(o.steps,1,64,4))} : {}),
      rot: normalizeRot(o?.rot),
      yOffset: clampNumber(o?.yOffset, -8, 20, 0),
    }));
}
function sanitizePyramids(list) {
  return (Array.isArray(list) ? list : []).map((p) => ({
    x: finite(p?.x),
    z: finite(p?.z),
    base: clampNumber(p?.base, 2, 60, 8),
    h: clampNumber(p?.h, 0.5, 30, 4),
  }));
}
function sanitizeNatural(list) {
  return (Array.isArray(list) ? list : []).map((o,i) => ({
    edibleId:"eat-natural-"+i,
    type: ['tree', 'bush', 'rock'].includes(String(o?.type)) ? String(o.type) : 'rock',
    x: finite(o?.x),
    z: finite(o?.z),
    r: clampNumber(o?.r, 0.2, 12, 1),
    h: clampNumber(o?.h, 0.2, 40, 1),
  }));
}
function sanitizeFlow(list) {
  return (Array.isArray(list) ? list : []).map((p) => ({ x: finite(p?.x), z: finite(p?.z), ...(Number.isFinite(p?.y) ? {y:p.y}: {}) }));
}
function sanitizeLadders(list) {
  return (Array.isArray(list) ? list : [])
    .map((l, i) => {
      const attached = !!l?.parentId && ['e', 'w', 'n', 's'].includes(l?.side),
        rx = finite(l?.nx, attached ? 1 : 0),
        rz = finite(l?.nz),
        len = Math.hypot(rx, rz);
      if ((!Number.isFinite(len) || len < 0.25) && !attached) return null;
      const nx = len >= 0.25 ? rx / len : 1,
        nz = len >= 0.25 ? rz / len : 0;
      return {
        id: String(l?.id || `ladder-${i + 1}`),
        parentId: String(l?.parentId || ''),
        side: ['e', 'w', 'n', 's'].includes(l?.side) ? l.side : '',
        t: clampNumber(l?.t, -0.45, 0.45, 0),
        x: finite(l?.x),
        z: finite(l?.z),
        nx,
        nz,
        tx: -nz,
        tz: nx,
        width: clampNumber(l?.width, 0.5, 4, 1.2),
        bottomY: finite(l?.bottomY),
        topY: finite(l?.topY, 3),
      };
    })
    .filter((l) => l && (l.parentId || l.topY > l.bottomY + 0.4));
}
function authoredMinimapLimit(def, arena) {
  let extent = 0;
  const take = (x, z, pad = 0) => {
    extent = Math.max(extent, Math.abs(finite(x)) + pad, Math.abs(finite(z)) + pad);
  };
  const rect = (o) =>
    take(
      o.x,
      o.z,
      Math.abs(finite(o.rot)) > 1e-6
        ? Math.hypot(finite(o.w), finite(o.d)) / 2
        : Math.max(finite(o.w), finite(o.d)) / 2,
    );
  for (const o of def?.roads || []) rect(o);
  for (const o of def?.staticBoxes || []) rect(o);
  for (const b of def?.buildings || []) rect(b);
  for (const e of def?.elevationObjects || def?.elevation || []) rect(e);
  for (const t of def?.terrain?.modifiers || def?.terrainModifiers || []) take(t.x, t.z, finite(t.radius));
  for (const p of def?.pyramids || []) take(p.x, p.z, finite(p.base) / 2);
  for (const o of def?.naturalObstacles || []) take(o.x, o.z, finite(o.r));
  for (const team of Object.values(def?.spawnSets || {}))
    for (const p of Array.isArray(team) ? team : []) if (Array.isArray(p) && p.length >= 2) take(p[0], p[1]);
  return Math.min(arena, Math.max(12, finite(def?.minimapLimit, arena), Math.min(arena, extent + 6)));
}

function terrainPresetHeight(preset, x, z) {
  const key = String(preset || 'flat').toLowerCase();
  if (key === 'highlands') {
    const rolling =
        0.55 +
        1.15 * Math.sin(x * 0.031) * Math.cos(z * 0.027) +
        0.72 * Math.sin((x + z) * 0.021) +
        0.48 * Math.cos((x - z) * 0.018),
      westRidge = 8.8 * Math.exp(-((x + 62) ** 2) / 1150) * Math.exp(-((z - 20) ** 2) / 6200),
      northHill = 10.5 * Math.exp(-((x - 34) ** 2 + (z - 68) ** 2) / 1450),
      southHill = 7.2 * Math.exp(-((x + 20) ** 2 + (z + 67) ** 2) / 1200),
      eastRise = 6.5 * Math.exp(-((x - 78) ** 2 + (z + 10) ** 2) / 1750),
      centerKnoll = 4.4 * Math.exp(-((x - 8) ** 2 + (z - 4) ** 2) / 900),
      valley = 4 * Math.exp(-((x + 12) ** 2 + (z - 34) ** 2) / 1050);
    return clamp(rolling + westRidge + northHill + southHill + eastRise + centerKnoll - valley, -2.4, 13.8);
  }
  if (key === 'depot' || key === 'freight-depot') {
    const slab = 0.42 + 0.24 * Math.sin(x * 0.026) * Math.cos(z * 0.024) + 0.18 * Math.sin((x - z) * 0.018),
      west = 2.8 * Math.exp(-((x + 98) ** 2) / 520) * Math.exp(-(z * z) / 7600),
      east = 2.5 * Math.exp(-((x - 100) ** 2) / 520) * Math.exp(-(z * z) / 7600),
      north = 2.2 * Math.exp(-((z - 103) ** 2) / 620) * Math.exp(-(x * x) / 8200),
      south = 2.4 * Math.exp(-((z + 102) ** 2) / 620) * Math.exp(-(x * x) / 8200),
      rise =
        1.35 * Math.exp(-((x + 48) ** 2 + (z - 56) ** 2) / 1250) +
        1.05 * Math.exp(-((x - 54) ** 2 + (z + 56) ** 2) / 1100),
      drain = 1.15 * Math.exp(-((x - 2) ** 2) / 280) * Math.exp(-((z + 2) ** 2) / 6800);
    return clamp(slab + west + east + north + south + rise - drain, -1, 5.2);
  }
  if (key === 'yard' || key === 'container-yard') {
    return clamp(
      0.18 + 0.035 * Math.sin(x * 0.11) + 0.028 * Math.cos(z * 0.09) + 0.018 * Math.sin((x + z) * 0.07),
      0.08,
      0.3,
    );
  }
  if (key === 'rig' || key === 'dust-rig') {
    const base = 0.22 + 0.055 * Math.sin(x * 0.055) * Math.cos(z * 0.047) + 0.032 * Math.sin((x - z) * 0.071),
      edge = 0.42 * Math.max(0, (Math.max(Math.abs(x), Math.abs(z)) - 43) / 12);
    return clamp(base + edge, 0.1, 0.72);
  }
  return 0;
}

export function createAuthoredWorldGeometry(def = {}) {
  const PLAYER_HEIGHT = 1.7;
  const PLAYER_RADIUS = 0.38;
  const ARENA_LIMIT = clampNumber(def?.arenaLimit, 30, 300, 120);
  const MINIMAP_LIMIT = authoredMinimapLimit(def, ARENA_LIMIT);
  const MAX_STEP_HEIGHT = 0.62;
  const CROUCH_WINDOW_STEP_HEIGHT = 0.86;

  const ROADS = sanitizeRoads(def?.roads).flatMap((r, i) =>
    roadSegments(r).map((s) => ({ ...s, sourceRoad: i })),
  );

  const STATIC_BOXES = sanitizeStaticBoxes(def?.staticBoxes);

  const BUILDINGS = sanitizeBuildings(def?.buildings);
  const AUTHORED_HEIGHTFIELD = sanitizeAuthoredHeightfield(
    def?.terrain?.heightfield || def?.heightfield,
    ARENA_LIMIT,
  );
  const AUTHORED_MATERIAL_SURFACE = sanitizeAuthoredMaterials(
    def?.terrain?.materials || def?.materials,
    ARENA_LIMIT,
  );
  const AUTHORED_ENVIRONMENT = Object.freeze({
    ...(def?.environment && typeof def.environment === 'object' ? def.environment : {}),
  });
  const TERRAIN_MODIFIERS = Object.freeze(
    sanitizeTerrainModifiers(def?.terrain?.modifiers || def?.terrainModifiers).map((o) => Object.freeze(o)),
  );
  const ELEVATION_OBJECTS = Object.freeze(
    sanitizeElevation(def?.elevationObjects || def?.elevation).map((o) => Object.freeze(o)),
  );

  const PYRAMIDS = sanitizePyramids(def?.pyramids);

  const NATURAL_OBSTACLES = sanitizeNatural(def?.naturalObstacles);

  const COMBAT_FLOW_NODES = Object.freeze(sanitizeFlow(def?.combatFlowNodes).map((p) => Object.freeze(p)));

  const SUPPORT_CONTACT_RADIUS = 0.075;

  function terrainStampWeight(m, x, z) {
    const r = Math.max(2, m.radius),
      d = Math.hypot(x - m.x, z - m.z),
      t = clamp(d / r, 0, 1);
    if (t >= 1) return 0;
    if (m.kind === 'plateau') {
      if (t <= 0.55) return 1;
      const q = (t - 0.55) / 0.45;
      return 1 - q * q * (3 - 2 * q);
    }
    const q = 1 - t;
    return q * q * (3 - 2 * q);
  }
  function baseTerrainHeight(x, z) {
    let h = terrainPresetHeight(def?.terrain?.preset || def?.theme || 'flat', x, z);
    for (const m of TERRAIN_MODIFIERS) h += m.height * terrainStampWeight(m, x, z);
    return h;
  }
  function rawTerrainHeight(x, z) {
    return clamp(baseTerrainHeight(x, z) + sampleAuthoredHeightfield(AUTHORED_HEIGHTFIELD, x, z), -30, 36);
  }
  function groundMaterialCode(x, z) {
    return sampleAuthoredMaterial(AUTHORED_MATERIAL_SURFACE, x, z);
  }

  function localPoint(o, x, z) {
    const a = (-normalizeRot(o.rot) * Math.PI) / 180,
      c = Math.cos(a),
      ss = Math.sin(a),
      dx = x - o.x,
      dz = z - o.z;
    return { x: dx * c - dz * ss, z: dx * ss + dz * c };
  }
  function worldPoint(o, lx, lz) {
    const a = (normalizeRot(o.rot) * Math.PI) / 180,
      c = Math.cos(a),
      ss = Math.sin(a);
    return { x: o.x + lx * c - lz * ss, z: o.z + lx * ss + lz * c };
  }
  function median(values) {
    const a = [...values].sort((x, y) => x - y),
      m = Math.floor(a.length / 2);
    return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2;
  }
  function supportProfile(o, isBuilding = false) {
    return canonicalSupportProfile(
      o,
      rawTerrainHeight,
      isBuilding,
      (Math.max(244, ARENA_LIMIT * 2 + 4) / 128) * Math.SQRT2,
    );
  }

  const spawnPoints = [
    ...new Map(
      Object.values(def?.spawnSets || {})
        .flat()
        .filter((p) => Array.isArray(p))
        .map((p) => [p[0] + ',' + p[1], { x: p[0], z: p[1], w: 2.4, d: 2.4, yOffset: 0 }]),
    ).values(),
  ];
  const supportProfiles = [
    ...spawnPoints.map((o) => supportProfile(o, false)),
    ...BUILDINGS.map((o) => supportProfile(o, true)),
    ...STATIC_BOXES.filter(o=>o.kind.startsWith('openContainer')||['stoneShelter','loadingShelter','serviceShelter','lunarHabitat'].includes(o.kind)).map(o=>supportProfile(o,false)),
  ];

  const preciseTerrain = AUTHORED_HEIGHTFIELD?.size > 129;
  const TERRAIN_SIZE = preciseTerrain ? ARENA_LIMIT * 2 : Math.max(244, ARENA_LIMIT * 2 + 4);
  const TERRAIN_SEGMENTS = preciseTerrain ? AUTHORED_HEIGHTFIELD.size - 1 : 128;
  const TERRAIN_HALF = TERRAIN_SIZE / 2;
  const TERRAIN_STEP = TERRAIN_SIZE / TERRAIN_SEGMENTS;

  // Conservative spatial buckets retain source order, including equal-weight pad ties.
  // The exact influence formula below remains the canonical terrain definition.
  function terrainProfileIndex(profiles, road = false) {
    const cells = new Map(),
      size = 32;
    for (const profile of profiles) {
      if (!road && !profile.active) continue;
      const o = profile.o,
        a = (normalizeRot(o.rot) * Math.PI) / 180,
        c = Math.abs(Math.cos(a)),
        sn = Math.abs(Math.sin(a)),
        w = o.w / 2 + (road ? profile.endBlend : profile.blend + (profile.margin || 0)),
        d = o.d / 2 + (road ? profile.shoulder : profile.blend + (profile.margin || 0)),
        hx = w * c + d * sn + 1e-6,
        hz = w * sn + d * c + 1e-6;
      for (let ix = Math.floor((o.x - hx) / size); ix <= Math.floor((o.x + hx) / size); ix++)
        for (let iz = Math.floor((o.z - hz) / size); iz <= Math.floor((o.z + hz) / size); iz++) {
          const key = ix + ',' + iz;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(profile);
        }
    }
    return (x, z) => cells.get(Math.floor(x / size) + ',' + Math.floor(z / size)) || [];
  }
  const nearbySupportProfiles = terrainProfileIndex(supportProfiles);
  function sourceTerrainHeight(x, z) {
    const ground = rawTerrainHeight(x, z);
    let best = null,
      bestWeight = 0;
    for (const p of nearbySupportProfiles(x, z)) {
      if (!p.active) continue;
      const w = supportWeight(p, x, z);
      if (w > bestWeight || (w === bestWeight && w > 0 && p.priority > (best?.priority || 0))) {
        bestWeight = w;
        best = p;
      }
    }
    return best ? ground + (best.level - ground) * bestWeight : ground;
  }

  // The rendered terrain mesh is the physical terrain. Heights are sampled once
  // at the exact PlaneGeometry vertices and every physics query interpolates the
  // same two triangles Three.js renders. This removes the old split where the
  // camera/player used an analytic surface that could differ from the visible
  // mesh by tens of centimeters around flattened foundations.
  const TERRAIN_HEIGHTFIELD = new Float32Array((TERRAIN_SEGMENTS + 1) * (TERRAIN_SEGMENTS + 1));
  for (let iz = 0; iz <= TERRAIN_SEGMENTS; iz++)
    for (let ix = 0; ix <= TERRAIN_SEGMENTS; ix++) {
      const x = -TERRAIN_HALF + ix * TERRAIN_STEP,
        z = -TERRAIN_HALF + iz * TERRAIN_STEP;
      TERRAIN_HEIGHTFIELD[iz * (TERRAIN_SEGMENTS + 1) + ix] = sourceTerrainHeight(x, z);
    }

  function terrainVertexHeight(ix, iz) {
    const x = Math.max(0, Math.min(TERRAIN_SEGMENTS, Math.floor(Number(ix) || 0)));
    const z = Math.max(0, Math.min(TERRAIN_SEGMENTS, Math.floor(Number(iz) || 0)));
    return TERRAIN_HEIGHTFIELD[z * (TERRAIN_SEGMENTS + 1) + x];
  }

  function terrainHeight(x, z) {
    const gx = clamp((Number(x) + TERRAIN_HALF) / TERRAIN_STEP, 0, TERRAIN_SEGMENTS);
    const gz = clamp((Number(z) + TERRAIN_HALF) / TERRAIN_STEP, 0, TERRAIN_SEGMENTS);
    const ix = Math.min(TERRAIN_SEGMENTS - 1, Math.floor(gx)),
      iz = Math.min(TERRAIN_SEGMENTS - 1, Math.floor(gz));
    const fx = gx - ix,
      fz = gz - iz,
      row = TERRAIN_SEGMENTS + 1;
    const a = TERRAIN_HEIGHTFIELD[iz * row + ix],
      b = TERRAIN_HEIGHTFIELD[iz * row + ix + 1];
    const c = TERRAIN_HEIGHTFIELD[(iz + 1) * row + ix],
      d = TERRAIN_HEIGHTFIELD[(iz + 1) * row + ix + 1];
    if (fx + fz <= 1) return a + fx * (b - a) + fz * (c - a);
    return d + (1 - fx) * (c - d) + (1 - fz) * (b - d);
  }

  for (const p of PYRAMIDS) {
    const peak = terrainHeight(p.x, p.z) + p.h - 0.05,
      profile = canonicalSupportProfile({ x: p.x, z: p.z, w: p.base, d: p.base }, terrainHeight);
    p.minY = profile.min - 0.06;
    p.maxY = peak;
    p.h = peak - p.minY;
  }

  function makeStaticGeometry(o) {
    const base = terrainHeight(o.x, o.z) + o.yOffset,
      parts = [];
    const toWorld = (lx, lz) => worldPoint(o, lx, lz);
    const groundedBottom = (shape, bottom) =>
      !exactArchitecturalBase(o) && Math.abs(o.yOffset) < 0.05 && Math.abs(bottom - base) < 0.001
        ? Math.min(bottom, canonicalSupportProfile(shape, terrainHeight).min - 0.02)
        : bottom;
    const addBox = (role, lx, lz, w, d, bottomY, topY, flags = {}) => {
      const p = toWorld(lx, lz);
      parts.push({
        type: 'box',
        role,
        x: p.x,
        z: p.z,
        w,
        d,
        rot: o.rot,
        minY: groundedBottom({ x: p.x, z: p.z, w, d, rot: o.rot }, bottomY),
        maxY: topY,
        playerSolid: flags.playerSolid !== false,
        projectileSolid: flags.projectileSolid !== false,
        supportTop: flags.supportTop !== false,
      });
    };
    const addRound = (role, lx, lz, r, bottomY, topY, flags = {}) => {
      const p = toWorld(lx, lz);
      parts.push({
        type: 'round',
        role,
        x: p.x,
        z: p.z,
        r,
        minY: groundedBottom({ x: p.x, z: p.z, w: r * 2, d: r * 2 }, bottomY),
        maxY: topY,
        playerSolid: flags.playerSolid !== false,
        projectileSolid: flags.projectileSolid !== false,
        supportTop: !!flags.supportTop,
      });
    };
    const kind = String(o.kind || 'box'),
      longX = o.w >= o.d,
      length = Math.max(o.w, o.d),
      width = Math.min(o.w, o.d),
      boxDims = (L, W) => (longX ? [L, W] : [W, L]),
      axis = (v) => (longX ? [v, 0] : [0, v]);
    if (kind.startsWith('openContainer') || ['stoneShelter','loadingShelter','serviceShelter','lunarHabitat'].includes(kind)) {
      // An actual accessible shell, not a textured solid box. Long-axis ends stay open.
      const isCargo=kind.startsWith('openContainer'), stone=kind==='stoneShelter', lunar=kind==='lunarHabitat';
      const skin=isCargo?Math.min(.16,width*.075):Math.min(.32,width*.09);
      const floor=Math.min(.11,o.h*.045), roof=Math.min(.28,o.h*.10);
      const role=isCargo?kind.replace('openContainer','container') : stone?'ochreWall':lunar?'habitatPanel':'industrialPanel';
      const frame=stone?'stoneTrim':lunar?'habitatFrame':'steelFrame';
      const side=(u,v)=>longX?[u,v]:[v,u];
      const panel=(r,u,v,L,W,lo,hi,flags={})=>addBox(r,...side(u,v),...boxDims(L,W),base+lo,base+hi,flags);
      panel(frame,0,0,length,width,0,floor);
      panel(isCargo?role:frame,0,0,length,width,o.h-roof,o.h);
      if(stone){
        // Continuous cap and recessed arcade piers; stonework remains a proper assembled structure.
        panel('stoneTrim',0,0,length+.24,width+.22,o.h-.10,o.h+.10);
      }else if(!isCargo){
        // Structural cross-members and exposed wall-side roof beams.
        for(const u of [-.42,-.14,.14,.42])panel(frame,length*u,0,.24,width,o.h-roof-.14,o.h-roof);
      }
      for(const sign of [-1,1]){
        const edge=sign*(width-skin)/2;
        if(isCargo){panel(role,0,edge,length-2*skin,skin,floor,o.h-roof);}
        else {
          // Framed side windows and solid lower spandrels; the walkable interior is illuminated.
          const lower=kind==='serviceShelter'?.53:lunar?.37:.32, upper=kind==='serviceShelter'?.76:lunar?.72:.78;
          panel(role,0,edge,length,skin,floor,o.h*lower);
          panel(role,0,edge,length,skin,o.h*upper,o.h-roof);
          for(const at of [-.44,0,.44]){
            const pw=Math.min(.55,length*.14);
            panel(frame,length*at,edge,pw,skin*1.3,floor,o.h-roof);
            if(stone){
              panel(frame,length*at,edge,pw+.12,skin*1.6,floor,floor+.17);
              panel(frame,length*at,edge,pw+.12,skin*1.6,o.h-roof-.14,o.h-roof);
            }
          }
        }
        for(const end of [-1,1])panel(frame,end*(length/2-skin/2),edge,skin*1.65,skin*1.7,floor,o.h-roof);
      }
      // End header with an unblocked, standing-height entrance; visible columns and roof share collision.
      for(const end of [-1,1])panel(frame,end*(length/2-skin/2),0,skin,width,o.h-Math.max(roof,.16),o.h);
    } else if(kind==='breakableCrate'||kind==='breakableFence'){
      addBox(kind,0,0,o.w,o.d,base,base+o.h,{supportTop:false});
      parts[parts.length-1].breakableId='cover-'+o.id;
    } else if (['sedan','pickup','deliveryVan'].includes(kind)) {
      // Parked civilian vehicle. Collision and visual mesh use the same compound body:
      // four real wheel volumes, separated body/cab, roof, hood, and external trim.
      const sedan=kind==='sedan', pickup=kind==='pickup', van=kind==='deliveryVan';
      const skin=sedan?'carPaintBlue':pickup?'carPaintRed':'carPaintWhite';
      const long=(u,v)=>longX?[u,v]:[v,u];
      const part=(role,u,v,l,w,lo,hi,flags={})=>addBox(role,...long(u*length,v*width),...boxDims(l*length,w*width),base+o.h*lo,base+o.h*hi,flags);
      const visual={playerSolid:false,projectileSolid:false,supportTop:false};
      // Smooth visible glass matches the stepped conservative collision volume.
      function glazedCabin(u0,l0,w0,u1,l1,w1,lo,hi,steps){
        const start=parts.length;
        for(let i=0;i<steps;i++){
          const t=i/steps;
          part('carGlass',u0+(u1-u0)*t,0,l0+(l1-l0)*t,w0+(w1-w0)*t,lo+(hi-lo)*t,lo+(hi-lo)*(i+1)/steps);
          parts.at(-1).hideRender=true;
          parts.at(-1).smoothSlice=true;
        }
        const ring=(u,l,w,h)=>[[-1,-1],[1,-1],[1,1],[-1,1]].map(([x,z])=>{
          const q=toWorld(...long((u+x*l/2)*length,z*w*width/2));
          return [q.x,base+o.h*h,q.z];
        });
        parts[start].smoothVisual={vertices:[...ring(u0,l0,w0,lo),...ring(u1,l1,w1,hi)],faces:[[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7],[4,5,6,7]]};
      }
      const wheelH=sedan?.42:pickup?.43:.32;
      for(const sx of [-1,1])for(const sz of [-1,1]){
        part('intactWheel',sx*.31,sz*.43,.16,.14,0,wheelH,{supportTop:false});
        parts.at(-1).wheelAxis=longX?'z':'x';
      }
      const bumperTop=sedan?.36:pickup?.34:.26;
      const belt=sedan?.58:pickup?.54:.43;
      part('carDarkTrim',0,0,.95,.91,wheelH*.36,bumperTop);
      part(skin,0,0,.93,.88,bumperTop,belt);
      if(sedan){
        // Shallow hood, rear deck, tapered glazed cabin and contrasting roof.
        part(skin,-.36,0,.22,.82,belt,belt+.025);
        part(skin,.37,0,.20,.82,belt,belt+.025);
        glazedCabin(-.01,.49,.74,.008,.30,.64,belt,belt+.36,5);
        part(skin,.008,0,.30,.64,belt+.36,1);
      }else if(pickup){
        // Tall cab and recognizable separate lower cargo bed with raised rails.
        glazedCabin(-.16,.43,.78,-.135,.36,.73,belt,.945,4);
        part(skin,-.135,0,.36,.73,.945,1);
        part('carDarkTrim',.26,0,.42,.77,belt,belt+.04);
        for(const sign of [-1,1])part(skin,.26,sign*.39,.42,.10,belt,belt+.17);
        part(skin,.46,0,.045,.87,belt,belt+.17);
      }else if(van){
        // Box van with high cargo shell, distinct glazed driver's cab and short hood.
        part(skin,.18,0,.59,.87,belt,.96);
        part('carDarkTrim',.18,0,.55,.8,.96,1);
        glazedCabin(-.26,.31,.78,-.21,.24,.77,belt,belt+.43,4);
        part(skin,-.21,0,.24,.77,belt+.43,.90);
      }
      // Small light modules, grille, number plate, side mirrors and door seams; all attached to body.
      for(const sign of [-1,1]){
        part('carHeadlight',-.468,sign*.29,.034,.19,bumperTop+.025,belt-.01,visual);
        part('carTailLight',.468,sign*.3,.034,.16,bumperTop+.02,belt-.02,visual);
        part('carDarkTrim',-.17,sign*.477,.055,.095,belt+.012,belt+.08,visual);
        part('carDarkTrim',.03,sign*.443,.012,.01,bumperTop+.04,belt-.025,visual);
      }
      part('carDarkTrim',-.478,0,.015,.33,bumperTop+.035,belt-.035,visual);
      part('carPlate',.48,0,.016,.27,bumperTop+.025,bumperTop+.065,visual);
    } else if (kind === 'burntCar' || kind === 'burntBus') {
      const bus = kind === 'burntBus',
        [bw, bd] = boxDims(length * 0.96, width * 0.94),
        [uw, ud] = boxDims(length * (bus ? 0.9 : 0.47), width * (bus ? 0.88 : 0.84)),
        [ux, uz] = axis(bus ? 0 : -length * 0.03);
      addBox(bus ? 'burntBusBody' : 'burntCarBody', 0, 0, bw, bd, base, base + o.h * (bus ? 0.66 : 0.55), {
        supportTop: true,
      });
      addBox(
        bus ? 'burntBusUpper' : 'burntCarCabin',
        ux,
        uz,
        uw,
        ud,
        base + o.h * (bus ? 0.62 : 0.5),
        base + o.h * (bus ? 0.96 : 0.9),
        { supportTop: true },
      );
      // Wheels are visible solid bodywork too. Keep their collision derived from the same
      // authored dimensions instead of leaving decorative wheels that players can enter.
      const wheelR = bus ? 0.42 : 0.33,
        wheelW = bus ? 0.26 : 0.22,
        wheelX = length * (bus ? 0.34 : 0.32),
        wheelZ = width * 0.48;
      for (const sx of [-1, 1])
        for (const sz of [-1, 1]) {
          const [lx, lz] = longX ? [sx * wheelX, sz * wheelZ] : [sz * wheelZ, sx * wheelX],
            dims = longX ? [wheelR * 1.8, wheelW] : [wheelW, wheelR * 1.8];
          addBox(
            bus ? 'burntBusWheel' : 'burntCarWheel',
            lx,
            lz,
            dims[0],
            dims[1],
            base,
            base + wheelR * 1.84,
            { supportTop: false },
          );
        }
    } else if (kind === 'tank') {
      // Real silo geometry: two vertical cylindrical vessels on a low common plinth.
      const r=Math.min(width*.45,length*.235), spacing=Math.max(r,length*.25);
      addBox('steelFrame',0,0,o.w*.98,o.d*.98,base,base+o.h*.10);
      for(const sign of [-1,1]) {
        const [lx,lz]=axis(sign*spacing);
        addRound('tank',lx,lz,r,base+o.h*.10,base+o.h*.89,{supportTop:true});
        addRound('tankCap',lx,lz,r*.89,base+o.h*.89,base+o.h,{supportTop:true});
      }
    } else if (kind === 'pipe') {
      // Raised rectangular pipe runs resting on supports. All solids match the visible rack.
      for(const f of [-.39,0,.39]){
        const [lx,lz]=axis(f*length);
        addBox('steelFrame',lx,lz,...boxDims(Math.min(.48,length*.08),width),base,base+o.h*.82);
      }
      for(const sign of [-1,1]){
        const [lx,lz]=longX?[0,sign*width*.24]:[sign*width*.24,0];
        addBox('pipe',lx,lz,...boxDims(length,width*.39),base+o.h*.42,base+o.h*.93);
      }
    } else if (kind === 'dumpster') {
      addBox('dumpsterBody', 0, 0, o.w, o.d, base, base + o.h * 0.84, { supportTop: true });
      addBox('dumpsterLid', 0, 0, o.w * 1.02, o.d * 1.03, base + o.h * 0.86, base + o.h * 0.98, {
        supportTop: true,
      });
    } else if (kind === 'fuelTank') {
      const radius = width * 0.46,
        segment = Math.max(0.05, length - 2 * radius),
        [cw, cd] = boxDims(segment, radius * 2),
        end = Math.max(0, length / 2 - radius),
        [ax, az] = axis(end),
        [bx, bz] = axis(-end);
      addBox('fuelTankCenter', 0, 0, cw, cd, base, base + o.h, { supportTop: false });
      addRound('fuelTankCap', ax, az, radius, base, base + o.h, { supportTop: false });
      addRound('fuelTankCap', bx, bz, radius, base, base + o.h, { supportTop: false });
    } else if (kind === 'checkpoint') {
      addBox('checkpointBody', 0, 0, o.w, o.d, base, base + o.h * 0.92, { supportTop: true });
      addBox('checkpointRoof', 0, 0, o.w * 1.1, o.d * 1.1, base + o.h * 0.92, base + o.h + 0.2, {
        supportTop: true,
      });
    } else if (kind === 'sandbag') addBox('sandbag', 0, 0, o.w, o.d, base, base + o.h, { supportTop: false });
    else if (kind === 'brokenWall') {
      for (let i = 0; i < 5; i++)
        addBox(
          'brokenWall',
          -o.w / 2 + (o.w * (i + 0.5)) / 5,
          0,
          o.w / 5,
          o.d,
          base,
          base + o.h * [1, 0.78, 0.45, 0.62, 0.88][i],
          { supportTop: true },
        );
    } else if (kind === 'ruins') {
      addBox('ruinBack', 0, -o.d / 2 + 0.25, o.w, 0.5, base, base + o.h);
      addBox('ruinSide', -o.w / 2 + 0.25, 0, 0.5, o.d, base, base + o.h * 0.65);
      addBox('ruinFragment', o.w / 2 - 0.25, o.d * 0.2, 0.5, o.d * 0.4, base, base + o.h * 0.4);
    } else if (kind === 'blueGate') {
      const groundMin = Math.abs(o.yOffset)<.05
        ? canonicalSupportProfile({x:o.x,z:o.z,w:o.w,d:o.d,rot:o.rot},terrainHeight).min
        : base;
      const low = Math.min(groundMin,base)-.02;
      addBox('blueGate',0,0,o.w,o.d,low,base+o.h,{supportTop:false});
    } else if (kind === 'framedShutter' || kind === 'bazaarDoor') {
      const door = kind === 'bazaarDoor', frameH = Math.min(.18, o.h*.12), frameW = Math.min(.14,length*.11),
        [outerW,outerD] = boxDims(length,width);
      addBox('stoneTrim',0,0,outerW,outerD,base,base+frameH);
      addBox('stoneTrim',0,0,outerW,outerD,base+o.h-frameH,base+o.h);
      for (const side of [-1,1]) {
        const [px,pz]=axis(side*(length-frameW)/2);
        addBox('stoneTrim',px,pz,...boxDims(frameW,width),base+frameH,base+o.h-frameH);
      }
      addBox(door?'blueGate':'woodShutter',0,0,...boxDims(length-frameW*2,width*.68),base+frameH,base+o.h-frameH);
    } else if (kind === 'sandstonePillar') {
      const band = Math.min(.24,o.h*.10);
      addBox('stoneTrim',0,0,o.w,o.d,base,base+band);
      addBox('ochreWall',0,0,o.w*.74,o.d*.74,base+band,base+o.h-band);
      addBox('stoneTrim',0,0,o.w,o.d,base+o.h-band,base+o.h);
    } else if (kind === 'playerBoundary') {
      addBox('playerBoundary',0,0,o.w,o.d,base,base+o.h,{supportTop:false,projectileSolid:false});
      parts[parts.length-1].hideRender=true;
    } else if (kind === 'slopedWall') {
      // One editable masonry panel; close physical slices approximate its
      // true sheared surface to within 4cm, with no gaps between slices.
      // The renderer batches the exact inclined shape rather than showing treads.
      const slices = Math.max(1, Math.ceil(Math.abs(o.lean) / .08));
      for (let i=0;i<slices;i++) {
        const t=(i+.5)/slices, offset=(t-.5)*o.lean;
        addBox('stoneTrim',0,offset,o.w,o.d+Math.abs(o.lean)/slices,
          base+o.h*i/slices,base+o.h*(i+1)/slices,{supportTop:i===slices-1});
        parts[parts.length-1].hideRender=true;
      }
      Object.assign(parts[0],{inclinedVisual:{x:o.x,z:o.z,w:o.w,d:o.d,h:o.h,rot:o.rot,base,lean:o.lean}});
    } else if (kind === 'stoneArch') {
      const opening = length * o.opening, pier = (length - opening) / 2;
      const spring = o.h * o.spring, rise = o.h * Math.min(o.crown,.96-o.spring);
      for (const sign of [-1, 1]) {
        const [px,pz] = axis(sign * (opening + pier) / 2);
        addBox('stoneTrim',px,pz,...boxDims(pier,width),base,base+o.h);
      }
      const firstArchPart = parts.length;
      const slices = Math.max(19, Math.ceil(opening / .08));
      for (let i = 0; i < slices; i++) {
        const t = (i+.5)/slices*2-1, [px,pz] = axis(t*opening/2);
        const lower = spring + rise*Math.sqrt(Math.max(0,1-t*t));
        addBox('stoneTrim',px,pz,...boxDims(opening/slices+.012,width),
          base+lower,base+o.h);
        parts[parts.length-1].hideRender=true;
      }
      const a=parts[firstArchPart];
      a.archVisual={x:o.x,z:o.z,w:opening,d:width,h:o.h,base,rot:(o.rot+(longX?0:90))%360,spring:o.spring,rise:Math.min(o.crown,.96-o.spring)};
    } else if (kind === 'doorway' || kind === 'windowWall') {
      const openingW = Math.min(2, o.w * 0.5),
        openingH = Math.min(2.4, o.h * 0.8),
        sill = kind === 'windowWall' ? o.h * 0.32 : 0,
        top = Math.min(o.h - 0.2, sill + openingH),
        pier = (o.w - openingW) / 2;
      for (const sign of [-1, 1])
        addBox('openingPier', sign * (openingW / 2 + pier / 2), 0, pier, o.d, base, base + o.h);
      addBox('openingHeader', 0, 0, openingW, o.d, base + top, base + o.h);
      if (sill) addBox('windowSill', 0, 0, openingW, o.d, base, base + sill);
    } else if (kind === 'barricade') {
      for (const x of [-o.w * 0.44, o.w * 0.44])
        addBox('crate', x, 0, 0.15, o.d, base, base + o.h, { supportTop: false });
      for (const h of [0.22, 0.55, 0.88])
        addBox('crate', 0, 0, o.w, o.d * 0.55, base + o.h * h - 0.11, base + o.h * h + 0.11, {
          supportTop: false,
        });
    } else if (kind === 'barrier') addBox('barrier', 0, 0, o.w, o.d, base, base + o.h, { supportTop: false });
    else if (kind === 'boundary') addBox('boundary', 0, 0, o.w, o.d, base, base + o.h, { supportTop: false });
    else addBox(kind === 'ceilingSlab' ? 'plasterWall' : kind, 0, 0, o.w, o.d, base, base + o.h, { supportTop: true });
    if(devourableProp(o))for(const part of parts)part.edibleId=devourablePropId(o);
    return { parts };
  }
  const STATIC_GEOMETRY = STATIC_BOXES.map(makeStaticGeometry);
  const STATIC_PARTS = STATIC_GEOMETRY.flatMap((g) => g.parts);
  // Arena walls follow the full footprint, and are shared with collision.
  const piece = (ARENA_LIMIT * 2) / 16,
    edge = ARENA_LIMIT + 1;
  for (let i = 0; i < 16; i++) {
    const along = -ARENA_LIMIT + piece * (i + 0.5);
    for (const o of [
      { x: along, z: -edge, w: piece + 0.35, d: 2 },
      { x: along, z: edge, w: piece + 0.35, d: 2 },
      { x: -edge, z: along, w: 2, d: piece + 0.35 },
      { x: edge, z: along, w: 2, d: piece + 0.35 },
    ]) {
      const profile = canonicalSupportProfile(o, terrainHeight);
      STATIC_PARTS.push({
        ...o,
        type: 'box',
        rot: 0,
        role: 'arenaBoundary',
        minY: profile.min - 0.1,
        maxY: terrainHeight(o.x, o.z) + 5,
        playerSolid: true,
        projectileSolid: true,
        supportTop: false,
      });
    }
  }

  // Standalone ladder anchors. Ladders are non-solid interaction volumes; the wall/roof
  // remains authoritative collision, while ladder mount/climb/dismount is validated separately.
  const LADDER_ANCHORS = sanitizeLadders(def?.ladders);

  function terrainMinAround(x, z, r) {
    let min = terrainHeight(x, z);
    for (const scale of [0.45, 1])
      for (let i = 0; i < 24; i++) {
        const a = (i * Math.PI * 2) / 24;
        min = Math.min(min, terrainHeight(x + Math.cos(a) * r * scale, z + Math.sin(a) * r * scale));
      }
    return min;
  }

  const naturalGroundBaseCache = new Map();
  function naturalGroundBase(type, x, z, r) {
    const key = `${type}|${x}|${z}|${r}`;
    const cached = naturalGroundBaseCache.get(key);
    if (cached !== undefined) return cached;
    const footprint = type === 'tree' ? r : type === 'bush' ? r * 0.95 : r * 0.9;
    const burial = type === 'tree' ? 0.16 : type === 'bush' ? 0.14 : 0.24;
    const base = terrainMinAround(x, z, footprint) - burial;
    naturalGroundBaseCache.set(key, base);
    return base;
  }

  function buildingWallOpenings(b, level, side) {
    const width=side==='front'||side==='back'?b.w:b.d, front=side==='front', rear=side==='back';
    const opening=(u,w,bottom,top,kind='window')=>({u,w,bottom,top:Math.min(b.floorH-.36,top),kind});
    const a=b.archetype;
    // Each asset has a distinct facade and entry layout, not merely a material swap.
    if(a==='warehouse'||a==='garage'){
      if(level===0&&(front||rear)){
        if(a==='garage'&&front)return [opening(0,width*.62,0,b.floorH-.42,'door')];
        if(front)return [-.27,.27].map(f=>opening(width*f,Math.min(5.2,width*.38),0,b.floorH-.44,'door'));
        return [opening(0,2.5,0,2.55,'door')];
      }
      const clerestory=[-.30,0,.30].map(f=>opening(width*f,Math.min(2.2,width*.22),Math.min(1.35,b.floorH*.47),b.floorH-.46));
      if(front&&level>0&&b.balcony>0)return clerestory.filter(o=>o.u!==0).concat([opening(0,2.4,0,2.54,'door')]);
      return clerestory;
    }
    if(a==='shop'||a==='station'){
      if(level===0&&front)return [opening(0,Math.min(2.6,width*.24),0,2.6,'door'),...[-.29,.29].map(f=>opening(width*f,width*.28,.63,2.64))];
      if(level===0&&rear)return [opening(width*.22,2,0,2.55,'door'),opening(-width*.20,2.0,.83,2.53)];
      if(level===0)return [opening(0,Math.min(2.0,width*.30),.83,2.55)];
    }
    if(a==='cottage'){
      if(front)return [opening(0,2.0,0,2.5,'door'),...[-.28,.28].map(f=>opening(width*f,Math.min(1.6,width*.22),.85,2.4))];
      if(rear)return [opening(width*.24,1.65,0,2.45,'door'),opening(-width*.24,1.7,.85,2.4)];
      return [opening(0,1.7,.85,2.4)];
    }
    if(a==='office'){
      const windows=[-.34,-.115,.115,.34].map(f=>opening(width*f,Math.min(2.8,width*.185),.79,2.57));
      if(front)return windows.filter(w=>Math.abs(w.u)>width*.2).concat([opening(0,Math.min(3.2,width*.24),0,2.54,'door')]);
      return windows;
    }
    if(a==='rowhouse'){
      if(level===0&&front)return [-.27,.27].map(f=>opening(width*f,Math.min(1.9,width*.19),0,2.5,'door')).concat([opening(0,Math.min(2.1,width*.23),.83,2.5)]);
      if(level===0&&rear)return [opening(-width*.23,1.85,0,2.5,'door'),opening(width*.24,1.7,.85,2.47)];
    }
    if(a==='barracks'){
      if(level===0&&(front||rear))return [opening(0,2.6,0,2.56,'door'),...[-.3,.3].map(f=>opening(width*f,2.15,.88,2.48))];
      if(!front&& !rear)return [-.26,.26].map(f=>opening(width*f,Math.min(2.0,width*.24),.9,2.48));
    }
    if(a==='apartment'&&level===0&&(front||rear)){
      return [opening(0,2.6,0,2.54,'door'),...[-.32,.32].map(f=>opening(width*f,2.15,.78,2.54))];
    }
    if(a==='tower'){
      if(level===0&&front)return [opening(0,2.2,0,2.55,'door')];
      const towerWindows=[-.25,.25].map(f=>opening(width*f,Math.min(1.7,width*.20),.83,2.48));
      if(front&&level>0&&b.balcony>0)towerWindows.push(opening(0,2.1,0,2.5,'door'));
      return towerWindows;
    }
    const windowBottom = 0.78,
      windowTop = Math.min(b.floorH - 0.38, 2.62),
      windows = [];
    if (side === 'front' || side === 'back') {
      const center = b.w * 0.285;
      windows.push({ u: -center, w: 2.05, bottom: windowBottom, top: windowTop, kind: 'window' });
      windows.push({ u: center, w: 2.05, bottom: windowBottom, top: windowTop, kind: 'window' });
      if (side === 'front')
        windows.push({
          u: 0,
          w: level === 0 ? 2.4 : 2.25,
          bottom: 0,
          top: Math.min(b.floorH - 0.38, 2.5),
          kind: 'door',
        });
    } else {
      const count = b.d >= 13 ? 2 : 1;
      if (count === 1) windows.push({ u: 0, w: 2.1, bottom: windowBottom, top: windowTop, kind: 'window' });
      else
        for (const sign of [-1, 1])
          windows.push({ u: sign * b.d * 0.22, w: 1.9, bottom: windowBottom, top: windowTop, kind: 'window' });
    }
    return windows;
  }

  function splitWall(length, height, openings) {
    const half = length / 2,
      xs = [-half, half],
      ys = [0, height],
      safe = [];
    for (const opening of openings) {
      const left = clamp(opening.u - opening.w / 2, -half, half),
        right = clamp(opening.u + opening.w / 2, -half, half),
        bottom = clamp(opening.bottom, 0, height),
        top = clamp(opening.top, 0, height);
      if (right - left <= 0.02 || top - bottom <= 0.02) continue;
      safe.push({ ...opening, left, right, bottom, top });
      xs.push(left, right);
      ys.push(bottom, top);
    }
    const uniq = (values) =>
        [...new Set(values.map((v) => Math.round(v * 10000) / 10000))].sort((a, b) => a - b),
      ux = uniq(xs),
      uy = uniq(ys),
      rects = [];
    for (let xi = 0; xi < ux.length - 1; xi++)
      for (let yi = 0; yi < uy.length - 1; yi++) {
        const left = ux[xi],
          right = ux[xi + 1],
          bottom = uy[yi],
          top = uy[yi + 1];
        if (right - left <= 0.02 || top - bottom <= 0.02) continue;
        const midU = (left + right) / 2,
          midY = (bottom + top) / 2;
        if (safe.some((o) => midU > o.left && midU < o.right && midY > o.bottom && midY < o.top)) continue;
        const crouchStep = safe.some(
          (o) => o.kind === 'window' && midU > o.left && midU < o.right && top <= o.bottom + 0.001,
        );
        rects.push({ left, right, bottom, top, crouchStep });
      }
    const eq = (a, b) => Math.abs(a - b) < 0.001;
    let changed = true;
    while (changed) {
      changed = false;
      outer: for (let i = 0; i < rects.length; i++)
        for (let j = i + 1; j < rects.length; j++) {
          const a = rects[i],
            b = rects[j];
          if (
            a.crouchStep === b.crouchStep &&
            eq(a.bottom, b.bottom) &&
            eq(a.top, b.top) &&
            (eq(a.right, b.left) || eq(b.right, a.left))
          ) {
            rects[i] = {
              left: Math.min(a.left, b.left),
              right: Math.max(a.right, b.right),
              bottom: a.bottom,
              top: a.top,
              crouchStep: a.crouchStep,
            };
            rects.splice(j, 1);
            changed = true;
            break outer;
          }
          if (
            a.crouchStep === b.crouchStep &&
            eq(a.left, b.left) &&
            eq(a.right, b.right) &&
            (eq(a.top, b.bottom) || eq(b.top, a.bottom))
          ) {
            rects[i] = {
              left: a.left,
              right: a.right,
              bottom: Math.min(a.bottom, b.bottom),
              top: Math.max(a.top, b.top),
              crouchStep: a.crouchStep,
            };
            rects.splice(j, 1);
            changed = true;
            break outer;
          }
        }
    }
    return rects.map((r) => ({
      u: (r.left + r.right) / 2,
      y: r.bottom,
      w: r.right - r.left,
      h: r.top - r.bottom,
      crouchStep: !!r.crouchStep,
    }));
  }

  function panelsAroundHole(b, hole) {
    const innerL = b.x - b.w / 2 + 0.18,
      innerR = b.x + b.w / 2 - 0.18,
      innerMinZ = b.z - b.d / 2 + 0.18,
      innerMaxZ = b.z + b.d / 2 - 0.18;
    return [
      { x1: innerL, x2: hole.left, z1: innerMinZ, z2: innerMaxZ },
      { x1: hole.right, x2: innerR, z1: innerMinZ, z2: innerMaxZ },
      { x1: hole.left, x2: hole.right, z1: innerMinZ, z2: hole.minZ },
      { x1: hole.left, x2: hole.right, z1: hole.maxZ, z2: innerMaxZ },
    ]
      .filter((p) => p.x2 - p.x1 > 0.08 && p.z2 - p.z1 > 0.08)
      .map((p) => ({ x: (p.x1 + p.x2) / 2, z: (p.z1 + p.z2) / 2, w: p.x2 - p.x1, d: p.z2 - p.z1 }));
  }

  function buildingPlan(b) {
    const wallT = 0.36,
      levels = Math.max(1, Math.min(8, Math.floor(b.levels || 2)));
    // One simple straight flight connects each pair of floors. In tall buildings
    // successive flights are deliberately placed on opposite sides of the room,
    // so reaching a new floor never feeds directly into a U-turn/switchback.
    const stairW = Math.min(2.25, Math.max(2.0, b.d * 0.15));
    const runLen = Math.min(6.35, Math.max(5.45, b.w * 0.39));
    const lowX = b.x - runLen / 2,
      highX = b.x + runLen / 2;
    const laneInset = Math.max(stairW / 2 + 0.72, Math.min(b.d * 0.255, b.d / 2 - stairW / 2 - 0.78));
    const backLane = clamp(
      b.z + laneInset,
      b.z - b.d / 2 + stairW / 2 + 0.72,
      b.z + b.d / 2 - stairW / 2 - 0.72,
    );
    const frontLane = clamp(
      b.z - laneInset,
      b.z - b.d / 2 + stairW / 2 + 0.72,
      b.z + b.d / 2 - stairW / 2 - 0.72,
    );
    const stairZs = Array.from({ length: Math.max(0, levels - 1) }, (_, story) =>
      story % 2 === 0 ? backLane : frontLane,
    );
    // The opening ends exactly at the flight ends. Previous extra padding left a
    // support gap at the top edge that could make a player fall or fail to climb.
    const holes = stairZs.map((z) => ({
      left: lowX,
      right: highX,
      minZ: z - stairW / 2 - 0.06,
      maxZ: z + stairW / 2 + 0.06,
    }));
    const front = b.z - b.d / 2,
      balconyOverlap = 0.92,
      balconyD = b.balcony + balconyOverlap,
      balconyZ = front - b.balcony / 2 + balconyOverlap / 2,
      balconyOutsideZ = front - b.balcony / 2;
    // Front windows sit near +/-28.5% of building width. The old 56%-wide
    // balcony put its side rails directly through those window openings. The
    // balcony now spans the openings with real player clearance on both sides.
    const balconyW = b.w * 0.8;
    return {
      wallT,
      stairW,
      runLen,
      lowX,
      highX,
      backLane,
      frontLane,
      stairZs,
      holes,
      front,
      balconyOverlap,
      balconyD,
      balconyZ,
      balconyOutsideZ,
      balconyW,
      hasBalcony: b.balcony > 0.05,
    };
  }

  function addBox(parts, role, x, z, w, d, bottomY, topY, flags = {}) {
    if (w <= 0 || d <= 0 || topY - bottomY <= 0) return;
    parts.push({
      role,
      x,
      z,
      w,
      d,
      bottomY,
      topY,
      playerSolid: flags.playerSolid !== false,
      projectileSolid: flags.projectileSolid !== false,
      supportTop: !!flags.supportTop,
      crouchStep: !!flags.crouchStep,
      decorative: !!flags.decorative,
    });
  }

  function addFrameX(parts, b, z, base, level, opening) {
    const y = base + level * b.floorH,
      bars = 0.095,
      depth = 0.07,
      h = opening.top - opening.bottom;
    addBox(
      parts,
      'trim',
      b.x + opening.u - opening.w / 2,
      z,
      bars,
      depth,
      y + opening.bottom,
      y + opening.bottom + h,
      { playerSolid: false, projectileSolid: false, decorative: true },
    );
    addBox(
      parts,
      'trim',
      b.x + opening.u + opening.w / 2,
      z,
      bars,
      depth,
      y + opening.bottom,
      y + opening.bottom + h,
      { playerSolid: false, projectileSolid: false, decorative: true },
    );
    addBox(parts, 'trim', b.x + opening.u, z, opening.w, depth, y + opening.top - bars, y + opening.top, {
      playerSolid: false,
      projectileSolid: false,
      decorative: true,
    });
    if (opening.kind === 'window')
      addBox(
        parts,
        'trim',
        b.x + opening.u,
        z,
        opening.w,
        depth,
        y + opening.bottom,
        y + opening.bottom + bars,
        { playerSolid: false, projectileSolid: false, decorative: true },
      );
  }

  function addFrameZ(parts, b, x, base, level, opening) {
    const y = base + level * b.floorH,
      bars = 0.095,
      depth = 0.07,
      h = opening.top - opening.bottom;
    addBox(
      parts,
      'trim',
      x,
      b.z + opening.u - opening.w / 2,
      depth,
      bars,
      y + opening.bottom,
      y + opening.bottom + h,
      { playerSolid: false, projectileSolid: false, decorative: true },
    );
    addBox(
      parts,
      'trim',
      x,
      b.z + opening.u + opening.w / 2,
      depth,
      bars,
      y + opening.bottom,
      y + opening.bottom + h,
      { playerSolid: false, projectileSolid: false, decorative: true },
    );
    addBox(parts, 'trim', x, b.z + opening.u, depth, opening.w, y + opening.top - bars, y + opening.top, {
      playerSolid: false,
      projectileSolid: false,
      decorative: true,
    });
    if (opening.kind === 'window')
      addBox(
        parts,
        'trim',
        x,
        b.z + opening.u,
        depth,
        opening.w,
        y + opening.bottom,
        y + opening.bottom + bars,
        { playerSolid: false, projectileSolid: false, decorative: true },
      );
  }

  function makeBuildingGeometry(b) {
    const levels = Math.max(1, Math.min(8, Math.floor(b.levels || 2))),
      base = terrainHeight(b.x, b.z) + b.yOffset,
      plan = buildingPlan(b),
      parts = [],
      supports = [],
      horizontalSolids = [],
      playerRamps = [];
    const t = plan.wallT;
    if (Math.abs(b.yOffset) < 0.05) {
      const support = supportProfile(b, true);
      if (base - support.min > 0.05) {
        addBox(parts, 'foundation', b.x, b.z, b.w, b.d, support.min - 0.2, base, { supportTop: true });
        supports.push({ type: 'rect', x: b.x, z: b.z, w: b.w, d: b.d, y: base });
        horizontalSolids.push({ x: b.x, z: b.z, w: b.w, d: b.d, bottomY: support.min - 0.2, topY: base });
      }
    }

    const addWallX = (z, level, side) => {
      const openings = buildingWallOpenings(b, level, side);
      for (const cell of splitWall(b.w, b.floorH, openings)) {
        const x = b.x + cell.u,
          bottomY = base + level * b.floorH + cell.y,
          topY = bottomY + cell.h + 0.015;
        addBox(parts, 'wall', x, z, cell.w + 0.015, t, bottomY, topY, {
          supportTop: cell.crouchStep,
          crouchStep: cell.crouchStep,
        });
        if (cell.crouchStep)
          supports.push({
            type: 'rect',
            x,
            z,
            w: cell.w + 0.015,
            d: t,
            y: topY,
            role: 'windowSill',
            crouchStep: true,
          });
      }
      for (const opening of openings)
        addFrameX(parts, b, z + (side === 'front' ? -0.012 : 0.012), base, level, opening);
    };
    const addWallZ = (x, level, side) => {
      const openings = buildingWallOpenings(b, level, side);
      for (const cell of splitWall(b.d, b.floorH, openings)) {
        const z = b.z + cell.u,
          bottomY = base + level * b.floorH + cell.y,
          topY = bottomY + cell.h + 0.015;
        addBox(parts, 'wall', x, z, t, cell.w + 0.015, bottomY, topY, {
          supportTop: cell.crouchStep,
          crouchStep: cell.crouchStep,
        });
        if (cell.crouchStep)
          supports.push({
            type: 'rect',
            x,
            z,
            w: t,
            d: cell.w + 0.015,
            y: topY,
            role: 'windowSill',
            crouchStep: true,
          });
      }
      for (const opening of openings)
        addFrameZ(parts, b, x + (side === 'left' ? -0.012 : 0.012), base, level, opening);
    };
    for (let level = 0; level < levels; level++) {
      addWallX(b.z - b.d / 2 + t / 2, level, 'front');
      addWallX(b.z + b.d / 2 - t / 2, level, 'back');
      addWallZ(b.x - b.w / 2 + t / 2, level, 'left');
      addWallZ(b.x + b.w / 2 - t / 2, level, 'right');
    }

    // Ground-level interiors match the intended use. All partitions contain wide
    // permanent entrances and keep the common stair and balcony connections clear.
    const typ=b.archetype;
    if(['cottage','shop','garage','station','warehouse','office','barracks','rowhouse','apartment'].includes(typ)){
      const dividerZ=b.z+b.d*(levels===1?.16:.04), gap=Math.min(2.6,b.w*.29);
      const floorHeight=Math.min(2.65,b.floorH-.30);
      const divide=(x,w)=>addBox(parts,'wall',x,dividerZ,w,.24,base,base+floorHeight);
      if(typ==='cottage'||typ==='shop'||typ==='station'){
        // Reception/front room and rear storage/private living area.
        const left=(b.w-gap)/2-t;
        if(left>.5){divide(b.x-gap/2-left/2,left);divide(b.x+gap/2+left/2,left);}
      }else if(typ==='rowhouse'){
        // Dividing wall creates two front rooms with an open connecting passage.
        const split=Math.min(b.d*.22,2.4);
        addBox(parts,'wall',b.x,b.z-b.d*.28,.25,split,base,base+floorHeight);
      }else if(typ==='office'||typ==='barracks'||typ==='apartment'){
        // Reception/core enclosure along one side; leave a wide center route.
        const span=Math.min(b.d*.30,3.6), x=b.x-b.w*.32;
        addBox(parts,'wall',x,b.z-b.d*.18,.25,span,base,base+floorHeight);
        addBox(parts,'wall',x,b.z+b.d*.22,.25,span*.60,base,base+floorHeight);
      }else if(typ==='warehouse'||typ==='garage'){
        // Service bay or loading hall with shallow flanking storage sections,
        // while the long center aisle and all loading doors remain open.
        const span=Math.min(b.d*.27,4.2), w=Math.min(b.w*.19,2.6);
        for(const sign of [-1,1]) addBox(parts,'wall',b.x+sign*(b.w/2-t-w*.5),dividerZ,w,.25,base,base+floorHeight);
      }
    }
    for (let floorLevel = 1; floorLevel < levels; floorLevel++) {
      const floorY = base + floorLevel * b.floorH,
        hole = plan.holes[floorLevel - 1],
        panels = panelsAroundHole(b, hole);
      for (const panel of panels) {
        addBox(parts, 'floor', panel.x, panel.z, panel.w + 0.03, panel.d + 0.03, floorY - 0.18, floorY, {
          supportTop: true,
        });
        supports.push({ type: 'rect', x: panel.x, z: panel.z, w: panel.w, d: panel.d, y: floorY });
        horizontalSolids.push({
          x: panel.x,
          z: panel.z,
          w: panel.w,
          d: panel.d,
          bottomY: floorY - 0.18,
          topY: floorY,
        });
      }
      if (plan.hasBalcony) {
        addBox(
          parts,
          'floor',
          b.x,
          plan.balconyZ,
          plan.balconyW,
          plan.balconyD,
          floorY - 0.188,
          floorY - 0.008,
          { supportTop: true },
        );
        supports.push({
          type: 'rect',
          x: b.x,
          z: plan.balconyZ,
          w: plan.balconyW,
          d: plan.balconyD,
          y: floorY,
        });
        horizontalSolids.push({
          x: b.x,
          z: plan.balconyZ,
          w: plan.balconyW,
          d: plan.balconyD,
          bottomY: floorY - 0.188,
          topY: floorY - 0.008,
        });
        const railBottom = floorY + 0.08,
          outerZ = plan.front - b.balcony + 0.06;
        addBox(parts, 'rail', b.x, outerZ, plan.balconyW, 0.14, railBottom, railBottom + 0.82, {});
        addBox(
          parts,
          'rail',
          b.x - plan.balconyW / 2,
          plan.balconyOutsideZ,
          0.14,
          b.balcony,
          railBottom,
          railBottom + 0.82,
          {},
        );
        addBox(
          parts,
          'rail',
          b.x + plan.balconyW / 2,
          plan.balconyOutsideZ,
          0.14,
          b.balcony,
          railBottom,
          railBottom + 0.82,
          {},
        );
      }

      const guardY = floorY + 0.05,
        guardH = 0.76;
      // Guard the long edges only. The bottom and top of every straight flight
      // stay open so the player can walk directly onto and off the staircase.
      addBox(
        parts,
        'rail',
        (hole.left + hole.right) / 2,
        hole.minZ + 0.05,
        hole.right - hole.left,
        0.12,
        guardY,
        guardY + guardH,
        {},
      );
      addBox(
        parts,
        'rail',
        (hole.left + hole.right) / 2,
        hole.maxZ - 0.05,
        hole.right - hole.left,
        0.12,
        guardY,
        guardY + guardH,
        {},
      );
    }

    const roofY = base + b.floorH * levels;
    addBox(parts, 'roof', b.x, b.z, b.w + 0.04, b.d + 0.04, roofY - 0.2, roofY, { supportTop: true });
    supports.push({ type: 'rect', x: b.x, z: b.z, w: b.w, d: b.d, y: roofY });
    horizontalSolids.push({ x: b.x, z: b.z, w: b.w, d: b.d, bottomY: roofY - 0.2, topY: roofY });
    // Distinct rooflines and eaves are visibly separate building shapes.
    // Keep the main roof walkable and all permanent ladder attachment heights unchanged.
    if (typ==='cottage'){
      const ridge=Math.min(1.35,b.floorH*.38), slices=10;
      // Solid terraced roof, approximating a pitched outline with common block geometry.
      const first=parts.length;
      for(let i=0;i<slices;i++){
        const z=b.z-b.d/2+b.d*(i+.5)/slices, rise=ridge*(1-Math.abs((i+.5)/slices*2-1));
        const w=b.w+.30,d=b.d/slices+.025;
        addBox(parts,'roofPitch',b.x,z,w,d,roofY,roofY+rise,{playerSolid:true,projectileSolid:true,supportTop:true});
        parts.at(-1).hideRender=true;
        parts.at(-1).smoothSlice=true;
        supports.push({type:'rect',x:b.x,z,w,d,y:roofY+rise,role:'roof'});
        horizontalSolids.push({x:b.x,z,w,d,bottomY:roofY,topY:roofY+rise});
      }
      const x0=b.x-(b.w+.30)/2,x1=b.x+(b.w+.30)/2,z0=b.z-b.d/2,z1=b.z+b.d/2;
      parts[first].smoothVisual={vertices:[[x0,roofY,z0],[x1,roofY,z0],[x0,roofY+ridge,b.z],[x1,roofY+ridge,b.z],[x0,roofY,z1],[x1,roofY,z1]],faces:[[0,1,3,2],[2,3,5,4],[0,2,4],[1,5,3]]};
    }else if(typ==='shop'||typ==='station'){
      // Awning is visible architectural trim over the front entrance (headroom above 2 m).
      const awning=Math.min(2.0,b.d*.18), y=base+Math.min(2.68,b.floorH-.28);
      const z=b.z-b.d/2-awning/2,w=b.w+.16;
      addBox(parts,'awning',b.x,z,w,awning,y,y+.16,{playerSolid:true,projectileSolid:true,supportTop:true});
      supports.push({type:'rect',x:b.x,z,w,d:awning,y:y+.16,role:'roof'});
      horizontalSolids.push({x:b.x,z,w,d:awning,bottomY:y,topY:y+.16});
    }else if(typ==='warehouse'||typ==='garage'){
      addBox(parts,'roof',b.x,b.z,b.w+.30,b.d+.30,roofY-.16,roofY,{supportTop:false});
    }else if(typ==='office'||typ==='tower'){
      // Small rooftop mechanical penthouse, leaving the edge and ladder exit open.
      addBox(parts,'wall',b.x,b.z+b.d*.10,b.w*.25,b.d*.25,roofY,roofY+Math.min(1.8,b.floorH*.55));
      const top=roofY+Math.min(1.8,b.floorH*.55),z=b.z+b.d*.10,w=b.w*.28,d=b.d*.28;
      addBox(parts,'roof',b.x,z,w,d,top,top+.15,{supportTop:true});
      supports.push({type:'rect',x:b.x,z,w,d,y:top+.15,role:'roof'});
      horizontalSolids.push({x:b.x,z,w,d,bottomY:top,topY:top+.15});
    }
    if (b.tall) {
      const py = roofY;
      addBox(parts, 'rail', b.x, b.z - b.d / 2 + 0.1, b.w, 0.2, py, py + 0.55, {});
      addBox(parts, 'rail', b.x, b.z + b.d / 2 - 0.1, b.w, 0.2, py, py + 0.55, {});
      addBox(parts, 'rail', b.x - b.w / 2 + 0.1, b.z, 0.2, b.d, py, py + 0.55, {});
      addBox(parts, 'rail', b.x + b.w / 2 - 0.1, b.z, 0.2, b.d, py, py + 0.55, {});
    }

    // Visible treads stay discrete, but player support uses one continuous
    // ramp per flight. This is the conventional FPS stair collider: the rendered
    // steps keep their shape while feet/camera move continuously instead of
    // climbing fourteen 23 cm ledges and producing a repeated vertical hitch.
    const steps = 14,
      stepLen = plan.runLen / steps;
    for (let story = 0; story < levels - 1; story++) {
      const floorY = base + story * b.floorH,
        nextY = floorY + b.floorH,
        laneZ = plan.stairZs[story],
        x0 = plan.lowX,
        x1 = plan.highX;
      supports.push({
        type: 'ramp',
        x1: x0,
        x2: x1,
        z: laneZ,
        w: plan.stairW,
        y0: floorY,
        y1: nextY,
        role: 'stairRamp',
      });
      playerRamps.push({
        type: 'ramp',
        x1: x0,
        x2: x1,
        z: laneZ,
        w: plan.stairW,
        bottomY: floorY,
        y0: floorY,
        y1: nextY,
        role: 'stairRamp',
      });
      for (let i = 0; i < steps; i++) {
        const p0 = i / steps,
          p1 = (i + 1) / steps,
          mid = (p0 + p1) / 2,
          tread = floorY + (nextY - floorY) * p1,
          x = x0 + (x1 - x0) * mid;
        const treadW = stepLen + 0.055;
        // The visual staircase is a solid stepped volume. Player movement uses
        // the matching continuous ramp top, so the camera stays smooth without
        // allowing the player to pass through an open/non-physical stair model.
        addBox(parts, 'stairStep', x, laneZ, treadW, plan.stairW, floorY, tread, {
          playerSolid: false,
          projectileSolid: true,
          supportTop: false,
        });
        // Stair treads are a solid stepped projectile volume, but players use the
        // continuous stair ramp. Treating each tread as an overhead slab made its
        // floor-level bottom act as a false ceiling while jumping near stairs.
      }
    }

    return { levels, base, plan, parts, supports, horizontalSolids, playerRamps };
  }

  function transformRect(rect, b) {
    const p = rotatePoint(rect.x, rect.z, b.x, b.z, b.rot);
    return { ...rect, x: p.x, z: p.z, rot: normalizeRot((rect.rot || 0) + b.rot) };
  }
  function transformRamp(r, b) {
    const a = rotatePoint(r.x1, r.z1 ?? r.z, b.x, b.z, b.rot),
      c = rotatePoint(r.x2, r.z2 ?? r.z, b.x, b.z, b.rot);
    return { ...r, x1: a.x, z1: a.z, x2: c.x, z2: c.z, rot: normalizeRot((r.rot || 0) + b.rot) };
  }
  function transformBuildingGeometry(g, b) {
    if (!b.rot)
      return {
        ...g,
        parts: g.parts.map((p) => ({ ...p, rot: 0 })),
        supports: g.supports.map((s) => (s.type === 'ramp' ? transformRamp(s, b) : { ...s, rot: 0 })),
        horizontalSolids: g.horizontalSolids.map((s) => ({ ...s, rot: 0 })),
        playerRamps: g.playerRamps.map((r) => transformRamp(r, b)),
      };
    return {
      ...g,
      parts: g.parts.map((p) => {
        const out=transformRect(p,b);
        if(p.smoothVisual)out.smoothVisual={...p.smoothVisual,vertices:p.smoothVisual.vertices.map(([x,y,z])=>{const q=rotatePoint(x,z,b.x,b.z,b.rot);return [q.x,y,q.z];})};
        return out;
      }),
      supports: g.supports.map((s) => (s.type === 'ramp' ? transformRamp(s, b) : transformRect(s, b))),
      horizontalSolids: g.horizontalSolids.map((s) => transformRect(s, b)),
      playerRamps: g.playerRamps.map((r) => transformRamp(r, b)),
    };
  }
  function makeAllBuildingGeometry() {
    return BUILDINGS.map((b) => transformBuildingGeometry(makeBuildingGeometry(b), b));
  }
  function makeElevationGeometry(o) {
    const lowPoint = worldPoint(o, 0, -o.d / 2),
      base =
        terrainHeight(...(['ramp', 'stairs'].includes(o.kind) ? [lowPoint.x, lowPoint.z] : [o.x, o.z])) +
        o.yOffset,
      parts = [],
      supports = [],
      horizontalSolids = [],
      playerRamps = [],
      toWorld = (lx, lz) => rotatePoint(o.x + lx, o.z + lz, o.x, o.z, o.rot),
      addRect = (role, lx, lz, w, d, bottomY, topY, flags = {}) => {
        const p = toWorld(lx, lz);
        parts.push({
          role,
          x: p.x,
          z: p.z,
          w,
          d,
          bottomY,
          topY,
          rot: o.rot,
          playerSolid: flags.playerSolid !== false,
          projectileSolid: flags.projectileSolid !== false,
          supportTop: !!flags.supportTop,
          crouchStep: false,
          decorative: false,
        });
      };
    if (o.kind === 'platform' || o.kind === 'overpass') {
      const thick = o.kind === 'overpass' ? 0.7 : 0.5,
        top = base + o.rise;
      addRect(o.kind, 0, 0, o.w, o.d, top - thick, top, { supportTop: true });
      supports.push({ type: 'rect', x: o.x, z: o.z, w: o.w, d: o.d, y: top, rot: o.rot, role: o.kind });
      horizontalSolids.push({ x: o.x, z: o.z, w: o.w, d: o.d, bottomY: top - thick, topY: top, rot: o.rot });
      if (o.kind === 'overpass')
        for (const side of [-1, 1])
          addRect('overpassSupport', side * (o.w / 2 - 0.45), 0, 0.7, o.d * 0.94, base, top - thick, {
            supportTop: false,
          });
    } else {
      const steps = o.kind === 'stairs' && o.steps ? o.steps : Math.max(4, Math.ceil(o.rise / (o.kind === 'stairs' ? 0.34 : 0.45))),
        stepD = o.d / steps;
      for (let i = 0; i < steps; i++) {
        const h = (o.rise * (i + 1)) / steps,
          lz = -o.d / 2 + stepD * (i + 0.5);
        addRect(o.kind === 'stairs' ? 'stairStep' : 'rampStep', 0, lz, o.w, stepD + 0.04, base, base + h, {
          playerSolid: false,
          projectileSolid: true,
        });
      }
      const low = toWorld(0, -o.d / 2),
        high = toWorld(0, o.d / 2),
        ramp = {
          type: 'ramp',
          x1: low.x,
          z1: low.z,
          x2: high.x,
          z2: high.z,
          w: o.w,
          bottomY: base,
          y0: base,
          y1: base + o.rise,
          role: o.kind === 'stairs' ? 'stairRamp' : 'ramp',
          supportTop: true,
        };
      supports.push(ramp);
      playerRamps.push(ramp);
    }
    return { parts, supports, horizontalSolids, playerRamps };
  }
  const BUILDING_GEOMETRY = makeAllBuildingGeometry();
  const ELEVATION_GEOMETRY = ELEVATION_OBJECTS.map(makeElevationGeometry);
  const BUILDING_SUPPORTS = [
    ...BUILDING_GEOMETRY.flatMap((g) => g.supports),
    ...ELEVATION_GEOMETRY.flatMap((g) => g.supports),
  ];
  const BUILDING_HORIZONTAL_SOLIDS = [
    ...BUILDING_GEOMETRY.flatMap((g) => g.horizontalSolids),
    ...ELEVATION_GEOMETRY.flatMap((g) => g.horizontalSolids),
  ];
  const BUILDING_PLAYER_RAMPS = [
    ...BUILDING_GEOMETRY.flatMap((g) => g.playerRamps),
    ...ELEVATION_GEOMETRY.flatMap((g) => g.playerRamps),
  ];
  const BUILDING_PARTS = [
    ...BUILDING_GEOMETRY.flatMap((g) => g.parts),
    ...ELEVATION_GEOMETRY.flatMap((g) => g.parts),
  ];

  const BUILDING_WINDOW_PORTALS = Object.freeze(
    BUILDINGS.flatMap((b, buildingIndex) => {
      const base = terrainHeight(b.x, b.z) + b.yOffset,
        plan = buildingPlan(b),
        levels = Math.max(1, Math.min(8, Math.floor(b.levels || 2))),
        portals = [];
      const sides = [
        { side: 'front', nx: 0, nz: -1, tx: 1, tz: 0, x: b.x, z: b.z - b.d / 2 + plan.wallT / 2 },
        { side: 'back', nx: 0, nz: 1, tx: 1, tz: 0, x: b.x, z: b.z + b.d / 2 - plan.wallT / 2 },
        { side: 'left', nx: -1, nz: 0, tx: 0, tz: 1, x: b.x - b.w / 2 + plan.wallT / 2, z: b.z },
        { side: 'right', nx: 1, nz: 0, tx: 0, tz: 1, x: b.x + b.w / 2 - plan.wallT / 2, z: b.z },
      ];
      for (let level = 0; level < levels; level++)
        for (const face of sides) {
          for (const opening of buildingWallOpenings(b, level, face.side)) {
            if (opening.kind !== 'window') continue;
            const rawX = face.x + face.tx * opening.u,
              rawZ = face.z + face.tz * opening.u,
              floorY = base + level * b.floorH,
              p = rotatePoint(rawX, rawZ, b.x, b.z, b.rot),
              nv = rotateVector(face.nx, face.nz, b.rot),
              tv = rotateVector(face.tx, face.tz, b.rot);
            portals.push(
              Object.freeze({
                id: `b${buildingIndex}-l${level}-${face.side}-${Math.round(opening.u * 1000)}`,
                buildingIndex,
                level,
                side: face.side,
                cx: p.x,
                cz: p.z,
                nx: nv.x,
                nz: nv.z,
                tx: tv.x,
                tz: tv.z,
                width: opening.w,
                halfWidth: opening.w / 2,
                wallThickness: plan.wallT,
                floorY,
                bottomY: floorY + opening.bottom,
                topY: floorY + opening.top,
              }),
            );
          }
        }
      return portals;
    }),
  );

  const STATIC_SUPPORTS = STATIC_PARTS.filter((p) => p.supportTop).map((p) =>
    p.type === 'round'
      ? { type: 'round', x: p.x, z: p.z, r: p.r, y: p.maxY, role: p.role, edibleId:p.edibleId }
      : { type: 'rect', x: p.x, z: p.z, w: p.w, d: p.d, y: p.maxY, rot: p.rot, role: p.role, edibleId:p.edibleId },
  );

  // Canonical player/projectile collision proxies. These are derived from the same
  // physical parts used to describe authored props, rather than one oversized box
  // around detailed visual models. This prevents invisible corners and walk-through
  // bodywork on compound props.
  const STATIC_PLAYER_COLLIDERS = STATIC_PARTS.filter((p) => p.playerSolid).map((p) =>
    p.type === 'round'
      ? {
          type: 'round',
          x: p.x,
          z: p.z,
          r: p.r,
          minY: p.minY,
          maxY: p.maxY,
          role: p.role,
          ...(p.breakableId ? {breakableId:p.breakableId}:{}), edibleId:p.edibleId,
          supportTop: !!p.supportTop,
        }
      : {
          type: 'box',
          x: p.x,
          z: p.z,
          w: p.w,
          d: p.d,
          rot: p.rot,
          ...orientedAabb(p.x, p.z, p.w, p.d, p.rot),
          minY: p.minY,
          maxY: p.maxY,
          role: p.role,
          ...(p.breakableId ? {breakableId:p.breakableId}:{}), edibleId:p.edibleId,
          supportTop: !!p.supportTop,
        },
  );
  const STATIC_PROJECTILE_COLLIDERS = STATIC_PARTS.filter((p) => p.projectileSolid).map((p) =>
    p.type === 'round'
      ? { type: 'round', x: p.x, z: p.z, r: p.r, minY: p.minY, maxY: p.maxY, role: p.role, edibleId:p.edibleId }
      : { type: 'box', x: p.x, z: p.z, w: p.w, d: p.d, rot: p.rot, minY: p.minY, maxY: p.maxY, role: p.role, edibleId:p.edibleId, ...(p.breakableId?{breakableId:p.breakableId}:{}) },
  );

  const NATURAL_PLAYER_COLLIDERS = NATURAL_OBSTACLES.map((o) => {
    const minY = naturalGroundBase(o.type, o.x, o.z, o.r);
    if (o.type === 'tree')
      return {
        type: 'round',
        x: o.x,
        z: o.z,
        r: o.r * 0.92,
        minY,
        maxY: minY + o.h * 0.64,
        role: 'tree', edibleId:o.edibleId,
        supportTop: false,
      };
    if (o.type === 'bush') {
      // Foliage is visual/soft cover. Only the dense lower core blocks movement,
      // so a normal jump or vault clears a bush instead of colliding with leaves.
      const r = o.r * 0.46,
        maxY = minY + Math.min(0.74, o.h * 0.5);
      return { type: 'round', x: o.x, z: o.z, r, minY, maxY, role: 'bush', edibleId:o.edibleId, supportTop: false };
    }
    const r = o.r * 0.98,
      maxY = minY + o.h,
      supportRadius = Math.max(PLAYER_RADIUS + 0.14, o.r * 0.72);
    return { type: 'round', x: o.x, z: o.z, r, minY, maxY, role: 'rock', edibleId:o.edibleId, supportTop: true, supportRadius };
  });

  const NATURAL_SUPPORTS = NATURAL_PLAYER_COLLIDERS.filter((c) => c.role === 'rock').map((c) => ({
    type: 'round',
    x: c.x,
    z: c.z,
    r: c.supportRadius,
    y: c.maxY,
    role: 'rock', edibleId:c.edibleId,
  }));
  const PYRAMID_PLAYER_COLLIDERS = PYRAMIDS.map((p) => ({
    ...p,
    type: 'pyramid',
    role: 'mound',
    supportTop: true,
  }));

  const BUILDING_PLAYER_COLLIDERS = [
    ...BUILDING_PARTS.filter((p) => p.playerSolid).map((p) => {
      const a = orientedAabb(p.x, p.z, p.w, p.d, p.rot || 0);
      return {
        type: 'box',
        x: p.x,
        z: p.z,
        w: p.w,
        d: p.d,
        rot: p.rot || 0,
        ...a,
        minY: p.bottomY,
        maxY: p.topY,
        role: p.role,
        crouchStep: !!p.crouchStep,
        supportTop: !!p.supportTop,
      };
    }),
    ...BUILDING_PLAYER_RAMPS.map((r) => ({ ...r, supportTop: true })),
  ];

  const WORLD_PLAYER_COLLIDERS = [
    ...STATIC_PLAYER_COLLIDERS,
    ...NATURAL_PLAYER_COLLIDERS,
    ...PYRAMID_PLAYER_COLLIDERS,
    ...BUILDING_PLAYER_COLLIDERS,
  ];

  function circleTouchesRect(x, z, r, minX, maxX, minZ, maxZ) {
    const qx = clamp(x, minX, maxX),
      qz = clamp(z, minZ, maxZ),
      dx = x - qx,
      dz = z - qz;
    return dx * dx + dz * dz <= r * r;
  }
  function circleTouchesOrientedRect(x, z, r, surface) {
    const a = (-normalizeRot(surface.rot || 0) * Math.PI) / 180,
      c = Math.cos(a),
      ss = Math.sin(a),
      dx = x - surface.x,
      dz = z - surface.z,
      lx = dx * c - dz * ss,
      lz = dx * ss + dz * c;
    return circleTouchesRect(lx, lz, r, -surface.w / 2, surface.w / 2, -surface.d / 2, surface.d / 2);
  }
  function rampPoint(surface, x, z) {
    const z1 = surface.z1 ?? surface.z,
      z2 = surface.z2 ?? surface.z,
      vx = surface.x2 - surface.x1,
      vz = z2 - z1,
      len2 = vx * vx + vz * vz;
    if (len2 < 1e-9) return { t: 0, d: Math.hypot(x - surface.x1, z - z1), length: 0 };
    const raw = ((x - surface.x1) * vx + (z - z1) * vz) / len2,
      t = clamp(raw, 0, 1),
      px = surface.x1 + vx * t,
      pz = z1 + vz * t;
    return { t, d: Math.hypot(x - px, z - pz), length: Math.sqrt(len2), raw };
  }
  function surfaceHeightAt(surface, x, z, radius = PLAYER_RADIUS, contactRadius = SUPPORT_CONTACT_RADIUS) {
    const r = Math.max(0, Number(radius) || 0),
      contact = Math.min(r, Math.max(0, Number(contactRadius) || 0));
    if (surface.type === 'rect') return circleTouchesOrientedRect(x, z, contact, surface) ? surface.y : null;
    if (surface.type === 'round')
      return Math.hypot(x - surface.x, z - surface.z) <= Math.max(0, surface.r - r) ? surface.y : null;
    if (surface.type === 'ramp') {
      const rampContact = Math.max(contact, r),
        q = rampPoint(surface, x, z),
        alongPad = q.length > 0 ? rampContact / q.length : 0;
      if (q.raw < -alongPad || q.raw > 1 + alongPad || q.d > surface.w / 2 + rampContact) return null;
      return surface.y0 + (surface.y1 - surface.y0) * q.t;
    }
    return null;
  }

  // Static surfaces share one local index for walking, stepping and routing.
  // Pad bounds for the actor's footprint. Oversized queries use a full scan.
  const supports = [...STATIC_SUPPORTS, ...NATURAL_SUPPORTS, ...BUILDING_SUPPORTS];
  const supportCells = new Map(),
    cellSize = 8,
    pad = 1,
    empty = [];
  const cellId = (ix, iz) => ix * 65536 + iz;
  for (const surface of supports) {
    let { x, z } = surface,
      rx,
      rz;
    if (surface.type === 'ramp') {
      const z1 = surface.z1 ?? z,
        z2 = surface.z2 ?? z;
      x = (surface.x1 + surface.x2) / 2;
      z = (z1 + z2) / 2;
      rx = Math.abs(surface.x2 - surface.x1) / 2 + surface.w / 2;
      rz = Math.abs(z2 - z1) / 2 + surface.w / 2;
    } else if (surface.type === 'rect') {
      const bounds = orientedAabb(x, z, surface.w, surface.d, surface.rot);
      rx = bounds.maxX - x;
      rz = bounds.maxZ - z;
    } else rx = rz = surface.r;
    const startX = Math.floor(Math.max(-ARENA_LIMIT, x - rx - pad) / cellSize);
    const endX = Math.floor(Math.min(ARENA_LIMIT, x + rx + pad) / cellSize);
    const startZ = Math.floor(Math.max(-ARENA_LIMIT, z - rz - pad) / cellSize);
    const endZ = Math.floor(Math.min(ARENA_LIMIT, z + rz + pad) / cellSize);
    for (let i = startX; i <= endX; i++) {
      for (let j = startZ; j <= endZ; j++) {
        const key = cellId(i, j);
        if (!supportCells.has(key)) supportCells.set(key, []);
        supportCells.get(key).push(surface);
      }
    }
  }
  function supportsNear(x, z, radius) {
    if (radius > pad || Math.abs(x) > ARENA_LIMIT || Math.abs(z) > ARENA_LIMIT) return supports;
    return supportCells.get(cellId(Math.floor(x / cellSize), Math.floor(z / cellSize))) || empty;
  }

  function worldSurfaceHeights(x, z, radius = PLAYER_RADIUS, removed=null) {
    const floor = terrainHeight(x, z);
    const heights = [floor];
    for (const surface of supportsNear(x,z,radius)) {
      if(removed?.[surface.edibleId]===0)continue;
      const y = surfaceHeightAt(surface,x,z,radius);
      if (y != null && y > floor + 0.07 && !heights.some(h=>Math.abs(h-y)<0.07)) heights.push(y);
    }
    return heights.sort((a,b)=>a-b);
  }

  function worldSupportHeight(
    x,
    z,
    currentY = terrainHeight(x, z),
    allowCrouchStep = false,
    playerRadius = PLAYER_RADIUS, removed=null,
  ) {
    let best = terrainHeight(x, z),
      limit = currentY + MAX_STEP_HEIGHT;
    for (const p of PYRAMID_PLAYER_COLLIDERS) {
      const half = p.base / 2,
        qx = clamp(x, p.x - half, p.x + half),
        qz = clamp(z, p.z - half, p.z + half),
        od = Math.hypot(x - qx, z - qz);
      if (od > playerRadius) continue;
      const y = p.minY + p.h * (1 - Math.max(Math.abs(qx - p.x), Math.abs(qz - p.z)) / half);
      if (y <= limit && y > best) best = y;
    }
    for (const surface of supportsNear(x, z, playerRadius)) {
      if(removed?.[surface.edibleId]===0)continue;
      const y = surfaceHeightAt(surface, x, z, playerRadius);
      if (y == null) continue;
      const surfaceLimit =
        currentY + (surface.crouchStep && allowCrouchStep ? CROUCH_WINDOW_STEP_HEIGHT : MAX_STEP_HEIGHT);
      if (y <= surfaceLimit && y > best) best = y;
    }
    return best;
  }

  // Support query used only after horizontal collision. Unlike ordinary ground
  // support, this uses most of the capsule radius so a walkable landing is found
  // before its vertical edge catches the body. It never raises the player by more
  // than maxStepHeight and therefore cannot auto-climb window sills, rails or walls.
  function worldStepUpHeight(x, z, currentY, maxStepHeight = MAX_STEP_HEIGHT, playerRadius = PLAYER_RADIUS, removed=null) {
    const py = Number(currentY),
      limit = py + Math.max(0, Number(maxStepHeight) || 0),
      contact = Math.max(SUPPORT_CONTACT_RADIUS, Math.max(0, Number(playerRadius) || PLAYER_RADIUS));
    if (!Number.isFinite(py)) return null;
    let best = null;
    const consider = (surface, allow = false) => {
      const y = surfaceHeightAt(surface, x, z, playerRadius, contact);
      if (y == null || y <= py + 0.015 || y > limit + 0.001) return;
      if (surface.crouchStep && !allow) return;
      if (best == null || y > best) best = y;
    };
    for (const surface of supportsNear(x, z, contact)) if(removed?.[surface.edibleId]!==0)consider(surface);
    for (const p of PYRAMID_PLAYER_COLLIDERS) {
      const half = p.base / 2,
        qx = clamp(x, p.x - half, p.x + half),
        qz = clamp(z, p.z - half, p.z + half);
      if (Math.hypot(x - qx, z - qz) > playerRadius) continue;
      const y = p.minY + p.h * (1 - Math.max(Math.abs(qx - p.x), Math.abs(qz - p.z)) / half);
      if (y > py + 0.015 && y <= limit + 0.001 && (best == null || y > best)) best = y;
    }
    return best;
  }

  // Compatibility API for authored geometry previews. Match movement uses
  // its own live collision index (including destroyed props).
  function resolveCeilingCollision(previousY, nextY, x, z, playerHeight = PLAYER_HEIGHT, playerRadius = PLAYER_RADIUS) {
    return ladderCollision.resolveCeilingCollision(previousY, nextY, x, z, playerHeight, playerRadius);
  }
  const ladderWorld = {
    ARENA_LIMIT,
    PLAYER_HEIGHT,
    PLAYER_RADIUS,
    WORLD_PLAYER_COLLIDERS,
    BUILDING_WINDOW_PORTALS,
    worldSurfaceHeights,
    worldSupportHeight,
    worldStepUpHeight,
    terrainHeight,
    resolveCeilingCollision,
  };
  const ladderCollision = createAuthoredWorldCollision(ladderWorld),
    LADDER_ISSUES = [];
  const LADDERS = Object.freeze(
    LADDER_ANCHORS.flatMap((anchor) => {
      const l =
        !anchor.parentId && !ladderPathClear(anchor, ladderWorld, ladderCollision)
          ? legacyLadderAttachment(anchor, [...BUILDINGS, ...STATIC_BOXES]) || anchor
          : anchor;
      let resolved = l;
      if (l.parentId) {
        const bi = BUILDINGS.findIndex((b) => b.id === l.parentId),
          pi = STATIC_BOXES.findIndex((p) => p.id === l.parentId),
          parent = bi >= 0 ? BUILDINGS[bi] : STATIC_BOXES[pi];
        const top =
          bi >= 0
            ? BUILDING_GEOMETRY[bi].base + parent.floorH * parent.levels
            : pi >= 0
              ? Math.max(...STATIC_GEOMETRY[pi].parts.filter((p) => p.supportTop).map((p) => p.maxY))
              : NaN;
        resolved = resolveLadderAttachment(l, parent, top, terrainHeight, PLAYER_RADIUS);
      }
      if (!resolved || !ladderPathClear(resolved, ladderWorld, ladderCollision)) {
        LADDER_ISSUES.push({
          id: l.id,
          reason: resolved ? 'Ladder path or landing is obstructed.' : 'Ladder attachment is missing.',
        });
        return [];
      }
      return [Object.freeze(resolved)];
    }),
  );
  return {
    TERRAIN_THEME: String(def?.theme || def?.terrain?.preset || 'flat'),
    LADDER_ISSUES,
    compileProp: (input) => makeStaticGeometry(sanitizeStaticBoxes([input])[0]),
    ELEVATION_GEOMETRY,
    PLAYER_HEIGHT,
    PLAYER_RADIUS,
    ARENA_LIMIT,
    MAX_STEP_HEIGHT,
    CROUCH_WINDOW_STEP_HEIGHT,
    ROADS,
    STATIC_BOXES,
    STATIC_GEOMETRY,
    STATIC_PARTS,
    STATIC_PROJECTILE_COLLIDERS,
    BUILDINGS,
    AUTHORED_HEIGHTFIELD,
    AUTHORED_MATERIAL_SURFACE,
    AUTHORED_ENVIRONMENT,
    groundMaterialCode,
    TERRAIN_MODIFIERS,
    ELEVATION_OBJECTS,
    PYRAMIDS,
    PYRAMID_PLAYER_COLLIDERS,
    NATURAL_OBSTACLES,
    COMBAT_FLOW_NODES,
    baseTerrainHeight,
    rawTerrainHeight,
    TERRAIN_SIZE,
    TERRAIN_SEGMENTS,
    terrainVertexHeight,
    terrainHeight,
    LADDERS,
    terrainMinAround,
    naturalGroundBase,
    buildingWallOpenings,
    splitWall,
    buildingPlan,
    makeBuildingGeometry,
    makeAllBuildingGeometry,
    BUILDING_GEOMETRY,
    BUILDING_SUPPORTS,
    BUILDING_HORIZONTAL_SOLIDS,
    BUILDING_PLAYER_RAMPS,
    BUILDING_PARTS,
    BUILDING_WINDOW_PORTALS,
    STATIC_SUPPORTS,
    STATIC_PLAYER_COLLIDERS,
    NATURAL_PLAYER_COLLIDERS,
    NATURAL_SUPPORTS,
    BUILDING_PLAYER_COLLIDERS,
    WORLD_PLAYER_COLLIDERS,
    worldSurfaceHeights,
    worldSupportHeight,
    worldStepUpHeight,
    resolveCeilingCollision,
    MINIMAP_LIMIT,
  };
}
