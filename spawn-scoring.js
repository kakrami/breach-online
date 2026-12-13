import { normalizeTeam, otherTeam } from './team-model.js';
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const finite = (value, fallback = 0) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
const modeId = (value) =>
  String(value || '').toLowerCase() === 'moon' ? 'ffa' : String(value || '').toLowerCase();
const actorId = (actor) => String(actor?.clientId || actor?.id || '');
const distance2d = (a, b) => Math.hypot(finite(a?.x) - finite(b?.x), finite(a?.z) - finite(b?.z));
const alive = (actor, now) =>
  !!actor && finite(actor.hp, 100) > 0 && now >= finite(actor.wastedUntil, 0) && !actor.replaced;
const isEnemy = (mode, team, actor) =>
  modeId(mode) === 'ffa' || normalizeTeam(actor?.team) !== normalizeTeam(team);

function pointSegmentDistance2d(px, pz, ax, az, bx, bz) {
  const vx = bx - ax,
    vz = bz - az,
    wx = px - ax,
    wz = pz - az,
    len2 = vx * vx + vz * vz;
  if (len2 < 1e-8) return Math.hypot(px - ax, pz - az);
  const t = clamp((wx * vx + wz * vz) / len2, 0, 1),
    cx = ax + vx * t,
    cz = az + vz * t;
  return Math.hypot(px - cx, pz - cz);
}

function facingThreat(actor, x, z) {
  const dx = x - finite(actor.x),
    dz = z - finite(actor.z),
    distance = Math.hypot(dx, dz);
  if (distance < 1e-6) return 1;
  const yaw = finite(actor.yaw, 0),
    fx = -Math.sin(yaw),
    fz = -Math.cos(yaw);
  return clamp((fx * dx + fz * dz) / distance, -1, 1);
}

function approachThreat(actor, x, z) {
  const dx = x - finite(actor.x),
    dz = z - finite(actor.z),
    distance = Math.hypot(dx, dz);
  if (distance < 1e-6) return 1;
  let vx = finite(actor.velocityX, NaN),
    vz = finite(actor.velocityZ, NaN);
  if (!Number.isFinite(vx) || !Number.isFinite(vz) || Math.hypot(vx, vz) < 0.15) {
    const speed = Math.max(0, finite(actor.moveSpeed, 0)),
      yaw = finite(actor.yaw, 0);
    vx = -Math.sin(yaw) * speed;
    vz = -Math.cos(yaw) * speed;
  }
  const speed = Math.hypot(vx, vz);
  if (speed < 0.15) return 0;
  return clamp((vx * dx + vz * dz) / (speed * distance), -1, 1);
}

function actorPlanarVelocity(actor) {
  let vx = finite(actor?.velocityX, NaN),
    vz = finite(actor?.velocityZ, NaN);
  if (!Number.isFinite(vx) || !Number.isFinite(vz) || Math.hypot(vx, vz) < 0.15) {
    const speed = Math.max(0, finite(actor?.moveSpeed, 0)),
      yaw = finite(actor?.yaw, 0);
    vx = -Math.sin(yaw) * speed;
    vz = -Math.cos(yaw) * speed;
  }
  return { vx: Number.isFinite(vx) ? vx : 0, vz: Number.isFinite(vz) ? vz : 0 };
}

function allyAnchorScore(allies, x, z, policy) {
  if (!allies?.length) return 0;
  let sx = 0,
    sz = 0;
  for (const ally of allies) {
    sx += finite(ally?.x);
    sz += finite(ally?.z);
  }
  const cx = sx / allies.length,
    cz = sz / allies.length,
    d = Math.hypot(x - cx, z - cz),
    ideal = Math.max(1, finite(policy.allyAnchorIdeal, 18)),
    range = Math.max(2, finite(policy.allyAnchorRange, 14)),
    weight = finite(policy.allyAnchorWeight, 8_000),
    delta = Math.abs(d - ideal);
  return Math.max(0, 1 - delta / range) * weight;
}

function radialEventPenalty(entries, x, z, now, windowMs, radius, weight, factorFn = null) {
  let penalty = 0;
  for (const item of entries || []) {
    const age = now - finite(item?.at, 0);
    if (age < 0 || age > windowMs) continue;
    const d = Math.hypot(x - finite(item?.x), z - finite(item?.z));
    if (d >= radius) continue;
    const factor = factorFn ? clamp(finite(factorFn(item), 1), 0, 2) : 1;
    penalty += (1 - d / radius) * (1 - age / windowMs) * weight * factor;
  }
  return penalty;
}

