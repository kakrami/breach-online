import { restoreCover } from './mapDetails.js';
import { INFECTION } from '../infection-rules.js';
import {
  normalizeWorldSettings,
  gameModeSpec,
  MATCH_WARMUP_MS,
  MATCH_END_MS,
  FINAL_REPLAY_MATCH_END_MS,
} from '../game-config.js';
import { normalizeTeam } from '../team-model.js';
import { defaultMatchState, publicMatchState } from '../match-model.js';
import { MATCH_STATUS, matchAllowsCombat } from '../gameplay-phase.js';
import { safeBotDifficulty } from '../bot-ai.js';
import { MOVE_BUDGET_INITIAL_SEC } from '../core/limits.js';
import { normalizeFireReady } from '../core/inventory.js';
import { finiteNumber } from '../core/math.js';
import { safeClientId } from '../core/identity.js';
import { matchMode, matchUsesTeams, combatantsAreFriendly } from '../core/rules.js';
import { spawnedPlayerState, makeBot } from '../core/roster.js';
import { publicPlayer, publicBot } from '../core/snapshots.js';
export class RoundsService {
  constructor(room) {
    this.room = room;
  }
  freezeHumanState(player, now = Date.now()) {
    const support = this.room.world.geometry.worldSupportHeight(player.x, player.z, player.y, false);
    return {
      ...player,
      y: support,
      ads: false,
      adsAmount: 0,
      crouched: false,
      sprinting: false,
      sliding: false,
      slideUntil: 0,
      driveX:0,driveZ:0,moveSpeed: 0,
      verticalVelocity: 0,
      serverGrounded: true,
      lastGroundedAt: now,
      lastVerticalAt: now,
      lastStateAt: now,
      movementClockAt: now,
      lastMovementClientAt: now,
      lastStateSeq: 0,
      moveBudgetSec: MOVE_BUDGET_INITIAL_SEC,
      traversal: null,
      ladder: null,
      knockVelocityX: 0,
      knockVelocityZ: 0,
      velocityX: 0,
      velocityZ: 0,
      reloadAt: 0,
      reloadWeapon: '',
      weaponReadyAt: 0,
      equipmentReadyAt: 0,
      equipmentDisruptedUntil: 0,
      combatAction: 'ready',
      combatActionKind: '',
      combatReadyAt: 0,
      sprintFireReadyAt: 0,
      fireReadyAt: normalizeFireReady(),
      abductedUntil: 0,
      abductedBy: '',
    };
  }
  broadcastMatch(meta, now = Date.now(), extra = {}) {
    this.room.replication.broadcast({
      t: 'match',
      match: publicMatchState(meta.match, now),
      custom: this.room.isCustomMatch(meta),
      ...extra,
    });
  }
  finishMatch(meta, winner, reason, now = Date.now()) {
    const match = meta.match;
    if (match.status === 'ended') return false;
    this.room.moon.clearMoonSupply(meta);
    const result =
      winner && typeof winner === 'object'
        ? winner
        : {
            winner: winner || 'draw',
          };
    Object.assign(match, {
      status: MATCH_STATUS.ENDED,
      endedAt: now,
      restartAt: now + (reason === 'score' ? FINAL_REPLAY_MATCH_END_MS : MATCH_END_MS),
      winner: ['blue', 'red', 'draw'].includes(result.winner) ? result.winner : '',
      winnerId: safeClientId(result.winnerId || ''),
      winnerName: String(result.winnerName || '').slice(0, 24),
      reason: String(reason || '').slice(0, 24),
      updatedAt: now,
    });
    this.room.persistence.captureLastResult(meta, now);
    this.room.bullets.clear();
    this.room.throwables.clear();
    this.room.smokeClouds.clear();
    this.room.killstreakEffects.length = 0;
    for (const socket of this.room.ctx.getWebSockets()) {
      const p = socket.deserializeAttachment() || {};
      if (!p.clientId || p.replaced) continue;
      socket.serializeAttachment(this.freezeHumanState(p, now));
    }
    for (const bot of this.room.bots || []) {
      if (bot.boss)
        Object.assign(bot, {
          bossPhase: 'chase',
          bossPhaseEndsAt: 0,
          weakpointUntil: 0,
          telegraphUntil: 0,
        });
      bot.traversal = null;
      bot.actorDetour = null;
      bot.botAirborne = false;
      bot.reloadAt = 0;
      bot.reloadWeapon = '';
      bot.moveSpeed = 0;
      bot.knockVelocityX = 0;
      bot.knockVelocityZ = 0;
      bot.quakeVelocityX = bot.quakeVelocityZ = 0;
      bot.quakeControlUntil = 0;
      bot.aimYaw = finiteNumber(bot.aimYaw, 0) - finiteNumber(bot.quakeAimYaw, 0);
      bot.aimPitch = finiteNumber(bot.aimPitch, 0) - finiteNumber(bot.quakeAimPitch, 0);
      bot.quakeAimYaw = bot.quakeAimPitch = 0;
      bot.abductedUntil = 0;
      bot.abductedBy = '';
      bot.y = this.room.world.geometry.worldSupportHeight(bot.x, bot.z, bot.y, false);
    }
    meta.match = match;
    this.room.matchDirty = true;
    this.broadcastMatch(meta, now, {
      lastResult: this.room.lastResultCache || null,
    });
    return true;
  }
  prepareRound(meta, now = Date.now()) {
    this.room.moon.clearMoonSupply(meta);
    this.room.persistence.pendingScores.clear();
    this.room.roomTiming=null;
    this.room.arrivals=null;
    this.room.lastSimAt = now;
    this.room.simAccumulatorMs = 0;
    const old = meta.match,
      mode = matchMode(old);
    meta.match = {
      ...defaultMatchState(now, old),
      sessionId: crypto.randomUUID(),
      round: 1,
      status: mode === 'infection' ? MATCH_STATUS.ACTIVE : MATCH_STATUS.WARMUP,
      startedAt: mode === 'infection' ? now : 0,
      warmupEndsAt: mode === 'infection' ? 0 : now + MATCH_WARMUP_MS,
      mode,
      scoreLimit: old.scoreLimit,
      timeLimitMs: old.timeLimitMs,
      minimapRevealAll: !!old.minimapRevealAll,
      minimapDirectional: !!old.minimapDirectional,
    };
    meta.match.cheatsUsed =
      mode !== 'infection' && this.room.liveSockets().some((socket) => socket.deserializeAttachment()?.godMode);
    meta.detailSession = meta.match.sessionId;
    meta.detailState = {};
    restoreCover(this.room,meta,true);
    this.room.bullets.clear();
    this.room.throwables.clear();
    this.room.smokeClouds.clear();
    this.room.killstreakEffects.length = 0;
    this.room.recentDeaths = [];
    this.room.recentSpawns = [];
    this.room.recentGunfire = [];
    this.room.recentExplosions = [];
    this.room.combatHistory.clear();
    const players = [],
      assigned = [];
    let index = 0;
    for (const socket of this.room.ctx.getWebSockets()) {
      const p = socket.deserializeAttachment() || {};
      if (!p.clientId || p.replaced) continue;
      const team = gameModeSpec(mode).cooperative
          ? 'blue'
          : matchUsesTeams(mode) && p.pendingTeam
            ? normalizeTeam(p.pendingTeam)
            : normalizeTeam(p.team),
        spawn = this.room.spawns.selectSpawn(mode, team, assigned, index++, p.clientId, now);
      if (!spawn) return false;
      const reset = spawnedPlayerState(p, spawn, team, now, {
        resetStats: true,
      });
      Object.assign(reset, {
        matchSessionId: meta.match.sessionId,
        infected: false,
        primaryOwned: true,
        medkits: 0,
        infectionRound: 0,
        cash: INFECTION.startCash,
        armor: 0,
        maxHp: 100,
      });
      if (mode === 'infection') reset.team = 'blue';
      socket.serializeAttachment(reset);
      players.push(publicPlayer(reset));
      assigned.push(reset);
    }
    this.room.bots = [];
    let botSpawnIndex = index;
    for (const [team, count] of [
      ['blue', meta.blueBots || 0],
      ['red', meta.redBots || 0],
    ])
      for (let i = 0; i < count; i++) {
        const spawn = this.room.spawns.selectSpawn(
          mode,
          team,
          [...assigned, ...this.room.bots],
          botSpawnIndex,
          `bot-${team}-${i + 1}`,
          now,
        );
        if (!spawn) return false;
        const bot = makeBot(this.room.world, team, i, mode, botSpawnIndex++, spawn);
        if (mode === 'infection') bot.team = 'blue';
        this.room.bots.push(bot);
      }
    if (mode === 'infection') {
      if (
        !this.room.infection.begin(meta, now, {
          publish: false,
        })
      )
        return false;
      players.splice(
        0,
        players.length,
        ...this.room.liveSockets().map((s) => publicPlayer(s.deserializeAttachment())),
      );
    }
    this.room.matchDirty = true;
    this.room.replication.broadcast({
      t: 'matchReset',
      match: publicMatchState(meta.match, now),
      lastResult: this.room.lastResultCache || null,
      players,
      bots: this.room.bots.map(publicBot),
      mapId: meta.mapId,
      customMapDefinition: this.room.persistence.roomCustomMapPayload(meta),
      customMapName: meta.customMap?.name || undefined,
      settings: normalizeWorldSettings(meta.settings),
      botConfig: {
        blueBots: meta.blueBots || 0,
        redBots: meta.redBots || 0,
        difficulty: safeBotDifficulty(meta.botDifficulty),
      },
      custom: this.room.isCustomMatch(meta),
    });
    if (mode === 'infection') this.room.infection.field.sync();
    return true;
  }
  clearBotScores() {
    for (const bot of this.room.bots || [])
      Object.assign(bot, {
        kills: 0,
        deaths: 0,
        multiKillCount: 0,
        lastKillAt: 0,
      });
  }
  returnMatchToLobby(meta, now = Date.now()) {
    if (matchMode(meta.match) === 'sandbox' && meta.match.status === MATCH_STATUS.ACTIVE)
      this.room.persistence.captureLastResult(meta, now, {
        practice: true,
      });
    this.room.infectionDirector?.field.clear();
    this.room.moon.clearMoonSupply(meta);
    const old = meta.match,
      mode = matchMode(old),
      players = [];
    meta.match = {
      ...defaultMatchState(now, old),
      sessionId: crypto.randomUUID(),
      round: 1,
      status: MATCH_STATUS.WAITING,
      mode,
      scoreLimit: old.scoreLimit,
      timeLimitMs: old.timeLimitMs,
      minimapRevealAll: !!old.minimapRevealAll,
      minimapDirectional: !!old.minimapDirectional,
    };
    meta.detailSession = meta.match.sessionId;
    meta.detailState = {};
    restoreCover(this.room,meta,true);
    this.room.bullets.clear();
    this.room.throwables.clear();
    this.room.smokeClouds.clear();
    this.room.killstreakEffects.length = 0;
    this.room.recentDeaths = [];
    this.room.recentSpawns = [];
    this.room.recentGunfire = [];
    this.room.recentExplosions = [];
    this.room.combatHistory.clear();
    for (const socket of this.room.ctx.getWebSockets()) {
      const p = socket.deserializeAttachment() || {};
      if (!p.clientId || p.replaced) continue;
      const team = gameModeSpec(mode).cooperative
          ? 'blue'
          : matchUsesTeams(mode) && p.pendingTeam
            ? normalizeTeam(p.pendingTeam)
            : normalizeTeam(p.team),
        support = this.room.world.geometry.worldSupportHeight(p.x, p.z, p.y, false);
      const reset = spawnedPlayerState(
        p,
        {
          x: p.x,
          y: support,
          z: p.z,
        },
        team,
        now,
        {
          resetStats: true,
        },
      );
      Object.assign(reset, {
        matchSessionId: meta.match.sessionId,
        infected: false,
        primaryOwned: true,
        medkits: 0,
        cash: INFECTION.startCash,
        maxHp: 100,
        armor: 0,
        infectionRound: 0,
      });
      if (mode === 'infection') reset.team = 'blue';
      socket.serializeAttachment(reset);
      players.push(publicPlayer(reset));
    }
    this.clearBotScores();
    if (mode === 'infection') {
      for (const bot of this.room.bots)
        Object.assign(bot, {
          infected: false,
          team: 'blue',
          hp: 100,
          maxHp: 100,
          primaryOwned: true,
          medkits: 0,
          armor: 0,
          infectionRound: 0,
        });
    }
    if (gameModeSpec(mode).cooperative) {
      this.room.bots = [];
      this.room.replication.broadcast({
        t: 'bots',
        bots: [],
        config: {
          blueBots: 0,
          redBots: 0,
          difficulty: safeBotDifficulty(meta.botDifficulty),
        },
      });
    }
    this.room.matchDirty = true;
    this.room.replication.broadcast({
      t: 'matchLobby',
      lobbySetupRevision:Number(meta.lobbySetupRevision)||0,
      match: publicMatchState(meta.match, now),
      lastResult: this.room.lastResultCache || null,
      players,
      bots: (this.room.bots || []).map(publicBot),
      mapId: meta.mapId,
      customMapDefinition: this.room.persistence.roomCustomMapPayload(meta),
      customMapName: meta.customMap?.name || undefined,
      custom: this.room.isCustomMatch(meta),
    });
    void this.room.presence.updateDirectory(this.room.liveSockets().length, meta).catch(() => {});
    return true;
  }
  stepMatch(now, meta) {
    const match = meta.match,
      mode = matchMode(match),
      spec = gameModeSpec(mode);
    if (match.status === MATCH_STATUS.WAITING) return;
    if (match.status === MATCH_STATUS.WARMUP && match.warmupEndsAt && now >= match.warmupEndsAt) {
      // The elapsed warmup interval belongs entirely to the frozen phase.
      this.room.arrivals=null;
      this.room.roomTiming=null;
      this.room.lastSimAt = now;
      this.room.simAccumulatorMs = 0;
      Object.assign(match, {
        status: MATCH_STATUS.ACTIVE,
        startedAt: now,
        endsAt: spec.timeLimitMs > 0 ? now + match.timeLimitMs : 0,
        warmupEndsAt: 0,
        winner: '',
        winnerId: '',
        winnerName: '',
        reason: '',
        updatedAt: now,
      });
      for (const socket of this.room.ctx.getWebSockets()) {
        const p = socket.deserializeAttachment() || {};
        if (!p.clientId || p.replaced) continue;
        socket.serializeAttachment({
          ...p,
          lastStateAt: now,
          lastVerticalAt: now,
          lastGroundedAt: now,
          movementClockAt: now,
          lastMovementClientAt: now,
          moveBudgetSec: MOVE_BUDGET_INITIAL_SEC,
          driveX:0,driveZ:0,moveSpeed: 0,
          verticalVelocity: 0,
          serverGrounded: true,
          knockVelocityX: 0,
          knockVelocityZ: 0,
          traversal: null,
          ladder: null,
        });
      }
      if (mode === 'infection') this.room.outbreak.beginInfectionRound(meta, now);
      else if (spec.cooperative) this.room.outbreak.beginZombieWave(meta, now);
      this.room.matchDirty = true;
      this.broadcastMatch(meta, now);
      return;
    }
    if (match.status === MATCH_STATUS.ACTIVE && mode === 'infection') {
      this.room.outbreak.stepInfection(meta, now);
      return;
    }
    if (match.status === MATCH_STATUS.ACTIVE && spec.cooperative) {
      this.room.outbreak.stepZombieWaves(meta, now);
      return;
    }
    if (
      match.status === MATCH_STATUS.ACTIVE &&
      spec.scoreType !== 'none' &&
      match.endsAt &&
      now >= match.endsAt
    ) {
      if (spec.scoreType === 'team') {
        const winner =
          match.blueScore === match.redScore ? 'draw' : match.blueScore > match.redScore ? 'blue' : 'red';
        this.finishMatch(meta, winner, 'time', now);
      } else {
        const leaders = this.room.persistence.resultPlayers(match, now).sort((a, b) => b.kills - a.kills),
          top = leaders[0],
          second = leaders[1];
        if (!top || (second && top.kills === second.kills)) this.finishMatch(meta, 'draw', 'time', now);
        else
          this.finishMatch(
            meta,
            {
              winnerId: top.id,
              winnerName: top.name,
            },
            'time',
            now,
          );
      }
      return;
    }
    if (match.status === MATCH_STATUS.ENDED && match.restartAt && now >= match.restartAt)
      this.returnMatchToLobby(meta, now);
  }
  recordMatchKill(attackerId, victimId, now = Date.now()) {
    const meta = this.room.metaCache;
    if (!meta)
      return {
        finalKill: false,
      };
    const match = meta.match,
      mode = matchMode(match),
      spec = gameModeSpec(mode);
    if (
      mode === 'infection' ||
      !matchAllowsCombat(match) ||
      spec.scoreType === 'none' ||
      spec.cooperative ||
      !attackerId ||
      attackerId === victimId
    )
      return {
        finalKill: false,
      };
    const attacker = this.room.damage.findCombatant(attackerId),
      victim = this.room.damage.findCombatant(victimId);
    if (
      !attacker?.id ||
      !victim?.id ||
      combatantsAreFriendly(mode, attacker.id, attacker.team, victim.id, victim.team)
    )
      return {
        finalKill: false,
      };
    match.updatedAt = now;
    meta.match = match;
    this.room.matchDirty = true;
    if (spec.scoreType === 'team') {
      if (attacker.team === 'red') match.redScore += 1;
      else match.blueScore += 1;
      const reached =
        attacker.team === 'red' ? match.redScore >= match.scoreLimit : match.blueScore >= match.scoreLimit;
      if (reached)
        return {
          finalKill: true,
          winner: attacker.team,
          reason: 'score',
        };
      this.broadcastMatch(meta, now);
      return {
        finalKill: false,
      };
    }
    if (attacker.kills >= match.scoreLimit)
      return {
        finalKill: true,
        winner: {
          winnerId: attacker.id,
          winnerName: attacker.name,
        },
        reason: 'score',
      };
    this.broadcastMatch(meta, now);
    return {
      finalKill: false,
    };
  }
}
