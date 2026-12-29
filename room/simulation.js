import { touchDetails } from './mapDetails.js';
import { modMovement, gameModeSpec } from '../game-config.js';
import { normalizeTeam } from '../team-model.js';
import { matchAllowsMovement, matchAllowsCombat, matchAllowsRespawn } from '../gameplay-phase.js';
import { matchMode } from '../core/rules.js';
import {
  SIM_MIN_STEP_MS,
  SIM_MAX_CATCHUP_MS,
  SIM_FIXED_STEP_MS,
  BOT_PERSIST_INTERVAL_MS,
  ROOM_MAX_LIFETIME_MS,
  HEALTH_REGEN_TICK_MS,
} from '../core/limits.js';
import { finiteNumber } from '../core/math.js';
import { spawnedPlayerState } from '../core/roster.js';
import { publicPlayer } from '../core/snapshots.js';
export class SimulationService {
  constructor(room) {
    this.room = room;
  }
  async stepSimulation(now, meta) {
    // Gameplay time is advanced from the server clock only. Bots use a fixed
    // 30 Hz accumulator so idle clients no longer slow the match, while a
    // bounded catch-up window prevents a long-suspended room from creating a
    // large CPU spike on the first packet back.
    const settings = {
      ...meta.settings,
      movement: modMovement(meta.settings),
    };
    this.room.rounds.stepMatch(now, meta);
    this.room.moon.stepMoonSupply(meta, now);
    const match = meta.match;
    if (matchAllowsRespawn(match)) this.respawnExpiredHumans(now);
    if (this.room.matchDirty) {
      await this.room.putMeta(meta);
      if (gameModeSpec(matchMode(meta.match)).cooperative)
        await this.room.ctx.storage.put('bots', this.room.bots);
      this.room.matchDirty = false;
    }
    if (!this.room.lastSimAt) {
      this.room.lastSimAt = now;
      this.room.simAccumulatorMs = 0;
      return;
    }
    const simDeltaMs = Math.max(0, now - this.room.lastSimAt);
    if (simDeltaMs < SIM_MIN_STEP_MS) return;
    this.room.lastSimAt = now;
    this.room.simAccumulatorMs = Math.min(
      SIM_MAX_CATCHUP_MS,
      finiteNumber(this.room.simAccumulatorMs, 0) + simDeltaMs,
    );
    const fixedSeconds = SIM_FIXED_STEP_MS / 1000;
    let simAt = now - this.room.simAccumulatorMs;
    let fixedSteps = 0;
    // Carry remaining simulation debt forward under the existing 400 ms ceiling.
    const maxFixedSteps = 3;
    const work=this.room.navWork??={};
    Object.assign(work,{active:true,left:32,deferrals:0});
    const started=performance.now();
    // Cache eligibility only during synchronous work. Player state remains live.
    this.room.inSimulationBatch = true;
    try {
      while (this.room.simAccumulatorMs + 1e-6 >= SIM_FIXED_STEP_MS && fixedSteps < maxFixedSteps) {
        simAt += SIM_FIXED_STEP_MS;
        if (matchAllowsMovement(match)) {
          const previous=this.room.bots.map(b=>({x:b.x,y:b.y,z:b.z}));
          this.room.botLogic.stepBots(simAt,fixedSeconds,settings,meta);
          for(const [i,b] of this.room.bots.entries()){
            const p=previous[i];
            if(p&&Math.hypot(b.x-p.x,b.y-p.y,b.z-p.z)<2) touchDetails(this.room,b,p,b);
          }
        }
        this.room.simAccumulatorMs -= SIM_FIXED_STEP_MS;
        fixedSteps += 1;
      }
      this.room.inventory.advanceHumanReloads(now, settings);
      if (matchAllowsCombat(match)) {
        this.room.effects.stepThrowables(now, settings);
        this.room.projectiles.stepBullets(now, settings);
        this.room.rewards.stepKillstreaks(now, settings);
        this.stepRegeneration(now, settings);
      }
    } finally {
      work.active=false;
      const timing=this.room.roomTiming??={maxBatchMs:null,deferrals:0,batches:0};
      timing.batches++;
      timing.steps=fixedSteps;
      timing.debtMs=Math.round(this.room.simAccumulatorMs);
      timing.gapMs=Math.round(simDeltaMs);
      timing.deferrals+=work.deferrals;
      timing.checks=32-work.left;
      // Worker clocks can stay frozen through synchronous JS. An unchanged
      // clock cannot measure CPU time. Keep it distinct from a fast batch.
      const elapsed=performance.now()-started;
      timing.batchMs=elapsed>0?Math.ceil(elapsed*100)/100:null;
      if(timing.batchMs!=null)timing.maxBatchMs=Math.max(timing.maxBatchMs||0,timing.batchMs);
      if(simDeltaMs>=250 && matchAllowsMovement(match)){
        timing.lastGapAt=now;
        timing.lastGapMs=timing.gapMs;
        timing.beforeGapChecks=timing.previousChecks??0;
        timing.beforeGapDeferrals=timing.previousDeferrals??0;
        timing.gaps=(timing.gaps||0)+1;
      }
      timing.previousChecks=timing.checks;
      timing.previousDeferrals=work.deferrals;
      this.room.inSimulationBatch = false;
      this.room.recipientCache = null;
    }
    if (this.room.matchDirty) {
      await this.room.putMeta(meta);
      if (gameModeSpec(matchMode(meta.match)).cooperative)
        await this.room.ctx.storage.put('bots', this.room.bots);
      this.room.matchDirty = false;
      void this.room.presence.updateDirectory(this.room.liveSockets().length, meta).catch(() => {});
    }
    if (now - this.room.lastBotBroadcastAt >= 50) {
      this.room.lastBotBroadcastAt = now;
      if (this.room.bots.length) this.room.replication.broadcastBots(now);
      else this.room.botBaseline = null;
    }
    if (now - this.room.lastPersistAt >= BOT_PERSIST_INTERVAL_MS) {
      this.room.lastPersistAt = now;
      try {
        const before=Date.now();
        await this.room.ctx.storage.put('bots', this.room.bots);
        if(this.room.roomTiming){
          const at=Date.now();
          this.room.roomTiming.botSaveAt=at;
          this.room.roomTiming.botSaveWaitMs=at>before?at-before:null;
        }
      } catch {}
    }
    if (now >= meta.expiresAt - 60_000) {
      meta.expiresAt = now + ROOM_MAX_LIFETIME_MS;
      await this.room.putMeta(meta);
      void this.room.presence.updateDirectory(this.room.liveSockets().length, meta).catch(() => {});
    }
  }
  respawnExpiredHumans(now) {
    if (
      gameModeSpec(matchMode(this.room.metaCache?.match)).cooperative ||
      matchMode(this.room.metaCache?.match) === 'infection'
    )
      return;
    for (const socket of this.room.ctx.getWebSockets()) {
      const player = socket.deserializeAttachment() || {};
      if (!player.clientId || player.replaced || player.hp > 0) continue;
      if (player.replayDeathAt || !player.wastedUntil || now < player.wastedUntil) continue;
      const team = player.pendingTeam ? normalizeTeam(player.pendingTeam) : normalizeTeam(player.team),
        mode = matchMode(this.room.metaCache?.match);
      const actors = [
        ...this.room.ctx.getWebSockets().map((s) => s.deserializeAttachment() || {}),
        ...(this.room.bots || []),
      ];
      const spawn = this.room.spawns.selectSpawn(
        mode,
        team,
        actors,
        Math.floor(Math.random() * this.room.world.spawns.spawnPointCount(mode, team)),
        player.clientId,
        now,
      );
      if (!spawn) continue;
      const respawned = spawnedPlayerState(player, spawn, team, now);
      socket.serializeAttachment(respawned);
      this.room.rewards?.clearVeil?.(respawned.clientId,now);
      this.room.combatHistory.delete(respawned.clientId);
      this.room.history.recordCombatPose(respawned, now);
      this.room.replication.broadcast({
        t: 'respawn',
        at: now,
        player: publicPlayer(respawned),
      });
    }
  }
  stepRegeneration(now, settings) {
    if (matchMode(this.room.metaCache?.match) === 'infection') return;
    if (settings.combat.regenPerSecond <= 0) return;
    for (const socket of this.room.ctx.getWebSockets()) {
      const player = socket.deserializeAttachment() || {};
      if (
        !player.clientId ||
        player.replaced ||
        player.hp <= 0 ||
        player.hp >= (player.infected ? player.maxHp || 220 : 100) ||
        now < (player.wastedUntil || 0)
      )
        continue;
      if (!player.regenAt) player.regenAt = now + settings.combat.regenDelayMs;
      if (now < player.regenAt) continue;
      const ticks = 1 + Math.floor((now - player.regenAt) / HEALTH_REGEN_TICK_MS);
      player.hp = Math.min(
        player.infected ? player.maxHp || 220 : 100,
        player.hp + ticks * settings.combat.regenPerSecond * (HEALTH_REGEN_TICK_MS / 1000),
      );
      player.regenAt += ticks * HEALTH_REGEN_TICK_MS;
      socket.serializeAttachment(player);
      this.room.replication.broadcast({
        t: 'health',
        id: player.clientId,
        hp: player.hp,
      });
    }
    for (const bot of this.room.bots) {
      if (
        bot.zombie ||
        bot.hp <= 0 ||
        bot.hp >= (bot.infected ? bot.maxHp || 220 : 100) ||
        now < (bot.wastedUntil || 0)
      )
        continue;
      if (!bot.regenAt) bot.regenAt = now + settings.combat.regenDelayMs;
      if (now < bot.regenAt) continue;
      const ticks = 1 + Math.floor((now - bot.regenAt) / HEALTH_REGEN_TICK_MS);
      bot.hp = Math.min(
        bot.infected ? bot.maxHp || 220 : 100,
        bot.hp + ticks * settings.combat.regenPerSecond * (HEALTH_REGEN_TICK_MS / 1000),
      );
      bot.regenAt += ticks * HEALTH_REGEN_TICK_MS;
      this.room.replication.broadcast({
        t: 'health',
        id: bot.id,
        hp: bot.hp,
      });
    }
  }
}