function movingThreatPenalty(threats, x, z, radius, weight, horizonSec) {
  let penalty = 0,
    critical = 0;
  for (const threat of threats || []) {
    const ax = finite(threat?.x),
      az = finite(threat?.z),
      vx = finite(threat?.vx),
      vz = finite(threat?.vz),
      bx = ax + vx * horizonSec,
      bz = az + vz * horizonSec;
    const d = pointSegmentDistance2d(x, z, ax, az, bx, bz);
    if (d >= radius) continue;
    const scale = 1 - d / radius;
    penalty += scale * weight;
    if (d < radius * 0.48) critical++;
  }
  return { penalty, critical };
}

function allySupportScore(distance, policy) {
  if (!Number.isFinite(distance)) return 0;
  const tooClose = finite(policy.allyTooCloseDistance, 4),
    idealMin = Math.max(tooClose + 0.1, finite(policy.allyIdealMin, 10)),
    idealMax = Math.max(idealMin + 0.1, finite(policy.allyIdealMax, 28));
  if (distance < tooClose) return -(1 - distance / tooClose) * finite(policy.allyTooClosePenalty, 9_000);
  if (distance < idealMin)
    return ((distance - tooClose) / (idealMin - tooClose)) * finite(policy.allySupportWeight, 7_000);
  if (distance <= idealMax) return finite(policy.allySupportWeight, 7_000);
  const fade = Math.max(idealMax + 1, finite(policy.allySupportFade, idealMax * 2));
  return Math.max(0, 1 - (distance - idealMax) / (fade - idealMax)) * finite(policy.allySupportWeight, 7_000);
}

function clusterMomentumScore(policy, recentSpawns, team, candidateCluster, now) {
  if (!candidateCluster || candidateCluster === 'ffa') return 0;
  const windowMs = Math.max(500, finite(policy.clusterStickWindowMs, 8_000)),
    weight = finite(policy.clusterStickWeight, 11_000);
  let last = null;
  for (let i = (recentSpawns?.length || 0) - 1; i >= 0; i--) {
    const item = recentSpawns[i],
      age = now - finite(item?.at, 0);
    if (age > windowMs) break;
    if (normalizeTeam(item?.team) === normalizeTeam(team) && item?.cluster) {
      last = item;
      break;
    }
  }
  if (!last) return 0;
  const age = clamp(now - finite(last.at, 0), 0, windowMs),
    strength = 1 - age / windowMs;
  return last.cluster === candidateCluster ? weight * strength : -weight * 0.55 * strength;
}

function inwardYaw(x, z) {
  const dx = -finite(x),
    dz = -finite(z);
  if (Math.hypot(dx, dz) < 1e-5) return 0;
  return Math.atan2(-dx, -dz);
}
function clearSpawnYaw(x, y, z, blockedAt) {
  const base = inwardYaw(x, z),
    offsets = [0, Math.PI / 6, -Math.PI / 6, Math.PI / 3, -Math.PI / 3, Math.PI / 2, -Math.PI / 2, Math.PI];
  for (const offset of offsets) {
    const yaw = base + offset,
      fx = -Math.sin(yaw),
      fz = -Math.cos(yaw);
    if (!blockedAt?.(x + fx * 0.9, z + fz * 0.9, y)) return yaw;
  }
  return base;
}

export function spawnPointCountFor(mode, team, teamPoints, ffaPoints) {
  return modeId(mode) === 'ffa' ? ffaPoints.length : teamPoints[normalizeTeam(team)].length;
}

export function spawnForModeFromPoints(mode, team, index, terrainHeight, teamPoints, ffaPoints) {
  const points = modeId(mode) === 'ffa' ? ffaPoints : teamPoints[normalizeTeam(team)],
    p = points[Math.abs(Math.floor(finite(index, 0))) % points.length],
    x = p[0],
    z = p[1],
    y = finite(terrainHeight?.(x, z), 0) + finite(p[2], 0);
  return { x, y, z, yaw: inwardYaw(x, z) };
}

