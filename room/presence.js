import { MAX_PLAYERS, normalizeMapId } from '../game-config.js';
import { normalizeTeam } from '../team-model.js';
import { teamSeats, matchRulesAreDefault } from '../match-model.js';
import { safeBotDifficulty } from '../bot-ai.js';
import { finiteNumber } from '../core/math.js';
import { matchMode, worldSettingsAreDefault } from '../core/rules.js';
import { DIRECTORY_HEARTBEAT_MS, DIRECTORY_RETRY_MS } from '../core/limits.js';
import { directoryStub } from '../core/services.js';
import { fetchDirectoryDeadline } from '../core/http.js';
export class PresenceService {
  constructor(room) {
    this.room = room;
    this.directoryUpdatePromise = null;
    this.pendingDirectoryUpdate = null;
  }
  directorySnapshot(meta, players, excludeClientId = '', suppliedActors = null) {
    const actors =
      suppliedActors ||
      this.room.ctx
        .getWebSockets()
        .map((socket) => socket.deserializeAttachment() || {})
        .filter((actor) => actor.clientId && !actor.replaced && actor.clientId !== excludeClientId);
    const playing=meta.match?.status!=='waiting';
    const blueBots = playing && Array.isArray(this.room.bots)
      ? this.room.bots.filter((bot) => normalizeTeam(bot.team) === 'blue').length
      : Math.max(0, Math.floor(finiteNumber(meta.blueBots, 0)));
    const redBots = playing && Array.isArray(this.room.bots)
      ? this.room.bots.filter((bot) => normalizeTeam(bot.team) === 'red').length
      : Math.max(0, Math.floor(finiteNumber(meta.redBots, 0)));
    const match = meta.match || {};
    return {
      code: meta.code,
      protocol: meta.protocol,
      players,
      maxPlayers:Math.min(MAX_PLAYERS,players+Math.max(0,teamSeats(match,'blue',actors,blueBots))+
        Math.max(0,teamSeats(match,'red',actors,redBots))),
      blueBots,
      redBots,
      botDifficulty: safeBotDifficulty(meta.botDifficulty),
      mapId: normalizeMapId(meta.mapId),
      mapName: normalizeMapId(meta.mapId) === 'custom-map' ? meta.customMap?.name || 'CUSTOM MAP' : '',
      mode: matchMode(match),
      blue: actors.filter((actor) => normalizeTeam(actor.team) === 'blue').length + blueBots,
      red: actors.filter((actor) => normalizeTeam(actor.team) === 'red').length + redBots,
      custom:
        !!match.cheatsUsed ||
        !worldSettingsAreDefault(meta.settings) ||
        !matchRulesAreDefault(match) ||
        actors.some((actor) => actor.godMode),
      matchStatus: match.status || 'waiting',
      blueScore: match.blueScore,
      redScore: match.redScore,
      scoreLimit: match.scoreLimit,
      createdAt: meta.createdAt,
      expiresAt: meta.expiresAt,
    };
  }
  async refreshDirectoryHeartbeat(meta, now = Date.now()) {
    if (this.directoryUpdatePromise) return this.directoryUpdatePromise;
    if (this.room.directoryLastSucceeded && now - this.room.lastDirectoryHeartbeatAt < DIRECTORY_HEARTBEAT_MS)
      return true;
    if (
      !this.room.directoryLastSucceeded &&
      this.room.lastDirectoryAttemptAt &&
      now - this.room.lastDirectoryAttemptAt < DIRECTORY_RETRY_MS
    )
      return false;
    return this.updateDirectory(this.room.liveSockets().length, meta);
  }
  queueDirectoryUpdate(job) {
    const key = JSON.stringify(job);
    if (this.directoryUpdatePromise && this.room.activeDirectoryJobKey === key && !this.pendingDirectoryUpdate)
      return this.directoryUpdatePromise;
    this.pendingDirectoryUpdate = job;
    if (this.directoryUpdatePromise) return this.directoryUpdatePromise;
    const operation = (async () => {
      let succeeded = false;
      while (this.pendingDirectoryUpdate) {
        const next = this.pendingDirectoryUpdate;
        this.pendingDirectoryUpdate = null;
        this.room.activeDirectoryJobKey = JSON.stringify(next);
        this.room.lastDirectoryAttemptAt = Date.now();
        try {
          const directory = await directoryStub(this.room.env);
          const response = await fetchDirectoryDeadline(
            directory,
            `https://directory.internal/${next.remove ? 'remove' : 'upsert'}`,
            {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
              },
              body: JSON.stringify(
                next.remove
                  ? {
                      code: next.code,
                    }
                  : next.room,
              ),
            },
          );
          succeeded = response.ok;
        } catch {
          succeeded = false;
        }
        this.room.directoryLastSucceeded = succeeded;
        if (succeeded) this.room.lastDirectoryHeartbeatAt = Date.now();
      }
      return succeeded;
    })();
    this.directoryUpdatePromise = operation;
    return operation.finally(() => {
      if (this.directoryUpdatePromise === operation) this.directoryUpdatePromise = null;
    });
  }
  async updateDirectory(players, meta, excludeClientId = '') {
    if (players <= 0) return this.removeDirectory(meta.code);
    return this.queueDirectoryUpdate({
      room: this.directorySnapshot(meta, players, excludeClientId),
    });
  }
  async removeDirectory(code) {
    return this.queueDirectoryUpdate({
      remove: true,
      code,
    });
  }
}
