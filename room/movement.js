import {
  STEP,
  MAX_BATCH,
  CROUCH,
  motionSpace,
  checkedDrive,
  stepCharacter,
} from '../character-motion.js';
import { actorDimensions, roleMovement } from '../actor-rules.js';
import { PLAYER_HEIGHT, PLAYER_RADIUS } from '../world-geometry.js';
import { resolveWeaponSpec, CROUCH_HEIGHT, CROUCH_SPEED_MULTIPLIER } from '../game-config.js';
import {
  traversalPose,
  LADDER_CLIMB_SPEED,
  ladderById,
  ladderClimbPoint,
} from '../movement-model.js';
import { finiteNumber, clamp, activeFlashPower } from '../core/math.js';
import {
  LADDER_BUDGET_INITIAL_SEC,
  MAX_STATE_ELAPSED_SEC,
  MAX_CLIENT_COMBAT_CLOCK_LEAD_MS,
  MOVE_BUDGET_MAX_SEC,
  SPRINT_MIN_INPUT,
  SPRINT_MIN_FORWARD,
  SLIDE_SERVER_GRACE_MS,
  SLIDE_START_SPEED_MULTIPLIER,
  SPRINT_SPEED_MULTIPLIER,
  MOVE_BUDGET_INITIAL_SEC,
  SERVER_COYOTE_TIME_MS,
  SERVER_VERTICAL_MAX_CATCHUP_SEC,
} from '../core/limits.js';
import { matchMode } from '../core/rules.js';
import { safeWeapon, attachmentsForPlayerWeapon } from '../core/inventory.js';
export class MovementService {
  constructor(room) {
    this.room = room;
  }
  solidActors(excludeId, now = Date.now()) {
    const out = [];
    for (const socket of this.room.ctx.getWebSockets()) {
      const p = socket.deserializeAttachment() || {};
      if (!p.clientId || p.replaced || p.clientId === excludeId || p.hp <= 0 || now < (p.wastedUntil || 0))
        continue;
      out.push(p);
    }
    for (const bot of this.room.bots || []) {
      if (!bot?.id || bot.id === excludeId || bot.hp <= 0 || now < (bot.wastedUntil || 0)) continue;
      out.push(bot);
    }
    return out;
  }
  actorBlocksAt(x, z, y, fromX, fromZ, actors, playerHeight = PLAYER_HEIGHT, playerRadius = PLAYER_RADIUS) {
    for (const actor of actors || []) {
      const ax = finiteNumber(actor.x, 0),
        ay = finiteNumber(actor.y, this.room.world.geometry.terrainHeight(ax, finiteNumber(actor.z, 0))),
        az = finiteNumber(actor.z, 0),
        dimensions = actorDimensions(actor, {
          height: PLAYER_HEIGHT,
          radius: PLAYER_RADIUS,
          crouchHeight: CROUCH_HEIGHT,
        }),
        actorHeight = dimensions.height;
      if (y + playerHeight - 0.08 <= ay || y >= ay + actorHeight - 0.08) continue;
      const minDist = playerRadius + dimensions.radius + 0.02,
        newDist = Math.hypot(x - ax, z - az),
        oldDist = Math.hypot(fromX - ax, fromZ - az);
      if (newDist < minDist && (oldDist >= minDist || newDist < oldDist - 0.002)) return true;
    }
    return false;
  }
  advanceTraversalState(me, now) {
    if (!me?.traversal) return me;
    const pose = traversalPose(me.traversal, now);
    if (!pose) {
      return {
        ...me,
        traversal: null,
      };
    }
    const next = {
      ...me,
      x: pose.x,
      y: pose.y,
      z: pose.z,
      verticalVelocity: 0,
      serverGrounded: false,
      driveX: 0,
      driveZ: 0,
      moveSpeed: 0,
      lastVerticalAt: now,
    };
    if (pose.done) {
      const finished = me.traversal;
      next.x = finished.endX;
      next.y = finished.endY;
      next.z = finished.endZ;
      next.traversal = null;
      next.serverGrounded = finished.endGrounded !== false;
      next.verticalVelocity = next.serverGrounded
        ? 0
        : Number.isFinite(Number(finished.exitVelocityY))
          ? Number(finished.exitVelocityY)
          : -1.15;
      if (next.serverGrounded) next.lastGroundedAt = now;
      next.movementClockAt = now;
      next.moveBudgetSec = LADDER_BUDGET_INITIAL_SEC;
    }
    return next;
  }
  advanceLadderState(me, now) {
    if (!me?.ladder) return me;
    const ladder = ladderById(this.room.world.geometry.LADDERS, me.ladder.id);
    if (!ladder)
      return {
        ...me,
        ladder: null,
      };
    const cp = ladderClimbPoint(ladder, PLAYER_RADIUS);
    return {
      ...me,
      x: cp.x,
      z: cp.z,
      y: clamp(finiteNumber(me.y, ladder.bottomY), ladder.bottomY, ladder.topY - 0.1),
      verticalVelocity: 0,
      serverGrounded: false,
      driveX: 0,
      driveZ: 0,
      moveSpeed: 0,
      lastVerticalAt: now,
    };
  }
  validateHumanState(me, payload, now, settings) {
    settings = {
      ...settings,
      movement: roleMovement(settings.movement, matchMode(this.room.metaCache?.match), me, now),
    };
    const desiredX = clamp(
      finiteNumber(payload.x, me.x),
      -this.room.world.geometry.ARENA_LIMIT,
      this.room.world.geometry.ARENA_LIMIT,
    );
    const desiredZ = clamp(
      finiteNumber(payload.z, me.z),
      -this.room.world.geometry.ARENA_LIMIT,
      this.room.world.geometry.ARENA_LIMIT,
    );
    // Preserve server-time authority, but also honor the monotonic sample clock
    // of already-sequenced movement snapshots. WebSocket can queue several
    // legitimate 33 ms samples during a network stall and deliver them in a
    // burst. Using arrival time alone makes that burst look like a speed hack.
    // The client clock cannot mint extra long-term movement time: it starts at
    // the server clock, may never move backward, and is capped at the current
    // server time plus the same small lead allowed for combat timestamps.
    const previousMovementClock = finiteNumber(me.movementClockAt, finiteNumber(me.lastStateAt, now));
    const movementClockAt = Math.max(previousMovementClock, now);
    const previousClientClock = finiteNumber(me.lastMovementClientAt, previousMovementClock);
    const requestedClientClock = finiteNumber(payload.at, now);
    // Bound the sample timeline to one catch-up window. Ordered samples can
    // advance it even at identical arrival times. No packet can rewind it.
    const earliest = now - MAX_STATE_ELAPSED_SEC * 1000;
    const movementClientAt = Math.max(
      previousClientClock,
      clamp(requestedClientClock, earliest, now + MAX_CLIENT_COMBAT_CLOCK_LEAD_MS),
    );
    const clientElapsed = clamp((movementClientAt - previousClientClock) / 1000, 0, MAX_STATE_ELAPSED_SEC);
    // Credit each interval once, including a queued burst after a stall.
    const budgetElapsed = clientElapsed;
    const previousVerticalAt = finiteNumber(me.lastVerticalAt, now);
    const verticalAt = Math.max(previousVerticalAt, movementClientAt);
    if (me.traversal) {
      const desiredY = finiteNumber(payload.y, me.y),
        error = Math.hypot(desiredX - me.x, desiredY - me.y, desiredZ - me.z);
      return {
        corrected: error > 0.18,
        verticalCorrected: false,
        reason: error > 0.18 ? 'traversal_divergence' : '',
        horizontalError: error,
        verticalError: 0,
        speedViolation: false,
        player: {
          ...me,
          lastStateAt: now,
          movementClockAt,
          lastMovementClientAt: movementClientAt,
          yaw: finiteNumber(payload.yaw, me.yaw),
          pitch: clamp(finiteNumber(payload.pitch, me.pitch), -1.4, 1.4),
          ads: false,
          adsAmount: 0,
          driveX: 0,
          driveZ: 0,
          moveSpeed: 0,
        },
      };
    }
    if (me.ladder) {
      const ladder = ladderById(this.room.world.geometry.LADDERS, me.ladder.id);
      if (!ladder)
        return {
          corrected: true,
          verticalCorrected: true,
          reason: 'ladder_missing',
          horizontalError: 0,
          verticalError: 0,
          speedViolation: false,
          player: {
            ...me,
            ladder: null,
            lastStateAt: now,
            movementClockAt,
            lastMovementClientAt: movementClientAt,
          },
        };
      const desiredY = finiteNumber(payload.y, me.y),
        cp = ladderClimbPoint(ladder, PLAYER_RADIUS);
      const ladderMove = clamp(finiteNumber(payload.ladderMove, 0), -1, 1),
        reportedDeltaY = desiredY - me.y,
        reportedDistance = Math.abs(reportedDeltaY);
      // Ladder movement uses the same monotonic server-time token budget as
      // horizontal movement. The client reports the position it actually
      // simulated at this packet's sample time; the server accepts only the
      // portion reachable at LADDER_CLIMB_SPEED. This keeps local prediction
      // aligned under latency/turns without ever trusting client timestamps to
      // mint climb time or allowing a forged y-position to increase speed.
      let moveBudgetSec = clamp(
        finiteNumber(me.moveBudgetSec, LADDER_BUDGET_INITIAL_SEC) + budgetElapsed,
        0,
        MOVE_BUDGET_MAX_SEC,
      );
      if (Math.abs(ladderMove) < 0.05 && reportedDistance < 0.005)
        moveBudgetSec = Math.min(moveBudgetSec, LADDER_BUDGET_INITIAL_SEC);
      const maxDistance = LADDER_CLIMB_SPEED * moveBudgetSec,
        acceptedDistance = Math.min(maxDistance, reportedDistance),
        acceptedDelta = reportedDistance > 1e-7 ? Math.sign(reportedDeltaY) * acceptedDistance : 0;
      if (LADDER_CLIMB_SPEED > 1e-6)
        moveBudgetSec = Math.max(0, moveBudgetSec - acceptedDistance / LADDER_CLIMB_SPEED);
      const nextY = clamp(me.y + acceptedDelta, ladder.bottomY, ladder.topY - 0.1),
        speedViolation = reportedDistance > maxDistance + 0.06,
        horizontalError = Math.hypot(desiredX - cp.x, desiredZ - cp.z);
      return {
        corrected: speedViolation || horizontalError > 0.1,
        verticalCorrected: speedViolation,
        reason: speedViolation ? 'ladder_speed' : horizontalError > 0.1 ? 'ladder_horizontal' : '',
        horizontalError,
        verticalError: Math.abs(nextY - desiredY),
        speedViolation,
        player: {
          ...me,
          x: cp.x,
          y: nextY,
          z: cp.z,
          lastStateAt: now,
          lastVerticalAt: now,
          movementClockAt,
          lastMovementClientAt: movementClientAt,
          yaw: finiteNumber(payload.yaw, me.yaw),
          pitch: clamp(finiteNumber(payload.pitch, me.pitch), -1.4, 1.4),
          ads: false,
          adsAmount: 0,
          crouched: false,
          moveSpeed: Math.abs(ladderMove) * LADDER_CLIMB_SPEED,
          verticalVelocity: 0,
          serverGrounded: false,
          moveBudgetSec,
        },
      };
    }
    const flashPower = activeFlashPower(me, now);
    const ads = flashPower > 0.12 || me.combatAction !== 'ready' ? false : !!payload.ads;
    const adsAmount = ads ? clamp(finiteNumber(payload.adsAmount, 1), 0, 1) : 0;
    let crouched = !!payload.crouched;
    if (
      !crouched &&
      me.crouched &&
      this.room.world.worldCollision.worldHeightExpansionBlockedAt(
        me.x,
        me.z,
        me.y,
        CROUCH_HEIGHT,
        PLAYER_HEIGHT,
        PLAYER_RADIUS,
      )
    )
      crouched = true;
    let inputX = clamp(finiteNumber(payload.moveX, 0), -1, 1);
    let inputZ = clamp(finiteNumber(payload.moveZ, 0), -1, 1);
    const rawInputLength = Math.hypot(inputX, inputZ);
    if (rawInputLength > 1) {
      inputX /= rawInputLength;
      inputZ /= rawInputLength;
    }
    const inputMagnitude = Math.min(1, rawInputLength);
    const nextYaw = finiteNumber(payload.yaw, me.yaw);
    const requestedSprint =
      me.combatAction === 'ready' &&
      !!payload.sprinting &&
      !ads &&
      !crouched &&
      me.serverGrounded !== false &&
      inputMagnitude >= SPRINT_MIN_INPUT &&
      inputZ <= -SPRINT_MIN_FORWARD;
    const requestedSlide = !!payload.sliding && crouched && me.serverGrounded !== false;
    const canStartSlide =
      requestedSlide &&
      !me.sliding &&
      inputMagnitude >= SPRINT_MIN_INPUT &&
      inputZ <= -SPRINT_MIN_FORWARD &&
      (!!me.sprinting || finiteNumber(me.moveSpeed, 0) >= settings.movement.runSpeed * 0.72);
    let slideUntil = Math.max(0, finiteNumber(me.slideUntil, 0));
    if (canStartSlide) slideUntil = now + SLIDE_SERVER_GRACE_MS;
    const sliding = requestedSlide && (!!me.sliding || canStartSlide) && now <= slideUntil;
    const sprinting = !sliding && requestedSprint;
    if (!sliding) slideUntil = 0;
    let sprintFireReadyAt = Math.max(0, finiteNumber(me.sprintFireReadyAt, 0));
    if (me.sprinting && !sprinting && !sliding) {
      const sprintOutMs = Math.max(
        0,
        finiteNumber(
          resolveWeaponSpec(safeWeapon(me.weapon), attachmentsForPlayerWeapon(me, me.weapon))?.sprintOutMs,
          0,
        ),
      );
      sprintFireReadyAt = Math.max(sprintFireReadyAt, now + sprintOutMs);
    }
    const movementWeaponSpec = resolveWeaponSpec(
        safeWeapon(me.weapon),
        attachmentsForPlayerWeapon(me, me.weapon),
      ),
      adsMoveSpeedScale = clamp(finiteNumber(movementWeaponSpec.adsMoveSpeedScale, 1), 0.5, 1),
      adsWalkSpeed = settings.movement.walkSpeed * adsMoveSpeedScale,
      adsMoveAmount = adsAmount * adsAmount * (3 - 2 * adsAmount);
    const baseSpeed =
      settings.movement.runSpeed + (adsWalkSpeed - settings.movement.runSpeed) * adsMoveAmount;
    const currentAllowedSpeed = sliding
      ? settings.movement.runSpeed * SLIDE_START_SPEED_MULTIPLIER
      : baseSpeed * (sprinting ? SPRINT_SPEED_MULTIPLIER : 1) * (crouched ? CROUCH_SPEED_MULTIPLIER : 1);
    const previousAdsAmount = me.ads ? clamp(finiteNumber(me.adsAmount, 1), 0, 1) : 0,
      previousAdsMoveAmount = previousAdsAmount * previousAdsAmount * (3 - 2 * previousAdsAmount);
    const previousBaseSpeed =
      settings.movement.runSpeed + (adsWalkSpeed - settings.movement.runSpeed) * previousAdsMoveAmount;
    const previousAllowedSpeed = me.sliding
      ? settings.movement.runSpeed * SLIDE_START_SPEED_MULTIPLIER
      : previousBaseSpeed *
        (me.sprinting ? SPRINT_SPEED_MULTIPLIER : 1) *
        (me.crouched ? CROUCH_SPEED_MULTIPLIER : 1);
    // A packet that changes stance/movement mode also contains movement from
    // the previous state. Validate that interval against the faster legitimate
    // state so sprint/slide transitions do not cause correction snaps.
    const allowedSpeed = Math.max(currentAllowedSpeed, previousAllowedSpeed);
    const actors = this.solidActors(me.clientId, now);
    const space = motionSpace(
      this.room.world.geometry,
      this.room.world.worldCollision,
      (x, z, y, fx, fz, h) => this.actorBlocksAt(x, z, y, fx, fz, actors, h),
    );
    const onFloor = this.room.world.worldCollision.worldFootingHeight(me.x, me.z, me.y, me.y, crouched);
    let body = {
      x: me.x,
      y: me.y,
      z: me.z,
      vx: me.driveX ?? 0,
      vz: me.driveZ ?? 0,
      vy: me.verticalVelocity ?? 0,
      kx: me.knockVelocityX ?? 0,
      kz: me.knockVelocityZ ?? 0,
      grounded: me.serverGrounded !== false && Math.abs(me.y - onFloor) <= 0.28,
    };
    const commands = Array.isArray(payload.steps) ? payload.steps : [];
    // Charge this packet before capping carry. Capping first erased almost
    // the entire jitter allowance each time a full 10-step batch arrived.
    let moveBudgetSec =
      clamp(finiteNumber(me.moveBudgetSec, MOVE_BUDGET_INITIAL_SEC), 0, MOVE_BUDGET_MAX_SEC) + budgetElapsed;
    let lastGroundedAt = finiteNumber(me.lastGroundedAt, 0);
    const count = Math.min(commands.length, MAX_BATCH, Math.floor((moveBudgetSec + 1e-7) / STEP));
    let speedViolation = count !== commands.length;
    let ceilingHit = false;
    function integrate(input, dt) {
      body = stepCharacter(body, input, settings.movement, space, dt);
      ceilingHit ||= body.ceiling;
      if (body.grounded) lastGroundedAt = verticalAt;
    }
    for (let i = 0; i < count; i++) {
      const input = checkedDrive(
        commands[i],
        allowedSpeed,
        sliding || me.sliding,
        crouched && !payload.crouched,
      );
      if (!input) {
        speedViolation = true;
        break;
      }
      if (Math.hypot(commands[i][0], commands[i][1]) > allowedSpeed + 0.01) speedViolation = true;
      integrate(input, STEP);
      moveBudgetSec = Math.max(0, moveBudgetSec - STEP);
    }
    // Preserve at most the initial timing margin for a full packet. This
    // cap never grants credit and small packets retain their old burst limit.
    const carryLimit = Math.max(MOVE_BUDGET_INITIAL_SEC, MOVE_BUDGET_MAX_SEC - count * STEP);
    moveBudgetSec = Math.min(moveBudgetSec, carryLimit);
    // No sampled drive on a paused client. Gravity still runs, without inventing
    // horizontal input. Do not spend the same time twice on the next batch.
    if (!commands.length && !body.grounded && (!Array.isArray(payload.steps) || payload.paused)) {
      let remaining = clamp((verticalAt - previousVerticalAt) / 1000, 0, SERVER_VERTICAL_MAX_CATCHUP_SEC);
      while (remaining > 1e-7 && !body.grounded) {
        const dt = Math.min(STEP, remaining);
        integrate([0, 0, crouched ? CROUCH : 0, 0], dt);
        remaining -= dt;
        moveBudgetSec = Math.max(0, moveBudgetSec - dt);
      }
    }
    if (!commands.length && body.grounded) integrate([0, 0, crouched ? CROUCH : 0, 0], 0);
    const incomingJumpSeq = Math.max(0, Math.floor(finiteNumber(payload.jumpSeq, 0)));
    const previousJumpSeq = Math.max(0, Math.floor(finiteNumber(me.lastJumpSeq, 0)));
    const eligible =
      body.grounded ||
      (body.vy <= 0 && lastGroundedAt > 0 && verticalAt - lastGroundedAt <= SERVER_COYOTE_TIME_MS);
    // A jump is an edge after the preceding batch, even if that batch landed.
    if (incomingJumpSeq > previousJumpSeq && eligible && !crouched) {
      body.vy = Math.sqrt(2 * settings.movement.gravity * settings.movement.jumpHeight);
      body.grounded = false;
      lastGroundedAt = 0;
    }
    const {
      x,
      y,
      z,
      grounded: serverGrounded,
      vy: verticalVelocity,
      kx: knockVelocityX,
      kz: knockVelocityZ,
    } = body;
    const rawRequestedY = finiteNumber(payload.y, me.y);
    const verticalError = Math.abs(y - rawRequestedY);
    const verticalCorrected = ceilingHit || verticalError > 0.28;
    const horizontalError = Math.hypot(x - desiredX, z - desiredZ);
    // Do not emit a correction merely because an internal sweep touched a wall.
    // If the client independently stopped at the same surface there is nothing
    // to reconcile. Only real position divergence is sent back.
    const corrected = verticalCorrected || horizontalError > 0.1;
    const actualTravel = Math.hypot(x - me.x, z - me.z);
    const sampleElapsed = clientElapsed;
    return {
      corrected,
      verticalCorrected,
      reason: verticalCorrected
        ? ceilingHit
          ? 'ceiling'
          : 'vertical'
        : horizontalError > 0.1
          ? speedViolation
            ? 'speed_horizontal'
            : 'horizontal'
          : '',
      horizontalError,
      verticalError,
      speedViolation,
      player: {
        ...me,
        x,
        y,
        z,
        ads,
        adsAmount,
        crouched,
        sprinting,
        sliding,
        slideUntil,
        sprintFireReadyAt,
        moveSpeed: sampleElapsed > 1e-4 ? actualTravel / sampleElapsed : 0,
        velocityX: sampleElapsed > 1e-4 ? (x - me.x) / sampleElapsed : 0,
        velocityZ: sampleElapsed > 1e-4 ? (z - me.z) / sampleElapsed : 0,
        moveBudgetSec,
        driveX: body.vx,
        driveZ: body.vz,
        serverGrounded,
        lastGroundedAt,
        verticalVelocity,
        knockVelocityX,
        knockVelocityZ,
        lastVerticalAt: verticalAt,
        lastJumpSeq: Math.max(previousJumpSeq, incomingJumpSeq),
        lastStateAt: now,
        movementClockAt,
        lastMovementClientAt: movementClientAt,
        yaw: nextYaw,
        pitch: clamp(finiteNumber(payload.pitch, me.pitch), -1.4, 1.4),
      },
    };
  }
}
