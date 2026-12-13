import { createBotNavigator } from './bot-navigation.js';
import { InfectionDirector } from './infection-mode.js';
import {
  DEFAULT_MAP_ID,
  normalizeMapId,
  normalizeWorldSettings,
  DEFAULT_MATCH_RULES,
  normalizeGameMode,
  gameModeSpec,
} from './game-config.js';
import { normalizeMatchState, matchRulesAreDefault } from './match-model.js';
import { MATCH_STATUS } from './gameplay-phase.js';
import { worldBundle } from './core/world.js';
import { HistoryService } from './room/history.js';
import { PersistenceService } from './room/persistence.js';
import { AccessService } from './room/access.js';
import { SpawnsService } from './room/spawns.js';
import { RoundsService } from './room/rounds.js';
import { MoonService } from './room/moon.js';
import { OutbreakService } from './room/outbreak.js';
import { AdmissionService } from './room/admission.js';
import { MessagesService } from './room/messages.js';
import { MovementService } from './room/movement.js';
import { InventoryService } from './room/inventory.js';
import { ProjectilesService } from './room/projectiles.js';
import { SimulationService } from './room/simulation.js';
import { BotsService } from './room/bots.js';
import { EffectsService } from './room/effects.js';
import { RewardsService } from './room/rewards.js';
import { DamageService } from './room/damage.js';
import { ReplicationService } from './room/replication.js';
import { PresenceService } from './room/presence.js';
import { LobbyCommandsService } from './room/lobbyCommands.js';
import { PlayerCommandsService } from './room/playerCommands.js';
import { MovementCommandsService } from './room/movementCommands.js';
import { normalizeAdminIds, matchMode, worldSettingsAreDefault } from './core/rules.js';
import { normalizeClientAuthHashes } from './core/identity.js';
import { finiteNumber } from './core/math.js';
import {
  ALARM_MIN_FUTURE_MS,
  RECONNECT_GRACE_MS,
  EMPTY_ROOM_GRACE_MS,
  ROOM_MAX_LIFETIME_MS,
} from './core/limits.js';
import { botCountsFromMeta, botRosterMatchesConfig, reconcileBots } from './core/roster.js';
export class GameRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.bots = null;
    this.bullets = new Map();
    this.throwables = new Map();
    this.smokeClouds = new Map();
    this.killstreakEffects = [];
    this.lastSimAt = 0;
    this.simAccumulatorMs = 0;
    this.lastBotBroadcastAt = 0;
    this.lastPersistAt = 0;
    this.lastDirectoryHeartbeatAt = 0;
    this.lastDirectoryAttemptAt = 0;
    this.directoryLastSucceeded = false;
    this.metaCache = null;
    this.lastResultCache = undefined;
    this.lastResultWritePromise = null;
    this.pendingLastResult = null;
    this.lastResultRetryAt = 0;
    this.customMapDefinition = null;
    this.departures = new WeakMap();
    this.matchDirty = false;
    this.recentDeaths = [];
    this.recentSpawns = [];
    this.recentGunfire = [];
    this.recentExplosions = [];
    this.combatHistory = new Map();
    this.world = worldBundle(DEFAULT_MAP_ID);
    this.history = new HistoryService(this);
    this.persistence = new PersistenceService(this);
    this.access = new AccessService(this);
    this.spawns = new SpawnsService(this);
    this.rounds = new RoundsService(this);
    this.moon = new MoonService(this);
    this.outbreak = new OutbreakService(this);
    this.admission = new AdmissionService(this);
    this.messages = new MessagesService(this);
    this.movement = new MovementService(this);
    this.inventory = new InventoryService(this);
    this.projectiles = new ProjectilesService(this);
    this.simulation = new SimulationService(this);
    this.botLogic = new BotsService(this);
    this.effects = new EffectsService(this);
    this.rewards = new RewardsService(this);
    this.damage = new DamageService(this);
    this.replication = new ReplicationService(this);
    this.presence = new PresenceService(this);
    this.lobbyCommands = new LobbyCommandsService(this);
    this.playerCommands = new PlayerCommandsService(this);
    this.movementCommands = new MovementCommandsService(this);
  }
  async getMeta() {
    if (this.metaCache) {
      await this.persistence.loadLastResult(this.metaCache);
      return this.metaCache;
    }
    const meta = await this.ctx.storage.get('meta');
    if (meta) {
      await this.persistence.loadLastResult(meta);
      meta.adminClientIds = normalizeAdminIds(meta);
      meta.clientAuthHashes = normalizeClientAuthHashes(meta);
      meta.settings = normalizeWorldSettings(meta.settings);
      meta.mapId = normalizeMapId(meta.mapId);
      if (meta.mapId === 'custom-map')
        this.customMapDefinition = await this.persistence.loadStoredCustomMap(meta);
      this.world = worldBundle(meta.mapId, this.customMapDefinition);
      const legacyRules = meta.match || {
        ...DEFAULT_MATCH_RULES,
        mode: normalizeGameMode(meta.mode),
      };
      meta.match = normalizeMatchState(meta.match, Date.now(), legacyRules);
      delete meta.mode;
      delete meta.custom;
      this.metaCache = meta;
    }
    return meta || null;
  }
  async putMeta(meta) {
    try {
      await this.persistence.retryLastResultPersistence();
    } catch {}
    meta.adminClientIds = normalizeAdminIds(meta);
    meta.clientAuthHashes = normalizeClientAuthHashes(meta);
    meta.mapId = normalizeMapId(meta.mapId);
    if (this.world?.id !== meta.mapId) this.world = worldBundle(meta.mapId, this.customMapDefinition);
    delete meta.mode;
    delete meta.custom;
    this.metaCache = meta;
    if (matchMode(meta.match) === 'infection' && this.infectionDirector) {
      await this.ctx.storage.put({
        meta,
        bots: this.bots || [],
        infectionSnapshot: this.infectionDirector.snapshot(),
      });
    } else await this.ctx.storage.put('meta', meta);
  }
  liveSockets(exceptSocket = null) {
    return this.ctx.getWebSockets().filter((socket) => {
      if (socket === exceptSocket) return false;
      const attachment = socket.deserializeAttachment() || {};
      return !!attachment.clientId && !attachment.replaced;
    });
  }
  isCustomMatch(meta) {
    if (!meta) return false;
    if (meta.match?.cheatsUsed) return true;
    if (!worldSettingsAreDefault(meta.settings) || !matchRulesAreDefault(meta.match)) return true;
    return this.liveSockets().some((socket) => !!(socket.deserializeAttachment() || {}).godMode);
  }
  async scheduleRoomAlarm(targetAt) {
    const now = Date.now();
    const target = finiteNumber(targetAt, 0);
    // Never schedule an alarm at or near a timestamp that has already passed.
    // A past alarm time can execute again immediately and create an alarm storm.
    if (target <= now + ALARM_MIN_FUTURE_MS) {
      await this.ctx.storage.deleteAlarm();
      return false;
    }
    const current = await this.ctx.storage.getAlarm();
    if (current != null && Math.abs(current - target) < 1000) return true;
    await this.ctx.storage.setAlarm(target);
    return true;
  }
  async cleanupRoom(meta) {
    this.metaCache = null;
    this.lastResultCache = null;
    this.pendingLastResult = null;
    try {
      await this.lastResultWritePromise;
    } catch {}
    this.pendingLastResult = null;
    this.lastResultRetryAt = 0;
    if (meta?.code) await this.removeDirectory(meta.code);
    // Clear the scheduled wake-up before deleting the room state.
    try {
      await this.ctx.storage.deleteAlarm();
    } catch {}
    await this.ctx.storage.deleteAll();
  }
  async ensureSimulation(meta) {
    if (this.bots) return;
    const counts = botCountsFromMeta(meta),
      mode = matchMode(meta.match);
    const stored = await this.ctx.storage.get('bots');
    if (gameModeSpec(matchMode(meta.match)).cooperative) {
      this.bots = Array.isArray(stored) ? stored.filter((bot) => bot?.zombie) : [];
      // A missing roster is recoverable from committed wave progress.
      const alive = this.bots.filter((bot) => bot.hp > 0).length;
      meta.match.waveSpawned = Math.max(
        0,
        Math.min(meta.match.waveTotal, meta.match.waveTotal - meta.match.waveRemaining + alive),
      );
      this.lastSimAt = Date.now();
      this.simAccumulatorMs = 0;
      return;
    }
    if (mode === 'infection' && meta.match.status === MATCH_STATUS.ACTIVE) {
      this.bots = Array.isArray(stored) ? stored : [];
      const snapshot = await this.ctx.storage.get('infectionSnapshot');
      this.infection.restore(snapshot, Date.now());
      this.lastSimAt = Date.now();
      this.simAccumulatorMs = 0;
      return;
    }
    const rosterValid = botRosterMatchesConfig(this.world, stored, counts.blueBots, counts.redBots, mode);
    this.bots = reconcileBots(this.world, stored, counts.blueBots, counts.redBots, mode);
    // A room may have slept between the lobby transition and its periodic save.
    if (meta.match.status === MATCH_STATUS.WAITING) this.rounds.clearBotScores();
    if (!rosterValid) await this.ctx.storage.put('bots', this.bots);
    this.lastSimAt = Date.now();
    this.simAccumulatorMs = 0;
  }
  get navigator() {
    if (this.botNavigationWorld !== this.world) {
      this.botNavigationWorld = this.world;
      this.botNavigator = createBotNavigator(this.world);
    }
    return this.botNavigator;
  }
  get infection() {
    return (this.infectionDirector ||= new InfectionDirector(this));
  }
  // Either event may arrive alone. Save the authoritative snapshot exactly
  // once, before closing an errored socket. Late events cannot evict its heir.
  finishSocket(socket, source) {
    const pending = this.departures.get(socket);
    if (pending) return pending;
    const task = this.detachSocket(socket, source);
    this.departures.set(socket, task);
    return task;
  }
  webSocketClose(socket) {
    return this.finishSocket(socket, 'close');
  }
  async detachSocket(socket, source) {
    const attachment = socket.deserializeAttachment() || {};
    if (attachment.replaced || !attachment.clientId) return;
    const hasReplacement = () =>
      this.liveSockets(socket).some((other) => other.deserializeAttachment()?.clientId === attachment.clientId);
    if (hasReplacement()) return;
    // An error callback can run while the old socket still appears in the room.
    if (source === 'error') {
      try {
        socket.serializeAttachment({
          ...attachment,
          replaced: true,
        });
      } catch {}
    }
    await this.ctx.storage.put(`reconnect:${attachment.clientId}`, {
      attachment,
      source,
      expiresAt: Date.now() + RECONNECT_GRACE_MS,
    });
    const meta = await this.getMeta();
    if (hasReplacement()) return;
    this.broadcast(
      {
        t: 'leave',
        id: attachment.clientId,
      },
      socket,
    );
    const live = this.liveSockets(socket);
    if (!meta) {
      try {
        await this.ctx.storage.deleteAlarm();
      } catch {}
      return;
    }
    if (live.length === 0) {
      const now = Date.now();
      await this.ctx.storage.put('emptySince', now);
      const expiresAt = finiteNumber(meta.expiresAt, 0);
      const cleanupAt = Math.min(expiresAt > 0 ? expiresAt : now, now + EMPTY_ROOM_GRACE_MS);
      await this.updateDirectory(0, meta, attachment.replaced ? '' : attachment.clientId || '');
      if (cleanupAt <= now + ALARM_MIN_FUTURE_MS) {
        await this.cleanupRoom(meta);
        return;
      }
      await this.scheduleRoomAlarm(cleanupAt);
      return;
    }
    await this.ctx.storage.delete('emptySince');
    let expiresAt = finiteNumber(meta.expiresAt, 0);
    const now = Date.now();
    if (expiresAt <= now + ALARM_MIN_FUTURE_MS) {
      meta.expiresAt = now + ROOM_MAX_LIFETIME_MS;
      expiresAt = meta.expiresAt;
      await this.putMeta(meta);
    }
    await this.scheduleRoomAlarm(expiresAt);
    await this.updateDirectory(live.length, meta, attachment.replaced ? '' : attachment.clientId || '');
    if (!attachment.replaced && attachment.godMode) this.broadcastMatch(meta, now);
  }
  async webSocketError(socket) {
    const departure = this.finishSocket(socket, 'error');
    try {
      socket.close(1011, 'WebSocket error');
    } catch {}
    await departure;
  }
  async alarm() {
    // Fail-safe alarm handler: never leave a past-due alarm scheduled and never
    // throw an exception that can turn a bad state into rapid automatic retries.
    try {
      const meta = await this.getMeta();
      if (!meta) {
        await this.ctx.storage.deleteAlarm();
        return;
      }
      const now = Date.now();
      const live = this.liveSockets();
      const expiresAt = finiteNumber(meta.expiresAt, 0);
      if (live.length === 0) {
        let emptySince = finiteNumber(await this.ctx.storage.get('emptySince'), 0);
        if (emptySince <= 0 || emptySince > now) {
          emptySince = now;
          await this.ctx.storage.put('emptySince', emptySince);
        }
        const cleanupAt = Math.min(expiresAt > 0 ? expiresAt : now, emptySince + EMPTY_ROOM_GRACE_MS);
        if (cleanupAt <= now + ALARM_MIN_FUTURE_MS) {
          await this.cleanupRoom(meta);
          return;
        }

        // Empty rooms get exactly one future cleanup alarm. No active-room TTL
        // alarm is allowed to overwrite it with an expired timestamp.
        await this.scheduleRoomAlarm(cleanupAt);
        return;
      }

      // A live room may extend its TTL, but the newly scheduled timestamp must
      // always be safely in the future.
      if (expiresAt <= now + ALARM_MIN_FUTURE_MS) {
        meta.expiresAt = now + ROOM_MAX_LIFETIME_MS;
        await this.putMeta(meta);
        await this.updateDirectory(live.length, meta);
      }
      await this.scheduleRoomAlarm(meta.expiresAt);
    } catch (error) {
      console.error('GameRoom alarm failed; disabling alarm to prevent retry loops', error);
      try {
        await this.ctx.storage.deleteAlarm();
      } catch {}
      // Do not rethrow. A future room request/connection will schedule the next
      // legitimate alarm, while a broken stale room remains dormant.
    }
  }
  recordCombatPose(...args) {
    return this.history.recordCombatPose(...args);
  }
  combatPoseAt(...args) {
    return this.history.combatPoseAt(...args);
  }
  noteDeath(...args) {
    return this.spawns.noteDeath(...args);
  }
  noteSpawn(...args) {
    return this.spawns.noteSpawn(...args);
  }
  freezeHumanState(...args) {
    return this.rounds.freezeHumanState(...args);
  }
  broadcastMatch(...args) {
    return this.rounds.broadcastMatch(...args);
  }
  finishMatch(...args) {
    return this.rounds.finishMatch(...args);
  }
  prepareRound(...args) {
    return this.rounds.prepareRound(...args);
  }
  returnMatchToLobby(...args) {
    return this.rounds.returnMatchToLobby(...args);
  }
  infectionActors(...args) {
    return this.outbreak.infectionActors(...args);
  }
  publishInfectionActor(...args) {
    return this.outbreak.publishInfectionActor(...args);
  }
  refillInfectionAmmo(...args) {
    return this.outbreak.refillInfectionAmmo(...args);
  }
  stepMatch(...args) {
    return this.rounds.stepMatch(...args);
  }
  consumeJoinTicket(...args) {
    return this.access.consumeJoinTicket(...args);
  }
  fetch(...args) {
    return this.admission.fetch(...args);
  }
  webSocketMessage(...args) {
    return this.messages.webSocketMessage(...args);
  }
  validateHumanState(...args) {
    return this.movement.validateHumanState(...args);
  }
  stepSimulation(...args) {
    return this.simulation.stepSimulation(...args);
  }
  respawnExpiredHumans(...args) {
    return this.simulation.respawnExpiredHumans(...args);
  }
  stepRegeneration(...args) {
    return this.simulation.stepRegeneration(...args);
  }
  stepBots(...args) {
    return this.botLogic.stepBots(...args);
  }
  actorLineOfSight(...args) {
    return this.effects.actorLineOfSight(...args);
  }
  damageHuman(...args) {
    return this.damage.damageHuman(...args);
  }
  killEvent(...args) {
    return this.damage.killEvent(...args);
  }
  broadcastBots(...args) {
    return this.replication.broadcastBots(...args);
  }
  broadcast(...args) {
    return this.replication.broadcast(...args);
  }
  updateDirectory(...args) {
    return this.presence.updateDirectory(...args);
  }
  removeDirectory(...args) {
    return this.presence.removeDirectory(...args);
  }
}
