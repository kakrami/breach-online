import {
  bossSpec,
  bossKindForWave,
  bossAttackGeometry,
  bossAttackContains,
  MOON_SUPPLY,
} from '../moon-boss-rules.js';
import { actorScale } from '../actor-rules.js';
import { PLAYER_RADIUS } from '../world-geometry.js';
import { MATCH_STATUS } from '../gameplay-phase.js';
import { matchMode } from '../core/rules.js';
import { BOT_DIFFICULTIES, safeBotDifficulty } from '../bot-ai.js';
import { freshAmmo, actorPrimaryWeapon, safeSecondaryWeapon } from '../core/inventory.js';
import { sendJson } from '../core/http.js';
import { sendLoadout } from '../core/snapshots.js';
export class MoonService {
  constructor(room) {
    this.room = room;
  }
  moonSupplySnapshot(meta, now = Date.now()) {
    const state = meta?.moonSupply,
      active = matchMode(meta?.match) === 'moon' && meta?.match?.status === MATCH_STATUS.ACTIVE;
    return {
      t: 'moonSupply',
      flyby: active && state?.flyby && now < state.flyby.endsAt ? state.flyby : null,
      pickups: active ? (state?.pickups || []).filter((p) => p.expiresAt > now) : [],
    };
  }
  clearMoonSupply(meta) {
    const existed = !!meta.moonSupply;
    delete meta.moonSupply;
    if (existed) {
      this.room.matchDirty = true;
      this.room.replication.broadcast({
        t: 'moonSupply',
        flyby: null,
        pickups: [],
      });
    }
  }
  stepMoonSupply(meta, now) {
    if (matchMode(meta.match) !== 'moon' || meta.match.status !== MATCH_STATUS.ACTIVE) {
      this.clearMoonSupply(meta);
      return;
    }
    if (!meta.moonSupply) {
      meta.moonSupply = {
        nextAt: (meta.match.startedAt || now) + MOON_SUPPLY.firstMs,
        sequence: 0,
        flyby: null,
        pickups: [],
      };
      this.room.matchDirty = true;
    }
    const state = meta.moonSupply;
    let changed = false;
    const live = this.room.liveSockets(),
      actors = live
        .map((socket) => ({
          socket,
          actor: socket.deserializeAttachment(),
        }))
        .filter((e) => e.actor.hp > 0);
    const kept = state.pickups.filter((p) => p.expiresAt > now);
    if (kept.length !== state.pickups.length) {
      state.pickups = kept;
      changed = true;
    }
    if (state.flyby && now >= state.flyby.dropAt && !state.flyby.dropped) {
      const f = state.flyby;
      f.dropped = true;
      if (now < f.dropAt + MOON_SUPPLY.expiryMs && state.pickups.length < MOON_SUPPLY.maxPickups)
        state.pickups.push({
          id: f.id,
          kind: f.kind,
          x: f.x,
          y: f.y,
          z: f.z,
          createdAt: f.dropAt,
          expiresAt: f.dropAt + MOON_SUPPLY.expiryMs,
        });
      changed = true;
    }
    if (state.flyby && now >= state.flyby.endsAt) {
      state.flyby = null;
      changed = true;
    }
    if (!state.flyby && now >= state.nextAt && state.pickups.length < MOON_SUPPLY.maxPickups && actors.length) {
      const spot = this.room.spawns.selectSpawn(
        'moon',
        'blue',
        actors.map((e) => e.actor),
        state.sequence,
        'moon-supply',
        now,
      );
      if (
        Number.isFinite(spot?.x) &&
        Number.isFinite(spot?.y) &&
        Number.isFinite(spot?.z) &&
        !this.room.world.worldCollision.worldBlockedAt(spot.x, spot.z, spot.y, 1, 0.5)
      ) {
        const kind = actors.some((e) => e.actor.hp < 65) ? 'heal' : 'ammo',
          id = `moon-supply-${++state.sequence}-${now}`;
        state.flyby = {
          id,
          kind,
          x: spot.x,
          y: spot.y,
          z: spot.z,
          startedAt: now,
          beamAt: now + MOON_SUPPLY.approachMs,
          dropAt: now + MOON_SUPPLY.approachMs + MOON_SUPPLY.beamMs,
          endsAt: now + MOON_SUPPLY.approachMs + MOON_SUPPLY.beamMs + MOON_SUPPLY.departureMs,
          fromX: spot.x - 45,
          fromZ: spot.z - 30,
          toX: spot.x + 45,
          toZ: spot.z + 30,
        };
      }
      state.nextAt = now + MOON_SUPPLY.intervalMs;
      changed = true;
    }
    for (const pickup of [...state.pickups])
      for (const { socket } of actors) {
        const p = socket.deserializeAttachment();
        if (
          !(p.hp > 0) ||
          p.infected ||
          p.traversal ||
          p.ladder ||
          now < (p.abductedUntil || 0) ||
          Math.hypot(p.x - pickup.x, p.z - pickup.z) > MOON_SUPPLY.claimRadius ||
          Math.abs(p.y - pickup.y) > 1.25 ||
          !this.room.world.serverCollision.actorHasLineOfSight(p, pickup)
        )
          continue;
        const refill = freshAmmo(p),
          owned = [actorPrimaryWeapon(p), safeSecondaryWeapon(p.secondaryWeapon)];
        if (pickup.kind === 'heal') {
          if (p.hp >= 100) continue;
          p.hp = Math.min(100, p.hp + MOON_SUPPLY.heal);
        } else {
          if (!owned.some((w) => (p.ammo?.[w] || 0) < refill[w])) continue;
          p.ammo = {
            ...p.ammo,
          };
          for (const w of owned) p.ammo[w] = refill[w];
          p.reloadAt = 0;
          p.reloadWeapon = '';
        }
        state.pickups = state.pickups.filter((item) => item.id !== pickup.id);
        socket.serializeAttachment(p);
        sendJson(socket, {
          t: 'moonSupplyClaim',
          id: pickup.id,
          kind: pickup.kind,
          hp: p.hp,
          ammo: p.ammo,
        });
        if (pickup.kind === 'ammo') sendLoadout(socket, p);
        else
          this.room.replication.broadcast({
            t: 'health',
            id: p.clientId,
            hp: p.hp,
          });
        changed = true;
        break;
      }
    if (changed) {
      this.room.matchDirty = true;
      this.room.replication.broadcast(this.moonSupplySnapshot(meta, now));
    }
  }
  stepBossAttack(bot, humans, now, dt, settings, meta, moveToward, tryMove) {
    if (!humans.some(({ socket }) => socket.deserializeAttachment()?.hp > 0)) {
      Object.assign(bot, {
        bossPhase: 'chase',
        bossPhaseEndsAt: 0,
        telegraphUntil: 0,
        weakpointUntil: 0,
      });
      return;
    }
    const profile = BOT_DIFFICULTIES[safeBotDifficulty(meta?.botDifficulty)];
    const baseRules = bossSpec(bot.bossKind || bossKindForWave(meta.match.wave), meta.match.wave, humans.length);
    const rules = { ...baseRules,
      speed: baseRules.speed * (profile.waveSpeedScale ?? 1),
      damage: baseRules.damage * (profile.waveDamageScale ?? 1),
      windupMs: Math.round(baseRules.windupMs * (profile.waveDelayScale ?? 1)),
      recoveryMs: Math.round(baseRules.recoveryMs * (profile.waveDelayScale ?? 1)),
    };
    Object.assign(bot, {
      bossKind: rules.kind,
      bossAttackReach: rules.reach,
      bossAttackWidth: rules.width,
      bossWindupMs: rules.windupMs,
    });
    const phase = (name, duration) => {
      bot.bossPhase = name;
      bot.bossPhaseStartedAt = now;
      bot.bossPhaseEndsAt = duration ? now + duration : 0;
      bot.telegraphUntil = name === 'windup' ? now + duration : 0;
      bot.weakpointUntil = name === 'recovery' ? now + duration : 0;
      this.room.matchDirty = true;
    };
    const recover = () => {
      phase('recovery', rules.recoveryMs);
      bot.nextMeleeAt = now + rules.recoveryMs + 500;
    };
    const hit = (shape) => {
      for (const { socket } of humans) {
        const p = socket.deserializeAttachment();
        if (
          p.hp <= 0 ||
          bot.bossHitIds?.includes(p.clientId) ||
          !bossAttackContains(shape, p) ||
          !this.room.world.serverCollision.actorHasLineOfSight(bot, p)
        )
          continue;
        bot.bossHitIds.push(p.clientId);
        const dx = p.x - bot.x,
          dz = p.z - bot.z,
          d = Math.hypot(dx, dz);
        this.room.damage.damageHuman(
          socket,
          p,
          bot.id,
          rules.damage,
          'zombie',
          {
            x: (dx / (d || 1)) * 2,
            z: (dz / (d || 1)) * 2,
            y: 0,
          },
          now,
          '',
          settings,
          {
            distance: d,
            source: {
              x: bot.x,
              y: bot.y + 1,
              z: bot.z,
            },
          },
        );
      }
    };
    if (bot.bossPhase === 'recovery') {
      if (now < bot.bossPhaseEndsAt) return;
      phase('chase', 0);
    }
    if (bot.bossPhase === 'windup') {
      bot.yaw = bot.aimYaw = bot.bossAttackYaw;
      if (now < bot.bossPhaseEndsAt) return;
      phase('attack', rules.attackDurationMs);
      bot.attackAt = now;
      bot.bossHitIds = [];
      if (rules.kind === 'abomination') {
        hit(bossAttackGeometry(bot));
        return;
      }
    }
    if (bot.bossPhase === 'attack') {
      if (rules.kind === 'abomination') {
        if (now >= bot.bossPhaseEndsAt) recover();
        return;
      }
      const shape = bossAttackGeometry(bot),
        step = Math.min(shape.length, rules.chargeSpeed * Math.max(0, Math.min(0.05, dt))),
        x = bot.x,
        z = bot.z;
      bot.yaw = bot.aimYaw = bot.bossAttackYaw;
      bot.moveFacingYaw = bot.bossAttackYaw;
      tryMove(shape.dx, shape.dz, step);
      const moved = Math.hypot(bot.x - x, bot.z - z);
      bot.bossAttackDistance += moved;
      // Only the physically swept segment can hit. Never damage through cover
      // at the far end of a rendered warning lane.
      hit({
        ...shape,
        length: Math.min(shape.length, moved + PLAYER_RADIUS * actorScale(bot) + PLAYER_RADIUS + 0.14),
      });
      if (
        bot.bossChargeBlocked ||
        moved < step * 0.8 ||
        bot.bossAttackDistance >= rules.reach - 0.05 ||
        now >= bot.bossPhaseEndsAt ||
        bot.bossHitIds.length
      )
        recover();
      return;
    }
    bot.weakpointUntil = 0;
    bot.bossPhase = 'chase';
    const target = humans
      .map((h) => h.socket.deserializeAttachment())
      .filter((p) => p.hp > 0)
      .sort((a, b) => Math.hypot(a.x - bot.x, a.z - bot.z) - Math.hypot(b.x - bot.x, b.z - bot.z))[0];
    if (!target) return;
    const dx = target.x - bot.x,
      dz = target.z - bot.z,
      d = Math.hypot(dx, dz),
      visible = this.room.world.serverCollision.actorHasLineOfSight(bot, target);
    bot.yaw = bot.aimYaw = Math.atan2(-dx, -dz);
    bot.aimPitch = 0;
    if (d <= rules.reach && Math.abs(target.y - bot.y) <= 1.25 && visible && now >= (bot.nextMeleeAt || 0)) {
      bot.bossAttackYaw = bot.yaw;
      bot.bossAttackDistance = 0;
      bot.bossChargeBlocked = false;
      phase('windup', rules.windupMs);
      return;
    }
    moveToward(target.x, target.z, rules.speed, 0.65);
  }
}
