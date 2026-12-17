import { createLastResult, restoreLastResult } from '../last-result.js';
import { gameModeSpec, MAX_PLAYERS, MAX_MATCH_BOTS, normalizeMapId } from '../game-config.js';
import {
  sanitizeUploadedMapDefinition,
  customMapSerializedSize,
  customMapFingerprint,
  customMapSummary,
} from '../uploaded-map.js';
import { CUSTOM_MAP_STORAGE_CHUNK_CHARS, LAST_RESULT_RETRY_MS } from '../core/limits.js';
export class PersistenceService {
  constructor(room) {
    this.room = room;
    this.pendingScores = new Map();
    this.lastResultLoadPromise = null;
  }
  async loadStoredCustomMap(meta) {
    if (this.room.customMapDefinition) return this.room.customMapDefinition;
    const chunks = Math.max(0, Math.min(32, Math.floor(Number(meta?.customMap?.chunks) || 0)));
    if (!chunks) return null;
    let json = '';
    for (let i = 0; i < chunks; i++) {
      const part = await this.room.ctx.storage.get(`customMap:${i}`);
      if (typeof part !== 'string') return null;
      json += part;
    }
    try {
      const def = sanitizeUploadedMapDefinition(JSON.parse(json));
      if (meta?.customMap?.fingerprint && customMapFingerprint(def) !== meta.customMap.fingerprint)
        return null;
      this.room.customMapDefinition = def;
      return def;
    } catch {
      return null;
    }
  }
  async storeCustomMap(definition, meta) {
    const def = sanitizeUploadedMapDefinition(definition),
      json = JSON.stringify(def),
      fingerprint = customMapFingerprint(def),
      oldChunks = Math.max(0, Math.min(32, Math.floor(Number(meta?.customMap?.chunks) || 0))),
      parts = [];
    for (let i = 0; i < json.length; i += CUSTOM_MAP_STORAGE_CHUNK_CHARS)
      parts.push(json.slice(i, i + CUSTOM_MAP_STORAGE_CHUNK_CHARS));
    for (let i = 0; i < parts.length; i++) await this.room.ctx.storage.put(`customMap:${i}`, parts[i]);
    for (let i = parts.length; i < oldChunks; i++) await this.room.ctx.storage.delete(`customMap:${i}`);
    const summary = customMapSummary(def);
    meta.customMap = {
      name: summary.name,
      fingerprint,
      bytes: customMapSerializedSize(def),
      chunks: parts.length,
      schemaVersion: def.schemaVersion,
    };
    this.room.customMapDefinition = def;
    return def;
  }
  roomCustomMapPayload(meta) {
    return normalizeMapId(meta?.mapId) === 'custom-map' && this.room.customMapDefinition
      ? this.room.customMapDefinition
      : undefined;
  }
  async loadLastResult(meta = this.room.metaCache) {
    if (this.room.lastResultCache !== undefined) return this.room.lastResultCache;
    if (this.lastResultLoadPromise) return this.lastResultLoadPromise;
    const operation = (async () => {
      const saved = await this.room.ctx.storage.get('lastResult');
      if (this.room.lastResultCache === undefined) {
        const restored = restoreLastResult(saved),
          expected = meta?.lastResultRef;
        const olderThanExpected =
          expected &&
          (!restored ||
            restored.endedAt < expected.endedAt ||
            (restored.endedAt === expected.endedAt && restored.sessionId !== expected.sessionId));
        this.room.lastResultCache = olderThanExpected ? null : restored;
      }
      return this.room.lastResultCache;
    })();
    this.lastResultLoadPromise = operation;
    try {
      return await operation;
    } finally {
      if (this.lastResultLoadPromise === operation) this.lastResultLoadPromise = null;
    }
  }
  queueLastResultWrite(snapshot = null) {
    if (snapshot) this.room.pendingLastResult = snapshot;
    if (this.room.lastResultWritePromise) return this.room.lastResultWritePromise;
    const operation = (async () => {
      while (this.room.pendingLastResult) {
        const next = this.room.pendingLastResult;
        this.room.pendingLastResult = null;
        try {
          await this.room.ctx.storage.put('lastResult', next);
          this.room.lastResultRetryAt = 0;
        } catch (error) {
          if (!this.room.pendingLastResult) this.room.pendingLastResult = next;
          this.room.lastResultRetryAt = Date.now() + LAST_RESULT_RETRY_MS;
          throw error;
        }
      }
    })();
    const tracked = operation.finally(() => {
      if (this.room.lastResultWritePromise === tracked) this.room.lastResultWritePromise = null;
    });
    this.room.lastResultWritePromise = tracked;
    // The live cache is immediate; persistence is also awaited by putMeta.
    // Keep only the current write and one newest pending summary.
    this.room.ctx.waitUntil?.(tracked);
    void tracked.catch(() => {});
    return tracked;
  }
  retryLastResultPersistence(now = Date.now()) {
    if (this.room.lastResultWritePromise) return this.room.lastResultWritePromise;
    if (this.room.pendingLastResult && now >= this.room.lastResultRetryAt) return this.queueLastResultWrite();
    return null;
  }
  // A brief loss of transport must not remove an earned score. Retain only
  // scoreboard fields and use the same expiry as the reconnect snapshot.
  rememberScore({ attachment, expiresAt }) {
    const { clientId, matchSessionId, name, team, kills, deaths } = attachment || {};
    if (!clientId || !matchSessionId) return;
    this.pendingScores.set(clientId, {
      session: matchSessionId,
      expiresAt,
      row: { id: clientId, name, team, kills: kills || 0, deaths: deaths || 0, bot: false },
    });
  }
  async restorePendingScores(sessionId) {
    const saved = await this.room.ctx.storage.list?.({ prefix: 'reconnect:' });
    for (const value of saved?.values() || []) {
      if (value.attachment?.matchSessionId === sessionId) this.rememberScore(value);
    }
  }
  resultPlayers(match, now) {
    const players = this.room
      .liveSockets()
      .slice(0, MAX_PLAYERS)
      .map((socket) => {
        const p = socket.deserializeAttachment();
        return { ...p, id: p.clientId, bot: false };
      });
    for (const bot of (this.room.bots || []).slice(0, MAX_MATCH_BOTS)) players.push({ ...bot, bot: true });
    if (['team', 'player'].includes(gameModeSpec(match.mode).scoreType)) {
      const at = match.endsAt ? Math.min(now, match.endsAt) : now;
      for (const [id, score] of this.pendingScores) {
        if (score.session === match.sessionId && score.expiresAt > at && !players.some((p) => p.id === id))
          players.push(score.row);
      }
      if (players.length > MAX_PLAYERS + MAX_MATCH_BOTS)
        players.sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
    }
    return players;
  }
  captureLastResult(meta, now = Date.now(), { practice = false } = {}) {
    const sessionId = String(meta?.match?.sessionId || '');
    if (!sessionId || !this.room.metaCache || this.room.metaCache.match?.sessionId !== sessionId) return null;
    const previous = this.room.lastResultCache;
    if (previous && (previous.sessionId === sessionId || previous.endedAt > now)) return previous;
    const players = this.resultPlayers(meta.match, now);
    const summary = createLastResult(
      {
        ...meta,
        custom: this.room.isCustomMatch(meta),
      },
      players,
      now,
      {
        practice,
      },
    );
    if (!summary) return null;
    this.room.lastResultCache = summary;
    meta.lastResultRef = {
      sessionId: summary.sessionId,
      endedAt: summary.endedAt,
    };
    void this.queueLastResultWrite(summary);
    return summary;
  }
}
