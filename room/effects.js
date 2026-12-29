import { detonateTacticalPulse } from './tacticalPulses.js';
import { breakDetailsNear } from './mapDetails.js';
import { PLAYER_HEIGHT } from '../world-geometry.js';
import {
  CROUCH_HEIGHT,
  modGravity,
  TACTICAL_GRAVITY,
  FLASH_RADIUS,
  STICKY_RADIUS,
  STICKY_MAX_DAMAGE,
  FRAG_RADIUS,
  FRAG_MAX_DAMAGE,
  SMOKE_RADIUS,
  SMOKE_DURATION_MS,
  SMOKE_LOS_RADIUS_SCALE,
  SMOKE_GROW_MS,
  SMOKE_START_SCALE,
} from '../game-config.js';
import { clamp, finiteNumber, activeFlashPower } from '../core/math.js';
import { THROWABLE_BROADCAST_MS } from '../core/limits.js';
import { combatantsAreFriendly, matchMode } from '../core/rules.js';
import { sendJson } from '../core/http.js';
export class EffectsService {
  constructor(room) {
    this.room = room;
  }
  smokeBlocksSegment(a, b, now) {
    for (const cloud of this.room.smokeClouds.values()) {
      if (now >= cloud.expiresAt) continue;
      const grow = clamp((now - finiteNumber(cloud.bornAt, now)) / SMOKE_GROW_MS, 0, 1),
        visibleScale = SMOKE_START_SCALE + (1 - SMOKE_START_SCALE) * grow,
        effectiveRadius = cloud.radius * visibleScale * SMOKE_LOS_RADIUS_SCALE;
      const ax = finiteNumber(a.x, 0),
        ay = finiteNumber(a.y, 0) + 1.05,
        az = finiteNumber(a.z, 0),
        bx = finiteNumber(b.x, 0),
        by = finiteNumber(b.y, 0) + 1.05,
        bz = finiteNumber(b.z, 0),
        vx = bx - ax,
        vy = by - ay,
        vz = bz - az,
        wx = cloud.x - ax,
        wy = cloud.y - ay,
        wz = cloud.z - az,
        len2 = vx * vx + vy * vy + vz * vz || 1,
        t = clamp((wx * vx + wy * vy + wz * vz) / len2, 0, 1),
        dx = ax + vx * t - cloud.x,
        dy = ay + vy * t - cloud.y,
        dz = az + vz * t - cloud.z;
      if (Math.hypot(dx, dy, dz) <= effectiveRadius) return true;
    }
    return false;
  }
  actorLineOfSight(a, b, now) {
    return this.room.world.serverCollision.actorHasLineOfSight(a, b) && !this.smokeBlocksSegment(a, b, now);
  }
  stepThrowables(now, settings) {
    for (const [id, cloud] of this.room.smokeClouds)
      if (now >= cloud.expiresAt) this.room.smokeClouds.delete(id);
    for (const [id, g] of this.room.throwables) {
      if (g.stuckTo) {
        const a = this.findActorState(g.stuckTo);
        if (a) {
          g.x = a.x;
          g.y = a.y + 1.0;
          g.z = a.z;
        } else g.stuckTo = '';
      }
      if (!g.stuck) {
        // Tactical physics stay intentionally lightweight: the server owns the
        // path, collision and fuse, while flashbangs retain believable carry,
        // bounce and ground roll. Stickies remain sticky on first contact.
        const integrationStart = g.lastAt,
          integrationEnd = Math.min(now, g.fuseAt),
          elapsed = Math.max(0, (integrationEnd - integrationStart) / 1000);
        g.lastAt = integrationEnd;
        const steps = Math.max(1, Math.ceil(elapsed / 0.012)),
          st = elapsed / steps;
        for (let i = 0; i < steps && !g.stuck; i++) {
          const stepAt = integrationStart + (i + 1) * st * 1000,
            px = g.x,
            py = g.y,
            pz = g.z;
          if (g.kind !== 'sticky' && g.rolling) {
            const nx = px + g.vx * st,
              nz = pz + g.vz * st,
              ny = this.room.world.geometry.terrainHeight(nx, nz) + Math.max(0.08, g.radius || 0.1);
            const actorHit = this.findThrowableActorHit(g, px, py, pz, nx, ny, nz, stepAt),
              worldT = this.room.world.serverCollision.segmentFirstWorldHitT(px, py, pz, nx, ny, nz, g.radius);
            if (actorHit && (worldT == null || actorHit.t < worldT - 0.0001)) {
              this.resolveThrowableActorHit(g, actorHit, px, py, pz, nx, ny, nz, stepAt);
              continue;
            }
            const hitObj = this.room.world.serverCollision.segmentHitsObstacle(
              px,
              py,
              pz,
              nx,
              ny,
              nz,
              g.radius,
            );
            if (hitObj) {
              const hitX = this.room.world.serverCollision.segmentHitsObstacle(
                  px,
                  py,
                  pz,
                  nx,
                  py,
                  pz,
                  g.radius,
                ),
                hitZ = this.room.world.serverCollision.segmentHitsObstacle(px, py, pz, px, py, nz, g.radius),
                ambiguous = !hitX && !hitZ;
              if (hitX || ambiguous) g.vx = -g.vx * 0.34;
              if (hitZ || ambiguous) g.vz = -g.vz * 0.34;
              g.vx *= 0.82;
              g.vz *= 0.82;
              this.room.replication.broadcast({
                t: 'throwableImpact',
                id: g.id,
                kind: g.kind,
                x: g.x,
                y: g.y,
                z: g.z,
                vx: g.vx,
                vy: 0,
                vz: g.vz,
                stuck: false,
                rolling: true,
                at: now,
              });
            } else {
              g.x = nx;
              g.y = ny;
              g.z = nz;
            }
            const groundFriction = Math.exp(-4.15 * st);
            g.vx *= groundFriction;
            g.vz *= groundFriction;
            g.vy = 0;
            if (Math.hypot(g.vx, g.vz) < 0.18) {
              g.vx = g.vz = 0;
              g.rolling = false;
              g.stuck = true;
            }
            continue;
          }
          g.vy -= modGravity(TACTICAL_GRAVITY, settings) * st;
          const nx = px + g.vx * st,
            ny = py + g.vy * st,
            nz = pz + g.vz * st;
          const actorHit = this.findThrowableActorHit(g, px, py, pz, nx, ny, nz, stepAt),
            worldT = this.room.world.serverCollision.segmentFirstWorldHitT(px, py, pz, nx, ny, nz, g.radius);
          if (actorHit && (worldT == null || actorHit.t < worldT - 0.0001)) {
            this.resolveThrowableActorHit(g, actorHit, px, py, pz, nx, ny, nz, stepAt);
            continue;
          }
          g.x = nx;
          g.y = ny;
          g.z = nz;
          const groundY = this.room.world.geometry.terrainHeight(nx, nz) + Math.max(0.08, g.radius || 0.1),
            hitGround = ny <= groundY,
            hitObj =
              !hitGround &&
              this.room.world.serverCollision.segmentHitsObstacle(px, py, pz, nx, ny, nz, g.radius);
          if (!hitGround && !hitObj) continue;
          if (g.kind === 'sticky') {
            g.x = px;
            g.y = Math.max(
              py,
              this.room.world.geometry.terrainHeight(px, pz) + Math.max(0.08, g.radius || 0.1),
            );
            g.z = pz;
            g.vx = g.vy = g.vz = 0;
            g.stuck = true;
            g.rolling = false;
          } else if (hitGround) {
            // Preserve horizontal direction on a ground contact. High-energy
            // impacts bounce; low-energy impacts transition naturally to roll.
            const impact = Math.abs(g.vy),
              horizontal = Math.hypot(g.vx, g.vz);
            g.x = nx;
            g.y = this.room.world.geometry.terrainHeight(nx, nz) + Math.max(0.08, g.radius || 0.1);
            g.z = nz;
            g.vx *= 0.76;
            g.vz *= 0.76;
            if (impact > 2.15) {
              g.vy = impact * 0.29;
              g.rolling = false;
            } else {
              g.vy = 0;
              g.rolling = horizontal > 0.24;
              if (!g.rolling) {
                g.vx = g.vz = 0;
                g.stuck = true;
              }
            }
          } else {
            // Reflect only the component that met a wall/solid rather than
            // reversing the entire throw direction on every contact.
            g.x = px;
            g.y = py;
            g.z = pz;
            const hitX = this.room.world.serverCollision.segmentHitsObstacle(px, py, pz, nx, ny, pz, g.radius),
              hitZ = this.room.world.serverCollision.segmentHitsObstacle(px, py, pz, px, ny, nz, g.radius),
              ambiguous = !hitX && !hitZ;
            if (hitX || ambiguous) g.vx = -g.vx * 0.38;
            if (hitZ || ambiguous) g.vz = -g.vz * 0.38;
            g.vy *= 0.58;
            if (Math.abs(g.vy) < 0.55 && Math.hypot(g.vx, g.vz) < 0.35) {
              g.vx = g.vy = g.vz = 0;
              g.stuck = true;
              g.rolling = false;
            }
          }
          this.room.replication.broadcast({
            t: 'throwableImpact',
            id: g.id,
            kind: g.kind,
            x: g.x,
            y: g.y,
            z: g.z,
            vx: g.vx,
            vy: g.vy,
            vz: g.vz,
            stuck: g.stuck,
            rolling: !!g.rolling,
            at: now,
          });
        }
      }
      if (now - g.lastBroadcast >= THROWABLE_BROADCAST_MS) {
        g.lastBroadcast = now;
        this.room.replication.broadcast({
          t: 'throwableState',
          id: g.id,
          x: g.x,
          y: g.y,
          z: g.z,
          vx: g.vx,
          vy: g.vy,
          vz: g.vz,
          stuck: g.stuck,
          rolling: !!g.rolling,
          at: now,
        });
      }
      if (now >= g.fuseAt) {
        if (g.kind === 'flash') this.detonateFlash(g, now);
        else if (g.kind === 'smoke') this.detonateSmoke(g, now);
        else if (!detonateTacticalPulse(this.room, g, now)) this.explodeThrowable(g, now, settings);
        this.room.throwables.delete(id);
        this.room.replication.broadcast({
          t: 'throwableEnd',
          id: g.id,
        });
      }
    }
  }
  findActorState(id) {
    for (const socket of this.room.ctx.getWebSockets()) {
      const p = socket.deserializeAttachment() || {};
      if (p.clientId === id && !p.replaced) return p;
    }
    return this.room.bots.find((b) => b.id === id) || null;
  }
  findThrowableActorHit(g, x1, y1, z1, x2, y2, z2, at) {
    let best = null;
    const consider = (actor, id, team) => {
      if (!id || actor?.hp <= 0) return;
      // Ignore the thrower only while the equipment is leaving the hand/body.
      // It may collide with the owner normally if it bounces back later.
      if (id === g.ownerId && at - g.born < 260) return;
      if (id === g.lastActorHitId && at - g.lastActorHitAt < 85) return;
      const hit = this.room.world.serverCollision.projectileSegmentHitZone(
        actor,
        x1,
        y1,
        z1,
        x2,
        y2,
        z2,
        g.radius,
      );
      if (hit && (best == null || hit.t < best.t))
        best = {
          actor,
          id,
          team,
          t: hit.t,
        };
    };
    for (const socket of this.room.ctx.getWebSockets()) {
      const p = socket.deserializeAttachment() || {};
      if (!p.clientId || p.replaced) continue;
      consider(p, p.clientId, p.team);
    }
    for (const b of this.room.bots) consider(b, b.id, b.team);
    return best;
  }
  resolveThrowableActorHit(g, hit, x1, y1, z1, x2, y2, z2, at) {
    const t = clamp(finiteNumber(hit?.t, 0), 0, 1),
      cx = x1 + (x2 - x1) * t,
      cy = y1 + (y2 - y1) * t,
      cz = z1 + (z2 - z1) * t;
    const friendly = combatantsAreFriendly(
      matchMode(this.room.metaCache?.match),
      g.ownerId,
      g.ownerTeam,
      hit.id,
      hit.team,
    );
    if (g.kind === 'sticky' && hit.id !== g.ownerId && !friendly) {
      g.stuck = true;
      g.stuckTo = hit.id;
      g.x = hit.actor.x;
      g.y = hit.actor.y + 1.0;
      g.z = hit.actor.z;
      g.vx = g.vy = g.vz = 0;
      g.rolling = false;
    } else {
      const centerY =
        finiteNumber(hit.actor?.y, 0) + (hit.actor?.crouched ? CROUCH_HEIGHT * 0.52 : PLAYER_HEIGHT * 0.52);
      let nx = cx - finiteNumber(hit.actor?.x, 0),
        ny = cy - centerY,
        nz = cz - finiteNumber(hit.actor?.z, 0),
        nl = Math.hypot(nx, ny, nz);
      if (nl < 0.001) {
        const vl = Math.hypot(g.vx, g.vy, g.vz) || 1;
        nx = -g.vx / vl;
        ny = -g.vy / vl;
        nz = -g.vz / vl;
        nl = 1;
      } else {
        nx /= nl;
        ny /= nl;
        nz /= nl;
      }
      const dot = g.vx * nx + g.vy * ny + g.vz * nz,
        restitution = 0.34;
      if (dot < 0) {
        g.vx -= (1 + restitution) * dot * nx;
        g.vy -= (1 + restitution) * dot * ny;
        g.vz -= (1 + restitution) * dot * nz;
      }
      g.vx *= 0.76;
      g.vy *= 0.76;
      g.vz *= 0.76;
      g.x = cx + nx * 0.07;
      g.y = cy + ny * 0.07;
      g.z = cz + nz * 0.07;
      g.rolling = false;
    }
    g.lastActorHitId = hit.id;
    g.lastActorHitAt = at;
    this.room.replication.broadcast({
      t: 'throwableImpact',
      id: g.id,
      kind: g.kind,
      x: g.x,
      y: g.y,
      z: g.z,
      vx: g.vx,
      vy: g.vy,
      vz: g.vz,
      stuck: g.stuck,
      rolling: !!g.rolling,
      at,
    });
  }
  detonateFlash(g, now) {
    const radius = FLASH_RADIUS;
    this.room.replication.broadcast({
      t: 'flashDetonate',
      id: g.id,
      x: g.x,
      y: g.y,
      z: g.z,
      radius,
      at: now,
    });
    for (const socket of this.room.ctx.getWebSockets()) {
      const p = socket.deserializeAttachment() || {};
      if (!p.clientId || p.replaced || p.hp <= 0) continue;
      const ex = p.x,
        ey = p.y + PLAYER_HEIGHT * 0.75,
        ez = p.z,
        dx = g.x - ex,
        dy = g.y - ey,
        dz = g.z - ez,
        dist = Math.hypot(dx, dy, dz);
      if (dist > radius) continue;
      if (!this.room.world.serverCollision.blastHasLineOfSight(g.x, g.y, g.z, ex, ey, ez)) continue;
      const cp = Math.cos(p.pitch || 0),
        fx = -Math.sin(p.yaw || 0) * cp,
        fy = Math.sin(p.pitch || 0),
        fz = -Math.cos(p.yaw || 0) * cp,
        n = dist || 1,
        dot = (fx * dx + fy * dy + fz * dz) / n,
        front = 0.12 + 0.88 * Math.max(0, (dot + 1) / 2),
        power = clamp((1 - dist / radius) * front, 0, 1);
      if (power < 0.035) continue;
      const durationMs = Math.round(650 + power * 2850),
        existingPower = activeFlashPower(p, now);
      if (power >= existingPower) {
        p.flashPower = power;
        p.flashDurationMs = durationMs;
        p.flashUntil = now + durationMs;
      } else p.flashUntil = Math.max(finiteNumber(p.flashUntil, 0), now + durationMs);
      p.ads = false;
      socket.serializeAttachment(p);
      sendJson(socket, {
        t: 'flashEffect',
        power,
        durationMs,
      });
    }
    for (const b of this.room.bots) {
      if (b.hp <= 0) continue;
      const dx = b.x - g.x,
        dy = b.y + 1.05 - g.y,
        dz = b.z - g.z,
        dist = Math.hypot(dx, dy, dz);
      if (
        dist > radius ||
        !this.room.world.serverCollision.blastHasLineOfSight(g.x, g.y, g.z, b.x, b.y + 1.05, b.z)
      )
        continue;
      const power = clamp(1 - dist / radius, 0, 1);
      if (power < 0.05) continue;
      b.flashUntil = Math.max(finiteNumber(b.flashUntil, 0), now + 550 + power * 2600);
      b.flashSpin = (Math.random() < 0.5 ? -1 : 1) * (1.5 + Math.random() * 2.5);
    }
  }
  detonateSmoke(g, now) {
    const cloud = {
      id: g.id,
      x: g.x,
      y: g.y + 0.65,
      z: g.z,
      radius: SMOKE_RADIUS,
      bornAt: now,
      expiresAt: now + SMOKE_DURATION_MS,
    };
    this.room.smokeClouds.set(g.id, cloud);
    this.room.replication.broadcast({
      t: 'smokeDetonate',
      ...cloud,
    });
  }
  blastDamage(maxDamage, distance, radius, edgeScale = 0.18, innerScale = 0.3) {
    const max = Math.max(1, finiteNumber(maxDamage, 1)),
      r = Math.max(0.1, finiteNumber(radius, 0.1)),
      d = Math.max(0, finiteNumber(distance, 0));
    if (d >= r) return Math.max(1, Math.round(max * Math.max(0.05, edgeScale)));
    const inner = r * Math.max(0, Math.min(0.8, innerScale));
    if (d <= inner) return Math.round(max);
    const t = clamp((d - inner) / Math.max(0.001, r - inner), 0, 1),
      scale = 1 - (1 - Math.max(0.05, edgeScale)) * t;
    return Math.max(1, Math.round(max * scale));
  }
  explodeThrowable(g, now, settings) {
    const frag = g.kind === 'frag',
      radius = frag ? FRAG_RADIUS : STICKY_RADIUS,
      maxDamage = frag ? FRAG_MAX_DAMAGE : STICKY_MAX_DAMAGE,
      weapon = frag ? 'frag' : 'sticky';
    breakDetailsNear(this.room,g,radius,now);
    this.room.damage?.splashShadows?.(g,radius,maxDamage,now);
    for (const socket of this.room.ctx.getWebSockets()) {
      const p = socket.deserializeAttachment() || {};
      if (!p.clientId || p.replaced || p.hp <= 0) continue;
      const self = p.clientId === g.ownerId;
      if (
        !self &&
        combatantsAreFriendly(matchMode(this.room.metaCache?.match), g.ownerId, g.ownerTeam, p.clientId, p.team)
      )
        continue;
      const dx = p.x - g.x,
        dz = p.z - g.z,
        d = Math.hypot(dx, p.y + 1 - g.y, dz);
      if (d > radius || !this.room.world.serverCollision.blastHasLineOfSight(g.x, g.y, g.z, p.x, p.y + 1, p.z))
        continue;
      let damage = this.blastDamage(maxDamage, d, radius, frag ? 0.2 : 0.18, frag ? 0.3 : 0.32);
      if (self) damage = Math.round(damage * (frag ? 0.68 : 0.72));
      const n = Math.hypot(dx, dz) || 1,
        force = 0.28 + 0.72 * Math.sqrt(clamp(damage / maxDamage, 0, 1));
      this.room.damage.damageHuman(
        socket,
        p,
        g.ownerId,
        damage,
        weapon,
        {
          x: (dx / n) * 5.4 * force,
          z: (dz / n) * 5.4 * force,
          y: 1.1 + 2.4 * force,
        },
        now,
        g.id,
        settings,
        {
          distance: d,
          blast: true,
          source: {
            x: g.x,
            y: g.y,
            z: g.z,
          },
          sourceTeam: g.ownerTeam,
          infectionSource: false,
        },
      );
    }
    for (const b of this.room.bots) {
      if (
        b.hp <= 0 ||
        b.id === g.ownerId ||
        combatantsAreFriendly(matchMode(this.room.metaCache?.match), g.ownerId, g.ownerTeam, b.id, b.team)
      )
        continue;
      const dx = b.x - g.x,
        dz = b.z - g.z,
        d = Math.hypot(dx, b.y + 1 - g.y, dz);
      if (d > radius || !this.room.world.serverCollision.blastHasLineOfSight(g.x, g.y, g.z, b.x, b.y + 1, b.z))
        continue;
      const damage = this.blastDamage(maxDamage, d, radius, frag ? 0.2 : 0.18, frag ? 0.3 : 0.32),
        n = Math.hypot(dx, dz) || 1,
        force = 0.28 + 0.72 * Math.sqrt(clamp(damage / maxDamage, 0, 1));
      this.room.damage.damageBot(
        b,
        g.ownerId,
        damage,
        weapon,
        {
          x: (dx / n) * 5.4 * force,
          z: (dz / n) * 5.4 * force,
          y: 1.1 + 2.4 * force,
        },
        now,
        g.id,
        settings,
        {
          distance: d,
          blast: true,
          source: {
            x: g.x,
            y: g.y,
            z: g.z,
          },
          sourceTeam: g.ownerTeam,
          infectionSource: false,
        },
      );
    }
    this.room.spawns.noteExplosion(
      {
        x: g.x,
        z: g.z,
        team: g.ownerTeam,
        id: g.id,
        kind: weapon,
      },
      now,
    );
    this.room.replication.broadcast({
      t: 'explosion',
      id: g.id,
      x: g.x,
      y: g.y,
      z: g.z,
      kind: weapon,
      radius,
      at: now,
    });
  }
  // Environmental game effect, with the same team rules and cover checks as the rest of the game.
  vehicleBurst(blast,source,now){
    const settings=this.room.metaCache?.settings;
    if(!settings)return;
    const c=this.room.world.serverCollision;
    const apply=(a,socket)=>{
      if(!a||a.hp<=0||a.replaced||combatantsAreFriendly(matchMode(this.room.metaCache?.match),source.ownerId,source.ownerTeam,a.clientId||a.id,a.team))return;
      const d=Math.hypot(a.x-blast.x,a.y+1-blast.y,a.z-blast.z);
      if(d>blast.radius)return;
      const target={x:a.x,y:a.y+1,z:a.z};
      if(c.vehicleEffectVisible?!c.vehicleEffectVisible(blast,target,blast.edibleId):!c.blastHasLineOfSight(blast.x,blast.y,blast.z,target.x,target.y,target.z))return;
      const damage=Math.round(90*(1-d/blast.radius));
      const meta={distance:d,blast:true,source:blast,sourceTeam:source.ownerTeam};
      if(socket)this.room.damage.damageHuman(socket,a,source.ownerId,damage,'vehicle',{x:0,y:0,z:0},now,blast.id,settings,meta);
      else this.room.damage.damageBot(a,source.ownerId,damage,'vehicle',{x:0,y:0,z:0},now,blast.id,settings,meta);
    };
    for(const socket of this.room.ctx.getWebSockets()){const a=socket.deserializeAttachment();if(a?.clientId)apply(a,socket);}
    for(const a of this.room.bots)apply(a,null);
  }
  explodeProjectile(bullet, now, settings) {
    const radius = Math.max(0.1, finiteNumber(bullet.explosionRadius, 0)),
      maxDamage = Math.max(1, finiteNumber(bullet.explosionDamage, 0));
    if (radius <= 0.1) return;
    breakDetailsNear(this.room,bullet,radius,now);
    this.room.damage?.splashShadows?.(bullet,radius,maxDamage,now);
    const apply = (target, socket = null, isBot = false) => {
      if (!target || target.hp <= 0) return;
      const targetId = target.clientId || target.id,
        self = targetId === bullet.ownerId;
      if (
        !self &&
        combatantsAreFriendly(
          matchMode(this.room.metaCache?.match),
          bullet.ownerId,
          bullet.ownerTeam,
          targetId,
          target.team,
        )
      )
        return;
      const tx = target.x,
        ty = target.y + 1,
        tz = target.z,
        dx = tx - bullet.x,
        dy = ty - bullet.y,
        dz = tz - bullet.z,
        d = Math.hypot(dx, dy, dz);
      if (
        d > radius ||
        !this.room.world.serverCollision.blastHasLineOfSight(bullet.x, bullet.y, bullet.z, tx, ty, tz)
      )
        return;
      let damage = this.blastDamage(
        maxDamage,
        d,
        radius,
        bullet.weapon === 'rpg' ? 0.22 : 0.2,
        bullet.weapon === 'rpg' ? 0.34 : 0.3,
      );
      if (self) damage = Math.round(damage * 0.65);
      const horizontal = Math.hypot(dx, dz) || 1,
        force = 0.28 + 0.72 * Math.sqrt(clamp(damage / maxDamage, 0, 1)),
        knockback = {
          x: (dx / horizontal) * 6.2 * force,
          z: (dz / horizontal) * 6.2 * force,
          y: 1.15 + 2.65 * force,
        };
      if (isBot)
        this.room.damage.damageBot(
          target,
          bullet.ownerId,
          damage,
          bullet.weapon,
          knockback,
          now,
          bullet.id,
          settings,
          {
            distance: d,
            blast: true,
            source: {
              x: bullet.x,
              y: bullet.y,
              z: bullet.z,
            },
            sourceTeam: bullet.ownerTeam,
            infectionSource: bullet.infectionSource,
          },
        );
      else
        this.room.damage.damageHuman(
          socket,
          target,
          bullet.ownerId,
          damage,
          bullet.weapon,
          knockback,
          now,
          bullet.id,
          settings,
          {
            distance: d,
            blast: true,
            source: {
              x: bullet.x,
              y: bullet.y,
              z: bullet.z,
            },
            sourceTeam: bullet.ownerTeam,
            infectionSource: bullet.infectionSource,
          },
        );
    };
    for (const socket of this.room.ctx.getWebSockets()) {
      const p = socket.deserializeAttachment() || {};
      if (!p.clientId || p.replaced) continue;
      apply(p, socket, false);
    }
    for (const bot of this.room.bots) apply(bot, null, true);
    this.room.spawns.noteExplosion(
      {
        x: bullet.x,
        z: bullet.z,
        team: bullet.ownerTeam,
        id: bullet.id,
        kind: bullet.weapon,
      },
      now,
    );
    this.room.replication.broadcast({
      t: 'explosion',
      id: bullet.id,
      x: bullet.x,
      y: bullet.y,
      z: bullet.z,
      kind: bullet.weapon,
      radius,
      at: now,
    });
  }
  applyRpgWander(bullet, at) {
    if (bullet?.weapon !== 'rpg' || !(bullet.rpgBaseSpeed > 0)) return;
    const age = Math.max(0, (at - bullet.born) / 1000),
      ramp = clamp((age - 0.08) / 0.32, 0, 1),
      phase = finiteNumber(bullet.rpgWanderPhase, 0);
    // Very small motor/fin wander, intentionally below the weapon's accuracy
    // cone. The rocket visibly hunts a little in flight without turning into
    // random bloom or disconnecting the reticle from the shot.
    const yawOffset =
        ramp * (Math.sin(age * 5.7 + phase) * 0.0062 + Math.sin(age * 2.4 + phase * 1.61) * 0.0023),
      pitchOffset = ramp * (Math.sin(age * 4.4 + phase * 0.73) * 0.0027);
    const yaw = finiteNumber(bullet.rpgBaseYaw, 0) + yawOffset,
      pitch = clamp(finiteNumber(bullet.rpgBasePitch, 0) + pitchOffset, -1.35, 1.35),
      cp = Math.cos(pitch),
      speed = bullet.rpgBaseSpeed;
    bullet.vx = -Math.sin(yaw) * cp * speed;
    bullet.vy = Math.sin(pitch) * speed;
    bullet.vz = -Math.cos(yaw) * cp * speed;
  }
}
