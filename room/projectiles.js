import {soccerStyle,soccerDirection,soccerRefreshPath} from '../soccer-rules.js';
import { damageDetailsAlong } from './mapDetails.js';
import { bossWeakpointActive, BOSS_WEAKPOINT } from '../moon-boss-rules.js';
import {
  normalizeWeaponAttachments,
  ATTACHMENTS,
  resolveWeaponSpec,
  weaponDamageAtDistance,
  weaponZoneDamageScale,
  modGravity,
} from '../game-config.js';
import { normalizeTeam } from '../team-model.js';
import { safeWeapon } from '../core/inventory.js';
import { sanitizeCombatTimestamp, clamp, finiteNumber } from '../core/math.js';
import {
  MAX_TARGET_REWIND_MS,
  BULLET_MAX_SEGMENT_DISTANCE,
  MIN_PLAYER_PENETRATION_ENERGY,
  EXPLOSIVE_PROJECTILE_BROADCAST_MS,
} from '../core/limits.js';
import { combatantsAreFriendly, matchMode } from '../core/rules.js';
export class ProjectilesService {
  constructor(room) {
    this.room = room;
  }
  spawnBullet({
    mod = 'normal',
    ownerId,
    ownerTeam,
    damage,
    weapon,
    attachments = {},
    hand = '',
    infectionSource = false,
    lifetimeMs,
    x,
    y,
    z,
    vx,
    vy,
    vz,
    now,
    shotAt = now,
    targetRewindMs = 0,
    consumeAmmo = true,
    primaryShot = consumeAmmo,
    botView,
    playerView, soccerPath, soccerTargetId,
  }) {
    const id = crypto.randomUUID().replace(/-/g, '').slice(0, 12);
    const safe = safeWeapon(weapon),
      bornAt = Math.min(now, sanitizeCombatTimestamp(shotAt, now));
    const normalizedAttachments = normalizeWeaponAttachments(safe, attachments),
      weaponSpec = resolveWeaponSpec(safe, normalizedAttachments),
      bullet = {
        id,
        soccerPath:soccerPath?.map(p=>p.slice()),soccerTargetId,
        replayPoints:safe==='soccerBall'?[[bornAt,x,y,z]]:null,
        ownerId,
        ownerTeam: normalizeTeam(ownerTeam),
        infectionSource: !!infectionSource,
        damage,
        weapon: safe,
        attachments: normalizedAttachments,
        suppressed: normalizedAttachments.muzzle === 'suppressor',
        hand: hand === 'left' ? 'left' : hand === 'right' ? 'right' : '',
        penetrationEnergy: 1,
        gameCoverKey: null,
        targetRewindMs: clamp(finiteNumber(targetRewindMs, 0), 0, MAX_TARGET_REWIND_MS),
        gravity: modGravity(Math.max(0, finiteNumber(weaponSpec.projectileGravity, 0)), {
          mod,
        }),
        projectileRadius: Math.max(0, finiteNumber(weaponSpec.projectileRadius, 0)),
        explosionRadius: Math.max(0, finiteNumber(weaponSpec.explosionRadius, 0)),
        explosionDamage: Math.max(0, finiteNumber(weaponSpec.explosionDamage, 0)),
        // Preserve the launch origin across travel, penetration and shooter movement.
        launchSource: Object.freeze({
          x,
          y,
          z,
        }),
        hitTargets: new Set(),
        traveledDistance: 0,
        lifetimeMs: lifetimeMs || weaponSpec.lifetimeMs,
        x,
        y,
        z,
        vx,
        vy,
        vz,
        born: bornAt,
        lastAt: bornAt,
        lastBroadcast: now,
        rpgBaseSpeed: safe === 'rpg' ? Math.max(1, Math.hypot(vx, vy, vz)) : 0,
        rpgBaseYaw: safe === 'rpg' ? Math.atan2(-vx, -vz) : 0,
        rpgBasePitch: safe === 'rpg' ? Math.asin(clamp(vy / Math.max(1, Math.hypot(vx, vy, vz)), -1, 1)) : 0,
        rpgWanderPhase: safe === 'rpg' ? Math.random() * Math.PI * 2 : 0,
      };
    this.room.bullets.set(id, bullet);
    if (primaryShot && !bullet.suppressed)
      this.room.spawns.noteGunfire(
        {
          x,
          y,
          z,
          team: bullet.ownerTeam,
          id: ownerId,
          weapon: safe,
        },
        now,
      );
    this.room.replication.broadcast({
      t: 'shot',
      id,
      ownerId,
      ownerTeam: bullet.ownerTeam,
      damage,
      weapon: safe,
      hand: bullet.hand,
      suppressed: bullet.suppressed,
      lifetimeMs: bullet.lifetimeMs,
      gravity: bullet.gravity,
      x,
      y,
      z,
      vx,
      vy,
      vz,
      consumeAmmo,
      primaryShot: !!primaryShot,
      botView,
      playerView,
      at: bornAt,
    });
  }
  stepBullets(now, settings) {
    const humans = this.room.ctx.getWebSockets().map((socket) => ({
      socket,
      player: socket.deserializeAttachment() || {},
    }));
    for (const [id, bullet] of this.room.bullets) {
      const lifeEnd = bullet.born + bullet.lifetimeMs;
      const targetAt = Math.min(now, lifeEnd);
      if (targetAt <= bullet.lastAt) {
        if (now >= lifeEnd) this.endBullet(id, 'expired');
        continue;
      }
      let remaining = Math.max(0, (targetAt - bullet.lastAt) / 1000);
      bullet.lastAt = targetAt;
      let ended = false;
      const speed = Math.max(1, Math.hypot(bullet.vx, bullet.vy, bullet.vz));
      const soccer=bullet.weapon==='soccerBall'?soccerStyle(bullet.attachments):null;
      const maxStepSeconds = BULLET_MAX_SEGMENT_DISTANCE / speed;
      if (soccer && bullet.soccerTargetId && bullet.soccerPath?.length) {
        const actor=humans.find(h=>h.player.clientId===bullet.soccerTargetId)?.player ||
          this.room.bots.find(b=>b.id===bullet.soccerTargetId);
        if (actor && now>=(actor.spawnProtectedUntil||0) && now>=(actor.wastedUntil||0) &&
          !actor.godMode && !combatantsAreFriendly(matchMode(this.room.metaCache?.match),
            bullet.ownerId,bullet.ownerTeam,bullet.soccerTargetId,actor.team))
          bullet.soccerPath=soccerRefreshPath([bullet.x,bullet.y,bullet.z],bullet.soccerPath,actor,this.room.world.serverCollision,soccer,[bullet.launchSource.x,bullet.launchSource.y,bullet.launchSource.z]);
      }
      while (remaining > 1e-8 && !ended) {
        if(soccer && bullet.traveledDistance>=soccer.range+soccer.corner*2){this.endBullet(id,'expired');ended=true;break;}
        const motion=soccerDirection([bullet.x,bullet.y,bullet.z],bullet.soccerPath,speed);
        if(motion)[bullet.vx,bullet.vy,bullet.vz]=motion.velocity;
        const step = Math.min(maxStepSeconds, remaining,motion?motion.distance/speed:Infinity,soccer?Math.max(0,(soccer.range+soccer.corner*2-bullet.traveledDistance)/speed):Infinity);
        if(step<=1e-8){this.endBullet(id,'expired');ended=true;break;}
        remaining -= step;
        const segmentAt = targetAt - remaining * 1000;
        this.room.effects.applyRpgWander(bullet, segmentAt);
        const gravity = Math.max(0, finiteNumber(bullet.gravity, 0));
        const segmentEndX = bullet.x + bullet.vx * step;
        const segmentEndY = bullet.y + bullet.vy * step - 0.5 * gravity * step * step;
        const segmentEndZ = bullet.z + bullet.vz * step;

        // Swept collision means the server no longer needs the legacy 24 cm
        // projectile substeps. Within each coarse travel segment, resolve the
        // nearest player/world hit and let a sniper continue from that exact
        // impact point when it still has penetration power.
        let segmentDone = false;
        while (!segmentDone && !ended) {
          const previousX = bullet.x,
            previousY = bullet.y,
            previousZ = bullet.z;
          const segmentDistance = Math.hypot(
            segmentEndX - previousX,
            segmentEndY - previousY,
            segmentEndZ - previousZ,
          );
          if (segmentDistance <= 1e-7) {
            segmentDone = true;
            break;
          }
          if (
            Math.abs(previousX) > this.room.world.geometry.ARENA_LIMIT + 2 ||
            Math.abs(previousZ) > this.room.world.geometry.ARENA_LIMIT + 2
          ) {
            this.endBullet(id, 'world');
            ended = true;
            break;
          }
          const coverPerk=bullet.attachments.magazine==='fmj' && !bullet.explosionRadius;
          const collision=this.room.world.serverCollision;
          const coverHit=coverPerk && collision.segmentFirstArcadeCoverHit?.(
            previousX,previousY,previousZ,segmentEndX,segmentEndY,segmentEndZ,
            bullet.projectileRadius,bullet.gameCoverKey,
          );
          const worldT=soccer?.breakCover&&collision.segmentFirstSolidSoccerT?collision.segmentFirstSolidSoccerT(previousX,previousY,previousZ,segmentEndX,segmentEndY,segmentEndZ,bullet.projectileRadius):coverPerk&&collision.segmentFirstArcadeCoverHit
            ? (coverHit?.t ?? null)
            : collision.segmentFirstWorldHitT(previousX,previousY,previousZ,segmentEndX,segmentEndY,segmentEndZ,bullet.projectileRadius);
          let nearest = null;
          const consider = (kind, target, socket = null) => {
            const collisionTarget = {
                ...this.room.history.combatPoseAt(target, soccer ? segmentAt : segmentAt - finiteNumber(bullet.targetRewindMs, 0)),
                weakpointActive: bossWeakpointActive(target, segmentAt),
              },
              hit = this.room.world.serverCollision.projectileSegmentHitZone(
                collisionTarget,
                previousX,
                previousY,
                previousZ,
                segmentEndX,
                segmentEndY,
                segmentEndZ,
                bullet.projectileRadius,
              );
            if (!hit || bullet.hitTargets.has(target.clientId || target.id)) return;
            if (!nearest || hit.t < nearest.hit.t)
              nearest = {
                kind,
                target,
                socket,
                hit,
              };
          };
          for (const h of humans) {
            const target = h.player;
            if (
              !target.clientId ||
              target.replaced ||
              target.clientId === bullet.ownerId ||
              target.hp <= 0 ||
              now < (target.wastedUntil || 0) ||
              combatantsAreFriendly(
                matchMode(this.room.metaCache?.match),
                bullet.ownerId,
                bullet.ownerTeam,
                target.clientId,
                target.team,
              ) ||
              bullet.hitTargets.has(target.clientId)
            )
              continue;
            consider('human', target, h.socket);
          }
          for (const bot of this.room.bots) {
            if (
              bot.id === bullet.ownerId ||
              bot.hp <= 0 ||
              now < bot.wastedUntil ||
              combatantsAreFriendly(
                matchMode(this.room.metaCache?.match),
                bullet.ownerId,
                bullet.ownerTeam,
                bot.id,
                bot.team,
              ) ||
              bullet.hitTargets.has(bot.id)
            )
              continue;
            consider('bot', bot);
          }
          const targetFirst = nearest && (worldT == null || nearest.hit.t < worldT - 1e-6);
          // Optional fragile scenery is traversable and does not change cover or damage.
          // A projectile only breaks details reached before the first solid/actor hit.
          const detail=damageDetailsAlong(this.room,bullet,
            [previousX,previousY,previousZ],[segmentEndX,segmentEndY,segmentEndZ],
            targetFirst ? nearest.hit.t : (worldT ?? 1),now);
          if(detail){
            const {craft,t}=detail;
            bullet.x=previousX+(segmentEndX-previousX)*t;
            bullet.y=previousY+(segmentEndY-previousY)*t;
            bullet.z=previousZ+(segmentEndZ-previousZ)*t;
            this.room.damage.damageShadow(craft,bullet,bullet.damage,now,true);
            if(bullet.explosionRadius>0)this.room.effects.explodeProjectile(bullet,now,settings);
            this.endBullet(id,'world');ended=true;break;
          }
          if (!targetFirst) {
            if (worldT != null) {
              bullet.x = previousX + (segmentEndX - previousX) * worldT;
              bullet.y = previousY + (segmentEndY - previousY) * worldT;
              bullet.z = previousZ + (segmentEndZ - previousZ) * worldT;
              bullet.traveledDistance += segmentDistance * worldT;
              if (bullet.explosionRadius > 0) this.room.effects.explodeProjectile(bullet, now, settings);
              else
                this.room.replication.broadcast({
                  t: 'bulletImpact',
                  id: bullet.id,
                  ownerId: bullet.ownerId,
                  weapon: bullet.weapon,
                  kind: 'world',
                  x: bullet.x,
                  y: bullet.y,
                  z: bullet.z,
                });
              // One explicitly categorized game panel can be passed, with a flat
              // damage tradeoff. Ignore that same panel for this shot only.
              if(coverPerk && !bullet.gameCoverKey && coverHit?.coverKey &&
                bullet.penetrationEnergy*ATTACHMENTS.fmj.coverPassScale>=MIN_PLAYER_PENETRATION_ENERGY) {
                bullet.gameCoverKey=coverHit.coverKey;
                bullet.penetrationEnergy*=ATTACHMENTS.fmj.coverPassScale;
                if(worldT>=1)segmentDone=true;
                continue;
              }
              this.endBullet(id, 'world');
              ended = true;
              break;
            }
            bullet.x = segmentEndX;
            bullet.y = segmentEndY;
            bullet.z = segmentEndZ;
            bullet.traveledDistance += segmentDistance;
            if(soccer)bullet.replayPoints.push([segmentAt,bullet.x,bullet.y,bullet.z]);
            segmentDone = true;
            break;
          }
          const impactT = nearest.hit.t;
          bullet.x = previousX + (segmentEndX - previousX) * impactT;
          bullet.y = previousY + (segmentEndY - previousY) * impactT;
          bullet.z = previousZ + (segmentEndZ - previousZ) * impactT;
          bullet.traveledDistance += segmentDistance * impactT;
          if(soccer)bullet.replayPoints.push([segmentAt-step*1000*(1-impactT),bullet.x,bullet.y,bullet.z]);
          const target = nearest.target,
            targetId = target.clientId || target.id;
          if (bullet.explosionRadius > 0) {
            // Launchers retain a small direct-impact component, then resolve the
            // authoritative splash at the exact contact point. This keeps the
            // admin Damage control meaningful without turning splash into a
            // client-side special case.
            const horizontal = Math.hypot(bullet.vx, bullet.vz) || 1,
              directDamage = Math.max(0, finiteNumber(bullet.damage, 0));
            if (directDamage > 0) {
              const knockback = {
                x: (bullet.vx / horizontal) * 2.2,
                z: (bullet.vz / horizontal) * 2.2,
                y: 1.4,
              };
              if (nearest.kind === 'human')
                this.room.damage.damageHuman(
                  nearest.socket,
                  target,
                  bullet.ownerId,
                  directDamage,
                  bullet.weapon,
                  knockback,
                  now,
                  bullet.id,
                  settings,
                  {
                    distance: bullet.traveledDistance,
                    directImpact: true,
                    source: bullet.launchSource,
                    sourceTeam: bullet.ownerTeam,
                    infectionSource: bullet.infectionSource,
                  },
                );
              else
                this.room.damage.damageBot(
                  target,
                  bullet.ownerId,
                  directDamage,
                  bullet.weapon,
                  knockback,
                  now,
                  bullet.id,
                  settings,
                  {
                    distance: bullet.traveledDistance,
                    directImpact: true,
                    source: bullet.launchSource,
                    sourceTeam: bullet.ownerTeam,
                    infectionSource: bullet.infectionSource,
                  },
                );
            }
            this.room.effects.explodeProjectile(bullet, now, settings);
            this.endBullet(id, 'hit');
            ended = true;
            break;
          }
          bullet.hitTargets.add(targetId);
          const horizontal = Math.hypot(bullet.vx, bullet.vz) || 1,
            energy = clamp(finiteNumber(bullet.penetrationEnergy, 1), 0, 1),
            hitZone = String(nearest.hit.zone || 'upper');
          const weakpoint = hitZone === 'weakpoint',
            zoneScale =
              weaponZoneDamageScale(bullet.weapon, weakpoint ? 'upper' : hitZone) *
              (weakpoint ? BOSS_WEAKPOINT.damageScale : 1),
            baseDamage = Math.max(0, finiteNumber(bullet.damage, 0)) * energy * zoneScale,
            headshot = hitZone === 'head' || (soccer && bullet.soccerTargetId===targetId),
            hitDamage = soccer ? Math.max(target.hp,bullet.damage) : weaponDamageAtDistance(
              bullet.weapon,
              baseDamage,
              bullet.traveledDistance,
              headshot,
              bullet.attachments,
            );
          const knockback = {
            x: (bullet.vx / horizontal) * (soccer?22:2.4*energy),
            z: (bullet.vz / horizontal) * (soccer?22:2.4*energy),
            y: soccer?12:(headshot ? 1.45 : 1.1) * Math.max(0.35, energy),
          };
          const shieldBefore = target.shieldHp || 0;
          const damageApplied =
            nearest.kind === 'human'
              ? this.room.damage.damageHuman(
                  nearest.socket,
                  target,
                  bullet.ownerId,
                  hitDamage,
                  bullet.weapon,
                  knockback,
                  now,
                  bullet.id,
                  settings,
                  {
                    headshot,
                    weakpoint,
                    hitZone,
                    distance: bullet.traveledDistance,
                    penetrationEnergy: energy,
                    source: bullet.launchSource,
                    sourceTeam: bullet.ownerTeam,
                    infectionSource: bullet.infectionSource,
                  },
                )
              : this.room.damage.damageBot(
                  target,
                  bullet.ownerId,
                  hitDamage,
                  bullet.weapon,
                  knockback,
                  now,
                  bullet.id,
                  settings,
                  {
                    headshot,
                    weakpoint,
                    hitZone,
                    distance: bullet.traveledDistance,
                    penetrationEnergy: energy,
                    source: bullet.launchSource,
                    sourceTeam: bullet.ownerTeam,
                    infectionSource: bullet.infectionSource,
                  },
                );
          if (damageApplied)
            this.room.replication.broadcast({
              t: 'bulletImpact',
              id: bullet.id,
              ownerId: bullet.ownerId,
              targetId,
              weapon: bullet.weapon,
              kind: 'player',
              headshot,
              x: bullet.x,
              y: bullet.y,
              z: bullet.z,
            });
          if ((target.shieldHp || 0) < shieldBefore) {
            this.endBullet(id, 'shield');
            ended = true;
            break;
          }

          // Every firearm uses the same player-penetration model. Energy loss is
          // determined by the weapon, never by the victim's remaining HP. World
          // geometry is resolved independently by the optional arcade cover perk.
          const retention = clamp(
            finiteNumber(resolveWeaponSpec(bullet.weapon, bullet.attachments)?.playerPenetrationRetention, 0),
            0,
            1,
          );
          bullet.penetrationEnergy = energy * retention;
          if (retention <= 0 || bullet.penetrationEnergy < MIN_PLAYER_PENETRATION_ENERGY) {
            this.endBullet(id, 'spent');
            ended = true;
            break;
          }

          // Advance a couple of millimeters beyond the actor surface before
          // looking for the next target/world hit in this same coarse segment.
          const epsilonT = Math.min(1, impactT + Math.min(0.002 / segmentDistance, 0.01));
          const epsilonDistance = segmentDistance * (epsilonT - impactT);
          bullet.x = previousX + (segmentEndX - previousX) * epsilonT;
          bullet.y = previousY + (segmentEndY - previousY) * epsilonT;
          bullet.z = previousZ + (segmentEndZ - previousZ) * epsilonT;
          bullet.traveledDistance += epsilonDistance;
          if (epsilonT >= 1) segmentDone = true;
        }
        if(!ended && motion && step*speed>=motion.distance-1e-5)bullet.soccerPath.shift();
        if (!ended && gravity > 0) bullet.vy -= gravity * step;
      }
      if (
        !ended &&
        (bullet.explosionRadius > 0 || bullet.weapon==='soccerBall') &&
        now - bullet.lastBroadcast >= EXPLOSIVE_PROJECTILE_BROADCAST_MS
      ) {
        bullet.lastBroadcast = now;
        this.room.replication.broadcast({
          t: 'projectileState',
          id: bullet.id,
          weapon: bullet.weapon,
          x: bullet.x,
          y: bullet.y,
          z: bullet.z,
          vx: bullet.vx,
          vy: bullet.vy,
          vz: bullet.vz,
          gravity: bullet.gravity,
          at: now,
        });
      }
      if (!ended && now >= lifeEnd) this.endBullet(id, 'expired');
    }
  }
  endBullet(id, reason) {
    if (!this.room.bullets.has(id)) return;
    this.room.bullets.delete(id);
    this.room.replication.broadcast({
      t: 'bulletEnd',
      id,
      reason,
    });
  }

  // Either event may arrive alone. Save the authoritative snapshot exactly
  // once, before closing an errored socket. Late events cannot evict its heir.
}
