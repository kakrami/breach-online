import { KILLSTREAK_SPECS, normalizeKillstreak } from '../game-config.js';
import { normalizeTeam } from '../team-model.js';
import {
  matchMode,
  matchUsesTeams,
  combatantsAreFriendly,
  killstreakState,
  normalizeKillstreakList,
  actorIsOutdoors,
  rectDistance2D,
  structureRoofY,
} from '../core/rules.js';
import { finiteNumber, clamp } from '../core/math.js';
import { sendJson } from '../core/http.js';
import { freshAmmo, freshEquipment, actorPrimaryWeapon, safeSecondaryWeapon } from '../core/inventory.js';
import { sendLoadout } from '../core/snapshots.js';
const RESUPPLY_RADIUS = 14;
const RESUPPLY_DURATION_MS = 12000;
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
  // A private team/owner-scoped entitlement, with no combat or world effect.
  reconSnapshot(player, now = Date.now()) {
    const match = this.room.metaCache?.match;
    if (!player?.clientId || player.replaced || match?.status !== 'active') return null;
    const teamBased = matchUsesTeams(match);
    const eligible = (effect) =>
      effect.kind === 'recon' &&
      effect.session === match.sessionId &&
      effect.wave === (match.wave || 0) &&
      now < effect.endsAt &&
      (effect.ownerId === player.clientId ||
        (teamBased && normalizeTeam(player.team) === effect.ownerTeam));
    const effect = this.room.killstreakEffects.filter(eligible).sort((a, b) => b.endsAt - a.endsAt)[0];
    return effect
      ? {
          session: effect.session,
          wave: effect.wave,
          ownerTeam: effect.ownerTeam,
          ownerId: effect.ownerId,
          endsAt: effect.endsAt,
        }
      : null;
  }
  resupplySnapshot(player, now = Date.now()) {
    const match = this.room.metaCache?.match;
    if (!player?.clientId || player.replaced || match?.status !== 'active') return [];
    const mode = matchMode(match);
    return this.room.killstreakEffects.filter(effect =>
      effect.kind === 'resupply' && now < effect.endsAt &&
      effect.session === match.sessionId && effect.wave === (match.wave || 0) &&
      (effect.ownerId === player.clientId ||
        combatantsAreFriendly(mode, effect.ownerId, effect.ownerTeam, player.clientId, player.team)),
    ).map(effect => ({
      t: 'killstreakFx', phase: 'start', kind: 'resupply', id: effect.id,
      ownerId: effect.ownerId, ownerTeam: effect.ownerTeam,
      x: effect.x, y: effect.y, z: effect.z, radius: effect.radius,
      startedAt: effect.startedAt, endsAt: effect.endsAt,
      claimedLocally: effect.claimed.has(player.clientId), quiet: true,
    }));
  }
  activateKillstreak(socket, player, kind, now, target = {}) {
    const id = normalizeKillstreak(kind),
      spec = KILLSTREAK_SPECS[id];
    if (!spec || matchMode(this.room.metaCache?.match) === 'infection') return false;
    if (
      (id === 'earthquake' || id === 'solarnuke') &&
      this.room.killstreakEffects.some((effect) => effect.kind === id && now < effect.endsAt)
    )
      return false;
    const available = normalizeKillstreakList(player.killstreakAvailable, { unique: true }),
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
    if (id === 'recon') {
      const match = this.room.metaCache?.match;
      const effect = {
        ...base,
        session: match?.sessionId,
        wave: match?.wave || 0,
        endsAt: now + 8000,
      };
      this.room.killstreakEffects.push(effect);
      for (const recipient of this.room.ctx.getWebSockets()) {
        const recon = this.reconSnapshot(recipient.deserializeAttachment(), now);
        if (recon && recon.ownerId === effect.ownerId && recon.endsAt === effect.endsAt)
          sendJson(recipient, { t: 'reconPulse', ...recon });
      }
      return true;
    } else if (id === 'resupply') {
      x = finiteNumber(player.x, 0);
      z = finiteNumber(player.z, 0);
      const effect = {
        ...base,
        x,
        y: finiteNumber(player.y, 0),
        z,
        session: this.room.metaCache?.match?.sessionId,
        wave: this.room.metaCache?.match?.wave || 0,
        radius: RESUPPLY_RADIUS,
        endsAt: now + RESUPPLY_DURATION_MS,
        claimed: new Set(),
        nextAt: now,
      };
      this.room.killstreakEffects.push(effect);
    } else if (id === 'ufo')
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
        maxStrikes: 5,
      });
    else if (id === 'asteroids') {
      // One center impact, eight evenly-spaced outer impacts. Unlike a
      // purely random cluster, the indicated target circle has reliable coverage.
      const impacts = [],
        targetRadius = spec.targetRadius,
        impactRadius = spec.impactRadius,
        spread = Math.max(0, targetRadius - impactRadius),
        offset = Math.random() * Math.PI * 2;
      for (let i = 0; i < 9; i++) {
        // Alternate opposite sectors to cover the full zone immediately.
        const angle = offset + ((i - 1) * 3 % 8) * Math.PI / 4,
          radius = i === 0 ? 0 : spread,
          ix = clamp(x + Math.cos(angle) * radius, -mapLimit, mapLimit),
          iz = clamp(z + Math.sin(angle) * radius, -mapLimit, mapLimit),
          warnAt = now + 120 + i * 225;
        // At a map corner several projected impacts can collapse to the same
        // point. Do not warn or apply the identical blast more than once.
        if (impacts.some((impact) => Math.hypot(ix - impact.x, iz - impact.z) < 0.01)) continue;
        impacts.push({
          index: i,
          x: ix,
          z: iz,
          warnAt,
          impactAt: warnAt + 620,
          warned: false,
          done: false,
        });
      }
      this.room.killstreakEffects.push({
        ...base,
        x,
        z,
        radius: targetRadius,
        impactRadius,
        endsAt: impacts.at(-1).impactAt + 300,
        impacts,
      });
    } else if (id === 'earthquake') {
      const seed = Math.floor(Math.random() * 0x7fffffff);
      this.room.killstreakEffects.push({
        ...base,
        endsAt: now + 7500,
        nextAt: now + 140,
        pulses: 0,
        seed,
      });
    } else if (id === 'solarnuke') {
      this.room.killstreakEffects.push({
        ...base,
        endsAt: now + 10000,
        blastAt: now + 6000,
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
      y: finiteNumber(activeEffect.y, 0),
      z,
      radius: Math.max(0, finiteNumber(activeEffect.radius, finiteNumber(spec.targetRadius, 0))),
      startedAt: now,
      endsAt: activeEffect.endsAt,
      blastAt: finiteNumber(activeEffect.blastAt, 0),
      seed: Math.floor(finiteNumber(activeEffect.seed, 0)),
    });
    if (id === 'resupply') this.applyResupply(activeEffect, now, socket, player);
    return true;
  }
  applyResupply(effect, now, ownerSocket = null, owner = null) {
    if (now >= effect.endsAt || now < effect.nextAt) return;
    effect.nextAt = now + 200;
    const mode = matchMode(this.room.metaCache?.match);
    const eligible = (actor, id) =>
      !!id && !actor.replaced && Number(actor.hp) > 0 &&
      now >= finiteNumber(actor.wastedUntil, 0) &&
      now >= finiteNumber(actor.abductedUntil, 0) &&
      (id === effect.ownerId || combatantsAreFriendly(mode, effect.ownerId, effect.ownerTeam, id, actor.team)) &&
      Math.hypot(finiteNumber(actor.x, effect.x) - effect.x,
        finiteNumber(actor.y, effect.y) - effect.y, finiteNumber(actor.z, effect.z) - effect.z) <= effect.radius &&
      Math.abs(finiteNumber(actor.y, effect.y) - effect.y) <= 3;
    const replenish = (actor, socket, isBot) => {
      const id = isBot ? actor.id : actor.clientId;
      if (!eligible(actor, id) || effect.claimed.has(id)) return false;
      const healthRestored = Math.max(0, 100 - actor.hp);
      const fullAmmo = freshAmmo(actor);
      const owned = isBot ? [actorPrimaryWeapon(actor)] :
        [actorPrimaryWeapon(actor), safeSecondaryWeapon(actor.secondaryWeapon)];
      let ammoRestored = 0;
      let ammoLow = false;
      for (const weapon of new Set(owned)) {
        const remaining = finiteNumber(actor.ammo?.[weapon], 0);
        ammoRestored += Math.max(0, fullAmmo[weapon] - remaining);
        if (remaining <= fullAmmo[weapon] * .6) ammoLow = true;
      }
      const fullEquipment = freshEquipment(actor.tactical, actor.lethal);
      let equipmentRestored = 0;
      for (const [kind, count] of Object.entries(fullEquipment))
        equipmentRestored += Math.max(0, count - finiteNumber(actor.equipment?.[kind], 0));
      // Don't waste the once-per-player refill on one shot or a scratch.
      // A meaningful deficit in any resource restores all three.
      if (!(healthRestored >= 20 || ammoLow || equipmentRestored > 0)) return false;
      effect.claimed.add(id);
      actor.hp += healthRestored;
      actor.ammo = { ...actor.ammo };
      for (const weapon of new Set(owned)) actor.ammo[weapon] = fullAmmo[weapon];
      actor.equipment = fullEquipment;
      const cancelledReload = !!actor.reloadAt;
      actor.reloadAt = 0;
      actor.reloadWeapon = '';
      if (socket) {
        socket.serializeAttachment(actor);
        sendLoadout(socket, actor, { action: 'resupply' });
        sendJson(socket, {
          t: 'killstreakFx', kind: 'resupply', phase: 'receipt',
          id: effect.id, ownerId: effect.ownerId, ownerTeam: effect.ownerTeam,
          healthRestored, ammoRestored, equipmentRestored,
        });
      }
      if (cancelledReload) this.room.replication.broadcast({ t: 'reload', id, reloadAt: 0, weapon: actor.weapon });
      this.room.replication.broadcast({ t: 'health', id, hp: actor.hp });
      return true;
    };
    // Use the already-mutated owner attachment so the spent streak remains spent.
    if (owner && ownerSocket) replenish(owner, ownerSocket, false);
    for (const socket of this.room.ctx.getWebSockets()) {
      if (socket === ownerSocket) continue;
      const actor = socket.deserializeAttachment() || {};
      replenish(actor, socket, false);
    }
    for (const actor of this.room.bots) replenish(actor, null, true);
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
    { lineOfSight = true, cinematic=null } = {},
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
          cinematic,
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
          cinematic,
          source: {
            x,
            y,
            z,
          },
        });
    }
  }
  stepUfoKillstreak(effect, now, settings) {
    if (now >= effect.nextAt && effect.victims.length < effect.maxVictims && now + 3200 <= effect.endsAt) {
      const candidates = this.killstreakEnemies(effect.ownerId, effect.ownerTeam, now).filter(
        (entry) => {
          const actor = entry.actor;
          return (
            !actor.traversal && !actor.ladder &&
            actorIsOutdoors(this.room.world, actor) &&
            this.room.world.worldCollision.resolveCeilingCollision(
              actor.y, actor.y + 13, actor.x, actor.z, 1.8, 0.34,
            ).hit === false &&
            now >= finiteNumber(actor.abductedUntil, 0) &&
            !effect.victims.includes(entry.id)
          );
        },
      );
      if (candidates.length) {
        const entry = candidates[Math.floor(Math.random() * candidates.length)],
          actor = entry.actor,
          killAt = now + 3200;
        Object.assign(actor, {
          abductedUntil: killAt, abductedBy: effect.ownerId,
          ads: false, adsAmount: 0, crouched: false, sprinting: false, sliding: false,
          slideUntil: 0, driveX: 0, driveZ: 0, moveSpeed: 0,
          verticalVelocity: 0, knockVelocityX: 0, knockVelocityZ: 0,
        });
        if (entry.socket) {
          entry.socket.serializeAttachment(actor);
          sendJson(entry.socket, { t: 'killstreakControl', kind: 'ufo', until: killAt });
        }
        effect.victims.push(entry.id);
        effect.abductions.push({
          targetId: entry.id, startAt: now, killAt,
          deaths: finiteNumber(actor.deaths, 0), done: false,
        });
        this.room.replication.broadcast({
          t: 'killstreakFx', phase: 'ufoAbduct', kind: 'ufo', id: effect.id,
          ownerId: effect.ownerId, targetId: entry.id, x: actor.x, y: actor.y, z: actor.z,
          startAt: now, killAt,
        });
      }
      effect.nextAt = now + 520;
    }
    for (const abduction of effect.abductions) {
      if (abduction.done) continue;
      if (this.room.metaCache?.match?.status === 'ended') break;
      const entry = this.mutableCombatant(abduction.targetId);
      const actor = entry?.actor;
      const sameLife = actor && actor.hp > 0 &&
        finiteNumber(actor.deaths, 0) === abduction.deaths &&
        actor.abductedBy === effect.ownerId &&
        actor.abductedUntil === abduction.killAt;
      if (sameLife && now < abduction.killAt) continue;
      abduction.done = true;
      // Never target a different life after a respawn or reconnect.
      let captured = false;
      if (sameLife) {
        actor.abductedUntil = 0;
        actor.abductedBy = '';
        if (entry.socket) entry.socket.serializeAttachment(actor);
        const knockback = { x: 0, z: 0, y: 0 },
          metadata = { distance: 0, source: null, sourceTeam: effect.ownerTeam,
            cinematic:{kind:'ufo',id:effect.id,targetId:abduction.targetId,x:actor.x,y:actor.y,z:actor.z,startAt:abduction.startAt,killAt:abduction.killAt} };
        captured = !!(entry.isBot
          ? this.room.damage.damageBot(actor, effect.ownerId, 999, 'ufo', knockback, now, '', settings, metadata)
          : this.room.damage.damageHuman(entry.socket, actor, effect.ownerId, 999, 'ufo', knockback, now, '', settings, metadata));
        captured = captured && actor.hp <= 0;
      }
      if (entry?.socket && !captured)
        sendJson(entry.socket, { t: 'killstreakControl', kind: 'ufo', until: 0, cancelled: true });
      this.room.replication.broadcast({
        t: 'killstreakFx', phase: captured ? 'ufoCaptured' : 'ufoCancelled',
        kind: 'ufo', id: effect.id, ownerId: effect.ownerId,
        targetId: abduction.targetId, at: now,
      });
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
      const pick = near.slice(0, 4);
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
    const strike = {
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
    };
    this.room.replication.broadcast(strike);
    for (const entry of this.killstreakEnemies(effect.ownerId, effect.ownerTeam, now)) {
      const actor = entry.actor,
        boltD = Math.hypot(finiteNumber(actor.x, 0) - x, finiteNumber(actor.z, 0) - z),
        structureD = rectDistance2D(actor.x, actor.z, structure),
        d = Math.min(boltD, structureD + 0.55 * boltD);
      if (d > radius) continue;
      const damage = this.room.effects.blastDamage(130, d, radius, 0.24, 0.25),
        dx = finiteNumber(actor.x, 0) - x,
        dz = finiteNumber(actor.z, 0) - z,
        horizontal = Math.hypot(dx, dz) || 1,
        force = 0.34 + 0.68 * Math.sqrt(clamp(damage / 130, 0, 1)),
        knockback = {
          x: (dx / horizontal) * 5.8 * force,
          z: (dz / horizontal) * 5.8 * force,
          y: 2.4 + 3.2 * force,
        };
      if (entry.isBot)
        this.room.damage.damageBot(actor, effect.ownerId, damage, 'lightning', knockback, now, '', settings, {
          distance: d,
          blast: true,
          cinematic:strike,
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
          cinematic:strike,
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
    const radius = effect.impactRadius || KILLSTREAK_SPECS.asteroids.impactRadius;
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
          impactIndex: impact.index,
          warnAt: impact.warnAt,
          impactAt: impact.impactAt,
          radius,
        });
      }
      if (impact.done || now < impact.impactAt) continue;
      impact.done = true;
      const y = this.room.world.geometry.worldSupportHeight(impact.x, impact.z, 1000, false, 0.05) + 0.15;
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
          cinematic:{kind:'asteroids',id:effect.id,impactIndex:impact.index,x:impact.x,y,z:impact.z,radius,warnAt:impact.warnAt,impactAt:impact.impactAt},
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
        impactIndex: impact.index,
        at: now,
      });
    }
  }
  stepEarthquakeKillstreak(effect, now) {
    if (now < effect.nextAt || now >= effect.endsAt) return;
    const phase = 1.02 + 0.24 * Math.sin(effect.pulses * 1.73 + (effect.seed % 97) * 0.11),
      angle = (effect.seed % 6283) / 1000 + effect.pulses * 1.91,
      strength = Math.max(0.82, phase),
      pushMagnitude = 2.65,
      pushX = Math.cos(angle) * pushMagnitude * strength,
      pushZ = Math.sin(angle) * pushMagnitude * strength;
    for (const entry of this.killstreakEnemies(effect.ownerId, effect.ownerTeam, now)) {
      const actor = entry.actor;
      if (entry.isBot) {
        // Separate from ordinary hit knockback, which has different bot rules.
        actor.quakeVelocityX = clamp(finiteNumber(actor.quakeVelocityX, 0) + pushX, -7.5, 7.5);
        actor.quakeVelocityZ = clamp(finiteNumber(actor.quakeVelocityZ, 0) + pushZ, -7.5, 7.5);
        actor.quakeControlUntil = Math.min(effect.endsAt, now + 760);
        actor.quakeSeed = effect.seed;
        actor.quakeStrength = strength;
      } else if (entry.socket) {
        actor.knockVelocityX = clamp(finiteNumber(actor.knockVelocityX, 0) + pushX, -7.5, 7.5);
        actor.knockVelocityZ = clamp(finiteNumber(actor.knockVelocityZ, 0) + pushZ, -7.5, 7.5);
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
    effect.nextAt = now + 520;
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
          cinematic:{kind:'solarnuke',id:effect.id,x:0,y:this.room.world.geometry.worldSupportHeight(0,0,1000,false),z:0,startedAt:effect.startedAt,blastAt:effect.blastAt},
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
          cinematic:{kind:'solarnuke',id:effect.id,x:0,y:this.room.world.geometry.worldSupportHeight(0,0,1000,false),z:0,startedAt:effect.startedAt,blastAt:effect.blastAt},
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
      if (!effect) break;
      if (effect.kind === 'ufo') this.stepUfoKillstreak(effect, now, settings);
      else if (effect.kind === 'resupply') this.applyResupply(effect, now);
      else if (effect.kind === 'lightning') this.stepLightningKillstreak(effect, now, settings);
      else if (effect.kind === 'asteroids') this.stepAsteroidKillstreak(effect, now, settings);
      else if (effect.kind === 'earthquake') this.stepEarthquakeKillstreak(effect, now);
      else if (effect.kind === 'solarnuke') this.stepSolarNukeKillstreak(effect, now, settings);
      if (!this.room.killstreakEffects.includes(effect)) break;
      const complete =
        effect.kind === 'ufo'
          ? now >= effect.endsAt && effect.abductions.every((item) => item.done)
          : effect.kind === 'lightning'
            ? effect.strikes >= effect.maxStrikes || now >= effect.endsAt
            : effect.kind === 'asteroids'
              ? effect.impacts.every((item) => item.done) || now >= effect.endsAt + 1000
              : now >= effect.endsAt;
      if (complete) {
        if (effect.kind !== 'recon') this.room.replication.broadcast({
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
