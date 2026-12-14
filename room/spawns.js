import { PLAYER_HEIGHT, PLAYER_RADIUS, MAX_STEP_HEIGHT } from '../world-geometry.js';
import { normalizeGameMode } from '../game-config.js';
import { normalizeTeam } from '../team-model.js';
import { finiteNumber } from '../core/math.js';
import { safeWeapon } from '../core/inventory.js';
export class SpawnsService {
  constructor(room) {
    this.room = room;
  }
  pruneSpawnHistory(now = Date.now()) {
    const cutoff = now - 12_000;
    this.room.recentDeaths = this.room.recentDeaths
      .filter((item) => finiteNumber(item?.at, 0) >= cutoff)
      .slice(-48);
    this.room.recentSpawns = this.room.recentSpawns
      .filter((item) => finiteNumber(item?.at, 0) >= cutoff)
      .slice(-48);
    this.room.recentGunfire = this.room.recentGunfire
      .filter((item) => finiteNumber(item?.at, 0) >= now - 4_000)
      .slice(-64);
    this.room.recentExplosions = this.room.recentExplosions
      .filter((item) => finiteNumber(item?.at, 0) >= now - 6_000)
      .slice(-32);
  }
  noteDeath(actor, now = Date.now()) {
    if (!actor) return;
    this.pruneSpawnHistory(now);
    this.room.recentDeaths.push({
      x: finiteNumber(actor.x, 0),
      z: finiteNumber(actor.z, 0),
      team: normalizeTeam(actor.team),
      id: String(actor.clientId || actor.id || ''),
      at: now,
    });
  }
  noteSpawn(spawn, team, id, now = Date.now()) {
    if (!spawn) return;
    this.pruneSpawnHistory(now);
    this.room.recentSpawns.push({
      x: finiteNumber(spawn.x, 0),
      z: finiteNumber(spawn.z, 0),
      team: normalizeTeam(team),
      id: String(id || ''),
      cluster: String(spawn.cluster || ''),
      at: now,
    });
  }
  noteGunfire(shot, now = Date.now()) {
    if (!shot) return;
    this.pruneSpawnHistory(now);
    this.room.recentGunfire.push({
      x: finiteNumber(shot.x, 0),
      y: this.room.world.geometry.worldSupportHeight(
        finiteNumber(shot.x, 0),
        finiteNumber(shot.z, 0),
        finiteNumber(shot.y, this.room.world.geometry.terrainHeight(shot.x, shot.z)) + 0.1,
      ),
      z: finiteNumber(shot.z, 0),
      team: normalizeTeam(shot.team),
      id: String(shot.id || ''),
      weapon: safeWeapon(shot.weapon),
      at: now,
    });
  }
  noteExplosion(event, now = Date.now()) {
    if (!event) return;
    this.pruneSpawnHistory(now);
    this.room.recentExplosions.push({
      x: finiteNumber(event.x, 0),
      z: finiteNumber(event.z, 0),
      team: normalizeTeam(event.team),
      id: String(event.id || ''),
      kind: String(event.kind || '').slice(0, 24),
      at: now,
    });
  }
  selectSpawn(mode, team, actors = [], index = 0, excludeId = '', now = Date.now()) {
    this.pruneSpawnHistory(now);
    const { spawns, geometry, worldCollision } = this.room.world;
    const active = actors.filter(
      (a) =>
        a &&
        !a.replaced &&
        (a.clientId || a.id) !== excludeId &&
        (a.hp ?? 100) > 0 &&
        now >= (a.wastedUntil || 0),
    );
    const clearance = Math.max(
      2 * PLAYER_RADIUS + 0.1,
      finiteNumber(spawns.SPAWN_POLICY?.minActorSeparation, 2.2),
    );
    const free = (x, y, z) => active.every((a) => Math.hypot(x - a.x, z - a.z) >= clearance);
    const options = {
      validAt: free,
      mode: normalizeGameMode(mode),
      team: normalizeTeam(team),
      actors,
      index,
      excludeId,
      now,
      recentDeaths: this.room.recentDeaths,
      recentSpawns: this.room.recentSpawns,
      recentGunfire: this.room.recentGunfire,
      recentExplosions: this.room.recentExplosions,
      projectiles: [...this.room.bullets.values()],
      throwables: [...this.room.throwables.values()],
      terrainHeight: this.room.world.geometry.terrainHeight,
      blockedAt: (x, z, y) =>
        this.room.world.worldCollision.worldBlockedAt(x, z, y, PLAYER_HEIGHT, PLAYER_RADIUS),
      lineOfSight: (spawn, actor) => this.room.effects.actorLineOfSight(spawn, actor, now),
    };
    let result = spawns.chooseSafeSpawn(options);
    // The scoring helper returns an unvalidated default when no point qualifies.
    // Keep authored starts first. For a full map, score reachable alternatives
    // with the same exposure, recent death and team-distance rules.
    if (!result?.detail) {
      const ffa = mode === 'ffa' || mode === 'moon';
      const anchors = ffa ? spawns.FFA_SPAWN_POINTS : spawns.TEAM_SPAWN_POINTS[normalizeTeam(team)];
      for (const distance of [12, 6, 3]) {
        const extraPoints = [];
        for (const [ax, az, offset = 0] of anchors)
          for (let i = 0; i < 8; i++) {
            const dx = Math.cos((i * Math.PI) / 4) * distance,
              dz = Math.sin((i * Math.PI) / 4) * distance;
            const x = ax + dx,
              z = az + dz;
            if (Math.max(Math.abs(x), Math.abs(z)) > geometry.ARENA_LIMIT - PLAYER_RADIUS || !free(x, 0, z))
              continue;
            let px = ax,
              pz = az,
              y = geometry.terrainHeight(ax, az) + offset,
              valid = true;
            const steps = Math.ceil(distance / PLAYER_RADIUS);
            for (let j = 1; j <= steps; j++) {
              const nx = ax + (dx * j) / steps,
                nz = az + (dz * j) / steps;
              const ny = geometry.worldSupportHeight(nx, nz, y, false, PLAYER_RADIUS);
              if (
                !Number.isFinite(ny) ||
                Math.abs(ny - y) > MAX_STEP_HEIGHT ||
                worldCollision.worldMoveBlockedAt(nx, nz, ny, px, pz, PLAYER_HEIGHT, PLAYER_RADIUS, y)
              ) {
                valid = false;
                break;
              }
              px = nx;
              pz = nz;
              y = ny;
            }
            if (valid) extraPoints.push([x, z, y - geometry.terrainHeight(x, z)]);
          }
        if (extraPoints.length)
          result = spawns.chooseSafeSpawn({
            ...options,
            extraPoints,
          });
        if (result?.detail) break;
      }
      if (!result?.detail) return null;
    }
    const protectionMs = result.emergency
      ? Math.max(0, finiteNumber(this.room.world.spawns.SPAWN_POLICY?.emergencyProtectionMs, 0))
      : 0;
    const spawn = {
      x: result.x,
      y: result.y,
      z: result.z,
      yaw: finiteNumber(result.yaw, 0),
      cluster: String(result.cluster || ''),
      spawnProtectedUntil: protectionMs ? now + protectionMs : 0,
    };
    this.noteSpawn(spawn, team, excludeId, now);
    return spawn;
  }
}
