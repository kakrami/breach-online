import { normalizePlayerName as safeName } from '../player-name.js';
import {
  BUILD_ID,
  PROTOCOL_VERSION,
  normalizeKillstreakSelection,
  normalizeLoadoutClassId,
  normalizeLoadoutClasses,
  loadoutClassById,
} from '../game-config.js';
import { normalizeTeam } from '../team-model.js';
import { finiteNumber } from '../core/math.js';
import {
  JOIN_TICKET_MAX,
  JOIN_TICKET_RATE_WINDOW_MS,
  JOIN_TICKET_RATE_MAX_TOTAL,
  JOIN_TICKET_RATE_MAX_PER_CLIENT,
  JOIN_TICKET_TTL_MS,
} from '../core/limits.js';
import { safeClientId, safeClientAuth, sha256Hex, makeJoinTicket, safeJoinTicket } from '../core/identity.js';
import { GAME_VERSION } from '../core/world.js';
import { normalizeLoadout } from '../core/inventory.js';
export class AccessService {
  constructor(room) {
    this.room = room;
    this.socketRate = new WeakMap();
    this.joinTicketRate = {
      windowAt: 0,
      total: 0,
      clients: new Map(),
    };
  }
  allowSocketMessage(socket, type, now = Date.now()) {
    const config =
      type === '__all__'
        ? {
            rate: 100,
            burst: 260,
          }
        : type === 'state'
          ? {
              rate: 55,
              burst: 220,
            }
          : type === 'simTick'
            ? {
                rate: 40,
                burst: 180,
              }
            : type === 'fire'
              ? {
                  rate: 24,
                  burst: 72,
                }
              : [
                    'equipmentAction',
                    'throw',
                    'melee',
                    'reload',
                    'weapon',
                    'loadout',
                    'killstreakLoadout',
                    'killstreak',
                    'supplyInteract',
                    'devourerControl',
                    'replaySkip',
                    'team',
                    'name',
                    'god',
                    'startMatch',
                    'lobbySetup',
                    'lobbyReady',
                    'returnLobby',
                    'adminPlayer',
                    'adminSettings',
                    'adminBots',
                  ].includes(type)
                ? {
                    rate: 14,
                    burst: 22,
                  }
                : type === 'ping'
                  ? {
                      rate: 8,
                      burst: 12,
                    }
                  : type === 'chat'
                    ? {
                        rate: 1.5,
                        burst: 4,
                      }
                    : {
                        rate: 30,
                        burst: 45,
                      };
    let state = this.socketRate.get(socket);
    if (!state) {
      state = {
        buckets: new Map(),
        violations: 0,
        violationWindowAt: now,
      };
      this.socketRate.set(socket, state);
    }
    let bucket = state.buckets.get(type);
    if (!bucket)
      bucket = {
        tokens: config.burst,
        at: now,
      };
    const elapsed = Math.max(0, (now - bucket.at) / 1000);
    bucket.tokens = Math.min(config.burst, bucket.tokens + elapsed * config.rate);
    bucket.at = now;
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      state.buckets.set(type, bucket);
      return true;
    }
    state.buckets.set(type, bucket);
    // Sequenced movement/heartbeat messages can legitimately arrive in a burst
    // after a mobile/WebSocket stall. The global bucket still protects the
    // socket from sustained spam, but a drained per-type bucket must not close
    // an otherwise healthy match connection just because buffered samples flush.
    if (type === 'state' || type === 'simTick') return false;
    if (now - state.violationWindowAt > 10_000) {
      state.violationWindowAt = now;
      state.violations = 0;
    }
    state.violations += 1;
    if (state.violations >= 24) {
      try {
        socket.close(1008, 'Message rate exceeded');
      } catch {}
    }
    return false;
  }
  async loadJoinTickets(now = Date.now()) {
    const raw = (await this.room.ctx.storage.get('joinTickets')) || {};
    const tickets = raw && typeof raw === 'object' ? raw : {};
    for (const [ticket, entry] of Object.entries(tickets)) {
      if (!entry || finiteNumber(entry.expiresAt, 0) <= now) delete tickets[ticket];
    }
    const entries = Object.entries(tickets).sort(
      (a, b) => finiteNumber(a[1]?.issuedAt, 0) - finiteNumber(b[1]?.issuedAt, 0),
    );
    while (entries.length >= JOIN_TICKET_MAX) {
      const [ticket] = entries.shift();
      delete tickets[ticket];
    }
    return tickets;
  }
  allowJoinTicketRequest(clientId, now = Date.now()) {
    const id = safeClientId(clientId);
    let state = this.joinTicketRate;
    if (
      !state ||
      now - finiteNumber(state.windowAt, 0) >= JOIN_TICKET_RATE_WINDOW_MS ||
      now < finiteNumber(state.windowAt, 0)
    ) {
      state = {
        windowAt: now,
        total: 0,
        clients: new Map(),
      };
      this.joinTicketRate = state;
    }
    const clientCount = state.clients.get(id) || 0;
    if (state.total >= JOIN_TICKET_RATE_MAX_TOTAL || clientCount >= JOIN_TICKET_RATE_MAX_PER_CLIENT)
      return false;
    state.total += 1;
    state.clients.set(id, clientCount + 1);
    return true;
  }
  async issueJoinTicket(meta, body, now = Date.now()) {
    const protocol = Math.floor(finiteNumber(body?.protocol, 0));
    if (protocol !== PROTOCOL_VERSION)
      return {
        status: 409,
        data: {
          error: 'Client update required.',
          protocol: PROTOCOL_VERSION,
          game: GAME_VERSION,
          build: BUILD_ID,
        },
      };
    const clientId = safeClientId(body?.client);
    const clientAuth = safeClientAuth(body?.auth);
    const name = safeName(body?.name);
    const team = normalizeTeam(body?.team);
    const baseLoadout = normalizeLoadout({
      primaryWeapon: body?.primaryWeapon,
      secondaryWeapon: body?.secondaryWeapon,
      primaryAttachments: body?.primaryAttachments,
      secondaryAttachments: body?.secondaryAttachments,
      tactical: body?.tactical,
      lethal: body?.lethal,
      melee: body?.melee,
    });
    const { primaryWeapon, secondaryWeapon, primaryAttachments, secondaryAttachments, tactical, lethal } =
      baseLoadout;
    const loadoutClasses = normalizeLoadoutClasses(body?.loadoutClasses, baseLoadout),
      activeClassId = normalizeLoadoutClassId(body?.activeClassId),
      activeClass = normalizeLoadout(loadoutClassById(loadoutClasses, activeClassId, baseLoadout), baseLoadout),
      killstreakSelection = normalizeKillstreakSelection(body?.killstreakSelection);
    if (!clientId)
      return {
        status: 400,
        data: {
          error: 'Missing client ID.',
        },
      };
    if (clientAuth.length < 32)
      return {
        status: 401,
        data: {
          error: 'Missing client credential.',
        },
      };
    if (!this.allowJoinTicketRequest(clientId, now))
      return {
        status: 429,
        data: {
          error: 'Too many join attempts. Try again shortly.',
        },
      };
    const clientAuthHash = await sha256Hex(clientAuth);
    const expected = meta.clientAuthHashes[clientId] || '';
    if (expected && expected !== clientAuthHash)
      return {
        status: 403,
        data: {
          error: 'Client credential rejected.',
        },
      };
    const tickets = await this.loadJoinTickets(now);
    const ticket = makeJoinTicket();
    tickets[ticket] = {
      clientId,
      clientAuthHash,
      name,
      team,
      ...activeClass,
      loadoutClasses,
      activeClassId,
      killstreakSelection,
      issuedAt: now,
      expiresAt: now + JOIN_TICKET_TTL_MS,
    };
    await this.room.ctx.storage.put('joinTickets', tickets);
    return {
      status: 201,
      data: {
        ticket,
        expiresInMs: JOIN_TICKET_TTL_MS,
      },
    };
  }
  async consumeJoinTicket(value, now = Date.now()) {
    const ticket = safeJoinTicket(value);
    if (!ticket) return null;
    const raw = (await this.room.ctx.storage.get('joinTickets')) || {};
    const tickets = raw && typeof raw === 'object' ? raw : {};
    const entry = tickets[ticket];
    delete tickets[ticket];
    for (const [key, candidate] of Object.entries(tickets)) {
      if (!candidate || finiteNumber(candidate.expiresAt, 0) <= now) delete tickets[key];
    }
    await this.room.ctx.storage.put('joinTickets', tickets);
    if (!entry || finiteNumber(entry.expiresAt, 0) <= now) return null;
    return entry;
  }
}
