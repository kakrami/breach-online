import { KILLSTREAK_SPECS, normalizeKillstreak } from '../game-config.js';
import { normalizeTeam } from '../team-model.js';
import {
  matchMode,
  combatantsAreFriendly,
  killstreakState,
  normalizeKillstreakList,
  actorIsOutdoors,
  rectDistance2D,
  structureRoofY,
} from '../core/rules.js';
import { finiteNumber, clamp } from '../core/math.js';
import { sendJson } from '../core/http.js';
export class RewardsService {
  constructor(room) {
    this.room = room;
  }
  mutableCombatant(id) {
    for (const socket of this.room.ctx.getWebSockets()) {
      const actor = socket.deserializeAttachment() || {};
      if (actor.clientId === id && !actor.replaced)
        return {
          actor,
          socket,
          isBot: false,
        };
    }
    const actor = this.room.bots.find((bot) => bot.id === id);
    return actor
      ? {
          actor,
          socket: null,
          isBot: true,
        }
      : null;
  }
  killstreakEnemies(ownerId, ownerTeam, now = Date.now()) {
    const mode = matchMode(this.room.metaCache?.match),
      out = [];
    for (const socket of this.room.ctx.getWebSockets()) {
      const actor = socket.deserializeAttachment() || {},
        id = actor.clientId;
      if (
        !id ||
        actor.replaced ||
        id === ownerId ||
        actor.hp <= 0 ||
        now < finiteNumber(actor.wastedUntil, 0) ||
        now < finiteNumber(actor.spawnProtectedUntil, 0) ||
        actor.godMode ||
        combatantsAreFriendly(mode, ownerId, ownerTeam, id, actor.team)
      )
        continue;
      out.push({
        actor,
        socket,
        isBot: false,
        id,
      });
    }
    for (const actor of this.room.bots) {
      const id = actor.id;
      if (
        !id ||
        id === ownerId ||
        actor.hp <= 0 ||
        now < finiteNumber(actor.wastedUntil, 0) ||
        now < finiteNumber(actor.spawnProtectedUntil, 0) ||
        combatantsAreFriendly(mode, ownerId, ownerTeam, id, actor.team)
      )
        continue;
      out.push({
        actor,
        socket: null,
        isBot: true,
        id,
      });
    }
    return out;
  }
  sendKillstreakState(socket, player, extra = {}) {
    sendJson(socket, {
      t: 'killstreakState',
      ...killstreakState(player),
      ...extra,
    });
  }
  activateKillstreak(socket, player, kind, now, target = {}) {
    const id = normalizeKillstreak(kind),
      spec = KILLSTREAK_SPECS[id];
    if (!spec) return false;
    if (
      (id === 'earthquake' || id === 'solarnuke') &&
      this.room.killstreakEffects.some((effect) => effect.kind === id && now < effect.endsAt)
    )
      return false;
    const available = normalizeKillstreakList(player.killstreakAvailable),
      index = available.indexOf(id);
    if (index < 0) return false;
    const mapLimit = Math.max(
      8,
      finiteNumber(
        this.room.world.geometry.MINIMAP_LIMIT,
        this.room.world.geometry.ARENA_LIMIT || this.room.world.geometry.ARENA_LIMIT,
      ),
    );
    let x = 0,
      z = 0;
    if (spec.targeted) {
      x = clamp(finiteNumber(target.x, NaN), -mapLimit, mapLimit);
      z = clamp(finiteNumber(target.z, NaN), -mapLimit, mapLimit);
      if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
    }
    available.splice(index, 1);
    player.killstreakAvailable = available;
    socket.serializeAttachment(player);
    this.sendKillstreakState(socket, player, {
      used: id,
    });
    const effectId = crypto.randomUUID().replace(/-/g, '').slice(0, 12),
      base = {
        id: effectId,
        kind: id,
        ownerId: player.clientId,
        ownerTeam: normalizeTeam(player.team),
        startedAt: now,
      };
    if (id === 'ufo')
      this.room.killstreakEffects.push({
        ...base,
        endsAt: now + 7600,
        nextAt: now + 650,
        maxVictims: 3,
        victims: [],
        abductions: [],
      });
    else if (id === 'lightning')
      this.room.killstreakEffects.push({
        ...base,
        endsAt: now + 5200,
        nextAt: now + 320,
        strikes: 0,
        maxStrikes: 7,
      });
    else if (id === 'asteroids') {
      const impacts = [];
      for (let i = 0; i < 8; i++) {
        const angle = Math.random() * Math.PI * 2,
          radius = Math.sqrt(Math.random()) * 11,
          ix = clamp(x + Math.cos(angle) * radius, -mapLimit, mapLimit),
          iz = clamp(z + Math.sin(angle) * radius, -mapLimit, mapLimit),
          warnAt = now + 480 + i * 430;
        impacts.push({
          x: ix,
          z: iz,
          warnAt,
          impactAt: warnAt + 720,
          warned: false,
          done: false,
        });
      }
      this.room.killstreakEffects.push({
        ...base,
        x,
        z,
        endsAt: now + 5600,
        impacts,
      });
    } else if (id === 'earthquake') {
      const seed = Math.floor(Math.random() * 0x7fffffff);
      this.room.killstreakEffects.push({
        ...base,
        endsAt: now + 15000,
        nextAt: now + 140,
        pulses: 0,
        seed,
      });
    } else if (id === 'solarnuke') {
      this.room.killstreakEffects.push({
        ...base,
        endsAt: now + 15500,
        blastAt: now + 9000,
        blasted: false,
      });
    }
    const activeEffect = this.room.killstreakEffects[this.room.killstreakEffects.length - 1];
    this.room.replication.broadcast({
      t: 'killstreakFx',
      phase: 'start',
      kind: id,
      id: effectId,
      ownerId: player.clientId,
      ownerTeam: normalizeTeam(player.team),
      x,
      z,
      radius: Math.max(0, finiteNumber(activeEffect.radius, finiteNumber(spec.targetRadius, 0))),
      startedAt: now,
      endsAt: activeEffect.endsAt,
      blastAt: finiteNumber(activeEffect.blastAt, 0),
      seed: Math.floor(finiteNumber(activeEffect.seed, 0)),
    });
    return true;
  }
  killstreakStructures() {
    const buildings = (this.room.world.geometry.BUILDINGS || []).map((item) => ({
      ...item,
      streakStructure: 'building',
    }));
    const boxes = (this.room.world.geometry.STATIC_BOXES || [])
      .filter((item) => finiteNumber(item.h, 0) >= 2.35 && String(item.kind || '') !== 'boundary')
      .map((item) => ({
        ...item,
        streakStructure: 'structure',
      }));
    return [...buildings, ...boxes];
  }
  applyKillstreakArea(
    ownerId,
    ownerTeam,
    x,
    y,
    z,
    radius,
    maxDamage,
    weapon,
    now,
    settings,
    { lineOfSight = true } = {},
  ) {
    for (const entry of this.killstreakEnemies(ownerId, ownerTeam, now)) {
      const actor = entry.actor,
        tx = finiteNumber(actor.x, 0),
        ty = finiteNumber(actor.y, 0) + 1,
        tz = finiteNumber(actor.z, 0),
        dx = tx - x,
        dy = ty - y,
        dz = tz - z,
        d = Math.hypot(dx, dy, dz);
      if (d > radius) continue;
      if (lineOfSight && !this.room.world.serverCollision.blastHasLineOfSight(x, y, z, tx, ty, tz)) continue;
      const damage = this.room.effects.blastDamage(maxDamage, d, radius, 0.18, 0.28),
        horizontal = Math.hypot(dx, dz) || 1,
        force = 0.36 + 0.72 * Math.sqrt(clamp(damage / maxDamage, 0, 1)),
        knockback = {
          x: (dx / horizontal) * 7.2 * force,
          z: (dz / horizontal) * 7.2 * force,
          y: 2.0 + 3.6 * force,
        };
      if (entry.isBot)
        this.room.damage.damageBot(actor, ownerId, damage, weapon, knockback, now, '', settings, {
          distance: d,
          blast: true,
          source: {
            x,
            y,
            z,
          },
        });
      else
        this.room.damage.damageHuman(entry.socket, actor, ownerId, damage, weapon, knockback, now, '', settings, {
          distance: d,
          blast: true,
          source: {
            x,
            y,
            z,
          },
        });
    }
  }
  stepUfoKillstreak(effect, now, settings) {
    if (now >= effect.nextAt && effect.victims.length < effect.maxVictims) {
      const candidates = this.killstreakEnemies(effect.ownerId, effect.ownerTeam, now).filter(
        (entry) =>
          actorIsOutdoors(this.room.world, entry.actor) &&
          now >= finiteNumber(entry.actor.abductedUntil, 0) &&
          !effect.victims.includes(entry.id),
      );
      if (candidates.length) {
        const entry = candidates[Math.floor(Math.random() * candidates.length)],
          actor = entry.actor,
          killAt = now + 3200;
        actor.abductedUntil = killAt;
        actor.abductedBy = effect.ownerId;
        if (entry.socket) {
          entry.socket.serializeAttachment(actor);
          sendJson(entry.socket, {
            t: 'killstreakControl',
            kind: 'ufo',
            until: killAt,
          });
        }
        effect.victims.push(entry.id);
        effect.abductions.push({
          targetId: entry.id,
          killAt,
          done: false,
        });
        this.room.replication.broadcast({
          t: 'killstreakFx',
          phase: 'ufoAbduct',
          kind: 'ufo',
          id: effect.id,
          ownerId: effect.ownerId,
          targetId: entry.id,
          x: actor.x,
          y: actor.y,
          z: actor.z,
          startAt: now,
          killAt,
        });
      }
      effect.nextAt = now + 520;
    }
    for (const abduction of effect.abductions) {
      if (abduction.done || now < abduction.killAt) continue;
      abduction.done = true;
      const entry = this.mutableCombatant(abduction.targetId);
      if (!entry || entry.actor.hp <= 0) continue;
      entry.actor.abductedUntil = 0;
      entry.actor.abductedBy = '';
      if (entry.isBot)
        this.room.damage.damageBot(
          entry.actor,
          effect.ownerId,
          999,
          'ufo',
          {
            x: 0,
            z: 0,
            y: 8.5,
          },
          now,
          '',
          settings,
          {
            distance: 0,
            source: null,
          },
        );
      else
        this.room.damage.damageHuman(
          entry.socket,
          entry.actor,
          effect.ownerId,
          999,
          'ufo',
          {
            x: 0,
            z: 0,
            y: 8.5,
          },
          now,
          '',
          settings,
          {
            distance: 0,
            source: null,
          },
        );
    }
  }
  stepLightningKillstreak(effect, now, settings) {
    if (effect.strikes >= effect.maxStrikes || now < effect.nextAt) return;
    const structures = this.killstreakStructures();
    if (!structures.length) {
      effect.strikes = effect.maxStrikes;
      return;
    }
    const enemies = this.killstreakEnemies(effect.ownerId, effect.ownerTeam, now);
    let structure = null,
      target = null;
    if (enemies.length) {
      const scored = enemies
        .map((entry) => {
          let best = null,
            bestD = Infinity;
          for (const item of structures) {
            const d = rectDistance2D(entry.actor.x, entry.actor.z, item);
            if (d < bestD) {
              bestD = d;
              best = item;
            }
          }
          return {
            entry,
            structure: best,
            d: bestD,
          };
        })
        .sort((a, b) => a.d - b.d);
      const near = scored.filter((row) => row.d <= 7.5);
      const pick = (near.length ? near : scored).slice(0, Math.min(4, (near.length ? near : scored).length));
      if (pick.length) {
        const row = pick[Math.floor(Math.random() * pick.length)];
        structure = row.structure;
        target = row.entry.actor;
      }
    }
    if (!structure) structure = structures[Math.floor(Math.random() * structures.length)];
    const halfW = Math.max(0.2, finiteNumber(structure.w, 1) / 2),
      halfD = Math.max(0.2, finiteNumber(structure.d, 1) / 2),
      x = target
        ? clamp(finiteNumber(target.x, structure.x), structure.x - halfW, structure.x + halfW)
        : structure.x + (Math.random() - 0.5) * halfW * 1.5,
      z = target
        ? clamp(finiteNumber(target.z, structure.z), structure.z - halfD, structure.z + halfD)
        : structure.z + (Math.random() - 0.5) * halfD * 1.5,
      y = structureRoofY(this.room.world, structure) + 0.12,
      radius = 6.6;
    this.room.replication.broadcast({
      t: 'killstreakFx',
      phase: 'lightningStrike',
      kind: 'lightning',
      id: effect.id,
      ownerId: effect.ownerId,
      x,
      y,
      z,
      radius,
      at: now,
      structureX: structure.x,
      structureZ: structure.z,
      structureW: structure.w,
      structureD: structure.d,
      structureRoofY: y,
      structureKind: structure.streakStructure || 'structure',
    });
    for (const entry of this.killstreakEnemies(effect.ownerId, effect.ownerTeam, now)) {
      const actor = entry.actor,
        boltD = Math.hypot(finiteNumber(actor.x, 0) - x, finiteNumber(actor.z, 0) - z),
        structureD = rectDistance2D(actor.x, actor.z, structure),
        d = Math.min(boltD, structureD);
      if (d > radius) continue;
      const damage = this.room.effects.blastDamage(150, d, radius, 0.24, 0.36),
        dx = finiteNumber(actor.x, 0) - x,
        dz = finiteNumber(actor.z, 0) - z,
        horizontal = Math.hypot(dx, dz) || 1,
        force = 0.34 + 0.68 * Math.sqrt(clamp(damage / 150, 0, 1)),
        knockback = {
          x: (dx / horizontal) * 5.8 * force,
          z: (dz / horizontal) * 5.8 * force,
          y: 2.4 + 3.2 * force,
        };
      if (entry.isBot)
        this.room.damage.damageBot(actor, effect.ownerId, damage, 'lightning', knockback, now, '', settings, {
          distance: d,
          blast: true,
          source: {
            x,
            y,
            z,
          },
        });
      else
        this.room.damage.damageHuman(
          entry.socket,
          actor,
          effect.ownerId,
          damage,
          'lightning',
          knockback,
          now,
          '',
          settings,
          {
            distance: d,
            blast: true,
            source: {
              x,
              y,
              z,
            },
          },
        );
    }
    this.room.spawns.noteExplosion(
      {
        x,
        z,
        team: effect.ownerTeam,
        id: effect.id,
        kind: 'lightning',
      },
      now,
    );
    effect.strikes++;
    effect.nextAt = now + 650 + Math.floor(Math.random() * 190);
  }
  stepAsteroidKillstreak(effect, now, settings) {
    for (const impact of effect.impacts) {
      if (!impact.warned && now >= impact.warnAt) {
        impact.warned = true;
        const y = this.room.world.geometry.worldSupportHeight(impact.x, impact.z, 1000, false, 0.05);
        this.room.replication.broadcast({
          t: 'killstreakFx',
          phase: 'asteroidIncoming',
          kind: 'asteroids',
          id: effect.id,
          ownerId: effect.ownerId,
          x: impact.x,
          y,
          z: impact.z,
          impactAt: impact.impactAt,
          radius: 8.2,
        });
      }
      if (impact.done || now < impact.impactAt) continue;
      impact.done = true;
      const y = this.room.world.geometry.worldSupportHeight(impact.x, impact.z, 1000, false, 0.05) + 0.15,
        radius = 8.2;
      this.applyKillstreakArea(
        effect.ownerId,
        effect.ownerTeam,
        impact.x,
        y,
        impact.z,
        radius,
        155,
        'asteroids',
        now,
        settings,
        {
          lineOfSight: true,
        },
      );
      this.room.spawns.noteExplosion(
        {
          x: impact.x,
          z: impact.z,
          team: effect.ownerTeam,
          id: effect.id,
          kind: 'asteroids',
        },
        now,
      );
      this.room.replication.broadcast({
        t: 'killstreakFx',
        phase: 'asteroidImpact',
        kind: 'asteroids',
        id: effect.id,
        ownerId: effect.ownerId,
        x: impact.x,
        y,
        z: impact.z,
        radius,
        at: now,
      });
    }
  }
  stepEarthquakeKillstreak(effect, now) {
    if (now < effect.nextAt) return;
    const phase = 1.02 + 0.24 * Math.sin(effect.pulses * 1.73 + (effect.seed % 97) * 0.11),
      angle = (effect.seed % 6283) / 1000 + effect.pulses * 1.91,
      strength = Math.max(0.82, phase),
      pushMagnitude = 1.72,
      pushX = Math.cos(angle) * pushMagnitude * strength,
      pushZ = Math.sin(angle) * pushMagnitude * strength;
    for (const entry of this.killstreakEnemies(effect.ownerId, effect.ownerTeam, now)) {
      const actor = entry.actor;
      actor.knockVelocityX = clamp(finiteNumber(actor.knockVelocityX, 0) + pushX, -7.5, 7.5);
      actor.knockVelocityZ = clamp(finiteNumber(actor.knockVelocityZ, 0) + pushZ, -7.5, 7.5);
      if (entry.socket) {
        entry.socket.serializeAttachment(actor);
        sendJson(entry.socket, {
          t: 'killstreakControl',
          kind: 'earthquake',
          until: Math.min(effect.endsAt, now + 760),
          seed: effect.seed,
          pushX,
          pushZ,
          strength,
        });
      }
    }
    effect.pulses++;
    effect.nextAt = now + 390;
  }
  stepSolarNukeKillstreak(effect, now, settings) {
    if (effect.blasted || now < effect.blastAt) return;
    effect.blasted = true;
    for (const entry of this.killstreakEnemies(effect.ownerId, effect.ownerTeam, now)) {
      const actor = entry.actor,
        dx = finiteNumber(actor.x, 0),
        dz = finiteNumber(actor.z, 0),
        horizontal = Math.hypot(dx, dz) || 1,
        knockback = {
          x: (dx / horizontal) * 7.5,
          z: (dz / horizontal) * 7.5,
          y: 7.8,
        };
      if (entry.isBot)
        this.room.damage.damageBot(actor, effect.ownerId, 999, 'solarnuke', knockback, now, '', settings, {
          distance: 0,
          blast: true,
          source: null,
        });
      else
        this.room.damage.damageHuman(
          entry.socket,
          actor,
          effect.ownerId,
          999,
          'solarnuke',
          knockback,
          now,
          '',
          settings,
          {
            distance: 0,
            blast: true,
            source: null,
          },
        );
    }
    this.room.replication.broadcast({
      t: 'killstreakFx',
      phase: 'solarBlast',
      kind: 'solarnuke',
      id: effect.id,
      ownerId: effect.ownerId,
      ownerTeam: effect.ownerTeam,
      at: now,
    });
  }
  stepKillstreaks(now, settings) {
    for (let i = this.room.killstreakEffects.length - 1; i >= 0; i--) {
      const effect = this.room.killstreakEffects[i];
      if (effect.kind === 'ufo') this.stepUfoKillstreak(effect, now, settings);
      else if (effect.kind === 'lightning') this.stepLightningKillstreak(effect, now, settings);
      else if (effect.kind === 'asteroids') this.stepAsteroidKillstreak(effect, now, settings);
      else if (effect.kind === 'earthquake') this.stepEarthquakeKillstreak(effect, now);
      else if (effect.kind === 'solarnuke') this.stepSolarNukeKillstreak(effect, now, settings);
      const complete =
        effect.kind === 'ufo'
          ? now >= effect.endsAt && effect.abductions.every((item) => item.done)
          : effect.kind === 'lightning'
            ? effect.strikes >= effect.maxStrikes || now >= effect.endsAt
            : effect.kind === 'asteroids'
              ? effect.impacts.every((item) => item.done) || now >= effect.endsAt + 1000
              : now >= effect.endsAt;
      if (complete) {
        this.room.replication.broadcast({
          t: 'killstreakFx',
          phase: 'end',
          kind: effect.kind,
          id: effect.id,
          ownerId: effect.ownerId,
          at: now,
        });
        this.room.killstreakEffects.splice(i, 1);
      }
    }
  }
}
