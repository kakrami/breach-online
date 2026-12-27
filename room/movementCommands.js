import { touchDetails } from './mapDetails.js';
import { PLAYER_HEIGHT, PLAYER_RADIUS } from '../world-geometry.js';
import { CROUCH_HEIGHT } from '../game-config.js';
import { matchAllowsMovement, matchAllowsLobbyEdits } from '../gameplay-phase.js';
import {
  createTraversalPlan,
  ladderById,
  ladderClimbPoint,
  ladderBottomExitPoint,
  ladderTopExitPoint,
  findLadderEntry,
} from '../movement-model.js';
import { finiteNumber, clamp, sanitizeCombatTimestamp, round3 } from '../core/math.js';
import { sendJson } from '../core/http.js';
import { MOVE_BUDGET_INITIAL_SEC, LADDER_BUDGET_INITIAL_SEC } from '../core/limits.js';
import { publicLadderState, publicPlayer } from '../core/snapshots.js';
export class MovementCommandsService {
  constructor(room) {
    this.room = room;
  }
  async onState({ socket, payload, me, meta, now, settings }) {
    if (payload.session && payload.session !== meta.match.sessionId) return;
    if (!Number.isSafeInteger(payload.seq) || payload.seq <= (me.lastStateSeq || 0)) return;
    me = { ...me, lastStateSeq: payload.seq };
    if (now < finiteNumber(me.abductedUntil, 0)) {
      sendJson(socket, {
        t: 'correction',
        seq: Math.max(0, Math.floor(finiteNumber(payload.seq, 0))),
        x: me.x,
        y: me.y,
        z: me.z,
        vertical: false,
        verticalVelocity: 0,
        grounded: true,
        crouched: false,
        reason: 'abducted',
      });
      await this.room.simulation.stepSimulation(now, meta);
      return;
    }
    if (me.hp > 0) {
      if (!matchAllowsMovement(meta.match)) {
        const requestedX = clamp(
            finiteNumber(payload.x, me.x),
            -this.room.world.geometry.ARENA_LIMIT,
            this.room.world.geometry.ARENA_LIMIT,
          ),
          requestedY = finiteNumber(payload.y, me.y),
          requestedZ = clamp(
            finiteNumber(payload.z, me.z),
            -this.room.world.geometry.ARENA_LIMIT,
            this.room.world.geometry.ARENA_LIMIT,
          );
        const corrected =
          Math.hypot(requestedX - me.x, requestedZ - me.z) > 0.01 ||
          Math.abs(requestedY - me.y) > 0.05 ||
          !!payload.crouched ||
          !!payload.ads;
        const support = this.room.world.geometry.worldSupportHeight(me.x, me.z, me.y, false),
          incomingJumpSeq = Math.max(0, Math.floor(finiteNumber(payload.jumpSeq, me.lastJumpSeq || 0)));
        me = {
          ...me,
          y: support,
          yaw: finiteNumber(payload.yaw, me.yaw),
          pitch: clamp(finiteNumber(payload.pitch, me.pitch), -1.4, 1.4),
          ads: false,
          adsAmount: 0,
          crouched: false,
          sprinting: false,
          sliding: false,
          slideUntil: 0,
          driveX: 0,
          driveZ: 0,
          moveSpeed: 0,
          verticalVelocity: 0,
          serverGrounded: true,
          lastGroundedAt: now,
          lastVerticalAt: now,
          lastStateAt: now,
          movementClockAt: now,
          lastMovementClientAt: now,
          moveBudgetSec: MOVE_BUDGET_INITIAL_SEC,
          lastJumpSeq: incomingJumpSeq,
          traversal: null,
          ladder: null,
          knockVelocityX: 0,
          knockVelocityZ: 0,
        };
        socket.serializeAttachment(me);
        const stateSeq = Math.max(0, Math.floor(finiteNumber(payload.seq, 0))),
          stateAt = Math.min(now, sanitizeCombatTimestamp(payload.at, now));
        this.room.replication.broadcast(
          {
            t: 'state',
            id: me.clientId,
            at: stateAt,
            x: me.x,
            y: me.y,
            z: me.z,
            yaw: me.yaw,
            pitch: me.pitch,
            ads: false,
            adsAmount: 0,
            crouched: false,
            sprinting: false,
            sliding: false,
            traversal: '',
            ladderId: '',
            ladderPhase: '',
          },
          socket,
        );
        if (corrected)
          sendJson(socket, {
            t: 'correction',
            seq: stateSeq,
            x: me.x,
            y: me.y,
            z: me.z,
            vertical: false,
            verticalVelocity: 0,
            grounded: true,
            crouched: false,
            reason: 'movement_locked',
          });
      } else {
        const previousStateAt = finiteNumber(me.lastStateAt, now),
          serverStateGapMs = clamp(now - previousStateAt, 0, 10000);
        const next = this.room.movement.validateHumanState(me, payload, now, settings),
          combatAt = Math.min(now, sanitizeCombatTimestamp(payload.at, now)),
          stateSeq = Math.max(0, Math.floor(finiteNumber(payload.seq, 0)));
        touchDetails(this.room,me,me,next.player);
        me = {
          ...next.player,
          lastCombatStateAt: combatAt,
          diagLastStateGapMs: serverStateGapMs,
          diagMaxStateGapMs: Math.max(finiteNumber(me.diagMaxStateGapMs, 0), serverStateGapMs),
        };
        socket.serializeAttachment(me);
        this.room.history.recordCombatPose(me, combatAt);
        const state = {
          t: 'state',
          id: me.clientId,
          at: combatAt,
          x: me.x,
          y: me.y,
          z: me.z,
          yaw: me.yaw,
          pitch: me.pitch,
          ads: !!me.ads,
          adsAmount: clamp(finiteNumber(me.adsAmount, +!!me.ads), 0, 1),
          crouched: !!me.crouched,
          sprinting: !!me.sprinting,
          sliding: !!me.sliding,
          traversal: me.traversal?.mode || '',
          ladderId: me.ladder?.id || '',
          ladderPhase: me.ladder?.phase || '',
        };
        this.room.replication.broadcast(state, socket);
        const hasMotion = Array.isArray(payload.steps) && !me.traversal && !me.ladder;
        if (next.corrected || hasMotion)
          sendJson(socket, {
            t: next.corrected ? 'correction' : 'motion',
            session: meta.match.sessionId,
            motion: hasMotion
              ? {
                  vx: me.driveX ?? 0,
                  vz: me.driveZ ?? 0,
                  vy: me.verticalVelocity ?? 0,
                  kx: me.knockVelocityX ?? 0,
                  kz: me.knockVelocityZ ?? 0,
                  grounded: me.serverGrounded !== false,
                }
              : undefined,
            seq: stateSeq,
            x: me.x,
            y: me.y,
            z: me.z,
            crouched: !!me.crouched,
            ...(next.corrected && {
              vertical: next.verticalCorrected,
              verticalVelocity: finiteNumber(me.verticalVelocity, 0),
              grounded: me.serverGrounded !== false,
              reason: next.reason || 'position',
              horizontalError: round3(next.horizontalError || 0),
              verticalError: round3(next.verticalError || 0),
              speedViolation: !!next.speedViolation,
            }),
          });
      }
    }
    // Queue any authoritative correction before acknowledging the update.
    if (Number.isSafeInteger(payload.probe) && payload.probe > 0)
      sendJson(socket, {
        t: 'moveAck',
        probe: payload.probe,
      });
    await this.room.simulation.stepSimulation(now, meta);
    return;
  }
  onLadder({ socket, payload, me, meta, now }) {
    const action = String(payload.action || ''),
      seq = Math.max(0, Math.floor(finiteNumber(payload.seq, 0))),
      previousSeq = Math.max(0, Math.floor(finiteNumber(me.lastLadderSeq, 0)));
    const reject = (reason = 'invalid') =>
      sendJson(socket, {
        t: 'ladder',
        id: me.clientId,
        seq,
        accepted: false,
        action,
        reason,
        x: me.x,
        y: me.y,
        z: me.z,
        ladder: publicLadderState(me.ladder),
      });
    if (!matchAllowsMovement(meta.match) || me.hp <= 0 || now < me.wastedUntil || me.traversal) {
      reject('unavailable');
      return;
    }
    if (action === 'attach') {
      if (seq <= previousSeq || me.ladder) {
        reject('sequence');
        return;
      }
      let dirX = clamp(finiteNumber(payload.dirX, 0), -1, 1),
        dirZ = clamp(finiteNumber(payload.dirZ, 0), -1, 1),
        len = Math.hypot(dirX, dirZ);
      if (len < 0.35) {
        reject('input');
        return;
      }
      dirX /= len;
      dirZ /= len;
      const faceX = -Math.sin(me.yaw),
        faceZ = -Math.cos(me.yaw),
        entry = findLadderEntry({
          ladders: this.room.world.geometry.LADDERS,
          x: me.x,
          y: me.y,
          z: me.z,
          dirX,
          dirZ,
          faceX,
          faceZ,
          radius: PLAYER_RADIUS,
          grounded: me.serverGrounded !== false,
        });
      if (!entry || String(payload.ladderId || '') !== entry.ladderId) {
        reject('entry');
        return;
      }
      const solidActors = this.room.movement.solidActors(me.clientId, now);
      if (
        this.room.movement.actorBlocksAt(
          entry.attachX,
          entry.attachZ,
          entry.attachY,
          me.x,
          me.z,
          solidActors,
          PLAYER_HEIGHT,
        )
      ) {
        reject('actor_blocked');
        return;
      }
      const ladder = {
        id: String(entry.ladderId),
        seq,
        phase: 'climb',
        entry: entry.entry === 'top' ? 'top' : 'bottom',
      };
      me = {
        ...me,
        x: entry.attachX,
        y: entry.attachY,
        z: entry.attachZ,
        ladder,
        lastLadderSeq: seq,
        traversal: null,
        verticalVelocity: 0,
        serverGrounded: false,
        ads: false,
        adsAmount: 0,
        crouched: false,
        sprinting: false,
        sliding: false,
        slideUntil: 0,
        driveX: 0,
        driveZ: 0,
        moveSpeed: 0,
        movementClockAt: now,
        moveBudgetSec: LADDER_BUDGET_INITIAL_SEC,
        combatAction: 'ready',
        combatActionKind: '',
        combatReadyAt: 0,
      };
      socket.serializeAttachment(me);
      const event = {
        t: 'ladder',
        id: me.clientId,
        seq,
        accepted: true,
        action: 'attach',
        x: me.x,
        y: me.y,
        z: me.z,
        ladder: publicLadderState(ladder),
      };
      sendJson(socket, event);
      this.room.replication.broadcast(event, socket);
      return;
    }
    if (action === 'dismount') {
      if (!me.ladder || seq <= previousSeq) {
        reject('sequence');
        return;
      }
      const ladder = ladderById(this.room.world.geometry.LADDERS, me.ladder.id);
      if (!ladder) {
        me = {
          ...me,
          ladder: null,
        };
        socket.serializeAttachment(me);
        reject('missing');
        return;
      }
      const end = payload.end === 'top' ? 'top' : 'bottom',
        nearEnd = end === 'top' ? me.y >= ladder.topY - 0.3 : me.y <= ladder.bottomY + 0.2;
      if (!nearEnd) {
        reject('range');
        return;
      }
      const target =
          end === 'top'
            ? ladderTopExitPoint(ladder, PLAYER_RADIUS)
            : ladderBottomExitPoint(ladder, PLAYER_RADIUS),
        solidActors = this.room.movement.solidActors(me.clientId, now);
      if (
        this.room.world.worldCollision.worldBlockedAt(
          target.x,
          target.z,
          target.y,
          PLAYER_HEIGHT,
          PLAYER_RADIUS,
        ) ||
        this.room.movement.actorBlocksAt(target.x, target.z, target.y, me.x, me.z, solidActors, PLAYER_HEIGHT)
      ) {
        reject('blocked');
        return;
      }
      me = {
        ...me,
        x: target.x,
        y: target.y,
        z: target.z,
        ladder: null,
        lastLadderSeq: seq,
        verticalVelocity: 0,
        serverGrounded: true,
        lastGroundedAt: now,
        lastVerticalAt: now,
        driveX: 0,
        driveZ: 0,
        moveSpeed: 0,
        movementClockAt: now,
        moveBudgetSec: MOVE_BUDGET_INITIAL_SEC,
      };
      socket.serializeAttachment(me);
      const event = {
        t: 'ladder',
        id: me.clientId,
        seq,
        accepted: true,
        action: 'dismount',
        end,
        x: me.x,
        y: me.y,
        z: me.z,
        ladder: null,
      };
      sendJson(socket, event);
      this.room.replication.broadcast(event, socket);
      return;
    }
    if (action === 'detach') {
      if (!me.ladder || seq <= previousSeq) {
        reject('sequence');
        return;
      }
      const ladder = ladderById(this.room.world.geometry.LADDERS, me.ladder.id);
      if (!ladder) {
        reject('missing');
        return;
      }
      const cp = ladderClimbPoint(ladder, PLAYER_RADIUS),
        x = cp.x + Number(ladder.nx) * 0.24,
        z = cp.z + Number(ladder.nz) * 0.24,
        solidActors = this.room.movement.solidActors(me.clientId, now);
      if (
        this.room.world.worldCollision.worldBlockedAt(x, z, me.y, PLAYER_HEIGHT, PLAYER_RADIUS) ||
        this.room.movement.actorBlocksAt(x, z, me.y, me.x, me.z, solidActors, PLAYER_HEIGHT)
      ) {
        reject('blocked');
        return;
      }
      me = {
        ...me,
        x,
        z,
        ladder: null,
        lastLadderSeq: seq,
        verticalVelocity: 2.15,
        serverGrounded: false,
        lastVerticalAt: now,
        movementClockAt: now,
        moveBudgetSec: MOVE_BUDGET_INITIAL_SEC,
      };
      socket.serializeAttachment(me);
      const event = {
        t: 'ladder',
        id: me.clientId,
        seq,
        accepted: true,
        action: 'detach',
        x: me.x,
        y: me.y,
        z: me.z,
        verticalVelocity: me.verticalVelocity,
        ladder: null,
      };
      sendJson(socket, event);
      this.room.replication.broadcast(event, socket);
      return;
    }
    reject('action');
    return;
  }
  onTraverse({ socket, payload, me, meta, now }) {
    const seq = Math.max(0, Math.floor(finiteNumber(payload.seq, 0))),
      previousSeq = Math.max(0, Math.floor(finiteNumber(me.lastTraverseSeq, 0)));
    if (
      seq <= previousSeq ||
      me.traversal ||
      me.ladder ||
      !matchAllowsMovement(meta.match) ||
      me.hp <= 0 ||
      now < me.wastedUntil
    ) {
      sendJson(socket, {
        t: 'traverse',
        id: me.clientId,
        seq,
        accepted: false,
        reason: 'unavailable',
        x: me.x,
        y: me.y,
        z: me.z,
      });
      return;
    }
    let dirX = clamp(finiteNumber(payload.dirX, 0), -1, 1),
      dirZ = clamp(finiteNumber(payload.dirZ, 0), -1, 1),
      dirLen = Math.hypot(dirX, dirZ);
    if (dirLen < 0.35) {
      sendJson(socket, {
        t: 'traverse',
        id: me.clientId,
        seq,
        accepted: false,
        reason: 'input',
        x: me.x,
        y: me.y,
        z: me.z,
      });
      return;
    }
    dirX /= dirLen;
    dirZ /= dirLen;
    const playerHeight = me.crouched ? CROUCH_HEIGHT : PLAYER_HEIGHT,
      candidate = this.room.world.worldCollision.findTraversalCandidate({
        x: me.x,
        y: me.y,
        z: me.z,
        dirX,
        dirZ,
        height: playerHeight,
        radius: PLAYER_RADIUS,
        airborne: me.serverGrounded === false,
      });
    const solidActors = this.room.movement.solidActors(me.clientId, now);
    if (
      !candidate ||
      this.room.movement.actorBlocksAt(
        candidate.endX,
        candidate.endZ,
        candidate.endY,
        me.x,
        me.z,
        solidActors,
        playerHeight,
      )
    ) {
      sendJson(socket, {
        t: 'traverse',
        id: me.clientId,
        seq,
        accepted: false,
        reason: !candidate ? 'no_candidate' : 'actor_blocked',
        x: me.x,
        y: me.y,
        z: me.z,
      });
      return;
    }
    const requestedAt = sanitizeCombatTimestamp(payload.at, now),
      stateAt = finiteNumber(me.lastCombatStateAt, requestedAt),
      traversalAt = clamp(requestedAt, stateAt - 12, Math.min(now, stateAt + 40)),
      plan = createTraversalPlan(candidate, me.x, me.y, me.z, traversalAt, seq);
    if (!plan) {
      sendJson(socket, {
        t: 'traverse',
        id: me.clientId,
        seq,
        accepted: false,
        reason: 'plan',
        x: me.x,
        y: me.y,
        z: me.z,
      });
      return;
    }
    me = {
      ...me,
      traversal: plan,
      lastTraverseSeq: seq,
      verticalVelocity: 0,
      serverGrounded: false,
      ads: false,
      adsAmount: 0,
      driveX: 0,
      driveZ: 0,
      moveSpeed: 0,
      combatAction: 'ready',
      combatActionKind: '',
      combatReadyAt: 0,
    };
    socket.serializeAttachment(me);
    const event = {
      t: 'traverse',
      id: me.clientId,
      accepted: true,
      ...plan,
    };
    sendJson(socket, event);
    this.room.replication.broadcast(event, socket);
    return;
  }
  async onSimTick({ meta, now }) {
    await this.room.simulation.stepSimulation(now, meta);
    return;
  }
  sampleArrivals(socket,now) {
    const a=this.room.arrivals,own=a?.sockets.get(socket);
    if(!own)return;
    let peers=0,peerSilenceMs=0;
    // Expose only an aggregate of currently connected peers, no IDs, names,
    // positions, payloads or peer-supplied timing values.
    for(const peer of this.room.ctx.getWebSockets()){
      if(peer===socket)continue;
      const other=a.sockets.get(peer);
      if(!other)continue;
      peers++;
      peerSilenceMs=Math.max(peerSilenceMs,now-other.last);
    }
    const sample={states:own.states,ticks:own.ticks,peakMs:own.peak,burst:own.burst,
      intervalStretchMs:own.sent==null?null:own.drift,peers,peerSilenceMs:peers?peerSilenceMs:null,
      roomPeakMs:a.peak,roomPeakAt:a.at};
    own.peak=own.burst=own.states=own.ticks=own.drift=0;
    return sample;
  }
  async onPing({ socket, payload, me, meta, now }) {
    const diag =
      payload.diag === 1
        ? {
            stateAgeMs: Math.max(0, now - finiteNumber(me.lastStateAt, now)),
            roomTiming:this.room.roomTiming,
            handlerMs: Math.max(0, Date.now() - now)||null,
            arrivals:matchAllowsMovement(meta.match)?this.sampleArrivals(socket,now):undefined,
            clientBufferBytes: Math.max(0,Math.min(100000000, finiteNumber(payload.bufferedBytes,0))),
            lastStateGapMs: Math.max(0, finiteNumber(me.diagLastStateGapMs, 0)),
            maxStateGapMs: Math.max(0, finiteNumber(me.diagMaxStateGapMs, 0)),
            moveBudgetMs: Math.round(Math.max(0, finiteNumber(me.moveBudgetSec, 0)) * 1000),
          }
        : undefined;
    sendJson(socket, {
      t: 'pong',
      ...(payload.voice&&{voice:this.room.messages?.voice?.get(socket)?.session||false}),
      at: now,
      movementSync: true,
      clientAt: finiteNumber(payload.clientAt, 0),
      net: diag,
      ...(matchAllowsLobbyEdits(meta.match)?{lobbyPlayers:this.room.liveSockets().map(s=>publicPlayer(s.deserializeAttachment()))}:{}),
    });
    if (diag) {
      me = {
        ...me,
        diagMaxStateGapMs: finiteNumber(me.diagLastStateGapMs, 0),
      };
      socket.serializeAttachment(me);
    }
    // A directory fetch can outlive this tick or even the round. Never
    // resume gameplay with the old ping timestamp after that external I/O.
    const refresh=this.room.presence.refreshDirectoryHeartbeat(meta, now).catch(()=>false);
    if(this.room.ctx?.waitUntil)this.room.ctx.waitUntil(refresh);
    await this.room.simulation.stepSimulation(now, meta);
  }
}
