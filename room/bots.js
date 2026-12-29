import { earthquakeAimOffset } from '../earthquake-motion.js';
import { actorDetour } from '../bot-steering.js';
import { usesLayeredNavigation } from '../bot-navigation.js';
import { actorScale, roleMovement } from '../actor-rules.js';
import { infectionAbilityActive } from '../infection-rules.js';
import { PLAYER_HEIGHT, PLAYER_RADIUS, MAX_STEP_HEIGHT } from '../world-geometry.js';
import {
  weaponFamily,
  weaponSpreadRadians,
  weaponHeatAfterDelay,
  weaponHeatAfterShot,
  CROUCH_HEIGHT,
  EQUIPMENT_WEAPON_RECOVER_MS,
  zombieWaveSpec,
  gameModeSpec,
  TACTICAL_THROW_SPEED,
  TACTICAL_THROW_LOFT,
  equipmentCollisionRadius,
  GROUND_FOLLOW_DROP,
} from '../game-config.js';
import { normalizeTeam } from '../team-model.js';
import {
  advanceVerticalMotion,
  advanceKnockback,
  sweepHorizontalMovement,
  createTraversalPlan,
  traversalPose,
  tacticalThrowVelocity,
  LADDER_CLIMB_SPEED,
  ladderById,
  ladderClimbPoint,
  ladderBottomExitPoint,
  ladderTopExitPoint,
  findLadderEntry,
  ladderClimbStep,
} from '../movement-model.js';
import {
  BOT_DIFFICULTIES,
  safeBotDifficulty,
  approachAngle as botApproachAngle,
  approachValue as botApproachValue,
  botWeaponRole,
  botCanNotice,
  chooseVisibleBotTarget,
  trackBotTarget,
  aimBotAtTarget,
  botBurstSize,
  botBurstPause,
  botEquipmentDelay,
  botAimNoiseRadians,
  botAimToleranceRadians,
} from '../bot-ai.js';
import { matchMode, combatantsAreFriendly, matchUsesTeams } from '../core/rules.js';
import {
  finiteNumber,
  normalizeAngle,
  clamp,
  shotgunPelletAngles,
  spreadShotAngles,
  shotLaunchPose,
} from '../core/math.js';
import {
  safeBotWeapon,
  safeTactical,
  safeLethal,
  freshAmmo,
  freshEquipment,
  safeWeapon,
  effectiveWeaponRules,
} from '../core/inventory.js';
import { publicBot, publicLadderState } from '../core/snapshots.js';
import { BOT_TARGET_MEMORY_MS, BOT_PATROL_STALL_MS, BOT_PATROL_MAX_MS } from '../core/limits.js';
export class BotsService {
  constructor(room) {
    this.room = room;
  }
  advanceBotVertical(bot, dt, settings) {
    if (!bot.infectionAirborne && !bot.botAirborne) return;
    const g = this.room.world.geometry,
      height = g.PLAYER_HEIGHT * actorScale(bot),
      radius = g.PLAYER_RADIUS * actorScale(bot);
    let remaining = Math.min(0.15, Math.max(0, dt));
    while (remaining > 1e-7) {
      const step = Math.min(1 / 60, remaining),
        next = advanceVerticalMotion(bot.y, bot.verticalVelocity || 0, settings.movement.gravity, step),
        ceiling = this.room.world.worldCollision.resolveCeilingCollision(bot.y, next.y, bot.x, bot.z, height, radius),
        floor = g.worldSupportHeight(bot.x, bot.z, bot.y, false, radius);
      bot.y = ceiling.y;
      bot.verticalVelocity = ceiling.hit ? 0 : next.velocity;
      remaining -= step;
      if (bot.y <= floor && bot.verticalVelocity <= 0) {
        bot.y = floor;
        bot.verticalVelocity = 0;
        bot.infectionAirborne = false;
        bot.botAirborne = false;
        bot.serverGrounded = true;
        break;
      }
    }
  }
  stepBots(now, dt, settings, meta) {
    const humans = this.room.ctx
      .getWebSockets()
      .map((socket) => ({
        kind: 'human',
        socket,
        target: socket.deserializeAttachment() || {},
      }))
      .filter(
        ({ target }) =>
          target.clientId && !target.replaced && target.hp > 0 && now >= (target.wastedUntil || 0),
      );
    const difficulty = safeBotDifficulty(meta?.botDifficulty),
      profile = BOT_DIFFICULTIES[difficulty],
      mode = matchMode(meta.match),
      flowNodes = Array.isArray(this.room.world.geometry.COMBAT_FLOW_NODES)
        ? this.room.world.geometry.COMBAT_FLOW_NODES
        : [];
    const eyeY = (actor) =>
      finiteNumber(actor?.y, this.room.world.geometry.terrainHeight(actor?.x || 0, actor?.z || 0)) +
      (actor?.crouched ? CROUCH_HEIGHT * 0.67 : 1.05);
    const startReload = (bot, weapon, weaponSettings) => {
      if (bot.reloadAt) return;
      bot.reloadAt = now + weaponSettings.reloadMs;
      bot.reloadWeapon = weapon;
      bot.ads = false;
      bot.sprinting = false;
    };
    for (let i = 0; i < this.room.bots.length; i += 1) {
      const bot = this.room.bots[i];
      bot.velocityX = 0;
      bot.velocityZ = 0;
      bot.moveSpeed = 0;
      bot.sprinting = false;
      if (bot.hp <= 0) {
        bot.telegraphUntil = 0;
        if (bot.boss) {
          bot.weakpointUntil = 0;
          bot.bossPhase = 'chase';
          bot.bossPhaseEndsAt = 0;
        }
        if (bot.zombie || mode === 'infection') continue;
        if (now >= bot.wastedUntil) {
          this.room.rewards?.clearVeil?.(bot.id,now);
          const actors = [...humans.map(({ target }) => target), ...this.room.bots],
            spawn = this.room.spawns.selectSpawn(
              mode,
              bot.team,
              actors,
              i + Math.floor(Math.random() * this.room.world.spawns.spawnPointCount(mode, bot.team)),
              bot.id,
              now,
            ),
            primary = safeBotWeapon(bot.primaryWeapon || bot.weapon),
            tactical = safeTactical(bot.tactical),
            lethal = safeLethal(bot.lethal);
          if (!spawn) continue;
          // A route is local to one life and its starting position.
          Object.assign(bot, spawn, {
            routePath: [],
            routeCheckAt: 0,
            moveFacingYaw: spawn.yaw,
            actorDetour: null,
            botAirborne: false,
            hp: 100,
            wastedUntil: 0,
            ufoDeath: false,
            regenAt: 0,
            velocityX: 0,
            velocityZ: 0,
            moveSpeed: 0,
            sprinting: false,
            ads: false,
            weapon: primary,
            primaryWeapon: primary,
            ammo: freshAmmo(),
            equipment: freshEquipment(tactical, lethal),
            tactical,
            lethal,
            reloadAt: 0,
            reloadWeapon: '',
            flashUntil: 0,
            equipmentDisruptedUntil: 0,
            flashSpin: 0,
            traversal: null,
            ladder: null,
            targetId: '',
            targetLockUntil: 0,
            reactionReadyAt: 0,
            aimYaw: finiteNumber(spawn.yaw, 0),
            aimPitch: 0,
            aimNoiseYaw: 0,
            aimNoisePitch: 0,
            aimNoiseUntil: 0,
            quakeVelocityX: 0,
            quakeVelocityZ: 0,
            quakeControlUntil: 0,
            quakeAimYaw: 0,
            quakeAimPitch: 0,
            burstShotsLeft: 0,
            burstPauseUntil: 0,
            fireHeat: 0,
            fireHeatAt: 0,
            combatRecoverUntil: 0,
            nextEquipmentAt: now + botEquipmentDelay(profile),
            navX: spawn.x,
            navZ: spawn.z,
            navUntil: 0,
            navNodeIndex: -1,
            lastMovedAt: now,
            lastSeenTargetId: '',
            lastSeenAt: 0,
            lastKnownX: spawn.x,
            lastKnownY: spawn.y,
            lastKnownZ: spawn.z,
            patrolX: spawn.x,
            patrolY: spawn.y,
            patrolZ: spawn.z,
            patrolUntil: 0,
            patrolNodeIndex: -1,
            previousPatrolNode: -1,
          });
          this.room.combatHistory.delete(bot.id);
          this.room.replication.broadcast({
            t: 'respawn',
            at: now,
            player: publicBot(bot),
          });
        }
        continue;
      }
      // An abducted bot is held at the same authoritative anchor as a human.
      if (now < finiteNumber(bot.abductedUntil, 0)) {
        bot.ads = false;
        bot.targetId = '';
        continue;
      }
      if (!finiteNumber(bot.nextEquipmentAt, 0)) bot.nextEquipmentAt = now + botEquipmentDelay(profile);
      if (!Number.isFinite(Number(bot.aimYaw))) bot.aimYaw = finiteNumber(bot.yaw, 0);
      if (!Number.isFinite(Number(bot.aimPitch))) bot.aimPitch = 0;
      // Undo the previous rendered disturbance before normal AI tracking runs.
      bot.aimYaw = normalizeAngle(bot.aimYaw - finiteNumber(bot.quakeAimYaw, 0));
      bot.aimPitch -= finiteNumber(bot.quakeAimPitch, 0);
      bot.quakeAimYaw = bot.quakeAimPitch = 0;
      if (mode === 'infection' && now < (bot.frozenUntil || 0)) continue;
      if (mode === 'infection') this.room.infection.botAir(bot, now, dt, settings);
      this.advanceBotVertical(bot, dt, settings);
      if (bot.traversal) {
        bot.ads = false;
        bot.sprinting = false;
        const pose = traversalPose(bot.traversal, now);
        if (pose) {
          bot.x = pose.x;
          bot.y = pose.y;
          bot.z = pose.z;
          if (pose.done) {
            bot.x = bot.traversal.endX;
            bot.y = bot.traversal.endY;
            bot.z = bot.traversal.endZ;
            bot.traversal = null;
            bot.lastMovedAt = now;
          } else continue;
        } else bot.traversal = null;
      }
      if (bot.ladder) {
        bot.ads = false;
        bot.sprinting = false;
        const ladder = ladderById(this.room.world.geometry.LADDERS, bot.ladder.id);
        if (!ladder) bot.ladder = null;
        else {
          const cp = ladderClimbPoint(ladder, 0.34),
            dir = Number(bot.ladder.climbDir) || 1;
          bot.x = cp.x;
          bot.z = cp.z;
          bot.y = ladderClimbStep(ladder, bot.y, dir, dt);
          bot.moveSpeed = LADDER_CLIMB_SPEED;
          if (dir > 0 && bot.y >= ladder.topY - 0.105) {
            const target = ladderTopExitPoint(ladder, 0.34),
              seq = ++bot.ladderSeq;
            bot.x = target.x;
            bot.y = target.y;
            bot.z = target.z;
            bot.ladder = null;
            bot.moveSpeed = 0;
            bot.lastMovedAt = now;
            this.room.replication.broadcast({
              t: 'ladder',
              id: bot.id,
              seq,
              accepted: true,
              action: 'dismount',
              end: 'top',
              x: bot.x,
              y: bot.y,
              z: bot.z,
              ladder: null,
            });
          } else if (dir < 0 && bot.y <= ladder.bottomY + 0.005) {
            const target = ladderBottomExitPoint(ladder, 0.34),
              seq = ++bot.ladderSeq;
            bot.x = target.x;
            bot.y = target.y;
            bot.z = target.z;
            bot.ladder = null;
            bot.moveSpeed = 0;
            bot.lastMovedAt = now;
            this.room.replication.broadcast({
              t: 'ladder',
              id: bot.id,
              seq,
              accepted: true,
              action: 'dismount',
              end: 'bottom',
              x: bot.x,
              y: bot.y,
              z: bot.z,
              ladder: null,
            });
          }
          if (bot.ladder) continue;
        }
      }
      const closeInfectionThreat =
        mode === 'infection' &&
        !bot.infected &&
        now - (bot.lastSeenAt || 0) < 2000 &&
        Math.hypot(bot.x - bot.lastKnownX, bot.z - bot.lastKnownZ) < 12;
      const botWeapon =
        mode === 'infection'
          ? safeWeapon(
              bot.primaryOwned &&
                !(['sniper', 'battleRifle'].includes(weaponFamily(bot.primaryWeapon)) && closeInfectionThreat)
                ? bot.primaryWeapon
                : 'pistol',
            )
          : safeBotWeapon(bot.primaryWeapon || bot.weapon);
      if (mode !== 'infection') bot.primaryWeapon = botWeapon;
      bot.weapon = botWeapon;
      const weaponSettings = effectiveWeaponRules(settings, bot, botWeapon),
        resolvedWeapon = weaponSettings.spec;
      if (bot.reloadAt && now >= bot.reloadAt) {
        if (weaponFamily(botWeapon) === 'shotgun') {
          bot.ammo[botWeapon] = Math.min(resolvedWeapon.mag, (bot.ammo[botWeapon] || 0) + 1);
          if (bot.ammo[botWeapon] < resolvedWeapon.mag) {
            bot.reloadAt = now + weaponSettings.reloadMs;
            bot.reloadWeapon = botWeapon;
          } else {
            bot.reloadAt = 0;
            bot.reloadWeapon = '';
          }
        } else {
          bot.ammo[botWeapon] = resolvedWeapon.mag;
          bot.reloadAt = 0;
          bot.reloadWeapon = '';
        }
      }
      if (now < finiteNumber(bot.flashUntil, 0)) {
        bot.ads = false;
        bot.yaw = normalizeAngle(bot.yaw + dt * (bot.flashSpin || 2.2));
        bot.aimYaw = bot.yaw;
        const step = settings.movement.walkSpeed * 0.22 * dt,
          dx = Math.sin(bot.yaw) * step,
          dz = Math.cos(bot.yaw) * step;
        if (
          !this.room.world.worldCollision.worldBlockedAt(bot.x + dx, bot.z + dz, bot.y, PLAYER_HEIGHT, 0.34)
        ) {
          bot.x += dx;
          bot.z += dz;
          bot.y = this.room.world.geometry.worldSupportHeight(bot.x, bot.z, bot.y);
          bot.lastMovedAt = now;
        }
        continue;
      }

      // Reuse the tick's player snapshot in modes where health cannot
      // change until the simulation processes projectiles after this pass.
      const solidActors =
        bot.zombie || mode === 'infection'
          ? this.room.movement.solidActors(bot.id, now)
          : [
              ...humans.map((h) => h.target),
              ...this.room.bots.filter((b) => b !== bot && b.hp > 0 && now >= (b.wastedUntil || 0)),
            ];
      let navigationDrop = false;
      const tryTraverse = (ax, az) => {
        if (bot.boss) return false;
        const len = Math.hypot(ax, az);
        if (len < 0.2 || bot.traversal || bot.ladder) return false;
        const dirX = ax / len,
          dirZ = az / len,
          ladderEntry = findLadderEntry({
            ladders: this.room.world.geometry.LADDERS,
            x: bot.x,
            y: bot.y,
            z: bot.z,
            dirX,
            dirZ,
            radius: 0.34,
            grounded: true,
          });
        if (
          ladderEntry &&
          !this.room.movement.actorBlocksAt(
            ladderEntry.attachX,
            ladderEntry.attachZ,
            ladderEntry.attachY,
            bot.x,
            bot.z,
            solidActors,
            PLAYER_HEIGHT,
          )
        ) {
          const seq = ++bot.ladderSeq;
          bot.x = ladderEntry.attachX;
          bot.y = ladderEntry.attachY;
          bot.z = ladderEntry.attachZ;
          bot.ladder = {
            id: String(ladderEntry.ladderId),
            seq,
            phase: 'climb',
            entry: ladderEntry.entry === 'top' ? 'top' : 'bottom',
            climbDir: ladderEntry.entry === 'top' ? -1 : 1,
          };
          bot.ads = false;
          bot.sprinting = false;
          this.room.replication.broadcast({
            t: 'ladder',
            id: bot.id,
            seq,
            accepted: true,
            action: 'attach',
            x: bot.x,
            y: bot.y,
            z: bot.z,
            ladder: publicLadderState(bot.ladder),
          });
          return true;
        }
        const candidate = this.room.world.worldCollision.findTraversalCandidate({
          x: bot.x,
          y: bot.y,
          z: bot.z,
          dirX,
          dirZ,
          height: PLAYER_HEIGHT,
          radius: PLAYER_RADIUS,
          airborne: false,
        });
        if (
          !candidate ||
          candidate.endGrounded === false ||
          this.room.movement.actorBlocksAt(
            candidate.endX,
            candidate.endZ,
            candidate.endY,
            bot.x,
            bot.z,
            solidActors,
            PLAYER_HEIGHT,
          )
        )
          return false;
        const plan = createTraversalPlan(candidate, bot.x, bot.y, bot.z, now, ++bot.traverseSeq);
        if (!plan) return false;
        bot.traversal = plan;
        bot.ads = false;
        bot.sprinting = false;
        this.room.replication.broadcast({
          t: 'traverse',
          id: bot.id,
          accepted: true,
          ...plan,
        });
        return true;
      };
      const tryMove = (ax, az, step) => {
        const fromX = bot.x,
          fromZ = bot.z,
          bodyScale = actorScale(bot),
          bodyRadius = bot.boss ? PLAYER_RADIUS * bodyScale : 0.34,
          strictCharge = bot.boss && bot.bossKind === 'ravager' && bot.bossPhase === 'attack';
        let chargeBlocked = false;
        const out = sweepHorizontalMovement({
          x: bot.x,
          y: bot.y,
          z: bot.z,
          dx: ax * step,
          dz: az * step,
          grounded: !bot.infectionAirborne && !bot.botAirborne,
          arenaLimit: this.room.world.geometry.ARENA_LIMIT,
          followDrop: usesLayeredNavigation(this.room.world) ? MAX_STEP_HEIGHT : GROUND_FOLLOW_DROP,
          supportHeight: (x, z, y) => usesLayeredNavigation(this.room.world) ? this.room.world.worldCollision.worldFootingHeight(x,z,y,y,false,bodyRadius) : this.room.world.geometry.worldSupportHeight(x, z, y, false, bodyRadius),
          stepUpHeight: (x, z, y, maxStep) =>
            this.room.world.geometry.worldStepUpHeight(x, z, y, maxStep, bodyRadius),
          maxStepHeight: MAX_STEP_HEIGHT,
          blockedAt: (x, z, y, fx, fz, fromY) => {
            if (strictCharge && chargeBlocked) return true;
            const blocked =
              this.room.world.worldCollision.worldMoveBlockedAt(
                x,
                z,
                y,
                fx,
                fz,
                PLAYER_HEIGHT * bodyScale,
                bodyRadius,
                fromY,
              ) ||
              this.room.movement.actorBlocksAt(
                x,
                z,
                y,
                fx,
                fz,
                solidActors,
                PLAYER_HEIGHT * bodyScale,
                PLAYER_RADIUS * bodyScale,
              );
            if (strictCharge && blocked) chargeBlocked = true;
            return blocked;
          },
        });
        if (strictCharge) bot.bossChargeBlocked = chargeBlocked;
        if (!out.grounded && !bot.infectionAirborne && !bot.botAirborne) {
          if (!navigationDrop) {
            bot.velocityX = 0;
            bot.velocityZ = 0;
            bot.moveSpeed = 0;
            return false;
          }
          bot.botAirborne = true;
          bot.verticalVelocity = 0;
          bot.serverGrounded = false;
        }
        const moved = Math.hypot(out.x - fromX, out.z - fromZ) > 0.005;
        bot.x = out.x;
        bot.y = out.y;
        bot.z = out.z;
        if (dt > 1e-6) {
          bot.velocityX = (out.x - fromX) / dt;
          bot.velocityZ = (out.z - fromZ) / dt;
          bot.moveSpeed = Math.hypot(bot.velocityX, bot.velocityZ);
        } else {
          bot.velocityX = 0;
          bot.velocityZ = 0;
          bot.moveSpeed = 0;
        }
        if (moved) bot.lastMovedAt = now;
        return moved;
      };
      const chooseRouteNode = (goalX, goalZ) => {
        let best = null;
        for (let nodeIndex = 0; nodeIndex < flowNodes.length; nodeIndex++) {
          if (nodeIndex === bot.navNodeIndex) continue;
          const node = flowNodes[nodeIndex],
            px = finiteNumber(node?.x, 0),
            pz = finiteNumber(node?.z, 0),
            py = this.room.world.geometry.worldSupportHeight(px, pz, bot.y),
            fromDist = Math.hypot(px - bot.x, pz - bot.z),
            goalDist = Math.hypot(goalX - px, goalZ - pz);
          if (
            fromDist < 3 ||
            fromDist > 58 ||
            this.room.world.worldCollision.worldBlockedAt(
              px,
              pz,
              py,
              PLAYER_HEIGHT * actorScale(bot),
              bot.boss ? PLAYER_RADIUS * actorScale(bot) : 0.34,
            )
          )
            continue;
          if (
            !this.room.world.serverCollision.actorHasLineOfSight(
              {
                x: bot.x,
                y: bot.y,
                z: bot.z,
              },
              {
                x: px,
                y: py,
                z: pz,
              },
            )
          )
            continue;
          const directGoal = Math.hypot(goalX - bot.x, goalZ - bot.z),
            progress = Math.max(-8, directGoal - goalDist),
            score = fromDist * 0.34 + goalDist - progress * 1.25 + Math.random() * 2.5;
          if (!best || score < best.score)
            best = {
              score,
              nodeIndex,
              x: px,
              z: pz,
            };
        }
        return best;
      };
      const moveToward = (goalX, goalZ, speed, stopDistance = 0.65, goalY = null) => {
        const navigator = this.room.navigator;
        const goal = navigator.approach(bot, {
          x: goalX,
          z: goalZ,
          y: goalY ?? this.room.world.geometry.worldSupportHeight(goalX, goalZ, bot.y),
        });
        navigationDrop = !!goal.drop;
        if (navigationDrop) {
          stopDistance = 0.05;
          bot.routePath = [];
        }
        goalX = goal.x;
        goalZ = goal.z;
        goalY = goal.y;
        if (stopDistance <= 1 && Math.abs(goalY-bot.y) >= 0.35) stopDistance = Math.min(stopDistance, 0.25);
        if (goal.ladderDirX != null) {
          stopDistance = 0.1;
          if (Math.hypot(goalX - bot.x, goalZ - bot.z) < 1.4 && tryTraverse(goal.ladderDirX, goal.ladderDirZ))
            return true;
        }
        if (Math.hypot(goalX - bot.x, goalZ - bot.z) <= stopDistance && Math.abs(goalY - bot.y) < 0.35) return true;
        if (mode === 'infection' && infectionAbilityActive(bot, now)) {
          const dx = goalX - bot.x,
            dz = goalZ - bot.z,
            d = Math.hypot(dx, dz);
          return d > 0.01 && tryMove(dx / d, dz / d, Math.min(d, speed * dt));
        }
        if (!navigationDrop) {
          const detour = actorDetour(
            bot,
            {
              x: goalX,
              y: goalY,
              z: goalZ,
              stopDistance,
            },
            solidActors,
            this.room.world,
          );
          if (detour) {
            bot.routePath = [];
            const dx = detour.x - bot.x,
              dz = detour.z - bot.z,
              d = Math.hypot(dx, dz);
            bot.moveFacingYaw = Math.atan2(-dx, -dz);
            if (d > 0.05) return tryMove(dx / d, dz / d, Math.min(d, speed * dt));
          }
        }
        if (
          bot.routePath?.length &&
          (Math.hypot(goalX - (bot.routeGoalX || 0), goalZ - (bot.routeGoalZ || 0)) > 7 || Math.abs(goalY - (bot.routeGoalY ?? goalY)) > 0.7)
        )
          bot.routePath = [];
        if (bot.routePath?.length) {
          while (
            bot.routePath.length &&
            Math.hypot(bot.routePath[0].x - bot.x, bot.routePath[0].z - bot.z) < 0.34 && Math.abs(bot.routePath[0].y - bot.y) < 0.35
          )
            bot.routePath.shift();
          if (bot.routePath.length) {
            const p = bot.routePath[0],
              dx = p.x - bot.x,
              dz = p.z - bot.z,
              d = Math.hypot(dx, dz) || 1;
            if (tryMove(dx / d, dz / d, Math.min(d, speed * dt))) return true;
          }
        }
        if (now >= (bot.routeCheckAt || 0)) {
          bot.routeCheckAt = now + 800;
          const target = {
            x: goalX,
            y: goalY,
            z: goalZ,
          };
          if (!this.room.botNavigator.clear(bot, target)) {
            bot.routePath = this.room.botNavigator.route(bot, target, solidActors);
            if(navigator.deferred)bot.routeCheckAt=now+65;
            bot.routeGoalX = goalX;
            bot.routeGoalY = goalY;
            bot.routeGoalZ = goalZ;
            if (bot.routePath.length) {
              const p = bot.routePath.find((p) => Math.hypot(p.x - bot.x, p.z - bot.z) > 0.34 || Math.abs(p.y - bot.y) >= 0.35);
              if (p) {
                const dx = p.x - bot.x,
                  dz = p.z - bot.z,
                  d = Math.hypot(dx, dz) || 1;
                if (tryMove(dx / d, dz / d, Math.min(d, speed * dt)) || tryTraverse(dx / d, dz / d))
                  return true;
              }
            }
          }
        }
        let targetX = goalX,
          targetZ = goalZ,
          usingNav = false;
        if (now < finiteNumber(bot.navUntil, 0) && Math.hypot(bot.navX - bot.x, bot.navZ - bot.z) > 0.9) {
          targetX = bot.navX;
          targetZ = bot.navZ;
          usingNav = true;
        } else if (bot.navUntil) {
          bot.navUntil = 0;
          bot.navNodeIndex = -1;
        }
        let dx = targetX - bot.x,
          dz = targetZ - bot.z,
          d = Math.hypot(dx, dz);
        if (d <= stopDistance && Math.abs(goalY-bot.y)<0.35) return true;
        if (d < 1e-5) return false;
        const effectiveSpeed = bot.ads
            ? speed * Math.max(0.5, Math.min(1.25, finiteNumber(resolvedWeapon.adsMoveSpeedScale, 1)))
            : speed,
          ux = dx / d,
          uz = dz / d,
          step = Math.min(Math.max(0, d - stopDistance), effectiveSpeed * dt);
        bot.moveFacingYaw = Math.atan2(-dx, -dz);
        bot.sprinting = effectiveSpeed > settings.movement.walkSpeed * 1.08 && !bot.ads;
        if (tryMove(ux, uz, step) || tryTraverse(ux, uz)) return true;
        const side = bot.strafeDir || 1,
          sx = -uz * side,
          sz = ux * side;
        if (tryMove(sx, sz, step * 0.76)) return true;
        if (tryMove(-sx, -sz, step * 0.76)) {
          bot.strafeDir = -side;
          return true;
        }
        if (usingNav) {
          bot.navUntil = 0;
          bot.navNodeIndex = -1;
        }
        const route = chooseRouteNode(goalX, goalZ);
        if (route) {
          bot.navX = route.x;
          bot.navZ = route.z;
          bot.navUntil = now + 2300;
          bot.navNodeIndex = route.nodeIndex;
          dx = route.x - bot.x;
          dz = route.z - bot.z;
          d = Math.hypot(dx, dz);
          if (d > 0.2) {
            const rx = dx / d,
              rz = dz / d;
            bot.moveFacingYaw = Math.atan2(-dx, -dz);
            if (tryMove(rx, rz, Math.min(d, effectiveSpeed * dt)) || tryTraverse(rx, rz)) return true;
          }
        }
        return false;
      };
      if (mode !== 'infection' && (bot.quakeVelocityX || bot.quakeVelocityZ)) {
        const quake = advanceKnockback(bot.quakeVelocityX, bot.quakeVelocityZ, dt),
          distance = Math.hypot(quake.dx, quake.dz);
        if (distance > 0.001) tryMove(quake.dx / distance, quake.dz / distance, distance);
        bot.quakeVelocityX = quake.xVelocity;
        bot.quakeVelocityZ = quake.zVelocity;
      }
      if (mode === 'infection') {
        const knock = advanceKnockback(bot.knockVelocityX || 0, bot.knockVelocityZ || 0, dt),
          d = Math.hypot(knock.dx, knock.dz);
        if (d > 0.001) tryMove(knock.dx / d, knock.dz / d, d);
        bot.knockVelocityX = knock.xVelocity;
        bot.knockVelocityZ = knock.zVelocity;
        if (now < (bot.frozenUntil || 0)) continue;
        if (meta.match.infectionPhase === 'buy') {
          const goal = this.room.infection.botHold(bot, now);
          moveToward(goal.x, goal.z, settings.movement.runSpeed * 0.8, 2);
          continue;
        }
      }
      if (bot.zombie) {
        bot.ads = false;
        bot.reloadAt = 0;
        bot.reloadWeapon = '';
        const targetEntry = humans
          .filter(({ target }) => target.hp > 0)
          .sort(
            (a, b) =>
              Math.hypot(a.target.x - bot.x, a.target.z - bot.z) -
              Math.hypot(b.target.x - bot.x, b.target.z - bot.z),
          )[0];
        if (!targetEntry) {
          bot.telegraphUntil = 0;
          if (bot.boss) {
            bot.bossPhase = 'chase';
            bot.weakpointUntil = 0;
            bot.bossPhaseEndsAt = 0;
          }
          continue;
        }
        // Refresh attachment: an earlier zombie may already have hit this player.
        const target = targetEntry.socket.deserializeAttachment() || {};
        if (target.hp <= 0) continue;
        if (bot.boss) {
          this.room.moon.stepBossAttack(bot, humans, now, dt, settings, meta, moveToward, tryMove);
          continue;
        }
        const rules = zombieWaveSpec(meta.match.wave),
          dx = target.x - bot.x,
          dz = target.z - bot.z,
          d = Math.hypot(dx, dz);
        bot.yaw = Math.atan2(-dx, -dz);
        bot.aimYaw = bot.yaw;
        bot.aimPitch = 0;
        const visible = this.room.world.serverCollision.actorHasLineOfSight(bot, target);
        if (visible) bot.navUntil = 0;
        if (d > rules.reach * 0.75 || !visible || Math.abs(target.y - bot.y) > 1.25)
          moveToward(target.x, target.z, rules.speed * (profile.waveSpeedScale ?? 1), 0.65, target.y);
        if (
          !this.room.rewards?.veil?.(bot.id,now) && d <= rules.reach &&
          Math.abs(target.y - bot.y) <= 1.25 &&
          visible &&
          now >= finiteNumber(bot.nextMeleeAt, 0)
        ) {
          bot.nextMeleeAt = now + rules.attackMs * (profile.waveDelayScale ?? 1);
          bot.attackAt = now;
          this.room.damage.damageHuman(
            targetEntry.socket,
            target,
            bot.id,
            rules.damage * (profile.waveDamageScale ?? 1),
            'zombie',
            {
              x: (dx / (d || 1)) * 1.4,
              z: (dz / (d || 1)) * 1.4,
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
        continue;
      }
      const targetCandidates = [];
      const consider = (kind, target, socket = null) => {
        if (
          !target ||
          target.hp <= 0 ||
          combatantsAreFriendly(mode, bot.id, bot.team, target.id || target.clientId, target.team) ||
          target.id === bot.id ||
          target.clientId === bot.id
        )
          return;
        const tx = finiteNumber(target.x, 0),
          tz = finiteNumber(target.z, 0),
          dx = tx - bot.x,
          dz = tz - bot.z,
          d2 = dx * dx + dz * dz,
          id = String(target.clientId || target.id || '');
        targetCandidates.push({
          kind,
          target,
          socket,
          id,
          dx,
          dz,
          d2,
          botX: bot.x,
          botZ: bot.z,
          visible:
            (mode !== 'infection' ||
              (d2 < 85 * 85 &&
                (-Math.sin(bot.yaw) * dx - Math.cos(bot.yaw) * dz) / Math.max(0.01, Math.sqrt(d2)) > -0.25)) &&
            botCanNotice(profile, bot, dx, dz, id === bot.targetId && now - (bot.lastSeenAt || 0) <= 250),
        });
      };
      for (const h of humans) consider('human', h.target, h.socket);
      for (const other of this.room.bots) {
        if (other === bot || other.hp <= 0 || now < (other.wastedUntil || 0)) continue;
        consider('bot', other, null);
      }
      const nearest = chooseVisibleBotTarget(targetCandidates, bot.targetId, bot.targetLockUntil, now, (item) =>
        this.room.effects.actorLineOfSight(bot, item.target, now),
      );
      if (mode === 'infection' && !bot.infected) {
        const entry = {
          actor: bot,
          socket: null,
        };
        if (profile.equipmentEnabled !== false && nearest && nearest.d2 < 18 * 18 && nearest.d2 > 3 * 3) {
          bot.aimYaw = Math.atan2(-nearest.dx, -nearest.dz);
          bot.aimPitch = 0.05;
          this.room.infection.action(entry, 'frost', now);
        }
      }
      if (mode === 'infection' && !nearest) {
        if (bot.infected) {
          const goal = this.room.infection.botSearch(bot, now),
            movement = roleMovement(settings.movement, mode, bot, now);
          moveToward(goal.x, goal.z, movement.runSpeed * profile.moveRun, 1.4, goal.y);
          bot.yaw = botApproachAngle(
            bot.yaw,
            bot.moveFacingYaw ?? Math.atan2(-(goal.x - bot.x), -(goal.z - bot.z)),
            2.5 * dt,
          );
          if (profile.equipmentEnabled !== false) this.room.infection.claw(
            {
              actor: bot,
              socket: null,
            },
            now,
          );
        } else {
          const goal = this.room.infection.botHold(bot, now);
          moveToward(goal.x, goal.z, settings.movement.walkSpeed * 0.8, 2);
          if (
            (bot.ammo[botWeapon] || 0) < resolvedWeapon.mag * 0.6 &&
            !bot.reloadAt &&
            this.room.infection.botCover(bot, now)
          )
            startReload(bot, botWeapon, weaponSettings);
          if (bot.infectionGear?.barricade)
            this.room.infection.field.build(
              {
                actor: bot,
                socket: null,
              },
              now,
            );
          bot.yaw = normalizeAngle(bot.yaw + dt * 0.5);
        }
        continue;
      }
      if (!nearest) {
        bot.ads = false;
        const memoryActive = bot.lastSeenAt && now - bot.lastSeenAt <= (profile.targetMemoryMs ?? BOT_TARGET_MEMORY_MS);
        if (!memoryActive) {
          bot.targetId = '';
          bot.reactionReadyAt = 0;
          bot.burstShotsLeft = 0;
          if (!bot.infected && (bot.ammo[botWeapon] || 0) < resolvedWeapon.mag * 0.42 && !bot.reloadAt)
            startReload(bot, botWeapon, weaponSettings);
        }
        const patrolSpeed = settings.movement.walkSpeed * 0.68 * profile.moveWalk;
        if (memoryActive) bot.patrolUntil = 0;
        const remaining = Math.hypot(bot.patrolX - bot.x, (bot.patrolY ?? bot.y)-bot.y, bot.patrolZ - bot.z);
        if (remaining < bot.patrolBest - 0.5) {
          bot.patrolBest = remaining;
          bot.patrolProgressAt = now;
        }
        const stalled = now - bot.patrolProgressAt >= BOT_PATROL_STALL_MS && now - (bot.lastMovedAt || 0) >= BOT_PATROL_STALL_MS;
        if (!memoryActive && (now >= finiteNumber(bot.patrolUntil, 0) || (remaining < 1.2 && Math.abs((bot.patrolY ?? bot.y)-bot.y)<0.35) || stalled)) {
          let picked = false,
            bestNode = null;
          // Spread idle teammates over different destinations. A bot with a
          // target or an expired patrol no longer reserves its previous node.
          const taken = new Set();
          if (matchUsesTeams(mode))
            for (const peer of this.room.bots) {
              if (
                peer !== bot &&
                peer.team === bot.team &&
                peer.hp > 0 &&
                !peer.targetId &&
                peer.patrolUntil > now &&
                peer.patrolNodeIndex >= 0
              )
                taken.add(peer.patrolNodeIndex);
            }
          for (let nodeIndex = 0; nodeIndex < flowNodes.length; nodeIndex++) {
            if (nodeIndex === bot.patrolNodeIndex || taken.has(nodeIndex)) continue;
            const node = flowNodes[nodeIndex],
              px = node.x,
              pz = node.z,
              py = Number.isFinite(node.y) ? node.y : this.room.world.geometry.worldSupportHeight(px, pz, bot.y),
              distance = Math.hypot(px - bot.x, py-bot.y, pz - bot.z);
            if (
              distance < 11 ||
              distance > 62 ||
              this.room.world.worldCollision.worldBlockedAt(
                px,
                pz,
                py,
                PLAYER_HEIGHT * actorScale(bot),
                bot.boss ? PLAYER_RADIUS * actorScale(bot) : 0.34,
              )
            )
              continue;
            if (
              (Number.isFinite(node.y) ? !this.room.navigator.reachable(bot,{x:px,y:py,z:pz}) : !this.room.world.serverCollision.actorHasLineOfSight(bot, {
                x: px,
                y: py,
                z: pz,
              }))
            )
              continue;
            // Vary the next leg and discourage immediate A-B-A loops.
            const score =
              Math.abs(distance - 34) + Math.random() * 24 + (nodeIndex === bot.previousPatrolNode ? 30 : 0);
            if (!bestNode || score < bestNode.score)
              bestNode = {
                score,
                nodeIndex,
                px,
                py,
                pz,
              };
          }
          bot.previousPatrolNode = bot.patrolNodeIndex;
          if (bestNode) {
            bot.patrolX = bestNode.px;
            bot.patrolY = bestNode.py;
            bot.patrolZ = bestNode.pz;
            bot.patrolNodeIndex = bestNode.nodeIndex;
            picked = true;
          }
          for (let attempt = 0; attempt < 8 && !picked; attempt++) {
            const angle = Math.random() * Math.PI * 2,
              distance = 12 + Math.random() * 26,
              px = clamp(
                bot.x + Math.cos(angle) * distance,
                -this.room.world.geometry.ARENA_LIMIT + 2,
                this.room.world.geometry.ARENA_LIMIT - 2,
              ),
              pz = clamp(
                bot.z + Math.sin(angle) * distance,
                -this.room.world.geometry.ARENA_LIMIT + 2,
                this.room.world.geometry.ARENA_LIMIT - 2,
              ),
              py = this.room.world.geometry.worldSupportHeight(px, pz, bot.y);
            if (
              !this.room.world.worldCollision.worldBlockedAt(
                px,
                pz,
                py,
                PLAYER_HEIGHT * actorScale(bot),
                bot.boss ? PLAYER_RADIUS * actorScale(bot) : 0.34,
              )
            ) {
              bot.patrolX = px;
              bot.patrolY = py;
              bot.patrolZ = pz;
              bot.patrolNodeIndex = -1;
              picked = true;
            }
          }
          if (!picked) bot.patrolNodeIndex = -1;
          // Allow enough time to walk the leg and detour. A blocked route
          // still expires promptly even if the destination is far away.
          bot.patrolBest = Math.hypot(bot.patrolX - bot.x, (bot.patrolY ?? bot.y)-bot.y, bot.patrolZ - bot.z);
          bot.patrolProgressAt = now;
          const verticalLeg = Math.abs((bot.patrolY ?? bot.y)-bot.y) > 0.65;
          // A floor change can require walking away from its final x/z to use
          // a staircase. Allow for the routed distance instead of the straight-line gap.
          const path = verticalLeg ? this.room.navigator.route(bot,{x:bot.patrolX,y:bot.patrolY,z:bot.patrolZ}) : [];
          const routedDistance = path.reduce((sum,p,i)=> {
            const prev=i?path[i-1]:bot;
            return sum+Math.hypot(p.x-prev.x,p.y-prev.y,p.z-prev.z);
          },0);
          bot.patrolUntil =
            now + Math.min(BOT_PATROL_MAX_MS, 1500 + (1250 * Math.max(bot.patrolBest,routedDistance)) / Math.max(0.1, patrolSpeed));
        }
        const goalX = memoryActive ? finiteNumber(bot.lastKnownX, bot.x) : finiteNumber(bot.patrolX, bot.x),
          goalZ = memoryActive ? finiteNumber(bot.lastKnownZ, bot.z) : finiteNumber(bot.patrolZ, bot.z),
          goalY = memoryActive ? finiteNumber(bot.lastKnownY, bot.y) : finiteNumber(bot.patrolY, bot.y),
          distance = Math.hypot(goalX - bot.x, goalY-bot.y, goalZ - bot.z),
          speed = memoryActive ? settings.movement.runSpeed * 0.72 * profile.moveWalk : patrolSpeed;
        if (distance > 0.65) moveToward(goalX, goalZ, speed, 0.65, goalY);
        else if (memoryActive) {
          bot.lastSeenAt = 0;
          bot.lastSeenTargetId = '';
          bot.targetId = '';
        }
        // Route and detour steps can turn without changing the final goal.
        if (bot.moveSpeed > 0.1) bot.moveFacingYaw = Math.atan2(-bot.velocityX, -bot.velocityZ);
        const desiredBody = Number.isFinite(Number(bot.moveFacingYaw)) ? bot.moveFacingYaw : bot.yaw;
        bot.yaw = botApproachAngle(bot.yaw, desiredBody, Math.PI * 2.2 * dt);
        bot.aimYaw = botApproachAngle(bot.aimYaw, bot.yaw, Math.PI * 1.8 * dt);
        bot.aimPitch = botApproachValue(bot.aimPitch, 0, 1.7 * dt);
        continue;
      }
      const target = nearest.target,
        d = Math.sqrt(nearest.d2) || 0.001,
        role = botWeaponRole(botWeapon, profile),
        ux = nearest.dx / d,
        uz = nearest.dz / d;
      trackBotTarget(bot, target, now, profile);
      if (mode === 'infection') {
        bot.lastKnownY = target.y;
        if (now >= (bot.nextTeamPingAt || 0)) {
          bot.nextTeamPingAt = now + 9000;
          this.room.infection.field.ping(
            {
              actor: bot,
              socket: null,
            },
            now,
            target,
          );
        }
      }
      if (mode === 'infection' && bot.infected) {
        this.room.infection.botAct(bot, target, now, moveToward, settings, profile, dt);
        continue;
      }
      if (mode === 'infection' && d < 10) {
        moveToward(bot.x - ux * 6, bot.z - uz * 6, settings.movement.walkSpeed * profile.moveWalk, 0.5);
      } else if (d > role.preferred * 1.12 && mode !== 'infection') {
        const speed =
          d > 16
            ? settings.movement.runSpeed * profile.moveRun
            : settings.movement.walkSpeed * profile.moveWalk;
        moveToward(target.x, target.z, speed, role.preferred, target.y);
      } else if (role.retreatBelow && d < role.retreatBelow) {
        moveToward(bot.x - ux * 6, bot.z - uz * 6, settings.movement.walkSpeed * profile.moveWalk, 0.5);
      } else if (profile.strafe > 0 && d <= role.engage) {
        if (!bot.strafeUntil || now >= bot.strafeUntil) {
          bot.strafeDir = Math.random() < 0.5 ? -1 : 1;
          bot.strafeUntil = now + 650 + Math.random() * 850;
        }
        const sx = -uz * (bot.strafeDir || 1),
          sz = ux * (bot.strafeDir || 1),
          step = settings.movement.walkSpeed * profile.strafe * dt;
        bot.moveFacingYaw = Math.atan2(-nearest.dx, -nearest.dz);
        if (!tryMove(sx, sz, step)) {
          bot.strafeDir = -(bot.strafeDir || 1);
          tryMove(-sx, -sz, step);
        }
      }
      const wantsAds =
        now >= finiteNumber(bot.reactionReadyAt, 0) &&
        d >= role.adsMin &&
        d <= role.engage &&
        !bot.sprinting &&
        !bot.reloadAt;
      bot.ads = !!wantsAds;
      const aimError = aimBotAtTarget(bot, target, now, dt, profile, PLAYER_HEIGHT, eyeY(target) - target.y);
      if (now < finiteNumber(bot.quakeControlUntil, 0)) {
        // Bot tracking remains functional, but its actual firing direction wobbles
        // just as a human's input does. No arbitrary fire lock or damage bonus.
        const offset = earthquakeAimOffset(now, bot.quakeSeed, bot.quakeStrength);
        bot.quakeAimYaw = offset.yaw;
        bot.quakeAimPitch = offset.pitch;
        bot.aimYaw = normalizeAngle(bot.aimYaw + offset.yaw);
        bot.aimPitch += offset.pitch;
      }
      const bodyTarget =
        mode === 'infection' || bot.ads
          ? bot.aimYaw
          : Number.isFinite(Number(bot.moveFacingYaw))
            ? bot.moveFacingYaw
            : bot.aimYaw;
      bot.yaw = botApproachAngle(bot.yaw, bodyTarget, Math.PI * 2.8 * dt);
      const liveAllies = !gameModeSpec(mode).teamBased
        ? []
        : [...humans.map(({ target }) => target), ...this.room.bots].filter(
            (actor) =>
              actor && actor !== bot && actor.hp > 0 && normalizeTeam(actor.team) === normalizeTeam(bot.team),
          );
      if (
        profile.equipmentEnabled !== false &&
        !bot.traversal &&
        !bot.ladder &&
        now >= finiteNumber(bot.nextEquipmentAt, 0) &&
        now >= finiteNumber(bot.equipmentDisruptedUntil, 0) &&
        now >= finiteNumber(bot.reactionReadyAt, 0) &&
        !bot.reloadAt &&
        now >= finiteNumber(bot.combatRecoverUntil, 0)
      ) {
        let kind = '';
        if ((bot.equipment?.[bot.lethal] || 0) > 0 && d >= 9 && d <= 23) kind = bot.lethal;
        else if ((bot.equipment?.[bot.tactical] || 0) > 0 && d >= 8 && d <= 20) kind = bot.tactical;
        if (kind && (kind==='smoke'||!this.room.rewards?.veil?.(bot.id,now))) {
          const explosive = kind === 'frag' || kind === 'sticky',
            dangerRadius = explosive ? 8 : 5,
            targetX =
              kind === 'smoke' && bot.hp < 55 ? (bot.x + target.x) * 0.5 : finiteNumber(target.x, bot.x),
            targetZ =
              kind === 'smoke' && bot.hp < 55 ? (bot.z + target.z) * 0.5 : finiteNumber(target.z, bot.z),
            friendlyNear = liveAllies.some(
              (actor) =>
                Math.hypot(finiteNumber(actor.x) - targetX, finiteNumber(actor.z) - targetZ) < dangerRadius,
            );
          if (!friendlyNear) {
            const throwYaw = Math.atan2(-(targetX - bot.x), -(targetZ - bot.z)),
              throwPitch = clamp((d - 12) * 0.006, -0.02, 0.08),
              throwVelocity = tacticalThrowVelocity(
                throwYaw,
                throwPitch,
                TACTICAL_THROW_SPEED,
                TACTICAL_THROW_LOFT,
              ),
              id = `b${String(bot.id)
                .replace(/[^a-z0-9]/gi, '')
                .slice(-8)}${Math.floor(now % 1e8).toString(36)}`.slice(0, 24),
              g = {
                id,
                kind,
                ownerId: bot.id,
                ownerTeam: normalizeTeam(bot.team),
                radius: equipmentCollisionRadius(kind),
                x: bot.x + throwVelocity.fx * 0.82,
                y: bot.y + PLAYER_HEIGHT - 0.22,
                z: bot.z + throwVelocity.fz * 0.82,
                vx: throwVelocity.vx,
                vy: throwVelocity.vy,
                vz: throwVelocity.vz,
                born: now,
                lastAt: now,
                fuseAt:
                  now + (kind === 'sticky' ? 1850 : kind === 'frag' ? 2300 : kind === 'smoke' ? 1300 : 1650),
                stuck: false,
                rolling: false,
                lastBroadcast: now,
              };
            this.room.throwables.set(id, g);
            bot.equipment[kind] = Math.max(0, (bot.equipment[kind] || 0) - 1);
            bot.spawnProtectedUntil = 0;
            bot.combatRecoverUntil = now + EQUIPMENT_WEAPON_RECOVER_MS;
            bot.nextEquipmentAt = now + botEquipmentDelay(profile);
            bot.ads = false;
            this.room.replication.broadcast({
              t: 'throwable',
              ...g,
              at: now,
            });
          } else bot.nextEquipmentAt = now + 1200;
        } else bot.nextEquipmentAt = now + 1000;
      }
      const tolerance = botAimToleranceRadians(profile, bot.ads),
        automatic = !!resolvedWeapon.automatic;
      const reloadAllowsFire = !bot.reloadAt || (weaponFamily(botWeapon) === 'shotgun' && (bot.ammo[botWeapon] || 0) > 0);
      if (
        (mode !== 'infection' || now >= (bot.infectionReadyAt || 0)) &&
        !bot.traversal &&
        !bot.ladder &&
        d <= role.engage &&
        reloadAllowsFire && !this.room.rewards?.veil?.(bot.id,now) &&
        now >= finiteNumber(bot.reactionReadyAt, 0) &&
        now >= finiteNumber(bot.combatRecoverUntil, 0) &&
        aimError <= tolerance &&
        (!['sniper', 'battleRifle'].includes(weaponFamily(botWeapon)) || bot.ads) &&
        now >= finiteNumber(bot.nextShotAt, 0) &&
        now >= finiteNumber(bot.burstPauseUntil, 0)
      ) {
        if ((bot.ammo[botWeapon] || 0) <= 0) {
          startReload(bot, botWeapon, weaponSettings);
          continue;
        }
        if (weaponFamily(botWeapon) === 'shotgun' && bot.reloadAt) {
          bot.reloadAt = 0;
          bot.reloadWeapon = '';
        }
        if (automatic && finiteNumber(bot.burstShotsLeft, 0) <= 0)
          bot.burstShotsLeft = botBurstSize(profile, d, botWeapon);
        bot.spawnProtectedUntil = 0;
        bot.nextShotAt =
          now +
          Math.max(
            70,
            weaponSettings.cooldownMs * Math.max(1, profile.fireScale) + (automatic ? 0 : Math.random() * 55),
          );
        bot.ammo[botWeapon] -= 1;
        if (bot.ammo[botWeapon] === 0) startReload(bot, botWeapon, weaponSettings);
        const elapsedHeat = Math.max(0, now - finiteNumber(bot.fireHeatAt, now)),
          preShotHeat = weaponHeatAfterDelay(botWeapon, bot.fireHeat, elapsedHeat);
        bot.fireHeatAt = now;
        bot.fireHeat = weaponHeatAfterShot(botWeapon, preShotHeat);
        const adsAmount = bot.ads ? 1 : 0,
          weaponSpread = weaponSpreadRadians(
            botWeapon,
            bot.moveSpeed,
            settings.movement.runSpeed,
            adsAmount,
            false,
            false,
            preShotHeat,
            false,
            {},
          ),
          skillSpread = profile.shotScatterDeg ? (profile.shotScatterDeg * 2 * Math.PI) / 180 : botAimNoiseRadians(profile, bot.ads) * 0.18,
          pellets = Math.max(1, Math.floor(resolvedWeapon.pellets || 1)),
          shotgunPattern = weaponFamily(botWeapon) === 'shotgun' || weaponFamily(botWeapon) === 'semiShotgun',
          baseYaw = normalizeAngle(bot.aimYaw + (Math.random() - 0.5) * skillSpread),
          basePitch = clamp(bot.aimPitch + (Math.random() - 0.5) * skillSpread * 0.65, -1.2, 1.2),
          patternRotation = Math.random() * Math.PI * 2;
        for (let pellet = 0; pellet < pellets; pellet++) {
          let shotYaw = baseYaw,
            shotPitch = basePitch;
          if (shotgunPattern) {
            const a = shotgunPelletAngles(baseYaw, basePitch, weaponSpread, pellet, pellets, patternRotation);
            shotYaw = a.yaw;
            shotPitch = a.pitch;
          } else if (weaponSpread > 0) {
            const a = spreadShotAngles(baseYaw, basePitch, weaponSpread);
            shotYaw = a.yaw;
            shotPitch = a.pitch;
          }
          const launch = shotLaunchPose(
              bot,
              shotYaw,
              shotPitch,
              false,
              botWeapon,
              this.room.world.serverCollision.segmentFirstWorldHitT,
              resolvedWeapon.projectileRadius,
            ),
            centerScale =
              pellet === 0 ? Math.max(1, finiteNumber(resolvedWeapon.centerPelletDamageScale, 1)) : 1;
          this.room.projectiles.spawnBullet({
            mod: settings.mod,
            ownerId: bot.id,
            ownerTeam: normalizeTeam(bot.team),
            damage: weaponSettings.damage * centerScale,
            weapon: botWeapon,
            lifetimeMs: resolvedWeapon.lifetimeMs,
            x: launch.x,
            y: launch.y,
            z: launch.z,
            vx: launch.dx * weaponSettings.speed,
            vy: launch.dy * weaponSettings.speed,
            vz: launch.dz * weaponSettings.speed,
            now,
            consumeAmmo: pellet === 0,
            // Record the view once per trigger, before recoil and independently of spread.
            botView:
              pellet === 0
                ? { x: bot.x, y: bot.y, z: bot.z, yaw: bot.aimYaw, pitch: bot.aimPitch, ads: bot.ads, ammoCount: bot.ammo[botWeapon], hp: bot.hp }
                : undefined,
          });
        }
        bot.aimPitch = clamp(
          bot.aimPitch + finiteNumber(resolvedWeapon.recoilPitch, 0) * (0.55 + Math.random() * 0.32),
          -1.2,
          1.2,
        );
        bot.aimYaw = normalizeAngle(
          bot.aimYaw + (Math.random() - 0.5) * finiteNumber(resolvedWeapon.recoilYaw, 0) * 1.25,
        );
        if (automatic) {
          bot.burstShotsLeft = Math.max(0, Math.floor(finiteNumber(bot.burstShotsLeft, 1)) - 1);
          if (bot.burstShotsLeft <= 0) bot.burstPauseUntil = now + botBurstPause(profile);
        } else if (profile.singleShotPause) bot.burstPauseUntil = now + botBurstPause(profile);
      }
    }
    for (const bot of this.room.bots || []) this.room.history.recordCombatPose(bot, now);
  }
}