export function scoreSpawnCandidate(
  policy,
  {
    mode,
    team,
    x,
    y,
    z,
    actors = [],
    excludeId = '',
    candidateCluster = '',
    recentDeaths = [],
    recentSpawns = [],
    recentGunfire = [],
    recentExplosions = [],
    projectiles = [],
    throwables = [],
    now = Date.now(),
    lineOfSight,
  },
) {
  const normalizedMode = modeId(mode),
    normalizedTeam = normalizeTeam(team),
    ffa = normalizedMode === 'ffa',
    live = (actors || []).filter((actor) => actorId(actor) !== excludeId && alive(actor, now));
  const enemies = [],
    allies = [];
  for (const actor of live) (isEnemy(normalizedMode, normalizedTeam, actor) ? enemies : allies).push(actor);
  const enemyCap = finite(policy.enemyDistanceCap, ffa ? 120 : 220),
    anyCap = finite(policy.anyDistanceCap, 60),
    nearDistance = finite(policy.nearEnemyDistance, policy.minEnemyDistance * 1.4);
  let minEnemy = enemies.length ? Infinity : enemyCap,
    minProjectedEnemy = enemies.length ? Infinity : enemyCap,
    minAny = live.length ? Infinity : anyCap,
    minAlly = allies.length ? Infinity : anyCap,
    visibleEnemies = 0,
    facingEnemies = 0,
    approachingEnemies = 0,
    nearEnemies = 0;
  let enemyPressure = 0,
    allyPressure = 0;
  const zoneRadius = Math.max(1, finite(policy.zoneRadius, policy.lineOfSightDistance)),
    predictionSec = Math.max(0, finite(policy.enemyPredictionSec, 0.75));
  for (const actor of live) {
    const d = distance2d({ x, z }, actor);
    minAny = Math.min(minAny, d);
    if (!isEnemy(normalizedMode, normalizedTeam, actor)) {
      minAlly = Math.min(minAlly, d);
      if (d < zoneRadius) allyPressure += 1 - d / zoneRadius;
      continue;
    }
    minEnemy = Math.min(minEnemy, d);
    const velocity = actorPlanarVelocity(actor),
      projectedD = Math.hypot(
        x - (finite(actor.x) + velocity.vx * predictionSec),
        z - (finite(actor.z) + velocity.vz * predictionSec),
      );
    minProjectedEnemy = Math.min(minProjectedEnemy, projectedD);
    if (d < nearDistance) nearEnemies++;
    if (d < zoneRadius) enemyPressure += 1 - d / zoneRadius;
    if (d <= finite(policy.lineOfSightDistance, 60) && lineOfSight?.({ x, y, z }, actor)) visibleEnemies++;
    if (
      d <= finite(policy.facingThreatDistance, 70) &&
      facingThreat(actor, x, z) >= finite(policy.facingThreatCos, 0.55)
    )
      facingEnemies++;
    if (
      d <= finite(policy.approachThreatDistance, policy.facingThreatDistance) &&
      approachThreat(actor, x, z) >= finite(policy.approachThreatCos, 0.35)
    )
      approachingEnemies++;
  }
  const projectile = movingThreatPenalty(
    projectiles,
    x,
    z,
    finite(policy.projectileThreatRadius, 12),
    finite(policy.projectileThreatWeight, 28_000),
    finite(policy.projectileLookaheadSec, 0.38),
  );
  const throwable = movingThreatPenalty(
    throwables,
    x,
    z,
    finite(policy.throwableThreatRadius, 15),
    finite(policy.throwableThreatWeight, 34_000),
    finite(policy.throwableLookaheadSec, 0.65),
  );
  const deathPenalty = radialEventPenalty(
    recentDeaths,
    x,
    z,
    now,
    finite(policy.recentDeathWindowMs, 9000),
    finite(policy.recentDeathRadius, 20),
    finite(policy.recentDeathWeight, 48_000),
    (item) => (ffa ? 1 : normalizeTeam(item?.team) === normalizedTeam ? 1 : 0.38),
  );
  const spawnPenalty = radialEventPenalty(
    recentSpawns,
    x,
    z,
    now,
    finite(policy.recentSpawnWindowMs, 6500),
    finite(policy.recentSpawnRadius, 16),
    finite(policy.recentSpawnWeight, 18_000),
    (item) => (ffa ? 1 : normalizeTeam(item?.team) === normalizedTeam ? 1 : 0.55),
  );
  // A player's own previous death/spawn is deliberately more important than the
  // generic heat map. This prevents repeated revenge-spawn loops even when the
  // rest of the lobby has made another nearby candidate look statistically safe.
  const personalDeathPenalty = excludeId
    ? radialEventPenalty(
        recentDeaths,
        x,
        z,
        now,
        finite(policy.personalDeathWindowMs, 10_500),
        finite(policy.personalDeathRadius, finite(policy.recentDeathRadius, 20) * 1.22),
        finite(policy.personalDeathWeight, 72_000),
        (item) => (actorId(item) === String(excludeId) ? 1 : 0),
      )
    : 0;
  const personalSpawnPenalty = excludeId
    ? radialEventPenalty(
        recentSpawns,
        x,
        z,
        now,
        finite(policy.personalSpawnWindowMs, 11_000),
        finite(policy.personalSpawnRadius, finite(policy.recentSpawnRadius, 16) * 1.1),
        finite(policy.personalSpawnWeight, 46_000),
        (item) => (actorId(item) === String(excludeId) ? 1 : 0),
      )
    : 0;
  const gunfirePenalty = radialEventPenalty(
    recentGunfire,
    x,
    z,
    now,
    finite(policy.gunfireWindowMs, 3000),
    finite(policy.gunfireRadius, policy.lineOfSightDistance * 0.65),
    finite(policy.gunfireWeight, 25_000),
    (item) => (ffa ? 1 : normalizeTeam(item?.team) === normalizedTeam ? 0.28 : 1),
  );
  const explosionPenalty = radialEventPenalty(
    recentExplosions,
    x,
    z,
    now,
    finite(policy.explosionWindowMs, 4200),
    finite(policy.explosionRadius, policy.lineOfSightDistance * 0.45),
    finite(policy.explosionWeight, 34_000),
  );
  const occupied = minAny < finite(policy.minActorSeparation, 2.2),
    predictedDangerDistance = finite(policy.predictedEnemyDistance, finite(policy.minEnemyDistance, 20) * 0.82),
    predictedEnemyPenalty =
      minProjectedEnemy < predictedDangerDistance
        ? (1 - minProjectedEnemy / Math.max(1, predictedDangerDistance)) *
          finite(policy.predictedEnemyWeight, 24_000)
        : 0;
  const hardDanger =
    occupied ||
    minEnemy < finite(policy.minEnemyDistance, 20) ||
    minProjectedEnemy < finite(policy.minProjectedEnemyDistance, finite(policy.minEnemyDistance, 20) * 0.68) ||
    visibleEnemies > 0 ||
    projectile.critical > 0 ||
    throwable.critical > 0;
  const safe = !hardDanger;
  let score = safe ? 1_000_000 : 0;
  if (Number.isFinite(policy.idealEnemyDistance) && enemies.length)
    score -= Math.abs(minEnemy - policy.idealEnemyDistance) * 1500;
  const enemyDistanceWeight = finite(policy.enemyDistanceWeight, 150) * (ffa ? 1.3 : 1),
    exposureScale = ffa ? 1.16 : 1;
  score +=
    Math.min(minEnemy, enemyCap) * enemyDistanceWeight +
    Math.min(minAny, anyCap) * finite(policy.anyDistanceWeight, 5);
  score -=
    visibleEnemies * finite(policy.visibleEnemyPenalty, 45_000) * exposureScale +
    facingEnemies * finite(policy.facingEnemyPenalty, 12_000) * exposureScale +
    approachingEnemies * finite(policy.approachingEnemyPenalty, 18_000) * (ffa ? 1.1 : 1) +
    nearEnemies * finite(policy.nearEnemyPenalty, 6_000) * (ffa ? 1.12 : 1);
  if (occupied) score -= finite(policy.occupiedSpawnPenalty, 750_000);
  score += (allyPressure - enemyPressure) * finite(policy.zoneControlWeight, 10_000);
  const anchorScore = ffa ? 0 : allyAnchorScore(allies, x, z, policy);
  if (!ffa) score += allySupportScore(minAlly, policy) + anchorScore;
  const clusterScore = ffa
    ? 0
    : clusterMomentumScore(policy, recentSpawns, normalizedTeam, candidateCluster, now);
  score += clusterScore;
  score -=
    deathPenalty +
    spawnPenalty +
    personalDeathPenalty +
    personalSpawnPenalty +
    gunfirePenalty +
    explosionPenalty +
    predictedEnemyPenalty +
    projectile.penalty +
    throwable.penalty;
  return {
    score,
    safe,
    hardDanger,
    occupied,
    minEnemy,
    minProjectedEnemy,
    minAny,
    minAlly,
    visibleEnemies,
    facingEnemies,
    approachingEnemies,
    nearEnemies,
    enemyPressure,
    allyPressure,
    predictedEnemyPenalty,
    anchorScore,
    deathPenalty,
    spawnPenalty,
    personalDeathPenalty,
    personalSpawnPenalty,
    gunfirePenalty,
    explosionPenalty,
    clusterScore,
    projectileThreats: projectile.critical,
    throwableThreats: throwable.critical,
  };
}

