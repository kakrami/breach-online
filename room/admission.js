import { normalizePlayerName as safeName } from '../player-name.js';
import { infectionConnectionState } from '../infection-inventory.js';
import {
  BUILD_ID,
  PROTOCOL_VERSION,
  MAX_PLAYERS,
  normalizeKillstreakSelection,
  DEFAULT_MAP_ID,
  normalizeMapId,
  normalizeLoadoutClassId,
  normalizeLoadoutClasses,
  normalizeWorldSettings,
  normalizeGameMode,
  gameModeSpec,
} from '../game-config.js';
import { normalizeTeam } from '../team-model.js';
import { humanSeats,limitedTeams,roomRules,defaultMatchState, publicMatchState } from '../match-model.js';
import {
  MATCH_STATUS,
  matchAllowsLobbyEdits,
  matchPreservesReconnectPosition,
} from '../gameplay-phase.js';
import { safeBotDifficulty } from '../bot-ai.js';
import { finiteNumber, clamp } from '../core/math.js';
import { json, sendJson } from '../core/http.js';
import { normalizeRoomCode, safeClientId } from '../core/identity.js';
import { ROOM_MAX_LIFETIME_MS, MAX_CLIENT_IDENTITIES, MOVE_BUDGET_INITIAL_SEC } from '../core/limits.js';
import { worldBundle, GAME_VERSION } from '../core/world.js';
import { teamOccupancy,makeBots, spawnForMode } from '../core/roster.js';
import {
  normalizeLoadout,
  normalizeFireReady,
  playerCanEquip,
  safeWeapon,
  normalizeAmmo,
  normalizeEquipment,
  freshEquipment,
} from '../core/inventory.js';
import { matchMode, normalizeKillstreakList, isRoomAdmin, killstreakState } from '../core/rules.js';
import { publicPlayer, publicBot } from '../core/snapshots.js';
export class AdmissionService {
  constructor(room) {
    this.room = room;
  }
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/discovery' && request.method === 'GET') {
      const meta = this.room.metaCache || (await this.room.ctx.storage.get('meta'));
      if (!meta)
        return new Response('missing room', {
          status: 404,
        });
      if (Number(meta.protocol) !== PROTOCOL_VERSION)
        return new Response('incompatible protocol', {
          status: 409,
        });
      if (finiteNumber(meta.expiresAt, 0) <= Date.now())
        return new Response('expired room', {
          status: 410,
        });
      const actors = [],
        seen = new Set();
      for (const socket of this.room.ctx.getWebSockets()) {
        if (socket.readyState !== 1) continue;
        const actor = socket.deserializeAttachment() || {},
          id = actor.clientId;
        if (
          !id ||
          actor.replaced ||
          seen.has(id) ||
          !/^[a-f0-9]{64}$/.test(String(meta.clientAuthHashes?.[id] || ''))
        )
          continue;
        seen.add(id);
        actors.push(actor);
      }
      if (!actors.length)
        return new Response('empty room', {
          status: 404,
        });
      const room = this.room.presence.directorySnapshot(meta, actors.length, '', actors);
      return new Response(
        JSON.stringify({
          room,
        }),
        {
          headers: {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          },
        },
      );
    }
    if (url.pathname === '/create' && request.method === 'POST') {
      const existing = await this.room.getMeta();
      if (existing)
        return json(
          request,
          this.room.env,
          {
            error: 'Match already exists.',
          },
          409,
        );
      let body = {};
      try {
        body = await request.json();
      } catch {}
      const code = normalizeRoomCode(body.code);
      const ownerClientId = safeClientId(body.ownerClientId);
      const ownerAuthHash = String(body.ownerAuthHash || '')
        .toLowerCase()
        .replace(/[^a-f0-9]/g, '')
        .slice(0, 64);
      if (!code || !ownerClientId || ownerAuthHash.length !== 64)
        return json(
          request,
          this.room.env,
          {
            error: 'Invalid match owner credentials.',
          },
          400,
        );
      const blueBots = 0;
      const redBots = 0;
      const botDifficulty = 'normal';
      const mode = normalizeGameMode();
      const now = Date.now();
      const match = defaultMatchState(now, {
        mode,
        ...gameModeSpec(mode),
      });
      const meta = {
        code,
        protocol: PROTOCOL_VERSION,
        ownerClientId,
        adminClientIds: [ownerClientId],
        clientAuthHashes: {
          [ownerClientId]: ownerAuthHash,
        },
        blueBots,
        redBots,
        botDifficulty,
        mapId: DEFAULT_MAP_ID,
        settings: normalizeWorldSettings(),
        match,
        createdAt: now,
        expiresAt: now + ROOM_MAX_LIFETIME_MS,
      };
      await this.room.putMeta(meta);
      this.room.world = worldBundle(meta.mapId);
      this.room.bots = makeBots(this.room.world, blueBots, redBots, mode);
      await this.room.ctx.storage.put('bots', this.room.bots);
      await this.room.scheduleRoomAlarm(meta.expiresAt);
      await this.room.presence.updateDirectory(0, meta);
      return json(
        request,
        this.room.env,
        {
          ok: true,
        },
        201,
      );
    }
    if (url.pathname === '/ticket' && request.method === 'POST') {
      const meta = await this.room.getMeta();
      if (!meta)
        return json(
          request,
          this.room.env,
          {
            error: 'Match not found.',
          },
          404,
        );
      if (Math.floor(finiteNumber(meta.protocol, 0)) !== PROTOCOL_VERSION)
        return json(
          request,
          this.room.env,
          {
            error: 'Match protocol mismatch. Create a new match.',
            protocol: PROTOCOL_VERSION,
            game: GAME_VERSION,
            build: BUILD_ID,
          },
          409,
        );
      let body = {};
      try {
        body = await request.json();
      } catch {}
      const result = await this.room.access.issueJoinTicket(meta, body);
      return json(request, this.room.env, result.data, result.status);
    }
    let meta = await this.room.getMeta();
    if (!meta)
      return json(
        request,
        this.room.env,
        {
          error: 'Match not found.',
        },
        404,
      );
    if (Math.floor(finiteNumber(meta.protocol, 0)) !== PROTOCOL_VERSION)
      return json(
        request,
        this.room.env,
        {
          error: 'Match protocol mismatch. Create a new match.',
          protocol: PROTOCOL_VERSION,
          game: GAME_VERSION,
          build: BUILD_ID,
        },
        409,
      );
    const fetchNow = Date.now();
    if (fetchNow >= finiteNumber(meta.expiresAt, 0))
      return json(
        request,
        this.room.env,
        {
          error: 'Match expired.',
        },
        410,
      );
    if (finiteNumber(meta.expiresAt, 0) <= fetchNow + 60_000) {
      meta.expiresAt = fetchNow + ROOM_MAX_LIFETIME_MS;
      await this.room.putMeta(meta);
    }
    await this.room.ensureSimulation(meta);
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return json(
        request,
        this.room.env,
        {
          error: 'WebSocket required.',
        },
        426,
      );
    }
    const protocol = Math.floor(finiteNumber(url.searchParams.get('protocol'), 0));
    if (protocol !== PROTOCOL_VERSION)
      return json(
        request,
        this.room.env,
        {
          error: 'Client update required.',
          protocol: PROTOCOL_VERSION,
          game: GAME_VERSION,
          build: BUILD_ID,
        },
        409,
      );
    const join = await this.room.access.consumeJoinTicket(url.searchParams.get('ticket'));
    if (!join)
      return json(
        request,
        this.room.env,
        {
          error: 'Join ticket is missing, expired, or already used.',
        },
        401,
      );
    const clientId = safeClientId(join.clientId);
    const clientAuthHash = String(join.clientAuthHash || '');
    const name = safeName(join.name);
    const requestedTeam = normalizeTeam(join.team);
    const requestedBase = normalizeLoadout({
      primaryWeapon: join.primaryWeapon,
      secondaryWeapon: join.secondaryWeapon,
      primaryAttachments: join.primaryAttachments,
      secondaryAttachments: join.secondaryAttachments,
      tactical: join.tactical,
      lethal: join.lethal,
      melee: join.melee,
    });
    const {
      primaryWeapon: requestedPrimary,
      secondaryWeapon: requestedSecondary,
      primaryAttachments: requestedPrimaryAttachments,
      secondaryAttachments: requestedSecondaryAttachments,
      tactical: requestedTactical,
      lethal: requestedLethal,
    } = requestedBase;
    const requestedClasses = normalizeLoadoutClasses(join.loadoutClasses, requestedBase),
      requestedClassId = normalizeLoadoutClassId(join.activeClassId),
      requestedKillstreakSelection = normalizeKillstreakSelection(join.killstreakSelection);
    const authHashes = meta.clientAuthHashes;
    const expectedAuthHash = authHashes[clientId] || '';
    if (expectedAuthHash && expectedAuthHash !== clientAuthHash)
      return json(
        request,
        this.room.env,
        {
          error: 'Client credential rejected.',
        },
        403,
      );
    const sockets = this.room.ctx.getWebSockets();
    const members = sockets.map((socket) => ({
      socket,
      attachment: socket.deserializeAttachment() || {},
    }));
    const duplicate = members.find(
      ({ socket, attachment }) =>
        attachment.clientId === clientId && !attachment.replaced && !this.room.departures.has(socket),
    );
    let preserved = duplicate?.attachment || null;
    let resume = duplicate ? 'live' : 'fresh';
    if (duplicate) {
      duplicate.socket.serializeAttachment({
        ...duplicate.attachment,
        replaced: true,
      });
      try {
        duplicate.socket.close(4001, 'Reconnected');
      } catch {}
    } else {
      const saved = await this.room.ctx.storage.get(`reconnect:${clientId}`);
      if (saved?.attachment?.clientId === clientId && saved.expiresAt > Date.now()) {
        preserved = saved.attachment;
        resume = saved.source === 'error' ? 'error' : 'saved';
      } else if (saved) resume = 'expired';
    }
    const liveMembers = members.filter(
      ({ attachment }) => attachment.clientId !== clientId && !attachment.replaced,
    );
    if (liveMembers.length >= MAX_PLAYERS) {
      return json(
        request,
        this.room.env,
        {
          error: 'Match is full.',
        },
        409,
      );
    }
    if (!expectedAuthHash) {
      if (Object.keys(authHashes).length >= MAX_CLIENT_IDENTITIES)
        return json(
          request,
          this.room.env,
          {
            error: 'Match identity capacity reached. Create a new match.',
          },
          429,
        );
      authHashes[clientId] = clientAuthHash;
      meta.clientAuthHashes = authHashes;
      await this.room.putMeta(meta);
    }

    // Preferences survive new matches; combat snapshots never cross a session.
    const savedPreferences = preserved;
    if (preserved && (!meta.match.sessionId || preserved.matchSessionId !== meta.match.sessionId)) {
      preserved = null;
      resume = 'new-session';
    }
    const preservedLoadout = savedPreferences
      ? normalizeLoadout(savedPreferences, requestedBase)
      : requestedBase;
    const mode=matchMode(meta.match);
    let joinTeam=gameModeSpec(mode).cooperative?'blue':normalizeTeam(preserved?.team || requestedTeam);
    if(limitedTeams(mode)){
      const seats=teamOccupancy(this.room.liveSockets().map(s=>s.deserializeAttachment()).filter(p=>p.clientId!==clientId),
          meta.blueBots||0,meta.redBots||0),limit=roomRules(meta.match).teamLimit;
      if(seats[joinTeam]>=limit){
        const other=joinTeam==='blue'?'red':'blue';
        if(preserved||seats[other]>=limit)return json(request,this.room.env,{error:'Team full. No available seat.'},409);
        joinTeam=other;
      }
      if(preserved?.pendingTeam&&seats[normalizeTeam(preserved.pendingTeam)]>=limit)
        preserved={...preserved,pendingTeam:''};
    }
    const requestedTeamCount = liveMembers.filter(
      ({ attachment: a }) => normalizeTeam(a.team) === joinTeam,
    ).length;
    const spawnActors = [...liveMembers.map(({ attachment }) => attachment), ...(this.room.bots || [])];
    const preservePosition =
      !!preserved && (matchPreservesReconnectPosition(meta.match) || meta.match.status === MATCH_STATUS.WARMUP);
    const spawn = preservePosition
      ? preserved
      : matchAllowsLobbyEdits(meta.match)
        ? spawnForMode(
            this.room.world,
            mode,
            joinTeam,
            !gameModeSpec(mode).teamBased ? liveMembers.length : requestedTeamCount,
          )
        : this.room.spawns.selectSpawn(mode, joinTeam, spawnActors, liveMembers.length, clientId, fetchNow);
    if (!spawn)
      return json(
        request,
        this.room.env,
        {
          error: 'No clear spawn available. Try again shortly.',
        },
        409,
      );
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const attachment = {
      clientId,
      matchSessionId: meta.match.sessionId || '',
      name: safeName(savedPreferences?.name ?? name),
      nameRevision: 0,
      team: joinTeam,
      connectedAt: Date.now(),
      replaced: false,
      x: clamp(
        finiteNumber(spawn.x, 0),
        -this.room.world.geometry.ARENA_LIMIT,
        this.room.world.geometry.ARENA_LIMIT,
      ),
      y: finiteNumber(spawn.y, this.room.world.geometry.terrainHeight(spawn.x || 0, spawn.z || 0)),
      z: clamp(
        finiteNumber(spawn.z, 0),
        -this.room.world.geometry.ARENA_LIMIT,
        this.room.world.geometry.ARENA_LIMIT,
      ),
      yaw: finiteNumber(spawn.yaw, 0),
      pitch: clamp(finiteNumber(spawn.pitch, 0), -1.4, 1.4),
      hp: clamp(Math.floor(finiteNumber(spawn.hp, 100)), 0, 100),
      wastedUntil: finiteNumber(spawn.wastedUntil, 0),
      replayDeathAt: spawn.hp <= 0 ? finiteNumber(spawn.replayDeathAt, 0) : 0,
      spawnProtectedUntil: Math.max(0, finiteNumber(spawn.spawnProtectedUntil, 0)),
      velocityX: 0,
      velocityZ: 0,
      fireReadyAt: normalizeFireReady(spawn.fireReadyAt),
      fireHeat:
        preserved?.fireHeat && typeof preserved.fireHeat === 'object'
          ? {
              ...preserved.fireHeat,
            }
          : {},
      fireHeatAt:
        preserved?.fireHeatAt && typeof preserved.fireHeatAt === 'object'
          ? {
              ...preserved.fireHeatAt,
            }
          : {},
      sprintFireReadyAt: Math.max(0, finiteNumber(preserved?.sprintFireReadyAt, 0)),
      regenAt: finiteNumber(spawn.regenAt, 0),
      loadoutClasses: normalizeLoadoutClasses(
        savedPreferences?.loadoutClasses || requestedClasses,
        preservedLoadout,
      ),
      activeClassId: normalizeLoadoutClassId(savedPreferences?.activeClassId || requestedClassId),
      pendingClassId: preserved?.pendingClassId ? normalizeLoadoutClassId(preserved.pendingClassId) : '',
      primaryWeapon: preservedLoadout.primaryWeapon,
      secondaryWeapon: preservedLoadout.secondaryWeapon,
      primaryAttachments: preservedLoadout.primaryAttachments,
      secondaryAttachments: preservedLoadout.secondaryAttachments,
      tactical: preservedLoadout.tactical,
      lethal: preservedLoadout.lethal,
      melee: preservedLoadout.melee,
      meleeReadyAt: Math.max(0, finiteNumber(preserved?.meleeReadyAt, 0)),
      pendingLoadout: preserved?.pendingLoadout
        ? normalizeLoadout(preserved.pendingLoadout, {
            primaryWeapon: preserved.primaryWeapon,
            secondaryWeapon: preserved.secondaryWeapon,
            primaryAttachments: preserved.primaryAttachments,
            secondaryAttachments: preserved.secondaryAttachments,
            tactical: preserved.tactical,
            lethal: preserved.lethal,
            melee: preserved.melee,
          })
        : null,
      weapon:
        preserved && playerCanEquip(preservedLoadout, preserved.weapon)
          ? safeWeapon(preserved.weapon)
          : preservedLoadout.primaryWeapon,
      ammo: normalizeAmmo(spawn.ammo),
      equipment: preserved
        ? normalizeEquipment(spawn.equipment)
        : freshEquipment(requestedTactical, requestedLethal),
      reloadAt: finiteNumber(spawn.reloadAt, 0),
      reloadWeapon: safeWeapon(spawn.reloadWeapon || spawn.weapon),
      weaponReadyAt: Math.max(0, finiteNumber(spawn.weaponReadyAt, 0)),
      equipmentReadyAt: Math.max(0, finiteNumber(spawn.equipmentReadyAt, 0)),
      equipmentDisruptedUntil: Math.max(0, finiteNumber(preserved?.equipmentDisruptedUntil, 0)),
      combatAction: 'ready',
      combatActionKind: '',
      combatReadyAt: 0,
      kills: Math.max(0, Math.floor(finiteNumber(spawn.kills, 0))),
      deaths: Math.max(0, Math.floor(finiteNumber(spawn.deaths, 0))),
      killstreakBonus: preserved?.killstreakBonus || spawn.killstreakBonus || '',
      killstreakSelection: normalizeKillstreakSelection(
        preserved?.killstreakSelection || requestedKillstreakSelection,
      ),
      killstreakKills: Math.max(
        0,
        Math.floor(finiteNumber(preserved?.killstreakKills, spawn.killstreakKills || 0)),
      ),
      killstreakAvailable: normalizeKillstreakList(
        preserved?.killstreakAvailable || spawn.killstreakAvailable, { unique: true },
      ).filter((id) =>
        normalizeKillstreakSelection(preserved?.killstreakSelection || requestedKillstreakSelection).includes(
          id,
        ),
      ),
      killstreakEarned: normalizeKillstreakList(preserved?.killstreakEarned || spawn.killstreakEarned, {
        unique: true,
      }).filter((id) =>
        normalizeKillstreakSelection(preserved?.killstreakSelection || requestedKillstreakSelection).includes(
          id,
        ),
      ),
      abductedUntil: 0,
      abductedBy: '',
      ufoDeath: spawn.hp <= 0 && !!preserved?.ufoDeath,
      godEpoch:meta.godEpoch||0,
      godMode:!!(meta.settings?.cheats&&preserved?.godMode&&(preserved.godEpoch||0)===(meta.godEpoch||0)),
      pendingTeam: preserved?.pendingTeam ? normalizeTeam(preserved.pendingTeam) : '',
      admin: isRoomAdmin(meta, clientId),
      ads: false,
      crouched: !!preserved?.crouched,
      sprinting: false,
      sliding: false,
      slideUntil: 0,
      moveSpeed: 0,
      flashUntil: Math.max(0, finiteNumber(preserved?.flashUntil, 0)),
      flashPower: clamp(finiteNumber(preserved?.flashPower, 0), 0, 1),
      flashDurationMs: Math.max(0, finiteNumber(preserved?.flashDurationMs, 0)),
      verticalVelocity: finiteNumber(preserved?.verticalVelocity, 0),
      serverGrounded: preserved?.serverGrounded !== false,
      lastGroundedAt:
        preserved?.serverGrounded !== false
          ? Date.now()
          : Math.max(0, finiteNumber(preserved?.lastGroundedAt, 0)),
      lastJumpSeq: Math.max(0, Math.floor(finiteNumber(preserved?.lastJumpSeq, 0))),
      traversal: null,
      lastTraverseSeq: Math.max(0, Math.floor(finiteNumber(preserved?.lastTraverseSeq, 0))),
      ladder: null,
      lastLadderSeq: Math.max(0, Math.floor(finiteNumber(preserved?.lastLadderSeq, 0))),
      lastVerticalAt: Date.now(),
      lastStateAt: Date.now(),
      movementClockAt: Date.now(),
      moveBudgetSec: MOVE_BUDGET_INITIAL_SEC,
      knockVelocityX: 0,
      knockVelocityZ: 0,
    };
    attachment.ammo = normalizeAmmo(spawn.ammo, attachment);
    if (mode === 'infection') {
      Object.assign(attachment, infectionConnectionState(preserved, meta.match, Date.now(), attachment));
      attachment.team = attachment.infected ? 'red' : 'blue';
      attachment.pendingTeam = '';
    }
    if (gameModeSpec(mode).cooperative) {
      attachment.pendingTeam = '';
      if (!preserved && meta.match.status === MATCH_STATUS.ACTIVE) {
        attachment.hp = 0;
        attachment.wastedUntil = 0;
      }
    }
    if(!preserved||attachment.hp<=0)this.room.rewards?.clearVeil?.(clientId,Date.now());
    attachment.botDelta = url.searchParams.get('botDelta') === '1';
    this.room.botBaseline = null;
    server.serializeAttachment(attachment);
    this.room.ctx.acceptWebSocket(server);
    this.room.persistence.pendingScores.delete(clientId);
    await this.room.ctx.storage.delete('emptySince');
    await this.room.ctx.storage.delete(`reconnect:${clientId}`);
    await this.room.scheduleRoomAlarm(meta.expiresAt);
    const currentPlayers = liveMembers.map(({ attachment: a }) => publicPlayer(a));
    sendJson(server, {
      t: 'welcome',
      lobbySetupRevision:Number(meta.lobbySetupRevision)||0,
      detailState: meta.detailSession === meta.match.sessionId ? meta.detailState || {} : {},
      movementReceipts: true,
      movementSync: true,
      resume: matchAllowsLobbyEdits(meta.match) ? 'lobby' : resume,
      lastResult: await this.room.persistence.loadLastResult(),
      self: {
        ...publicPlayer(attachment),
        equipmentDisruptedUntil: attachment.equipmentDisruptedUntil || 0,
        loadoutClasses: normalizeLoadoutClasses(attachment.loadoutClasses, attachment),
        activeClassId: normalizeLoadoutClassId(attachment.activeClassId),
        pendingClassId: attachment.pendingClassId ? normalizeLoadoutClassId(attachment.pendingClassId) : '',
        killstreak: killstreakState(attachment),
      },
      players: currentPlayers,
      bots: this.room.bots.map(publicBot),
      code: meta.code,
      maxPlayers:humanSeats(meta.match,meta.blueBots,meta.redBots),
      botConfig: {
        blueBots: meta.blueBots || 0,
        redBots: meta.redBots || 0,
        difficulty: safeBotDifficulty(meta.botDifficulty),
      },
      isAdmin: isRoomAdmin(meta, clientId),
      ownerClientId: meta.ownerClientId,
      settings: meta.settings,
      mapId: normalizeMapId(meta.mapId),
      customMapDefinition: this.room.persistence.roomCustomMapPayload(meta),
      customMapName: meta.customMap?.name || undefined,
      match: publicMatchState(meta.match, Date.now()),
      reconPulse: this.room.rewards.reconSnapshot(attachment),
      shadows:this.room.rewards.shadowSnapshot?.()||[],
      captures:(this.room.killstreakEffects||[]).filter(f=>f.kind==='ufo'&&!f.destroyed).flatMap(f=>
        f.abductions.filter(a=>!a.done&&a.killAt>Date.now()&&a.targetId!==clientId).map(a=>({
          ...a,kind:'ufo',phase:'ufoAbduct',id:f.id,ownerId:f.ownerId,ownerTeam:f.ownerTeam,quiet:true}))),
      streakClocks:(this.room.killstreakEffects||[]).filter(f=>f.ownerId===clientId&&!f.claimed&&f.endsAt>Date.now()&&
        ['resupply','ufo','earthquake','lightning','asteroids','solarnuke'].includes(f.kind))
        .map(({kind,id,ownerId,endsAt,blastAt,landedAt,health})=>({kind,id,ownerId,endsAt,blastAt,landedAt,health,phase:'start'})),
      resupplyZones: this.room.rewards.resupplySnapshot(attachment),
      custom: this.room.isCustomMatch(meta),
      serverTime: Date.now(),
      protocol: PROTOCOL_VERSION,
      gameVersion: GAME_VERSION,
      buildId: BUILD_ID,
    });
    sendJson(server, this.room.moon.moonSupplySnapshot(meta));
    if (matchMode(meta.match) === 'infection')
      sendJson(server, this.room.infection.field.snapshot(attachment.team));
    this.room.replication.broadcast(
      {
        t: 'join',
        player: publicPlayer(attachment),
      },
      server,
    );
    await this.room.presence.updateDirectory(liveMembers.length + 1, meta);
    return new Response(null, {
      status: 101,
      webSocket: client,
    });
  }
}
