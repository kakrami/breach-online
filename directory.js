import {humanSeats} from './match-model.js';
import {
  PROTOCOL_VERSION,
  ROOM_CODE_LENGTH,
  MAX_PLAYERS,
  MAX_BOTS_PER_TEAM,
  normalizeMapId,
  DEFAULT_MATCH_RULES,
  normalizeGameMode,
  gameModeSpec,
} from './game-config.js';
import { safeBotDifficulty } from './bot-ai.js';
import { normalizeRoomCode, makeJoinTicket } from './core/identity.js';
import { clamp, finiteNumber } from './core/math.js';
import {
  ROOM_MAX_LIFETIME_MS,
  DIRECTORY_LEASE_MS,
  DIRECTORY_LOOKUP_MAX,
  DIRECTORY_RETRY_MS,
  DIRECTORY_BATCH_TIMEOUT_MS,
  DIRECTORY_LOOKUP_CONCURRENCY,
  DIRECTORY_PAGE_SIZE,
  CREATE_RATE_WINDOW_MS,
  CREATE_RATE_MAX_PER_CLIENT,
  CREATE_RATE_MAX_GLOBAL,
} from './core/limits.js';
import { fetchDirectoryDeadline } from './core/http.js';
export function directoryRoomRecord(body, now = Date.now()) {
  const code = normalizeRoomCode(body.code);
  const mode = normalizeGameMode(body.mode),
    modeSpec = gameModeSpec(mode);
  return {
    code,
    protocol: PROTOCOL_VERSION,
    players: clamp(Math.floor(finiteNumber(body.players, 0)), 0, MAX_PLAYERS),
    blueBots: clamp(Math.floor(finiteNumber(body.blueBots, 0)), 0, MAX_BOTS_PER_TEAM),
    redBots: clamp(Math.floor(finiteNumber(body.redBots, 0)), 0, MAX_BOTS_PER_TEAM),
    botDifficulty: safeBotDifficulty(body.botDifficulty),
    mapId: normalizeMapId(body.mapId),
    mapName: String(body.mapName || '')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .slice(0, 64),
    mode,
    blue: clamp(Math.floor(finiteNumber(body.blue, 0)), 0, MAX_PLAYERS + MAX_BOTS_PER_TEAM),
    red: clamp(Math.floor(finiteNumber(body.red, 0)), 0, MAX_PLAYERS + MAX_BOTS_PER_TEAM),
    maxPlayers:body.teamLimit?humanSeats({mode,teamLimit:body.teamLimit},
      clamp(Math.floor(finiteNumber(body.blueBots,0)),0,MAX_BOTS_PER_TEAM),
      clamp(Math.floor(finiteNumber(body.redBots,0)),0,MAX_BOTS_PER_TEAM)):MAX_PLAYERS,
    createdAt: finiteNumber(body.createdAt, now),
    updatedAt: now,
    generation: makeJoinTicket(),
    expiresAt: finiteNumber(body.expiresAt, now + ROOM_MAX_LIFETIME_MS),
    custom: !!body.custom,
    matchStatus: String(body.matchStatus || 'waiting'),
    blueScore: Math.max(0, Math.floor(finiteNumber(body.blueScore, 0))),
    redScore: Math.max(0, Math.floor(finiteNumber(body.redScore, 0))),
    scoreLimit:
      modeSpec.scoreType === 'none'
        ? 0
        : clamp(
            Math.floor(finiteNumber(body.scoreLimit, modeSpec.scoreLimit || DEFAULT_MATCH_RULES.scoreLimit)),
            5,
            100,
          ),
  };
}
export function sameDirectoryGeneration(current, previous) {
  if (!current || !previous) return false;
  if (current.generation || previous.generation) return current.generation === previous.generation;
  return current.updatedAt === previous.updatedAt && current.createdAt === previous.createdAt;
}
export function compareRoomCodes(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
export class WorldDirectory {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.roomsMutation = Promise.resolve();
    this.validationPromise = null;
    this.nextValidationAt = 0;
  }
  mutateRooms(change) {
    const operation = this.roomsMutation.then(async () => {
      const rooms = (await this.ctx.storage.get('rooms')) || {};
      const changed = change(rooms);
      if (changed) await this.ctx.storage.put('rooms', rooms);
      return rooms;
    });
    this.roomsMutation = operation.catch(() => {});
    return operation;
  }
  async revalidateStaleRooms() {
    if (this.validationPromise) return this.validationPromise;
    if (Date.now() < this.nextValidationAt) return;
    const operation = (async () => {
      const snapshot = (await this.ctx.storage.get('rooms')) || {},
        now = Date.now();
      const candidates = Object.entries(snapshot)
        .filter(
          ([, room]) =>
            room &&
            room.players > 0 &&
            Number(room.protocol) === PROTOCOL_VERSION &&
            room.expiresAt > now &&
            now - finiteNumber(room.updatedAt, 0) > DIRECTORY_LEASE_MS &&
            finiteNumber(room.discoveryRetryAt, 0) <= now,
        )
        .sort(
          ([aCode, a], [bCode, b]) =>
            finiteNumber(a.discoveryCheckedAt, 0) - finiteNumber(b.discoveryCheckedAt, 0) ||
            compareRoomCodes(aCode, bCode),
        )
        .slice(0, DIRECTORY_LOOKUP_MAX);
      if (!candidates.length) return;
      this.nextValidationAt = Date.now() + DIRECTORY_RETRY_MS;
      const controller = new AbortController(),
        timer = setTimeout(() => controller.abort(), DIRECTORY_BATCH_TIMEOUT_MS);
      const outcomes = [];
      let next = 0;
      const work = async () => {
        while (!controller.signal.aborted && next < candidates.length) {
          const [code, previous] = candidates[next++];
          let result = {
            code,
            previous,
            kind: 'unknown',
            checkedAt: Date.now(),
          };
          try {
            const stub = this.env.ROOMS.get(this.env.ROOMS.idFromName(code));
            const response = await fetchDirectoryDeadline(
              stub,
              'https://room.internal/discovery',
              {},
              controller.signal,
              async (response) => ({
                status: response.status,
                ok: response.ok,
                data: response.ok ? await response.json() : null,
              }),
            );
            if ([404, 409, 410].includes(response.status)) result.kind = 'dead';
            else if (response.ok) {
              const room = response.data?.room;
              if (
                room &&
                normalizeRoomCode(room.code) === code &&
                Number(room.protocol) === PROTOCOL_VERSION &&
                room.players > 0 &&
                finiteNumber(room.expiresAt, 0) > Date.now()
              ) {
                result.kind = 'live';
                result.room = directoryRoomRecord(room, Date.now());
              }
            }
          } catch {}
          outcomes.push(result);
        }
      };
      try {
        await Promise.all(
          Array.from(
            {
              length: Math.min(DIRECTORY_LOOKUP_CONCURRENCY, candidates.length),
            },
            work,
          ),
        );
      } finally {
        clearTimeout(timer);
        controller.abort();
      }
      await this.mutateRooms((rooms) => {
        let changed = false;
        for (const outcome of outcomes) {
          const current = rooms[outcome.code];
          if (!sameDirectoryGeneration(current, outcome.previous)) continue;
          if (outcome.kind === 'dead') delete rooms[outcome.code];
          else if (outcome.kind === 'live') rooms[outcome.code] = outcome.room;
          else
            rooms[outcome.code] = {
              ...current,
              discoveryCheckedAt: outcome.checkedAt,
              discoveryRetryAt: Date.now() + DIRECTORY_RETRY_MS,
            };
          changed = true;
        }
        return changed;
      });
    })();
    this.validationPromise = operation;
    try {
      return await operation;
    } finally {
      if (this.validationPromise === operation) this.validationPromise = null;
    }
  }
  async listRooms(cursor) {
    await this.mutateRooms((rooms) => {
      let changed = false;
      const now = Date.now();
      for (const [code, room] of Object.entries(rooms)) {
        if (
          !room ||
          room.players <= 0 ||
          Number(room.protocol) !== PROTOCOL_VERSION ||
          finiteNumber(room.expiresAt, 0) <= now
        ) {
          delete rooms[code];
          changed = true;
        }
      }
      return changed;
    });
    await this.revalidateStaleRooms();
    await this.roomsMutation;
    const rooms = (await this.ctx.storage.get('rooms')) || {},
      now = Date.now();
    const eligible = Object.values(rooms).filter(
      (room) =>
        room &&
        room.players > 0 &&
        Number(room.protocol) === PROTOCOL_VERSION &&
        finiteNumber(room.expiresAt, 0) > now,
    );
    const incomplete = eligible.some((room) => now - finiteNumber(room.updatedAt, 0) > DIRECTORY_LEASE_MS);
    const visible = eligible
      .filter(
        (room) =>
          now - finiteNumber(room.updatedAt, 0) <= DIRECTORY_LEASE_MS &&
          (!cursor || compareRoomCodes(room.code, cursor) > 0),
      )
      .sort((a, b) => compareRoomCodes(a.code, b.code));
    const list = visible.slice(0, DIRECTORY_PAGE_SIZE),
      hasMore = visible.length > list.length;
    return {
      rooms: list,
      incomplete,
      hasMore,
      nextCursor: hasMore ? list.at(-1).code : null,
    };
  }
  async fetch(request) {
    const url = new URL(request.url),
      now = Date.now();
    if (url.pathname === '/allow-create' && request.method === 'POST') {
      let body = {};
      try {
        body = await request.json();
      } catch {}
      const key = String(body.key || '')
        .toLowerCase()
        .replace(/[^a-f0-9]/g, '')
        .slice(0, 64);
      if (key.length !== 64)
        return new Response('bad key', {
          status: 400,
        });
      const rates = (await this.ctx.storage.get('createLimits')) || {};
      const cutoff = now - CREATE_RATE_WINDOW_MS;
      for (const [rateKey, entry] of Object.entries(rates)) {
        if (!entry || finiteNumber(entry.windowStart, 0) < cutoff) delete rates[rateKey];
      }
      const currentRate = (rateKey) =>
        rates[rateKey] && finiteNumber(rates[rateKey].windowStart, 0) >= cutoff
          ? rates[rateKey]
          : {
              windowStart: now,
              count: 0,
            };
      const clientRate = currentRate(`client:${key}`);
      const globalRate = currentRate('global');
      if (
        Math.floor(finiteNumber(clientRate.count, 0)) >= CREATE_RATE_MAX_PER_CLIENT ||
        Math.floor(finiteNumber(globalRate.count, 0)) >= CREATE_RATE_MAX_GLOBAL
      ) {
        await this.ctx.storage.put('createLimits', rates);
        return new Response('rate limited', {
          status: 429,
        });
      }
      clientRate.count = Math.floor(finiteNumber(clientRate.count, 0)) + 1;
      globalRate.count = Math.floor(finiteNumber(globalRate.count, 0)) + 1;
      rates[`client:${key}`] = clientRate;
      rates.global = globalRate;
      await this.ctx.storage.put('createLimits', rates);
      return new Response('ok');
    }
    if (url.pathname === '/list') {
      const cursor = url.searchParams.get('cursor') || '';
      if (cursor && (cursor.length !== ROOM_CODE_LENGTH || normalizeRoomCode(cursor) !== cursor))
        return new Response('bad cursor', {
          status: 400,
        });
      return new Response(JSON.stringify(await this.listRooms(cursor)), {
        headers: {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store',
        },
      });
    }
    if (url.pathname === '/upsert' && request.method === 'POST') {
      const body = await request.json(),
        code = normalizeRoomCode(body.code);
      if (!code)
        return new Response('bad code', {
          status: 400,
        });
      if (Number(body.protocol) !== PROTOCOL_VERSION)
        return new Response('incompatible protocol', {
          status: 409,
        });
      await this.mutateRooms((rooms) => {
        rooms[code] = directoryRoomRecord(body, Date.now());
        return true;
      });
      return new Response('ok');
    }
    if (url.pathname === '/remove' && request.method === 'POST') {
      const body = await request.json(),
        code = normalizeRoomCode(body.code);
      await this.mutateRooms((rooms) => {
        if (!code || !rooms[code]) return false;
        delete rooms[code];
        return true;
      });
      return new Response('ok');
    }
    return new Response('not found', {
      status: 404,
    });
  }
}