export function chooseSafeSpawnFromPoints(
  policy,
  teamPoints,
  ffaPoints,
  {
    mode,
    team,
    actors = [],
    index = 0,
    excludeId = '',
    recentDeaths = [],
    recentSpawns = [],
    recentGunfire = [],
    recentExplosions = [],
    projectiles = [],
    throwables = [],
    now = Date.now(),
    terrainHeight,
    blockedAt,
    lineOfSight,
    strict = false,
    includeAllPoints = false,
    extraPoints = [],
    validAt,
    policyOverride = {},
    candidateOrder,
    maxSafeCandidates = 0,
  },
) {
  policy = { ...policy, ...policyOverride };
  const normalizedMode = modeId(mode),
    normalizedTeam = normalizeTeam(team),
    homePoints = teamPoints[normalizedTeam],
    awayPoints = teamPoints[otherTeam(normalizedTeam)];
  const catalog =
    normalizedMode === 'ffa'
      ? ffaPoints.map((p) => ({ p, cluster: 'ffa' }))
      : policy.allowTeamFlip
        ? [
            ...homePoints.map((p) => ({ p, cluster: 'home' })),
            ...awayPoints.map((p) => ({ p, cluster: 'away' })),
          ]
        : homePoints.map((p) => ({ p, cluster: 'home' }));
  if (includeAllPoints)
    catalog.push(
      ...ffaPoints.map((p) => ({ p, cluster: 'ffa' })),
      ...awayPoints.map((p) => ({ p, cluster: 'away' })),
    );
  catalog.push(...extraPoints.map((p) => ({ p, cluster: 'route' })));
  if (strict) {
    const unique = new Map(catalog.map((e) => [e.p.join(','), e]));
    catalog.splice(0, catalog.length, ...unique.values());
  }
  if (candidateOrder) catalog.sort((a, b) => candidateOrder(a.p) - candidateOrder(b.p));
  const start = Math.abs(Math.floor(finite(index, 0))) % Math.max(1, catalog.length);
  let bestSafe = null,
    bestUnsafe = null,
    safeCount = 0;
  for (let offset = 0; offset < catalog.length; offset++) {
    const entry = catalog[(start + offset) % catalog.length],
      p = entry.p,
      x = p[0],
      z = p[1],
      y = finite(terrainHeight?.(x, z), 0) + finite(p[2], 0);
    if (blockedAt?.(x, z, y) || (validAt && !validAt(x, y, z))) continue;
    const detail = scoreSpawnCandidate(policy, {
      mode,
      team,
      x,
      y,
      z,
      actors,
      excludeId,
      candidateCluster: entry.cluster,
      recentDeaths,
      recentSpawns,
      recentGunfire,
      recentExplosions,
      projectiles,
      throwables,
      now,
      lineOfSight,
    });
    const candidate = {
      score: detail.score - offset * 0.01,
      x,
      y,
      z,
      yaw: clearSpawnYaw(x, y, z, blockedAt),
      cluster: entry.cluster,
      detail,
      emergency: !detail.safe,
    };
    if (detail.safe) {
      if (!bestSafe || candidate.score > bestSafe.score) bestSafe = candidate;
      if (maxSafeCandidates && ++safeCount >= maxSafeCandidates) break;
    } else if (!bestUnsafe || candidate.score > bestUnsafe.score) bestUnsafe = candidate;
  }
  if (strict) return bestSafe;
  return (
    bestSafe ||
    bestUnsafe || {
      ...spawnForModeFromPoints(mode, team, index, terrainHeight, teamPoints, ffaPoints),
      cluster: normalizedMode === 'ffa' ? 'ffa' : 'home',
      score: -Infinity,
      detail: null,
      emergency: true,
    }
  );
}
