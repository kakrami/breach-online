import { BUILD_ID, PROTOCOL_VERSION, ROOM_CODE_LENGTH } from './game-config.js';
import { isOriginAllowed, corsHeaders, json } from './core/http.js';
import { GAME_VERSION } from './core/world.js';
import { mapLibraryStub, directoryStub } from './core/services.js';
import { normalizeRoomCode, safeClientId, safeClientAuth, sha256Hex, makeRoomCode } from './core/identity.js';
import { finiteNumber } from './core/math.js';
import { roomPath } from './duel-room.js';
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') {
      if (!isOriginAllowed(request, env))
        return new Response(null, {
          status: 403,
          headers: corsHeaders(request, env),
        });
      return new Response(null, {
        status: 204,
        headers: corsHeaders(request, env),
      });
    }
    if (url.pathname !== '/health' && !isOriginAllowed(request, env)) {
      return json(
        request,
        env,
        {
          error: 'Origin not allowed.',
        },
        403,
      );
    }
    const duel = roomPath.exec(url.pathname);
    if (duel) {
      if (!request.headers.get('Origin')) return new Response('Origin required', { status: 403 });
      if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
        return new Response('WebSocket required', { status: 426 });
      const id = env.ROOMS.idFromName('duel:' + duel[1]);
      return env.ROOMS.get(id).fetch(request);
    }
    if (url.pathname === '/health') {
      return json(request, env, {
        ok: true,
        service: 'breach-online',
        protocol: PROTOCOL_VERSION,
        game: GAME_VERSION,
        build: BUILD_ID,
        mode: 'durable-object-tactical-fps-lobby-modes',
      });
    }
    if (url.pathname === '/maps/list' && request.method === 'POST') {
      let body = {};
      try {
        body = await request.json();
      } catch {}
      const response = await (
        await mapLibraryStub(env)
      ).fetch('https://maps.internal/list', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      let data = {};
      try {
        data = await response.json();
      } catch {
        data = {
          error: 'Map library unavailable.',
        };
      }
      return json(request, env, data, response.status);
    }
    if (url.pathname === '/maps/save' && request.method === 'POST') {
      let body = {};
      try {
        body = await request.json();
      } catch {}
      const response = await (
        await mapLibraryStub(env)
      ).fetch('https://maps.internal/save', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      let data = {};
      try {
        data = await response.json();
      } catch {
        data = {
          error: 'Map save unavailable.',
        };
      }
      return json(request, env, data, response.status);
    }
    if (url.pathname === '/maps/publish' && request.method === 'POST') {
      let body = {};
      try {
        body = await request.json();
      } catch {}
      const response = await (
        await mapLibraryStub(env)
      ).fetch('https://maps.internal/publish', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      let data = {};
      try {
        data = await response.json();
      } catch {
        data = {
          error: 'Map publish unavailable.',
        };
      }
      return json(request, env, data, response.status);
    }
    if (url.pathname === '/maps/get' && request.method === 'POST') {
      let body = {};
      try {
        body = await request.json();
      } catch {}
      const response = await (
        await mapLibraryStub(env)
      ).fetch('https://maps.internal/get', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      let data = {};
      try {
        data = await response.json();
      } catch {
        data = {
          error: 'Map unavailable.',
        };
      }
      return json(request, env, data, response.status);
    }
    if (url.pathname === '/maps/delete' && request.method === 'POST') {
      let body = {};
      try {
        body = await request.json();
      } catch {}
      const response = await (
        await mapLibraryStub(env)
      ).fetch('https://maps.internal/delete', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      let data = {};
      try {
        data = await response.json();
      } catch {
        data = {
          error: 'Map delete unavailable.',
        };
      }
      return json(request, env, data, response.status);
    }
    if (url.pathname === '/rooms' && request.method === 'GET') {
      const cursor = url.searchParams.get('cursor') || '';
      if (cursor && (cursor.length !== ROOM_CODE_LENGTH || normalizeRoomCode(cursor) !== cursor))
        return json(
          request,
          env,
          {
            error: 'Invalid match cursor.',
          },
          400,
        );
      const response = await (
        await directoryStub(env)
      ).fetch(`https://directory.internal/list${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ''}`);
      const body = await response.json();
      return json(request, env, body, response.status);
    }
    if (url.pathname === '/rooms' && request.method === 'POST') {
      let body = {};
      try {
        body = await request.json();
      } catch {}
      const clientId = safeClientId(body.client);
      const clientAuth = safeClientAuth(body.auth);
      const protocol = Math.floor(finiteNumber(body.protocol, 0));
      if (protocol !== PROTOCOL_VERSION)
        return json(
          request,
          env,
          {
            error: `CLIENT UPDATE REQUIRED`,
            protocol: PROTOCOL_VERSION,
            game: GAME_VERSION,
            build: BUILD_ID,
          },
          409,
        );
      if (!clientId)
        return json(
          request,
          env,
          {
            error: 'Missing client ID.',
          },
          400,
        );
      if (clientAuth.length < 32)
        return json(
          request,
          env,
          {
            error: 'Missing client credential.',
          },
          400,
        );
      const directory = await directoryStub(env);
      const networkId =
        request.headers.get('CF-Connecting-IP') ||
        request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
        'unknown';
      try {
        const limiter = await directory.fetch('https://directory.internal/allow-create', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            key: await sha256Hex(networkId),
          }),
        });
        if (limiter.status === 429)
          return json(
            request,
            env,
            {
              error: 'MATCH CREATE RATE LIMITED',
            },
            429,
          );
        if (!limiter.ok)
          return json(
            request,
            env,
            {
              error: 'MATCH CREATE UNAVAILABLE',
            },
            503,
          );
      } catch {
        return json(
          request,
          env,
          {
            error: 'MATCH CREATE UNAVAILABLE',
          },
          503,
        );
      }
      const ownerAuthHash = await sha256Hex(clientAuth);
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const code = makeRoomCode();
        const room = env.ROOMS.get(env.ROOMS.idFromName(code));
        const created = await room.fetch('https://room.internal/create', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
          },
          body: JSON.stringify({
            code,
            ownerClientId: clientId,
            ownerAuthHash,
          }),
        });
        if (created.status === 201) {
          return json(
            request,
            env,
            {
              code,
            },
            201,
          );
        }
      }
      return json(
        request,
        env,
        {
          error: 'MATCH CREATE FAILED',
        },
        503,
      );
    }
    const ticketMatch = url.pathname.match(
      new RegExp(`^/rooms/([A-HJ-NP-Z2-9]{${ROOM_CODE_LENGTH}})/ticket$`, 'i'),
    );
    if (ticketMatch && request.method === 'POST') {
      const code = normalizeRoomCode(ticketMatch[1]);
      let body = {};
      try {
        body = await request.json();
      } catch {}
      const room = env.ROOMS.get(env.ROOMS.idFromName(code));
      const response = await room.fetch('https://room.internal/ticket', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      let data = {};
      try {
        data = await response.json();
      } catch {
        data = {
          error: 'Could not issue join ticket.',
        };
      }
      return json(request, env, data, response.status);
    }
    const roomMatch = url.pathname.match(
      new RegExp(`^/rooms/([A-HJ-NP-Z2-9]{${ROOM_CODE_LENGTH}})/socket$`, 'i'),
    );
    if (roomMatch) {
      const code = normalizeRoomCode(roomMatch[1]);
      return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(request);
    }
    return json(
      request,
      env,
      {
        error: 'Not found.',
      },
      404,
    );
  },
};
export { GameRoom } from './room.js';
export { WorldDirectory } from './directory.js';
export { MapLibrary } from './library.js';
