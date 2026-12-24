import { BOSS_WEAKPOINT } from './moon-boss-rules.js';
import { actorScale } from './actor-rules.js';
import { CROUCH_HEIGHT } from './game-config.js';
import {
  naturalParts,
  coverPlanes,
  segmentCoverFirstT,
  segmentAabbFirstT,
  segmentCylinderFirstT,
  segmentPyramidFirstT,
  segmentEllipsoidFirstT,
} from './collision-primitives.js';

export function createAuthoredServerCollision(world) {
  const {
    PLAYER_HEIGHT,
    ARENA_LIMIT,
    STATIC_BOXES,
    STATIC_PROJECTILE_COLLIDERS,
    BUILDING_PARTS,
    PYRAMIDS,
    NATURAL_OBSTACLES,
    terrainHeight,
    naturalGroundBase,
  } = world;

  // Game-design categories, deliberately unrelated to a physical material model.
  const permeableRoles = new Set(['wall', 'industrialPanel', 'habitatPanel', 'woodShutter', 'breakableFence', 'breakableCrate']);
  const arcadePanelKey = (o) =>
    o.type === 'box' && permeableRoles.has(o.role)
      ? [o.role,o.x,o.z,o.w,o.d,o.minY,o.maxY,o.rot||0,o.breakableId||''].join(':')
      : null;
  const CELL_SIZE = 8;
  const CELL_HEIGHT = 3;
  const WORLD_PROJECTILE_OBSTACLES = [
    ...(Array.isArray(STATIC_PROJECTILE_COLLIDERS)
      ? STATIC_PROJECTILE_COLLIDERS
      : STATIC_BOXES.map((o) => ({ type: 'box', ...o }))),
    ...PYRAMIDS.map((o) => ({ type: 'pyramid', ...o })),
    ...NATURAL_OBSTACLES.flatMap((o) => {
      const base = naturalGroundBase(o.type, o.x, o.z, o.r);
      return naturalParts(o, base).map(({ shape, x, y, z, sx, sy }) => {
        const half = shape === 'bush' ? sy : sy * 0.5;
        return { type: shape, x, z, r: sx, minY: y - half, maxY: y + half };
      });
    }),
    ...BUILDING_PARTS.filter((p) => p.projectileSolid).map((p) => ({
      type: 'box',
      x: p.x,
      z: p.z,
      w: p.w,
      d: p.d,
      rot: p.rot || 0,
      minY: p.bottomY,
      maxY: p.topY,
      role: p.role,
    })),
  ];

  const finite = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
  // Pack common grid coordinates without allocating a string per lookup.
  // Keep the full key for outlying custom-map cells.
  const cellKey = (x, y, z) =>
    x >= -512 && x < 512 && y >= -512 && y < 512 && z >= -512 && z < 512
      ? (x + 512) * 1048576 + (y + 512) * 1024 + z + 512
      : `${x},${y},${z}`;
  const normalizeRot = (v) => {
    let r = finite(v) % 360;
    if (r < 0) r += 360;
    return r;
  };
  function boxAabb(o) {
    const a = (normalizeRot(o.rot || 0) * Math.PI) / 180,
      c = Math.abs(Math.cos(a)),
      sn = Math.abs(Math.sin(a)),
      hx = (o.w / 2) * c + (o.d / 2) * sn,
      hz = (o.w / 2) * sn + (o.d / 2) * c;
    return { minX: o.x - hx, maxX: o.x + hx, minZ: o.z - hz, maxZ: o.z + hz };
  }
  function segmentOrientedBoxFirstT(x1, y1, z1, x2, y2, z2, o, minY, maxY, r = 0) {
    const a = (-normalizeRot(o.rot || 0) * Math.PI) / 180,
      c = Math.cos(a),
      sn = Math.sin(a),
      rot = (x, z) => {
        const dx = x - o.x,
          dz = z - o.z;
        return { x: dx * c - dz * sn, z: dx * sn + dz * c };
      },
      p1 = rot(x1, z1),
      p2 = rot(x2, z2);
    return segmentAabbFirstT(
      p1.x,
      y1,
      p1.z,
      p2.x,
      y2,
      p2.z,
      -o.w / 2 - r,
      o.w / 2 + r,
      minY - r,
      maxY + r,
      -o.d / 2 - r,
      o.d / 2 + r,
    );
  }
  let collisionIndex = null;

  function obstacleBaseY(obstacle) {
    if (Number.isFinite(obstacle.minY)) return obstacle.minY;
    return terrainHeight(obstacle.x, obstacle.z) + finite(obstacle.yOffset, 0);
  }

  function ensureCollisionIndex() {
    if (collisionIndex) return collisionIndex;
    const grid = new Map();
    for (const obstacle of WORLD_PROJECTILE_OBSTACLES) {
      const baseY = obstacleBaseY(obstacle);
      let minX, maxX, minZ, maxZ;
      if (obstacle.type === 'box') {
        const a = boxAabb(obstacle);
        minX = a.minX;
        maxX = a.maxX;
        minZ = a.minZ;
        maxZ = a.maxZ;
      } else if (obstacle.type === 'pyramid') {
        minX = obstacle.x - obstacle.base / 2;
        maxX = obstacle.x + obstacle.base / 2;
        minZ = obstacle.z - obstacle.base / 2;
        maxZ = obstacle.z + obstacle.base / 2;
      } else {
        minX = obstacle.x - obstacle.r;
        maxX = obstacle.x + obstacle.r;
        minZ = obstacle.z - obstacle.r;
        maxZ = obstacle.z + obstacle.r;
      }
      const maxY = Number.isFinite(obstacle.maxY) ? obstacle.maxY : baseY + obstacle.h;
      const entry = { visit: 0, obstacle, baseY, maxY, minX, maxX, minZ, maxZ };
      if (['rock', 'trunk', 'crown', 'bush', 'round'].includes(obstacle.type) && maxY > baseY)
        entry.cover = coverPlanes(obstacle.type, obstacle.r, maxY - baseY);
      const minCX = Math.floor(minX / CELL_SIZE),
        maxCX = Math.floor(maxX / CELL_SIZE);
      const minCY = Math.floor(baseY / CELL_HEIGHT),
        maxCY = Math.floor(maxY / CELL_HEIGHT);
      const minCZ = Math.floor(minZ / CELL_SIZE),
        maxCZ = Math.floor(maxZ / CELL_SIZE);
      for (let cx = minCX; cx <= maxCX; cx += 1)
        for (let cy = minCY; cy <= maxCY; cy += 1)
          for (let cz = minCZ; cz <= maxCZ; cz += 1) {
            const key = cellKey(cx, cy, cz);
            let list = grid.get(key);
            if (!list) {
              list = [];
              grid.set(key, list);
            }
            list.push(entry);
          }
    }
    collisionIndex = grid;
    return grid;
  }

  // Synchronous queries share a per-world visit stamp. An obstacle can
  // occupy several cells, but gets tested only once per segment.
  let queryId = 0;

  function projectileSegmentHitZone(target, x1, y1, z1, x2, y2, z2, projectileRadius = 0) {
    const tx = finite(target?.x),
      tz = finite(target?.z);
    const ty = finite(target?.y, terrainHeight(tx, tz));
    const bodyScale = actorScale(target);
    if (bodyScale !== 1) {
      x1 = tx + (x1 - tx) / bodyScale;
      y1 = ty + (y1 - ty) / bodyScale;
      z1 = tz + (z1 - tz) / bodyScale;
      x2 = tx + (x2 - tx) / bodyScale;
      y2 = ty + (y2 - ty) / bodyScale;
      z2 = tz + (z2 - tz) / bodyScale;
      projectileRadius /= bodyScale;
    }
    const scaleY = target?.crouched ? CROUCH_HEIGHT / PLAYER_HEIGHT : 1,
      pr = Math.max(0, finite(projectileRadius, 0));
    const headT = segmentEllipsoidFirstT(
      x1,
      y1,
      z1,
      x2,
      y2,
      z2,
      tx,
      ty + 1.66 * scaleY,
      tz,
      0.3 + pr,
      0.3 * scaleY + pr,
      0.3 + pr,
    );
    const torsoT = segmentEllipsoidFirstT(
      x1,
      y1,
      z1,
      x2,
      y2,
      z2,
      tx,
      ty + 0.99 * scaleY,
      tz,
      0.52 + pr,
      0.59 * scaleY + pr,
      0.42 + pr,
    );
    const lowerT = segmentEllipsoidFirstT(
      x1,
      y1,
      z1,
      x2,
      y2,
      z2,
      tx,
      ty + 0.39 * scaleY,
      tz,
      0.42 + pr,
      0.42 * scaleY + pr,
      0.37 + pr,
    );

    // The rendered arms sit outside the torso at local X +/-0.44.  Previously
    // those visible limb volumes were not part of the authoritative projectile
    // hit model, so a clean shot through an arm could miss the player entirely.
    // Rotate the arm centers with the actor yaw and treat limb hits as body hits.
    const yaw = finite(target?.yaw, 0),
      sideX = Math.cos(yaw) * 0.43,
      sideZ = -Math.sin(yaw) * 0.43;
    const armY = ty + 1.05 * scaleY,
      armRY = 0.39 * scaleY;
    const leftArmT = segmentEllipsoidFirstT(
      x1,
      y1,
      z1,
      x2,
      y2,
      z2,
      tx - sideX,
      armY,
      tz - sideZ,
      0.19 + pr,
      armRY + pr,
      0.19 + pr,
    );
    const rightArmT = segmentEllipsoidFirstT(
      x1,
      y1,
      z1,
      x2,
      y2,
      z2,
      tx + sideX,
      armY,
      tz + sideZ,
      0.19 + pr,
      armRY + pr,
      0.19 + pr,
    );

    let bodyHit = torsoT == null ? null : { zone: 'upper', t: torsoT };
    for (const hit of [
      lowerT == null ? null : { zone: 'lower', t: lowerT },
      leftArmT == null ? null : { zone: 'arm', t: leftArmT },
      rightArmT == null ? null : { zone: 'arm', t: rightArmT },
    ])
      if (hit && (bodyHit == null || hit.t < bodyHit.t)) bodyHit = hit;
    // The visible chest aperture has a real sphere at the same local position
    // as the rendered core. Closed armor is an ordinary upper-body hit; only
    // the server's recovery-time flag permits bonus damage.
    if (target?.boss && (target.bossKind === 'abomination' || target.bossKind === 'ravager')) {
      const chestX = tx + Math.sin(yaw) * BOSS_WEAKPOINT.z,
        chestZ = tz + Math.cos(yaw) * BOSS_WEAKPOINT.z,
        chestY = ty + BOSS_WEAKPOINT.y * scaleY;
      const chestT = segmentEllipsoidFirstT(
        x1,
        y1,
        z1,
        x2,
        y2,
        z2,
        chestX,
        chestY,
        chestZ,
        BOSS_WEAKPOINT.radius + pr,
        BOSS_WEAKPOINT.radius * scaleY + pr,
        BOSS_WEAKPOINT.radius + pr,
      );
      const nearest = Math.min(headT ?? Infinity, bodyHit?.t ?? Infinity);
      if (chestT != null && chestT <= nearest + 0.001)
        return { zone: target.weakpointActive ? 'weakpoint' : 'upper', t: chestT };
    }
    if (headT != null && (bodyHit == null || headT <= bodyHit.t + 0.012)) return { zone: 'head', t: headT };
    if (bodyHit != null) return bodyHit;
    if (headT != null) return { zone: 'head', t: headT };
    return null;
  }

  function segmentFirstObstacleT(x1, y1, z1, x2, y2, z2, radius = 0, anyHit = false, arcadeQuery = null) {
    const r = Math.max(0, finite(radius, 0)),
      minX = Math.min(x1, x2) - r,
      maxX = Math.max(x1, x2) + r,
      minY = Math.min(y1, y2) - r,
      maxY = Math.max(y1, y2) + r,
      minZ = Math.min(z1, z2) - r,
      maxZ = Math.max(z1, z2) + r;
    const grid = ensureCollisionIndex();
    const minCX = Math.floor(minX / CELL_SIZE),
      maxCX = Math.floor(maxX / CELL_SIZE);
    const minCY = Math.floor(minY / CELL_HEIGHT),
      maxCY = Math.floor(maxY / CELL_HEIGHT);
    const minCZ = Math.floor(minZ / CELL_SIZE),
      maxCZ = Math.floor(maxZ / CELL_SIZE);
    const stamp = ++queryId;
    let best = null, bestKey = null;
    for (let cx = minCX; cx <= maxCX; cx++) {
      let loZ = minCZ,
        hiZ = maxCZ;
      // A thin segment only crosses a strip of cells within each X slab.
      // Include both sides of grid boundaries. Thick shapes keep the full range.
      if (!r && maxCX > minCX && maxCZ > minCZ) {
        const t0 = (cx * CELL_SIZE - x1) / (x2 - x1),
          t1 = ((cx + 1) * CELL_SIZE - x1) / (x2 - x1);
        const za = z1 + (z2 - z1) * Math.max(0, Math.min(t0, t1));
        const zb = z1 + (z2 - z1) * Math.min(1, Math.max(t0, t1));
        loZ = Math.max(loZ, Math.floor((Math.min(za, zb) - 1e-7) / CELL_SIZE));
        hiZ = Math.min(hiZ, Math.floor((Math.max(za, zb) + 1e-7) / CELL_SIZE));
      }
      for (let cy = minCY; cy <= maxCY; cy++)
        for (let cz = loZ; cz <= hiZ; cz++) {
          const list = grid.get(cellKey(cx, cy, cz));
          if (!list) continue;
          for (const entry of list) {
            if (entry.visit === stamp) continue;
            entry.visit = stamp;
            if (
              !r &&
              (entry.maxX < minX ||
                entry.minX > maxX ||
                entry.maxZ < minZ ||
                entry.minZ > maxZ ||
                entry.maxY < minY ||
                entry.baseY > maxY)
            )
              continue;
            const obstacle = entry.obstacle;
            const arcadeKey=arcadeQuery ? arcadePanelKey(obstacle) : null;
            if(arcadeQuery?.ignoreBreakable && obstacle.breakableId)continue;
            if(arcadeQuery?.skipEdibleId&&obstacle.edibleId===arcadeQuery.skipEdibleId)continue;
            if(arcadeKey && arcadeKey===arcadeQuery?.skipKey)continue;
            let t = null;
            if (obstacle.type === 'box')
              t = segmentOrientedBoxFirstT(x1, y1, z1, x2, y2, z2, obstacle, entry.baseY, entry.maxY, r);
            else if (obstacle.type === 'pyramid')
              t = segmentPyramidFirstT(
                x1,
                y1,
                z1,
                x2,
                y2,
                z2,
                obstacle.x,
                obstacle.z,
                obstacle.base + 2 * r,
                obstacle.h + r,
                entry.baseY - r,
                entry.maxY + r,
              );
            else if (entry.cover) t = segmentCoverFirstT(x1, y1, z1, x2, y2, z2, entry, r);
            else
              t = segmentCylinderFirstT(
                x1,
                y1,
                z1,
                x2,
                y2,
                z2,
                obstacle.x,
                obstacle.z,
                obstacle.r + r,
                entry.baseY - r,
                entry.maxY + r,
              );
            if (t == null) continue;
            if (!arcadeQuery && (anyHit || t === 0)) return t;
            if (best == null || t < best || (t===best && !arcadeKey && bestKey)) {
              best=t; bestKey=arcadeKey;
            }
          }
        }
    }
    return arcadeQuery && best!=null ? {t:best,coverKey:bestKey} : best;
  }

  function segmentTerrainFirstT(x1, y1, z1, x2, y2, z2, sampleStep = 0.04, radius = 0) {
    const distance = Math.hypot(x2 - x1, y2 - y1, z2 - z1);
    const steps = Math.max(2, Math.ceil(distance / Math.max(0.02, sampleStep)));
    const below = (t) => {
      const x = x1 + (x2 - x1) * t,
        y = y1 + (y2 - y1) * t,
        z = z1 + (z2 - z1) * t;
      return y <= terrainHeight(x, z) + 0.06 + Math.max(0, finite(radius, 0));
    };
    if (below(0)) return 0;
    let previous = 0;
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps;
      if (!below(t)) {
        previous = t;
        continue;
      }
      let lo = previous,
        hi = t;
      for (let n = 0; n < 7; n += 1) {
        const mid = (lo + hi) / 2;
        if (below(mid)) hi = mid;
        else lo = mid;
      }
      return hi;
    }
    return null;
  }

  function segmentFirstWorldHitT(x1, y1, z1, x2, y2, z2, radius = 0) {
    const obstacle = segmentFirstObstacleT(x1, y1, z1, x2, y2, z2, radius);
    const terrain = segmentTerrainFirstT(x1, y1, z1, x2, y2, z2, 0.04, radius);
    if (obstacle == null) return terrain;
    if (terrain == null) return obstacle;
    return Math.min(obstacle, terrain);
  }

  // Only the FMJ perk asks this query. Other collision/visibility queries
  // are completely unchanged. Terrain and untagged geometry are hard stops.
  function segmentFirstArcadeCoverHit(x1,y1,z1,x2,y2,z2,radius=0,skipKey=null) {
    const obstacle=segmentFirstObstacleT(x1,y1,z1,x2,y2,z2,radius,false,{skipKey});
    const terrain=segmentTerrainFirstT(x1,y1,z1,x2,y2,z2,0.04,radius);
    if(terrain!=null&&(!obstacle||terrain<=obstacle.t))return {t:terrain,coverKey:null};
    return obstacle;
  }

  function segmentFirstSolidSoccerT(x1,y1,z1,x2,y2,z2,radius=0) {
    const obstacle=segmentFirstObstacleT(x1,y1,z1,x2,y2,z2,radius,false,{ignoreBreakable:true});
    const terrain=segmentTerrainFirstT(x1,y1,z1,x2,y2,z2,0.04,radius);
    return terrain==null?(obstacle?.t??null):Math.min(terrain,obstacle?.t??Infinity);
  }
  function segmentFirstWorldOcclusionT(x1, y1, z1, x2, y2, z2) {
    const obstacle = segmentFirstObstacleT(x1, y1, z1, x2, y2, z2);
    const terrain = segmentTerrainFirstT(x1, y1, z1, x2, y2, z2, 0.35);
    if (obstacle == null) return terrain;
    if (terrain == null) return obstacle;
    return Math.min(obstacle, terrain);
  }

  function blastHasLineOfSight(x1, y1, z1, x2, y2, z2, clearance = 0.22) {
    const dx = x2 - x1,
      dy = y2 - y1,
      dz = z2 - z1,
      distance = Math.hypot(dx, dy, dz);
    if (distance <= 0.001) return true;
    // Blast origins commonly sit exactly on the wall/terrain contact that caused
    // detonation. Starting an occlusion ray on that surface returns t=0 and can
    // incorrectly block the whole explosion. Step a short distance toward each
    // target so the contact surface is cleared on the exposed side while targets
    // genuinely behind the obstacle remain occluded.
    const step = Math.min(Math.max(0, Number(clearance) || 0), distance * 0.35);
    const scale = step / distance,
      sx = x1 + dx * scale,
      sy = y1 + dy * scale,
      sz = z1 + dz * scale;
    return segmentFirstWorldOcclusionT(sx, sy, sz, x2, y2, z2) == null;
  }

  function vehicleEffectVisible(from,to,edibleId) {
    const args=[from.x,from.y,from.z,to.x,to.y,to.z];
    return segmentFirstObstacleT(...args,0,false,{skipEdibleId:edibleId})==null&&segmentTerrainFirstT(...args,.35)==null;
  }

  function segmentHitsObstacle(x1, y1, z1, x2, y2, z2, radius = 0) {
    return segmentFirstObstacleT(x1, y1, z1, x2, y2, z2, radius) != null;
  }

  function actorHasLineOfSight(from, to) {
    const fx = finite(from?.x),
      fz = finite(from?.z),
      tx = finite(to?.x),
      tz = finite(to?.z);
    const fy = finite(from?.y, terrainHeight(fx, fz)) + 1.28;
    const ty = finite(to?.y, terrainHeight(tx, tz)) + 1.08;
    // Visibility only needs a boolean. A solid obstruction ends the query.
    return (
      segmentFirstObstacleT(fx, fy, fz, tx, ty, tz, 0, true) == null &&
      segmentTerrainFirstT(fx, fy, fz, tx, ty, tz, 0.35) == null
    );
  }
  return {
    projectileSegmentHitZone,
    segmentFirstObstacleT,
    segmentFirstWorldHitT,
    segmentFirstArcadeCoverHit,
    segmentFirstSolidSoccerT,
    segmentFirstWorldOcclusionT,
    blastHasLineOfSight,
    vehicleEffectVisible,
    segmentHitsObstacle,
    actorHasLineOfSight,
  };
}
