import { actorDimensions, roleMovement } from '../actor-rules.js';
import { PLAYER_HEIGHT, PLAYER_RADIUS, MAX_STEP_HEIGHT } from '../world-geometry.js';
import {
  resolveWeaponSpec,
  CROUCH_HEIGHT,
  CROUCH_SPEED_MULTIPLIER,
  GROUND_FOLLOW_DROP,
} from '../game-config.js';
import {
  advanceVerticalMotion,
  advanceKnockback,
  sweepHorizontalMovement,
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
    const elapsed = clamp((now - previousMovementClock) / 1000, 0, MAX_STATE_ELAPSED_SEC),
      movementClockAt = Math.max(previousMovementClock, now);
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
    const playerHeight = crouched ? CROUCH_HEIGHT : PLAYER_HEIGHT;
    const movementWeaponSpec = resolveWeaponSpec(
        safeWeapon(me.weapon),
        attachmentsForPlayerWeapon(me, me.weapon),
      ),
      adsMoveSpeedScale = clamp(finiteNumber(movementWeaponSpec.adsMoveSpeedScale, 1), 0.5, 1),
      adsWalkSpeed = settings.movement.walkSpeed * adsMoveSpeedScale,
      adsMoveAmount = adsAmount * adsAmount * (3 - 2 * adsAmount);
    const baseSpeed = settings.movement.runSpeed + (adsWalkSpeed - settings.movement.runSpeed) * adsMoveAmount;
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
    const knock = advanceKnockback(
      finiteNumber(me.knockVelocityX, 0),
      finiteNumber(me.knockVelocityZ, 0),
      elapsed,
    );
    const knockDx = knock.dx;
    const knockDz = knock.dz;
    let knockVelocityX = knock.xVelocity;
    let knockVelocityZ = knock.zVelocity;

    // Client position is never allowed to increase the server movement budget.
    // It is only used to avoid applying a newly pressed input across time that
    // was actually spent idle, and to respect shorter predicted movement when
    // the local collision controller stopped against geometry.
    const reportedUserDx = desiredX - me.x - knockDx;
    const reportedUserDz = desiredZ - me.z - knockDz;
    const reportedUserDistance = Math.hypot(reportedUserDx, reportedUserDz);
    // A bounded server-time token budget absorbs normal WebSocket arrival jitter
    // without trusting client timestamps. Unused credit is capped, so long-term
    // movement speed remains server-authoritative and idle time cannot accumulate
    // an unlimited burst.
    let moveBudgetSec = clamp(
      finiteNumber(me.moveBudgetSec, MOVE_BUDGET_INITIAL_SEC) + budgetElapsed,
      0,
      MOVE_BUDGET_MAX_SEC,
    );
    if (inputMagnitude < 0.05 && reportedUserDistance < 0.005)
      moveBudgetSec = Math.min(moveBudgetSec, MOVE_BUDGET_INITIAL_SEC);
    // Validate the displacement the client actually simulated, not the final
    // input sample in this packet. A release/turn packet can legitimately have
    // movement since the previous packet even though moveX/moveZ now changed or
    // reached zero. Reconstructing the whole interval from only that final input
    // was the main source of stop/turn rubber-banding. Speed, arena, world and
    // actor collision remain server-authoritative.
    const movementRate = allowedSpeed;
    const maxUserDistance = movementRate * moveBudgetSec;
    const userDistance = Math.min(maxUserDistance, reportedUserDistance);
    if (movementRate > 1e-6) moveBudgetSec = Math.max(0, moveBudgetSec - userDistance / movementRate);
    const reportedNorm = reportedUserDistance > 1e-6 ? reportedUserDistance : 1;
    const moveDx = reportedUserDistance > 1e-6 ? (reportedUserDx / reportedNorm) * userDistance : 0;
    const moveDz = reportedUserDistance > 1e-6 ? (reportedUserDz / reportedNorm) * userDistance : 0;
    const dx = moveDx + knockDx;
    const dz = moveDz + knockDz;
    const speedViolation = reportedUserDistance > maxUserDistance + 0.08;
    const { worldFootingHeight, recoverBoxOverlap } = this.room.world.worldCollision;
    const startSupport = worldFootingHeight(me.x, me.z, me.y, me.y, crouched);
    const currentVerticalVelocity = finiteNumber(me.verticalVelocity, 0);
    let serverGrounded = me.serverGrounded !== false && Math.abs(me.y - startSupport) <= 0.28;
    if (!serverGrounded && currentVerticalVelocity <= 0 && Math.abs(me.y - startSupport) <= 0.08)
      serverGrounded = true;
    let lastGroundedAt = Math.max(0, finiteNumber(me.lastGroundedAt, serverGrounded ? verticalAt : 0));
    if (serverGrounded) lastGroundedAt = verticalAt;
    const solidActors = this.solidActors(me.clientId, now);
    const horizontal = sweepHorizontalMovement({
      x: me.x,
      y: me.y,
      z: me.z,
      dx,
      dz,
      grounded: serverGrounded,
      arenaLimit: this.room.world.geometry.ARENA_LIMIT,
      followDrop: GROUND_FOLLOW_DROP,
      supportHeight: (x, z, y) => worldFootingHeight(x, z, y, y, crouched),
      stepUpHeight: (x, z, y, maxStep) =>
        this.room.world.geometry.worldStepUpHeight(x, z, y, maxStep, PLAYER_RADIUS),
      maxStepHeight: MAX_STEP_HEIGHT,
      blockedAt: (x, z, y, fromX, fromZ, fromY) =>
        this.room.world.worldCollision.worldMoveBlockedAt(
          x,
          z,
          y,
          fromX,
          fromZ,
          playerHeight,
          PLAYER_RADIUS,
          fromY,
        ) || this.actorBlocksAt(x, z, y, fromX, fromZ, solidActors, playerHeight),
    });
    let x = horizontal.x,
      z = horizontal.z,
      walkY = horizontal.y,
      followsSupport = horizontal.grounded;
    const rawRequestedY = finiteNumber(payload.y, me.y);
    const incomingJumpSeq = Math.max(0, Math.floor(finiteNumber(payload.jumpSeq, 0)));
    const previousJumpSeq = Math.max(0, Math.floor(finiteNumber(me.lastJumpSeq, 0)));
    const coyoteEligible =
      !followsSupport &&
      currentVerticalVelocity <= 0 &&
      lastGroundedAt > 0 &&
      verticalAt - lastGroundedAt <= SERVER_COYOTE_TIME_MS;
    const jumpRequested =
      incomingJumpSeq > previousJumpSeq && ((serverGrounded && followsSupport) || coyoteEligible);
    const gravity = settings.movement.gravity;
    const jumpSpeed = Math.sqrt(2 * gravity * settings.movement.jumpHeight);
    let y = walkY;
    let verticalVelocity = followsSupport ? 0 : currentVerticalVelocity;
    let ceilingHit = false;
    if (jumpRequested) {
      y = walkY;
      verticalVelocity = jumpSpeed;
      lastGroundedAt = 0;
      serverGrounded = false;
      followsSupport = false;
    } else if (serverGrounded && followsSupport) {
      y = walkY;
      verticalVelocity = 0;
      serverGrounded = true;
      lastGroundedAt = verticalAt;
    } else {
      serverGrounded = false;
      let verticalRemaining = clamp(
        (verticalAt - previousVerticalAt) / 1000,
        0,
        SERVER_VERTICAL_MAX_CATCHUP_SEC,
      );
      while (verticalRemaining > 1e-6 && !serverGrounded) {
        const previousY = y,
          step = Math.min(1 / 60, verticalRemaining),
          verticalStep = advanceVerticalMotion(y, verticalVelocity, gravity, step),
          ceiling = this.room.world.geometry.resolveCeilingCollision(y, verticalStep.y, x, z, playerHeight);
        y = ceiling.y;
        ceilingHit = ceilingHit || ceiling.hit;
        verticalVelocity = ceiling.hit && verticalStep.velocity > 0 ? 0 : verticalStep.velocity;
        verticalRemaining -= step;
        const support = worldFootingHeight(x, z, y, previousY);
        if (y <= support + 0.025 && verticalVelocity <= 0) {
          y = support;
          verticalVelocity = 0;
          serverGrounded = true;
          lastGroundedAt = verticalAt;
          break;
        }
      }
      // A buffered press sends takeoff on the landing frame. Confirm the
      // landing through server physics before accepting that new sequence.
      if (serverGrounded && incomingJumpSeq > previousJumpSeq && payload.grounded === false) {
        verticalVelocity = jumpSpeed;
        lastGroundedAt = 0;
        serverGrounded = false;
      } else if (!serverGrounded) {
        const ground = worldFootingHeight(x, z, y),
          clientGrounded = payload.grounded === true,
          closeEnoughToLand =
            clientGrounded &&
            verticalVelocity <= 0 &&
            rawRequestedY <= ground + 0.14 &&
            y - ground <= GROUND_FOLLOW_DROP;
        if (closeEnoughToLand) {
          y = ground;
          verticalVelocity = 0;
          serverGrounded = true;
          lastGroundedAt = verticalAt;
        }
      }
    }
    const exit = serverGrounded && recoverBoxOverlap(x, y, z, playerHeight);
    if (exit && !this.actorBlocksAt(exit.x, exit.z, exit.y, x, z, solidActors, playerHeight)) {
      x = exit.x;
      y = exit.y;
      z = exit.z;
    }
    const verticalError = Math.abs(y - rawRequestedY);
    const verticalCorrected = ceilingHit || verticalError > 0.28;
    const horizontalError = Math.hypot(x - desiredX, z - desiredZ);
    // Do not emit a correction merely because an internal sweep touched a wall.
    // If the client independently stopped at the same surface there is nothing
    // to reconcile. Only real position divergence is sent back.
    const corrected = verticalCorrected || horizontalError > 0.1 || (speedViolation && horizontalError > 0.1);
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
