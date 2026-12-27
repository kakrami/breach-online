import { INFECTION_ROUND_INTENTS } from '../infection-rules.js';
import { PROTOCOL_VERSION, modMovement } from '../game-config.js';
import { matchAllowsLobbyEdits, matchAllowsMovement } from '../gameplay-phase.js';
import { MAX_CUSTOM_MAP_MESSAGE_BYTES, MAX_MESSAGE_BYTES } from '../core/limits.js';
import { parseJson, sendJson } from '../core/http.js';
import { finiteNumber } from '../core/math.js';
import { matchMode } from '../core/rules.js';
import { sendLoadout, publicPlayer } from '../core/snapshots.js';
import { playerCanEquip } from '../core/inventory.js';
export class MessagesService {
  constructor(room) {
    this.room = room;
  }
  async webSocketMessage(socket, message) {
    const receivedAt = Date.now();
    if (!this.room.access.allowSocketMessage(socket, '__all__', receivedAt)) return;
    if (typeof message !== 'string') {
      socket.close(1003, 'Text messages only');
      return;
    }
    const messageBytes = new TextEncoder().encode(message).byteLength;
    if (messageBytes > MAX_CUSTOM_MAP_MESSAGE_BYTES) {
      socket.close(1009, 'Message too large');
      return;
    }
    const payload = parseJson(message);
    if (!payload) return;
    if (messageBytes > MAX_MESSAGE_BYTES && !['startMatch','lobbySetup'].includes(String(payload.t || ''))) {
      socket.close(1009, 'Message too large');
      return;
    }
    const messageType = String(payload.t || '');
    if (!this.room.access.allowSocketMessage(socket, messageType, receivedAt)) {
      if (messageType === 'name') {
        const player = socket.deserializeAttachment() || {};
        if (player.clientId && !player.replaced) {
          const rev = Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(finiteNumber(payload.rev, 0))));
          if (rev > finiteNumber(player.nameRevision, 0)) {
            player.nameRevision = rev;
            socket.serializeAttachment(player);
          }
          sendJson(socket, {
            t: 'name',
            accepted: false,
            name: player.name,
            rev,
            reason: 'rate_limit',
          });
        }
      }
      return;
    }
    // Time delivered events, never claim to know the edge queue before dispatch.
    // One weak record per socket, never persisted to attachments or storage.
    if(messageType==='state'||messageType==='simTick'||messageType==='ping'){
      const arrivals=this.room.arrivals??={sockets:new WeakMap(),last:0,peak:0,at:0};
      let a=arrivals.sockets.get(socket);
      if(!a){a={last:0,peak:0,states:0,ticks:0,drift:0,burst:0};arrivals.sockets.set(socket,a);}
      const gap=receivedAt-(a.last||receivedAt), shared=receivedAt-(arrivals.last||receivedAt);
      if(shared>arrivals.peak){arrivals.peak=shared;arrivals.at=receivedAt;}
      arrivals.last=receivedAt;
      a.peak=Math.max(a.peak,gap);
      if(gap<=2&&a.last)a.burst++;
      a.last=receivedAt;
      if(messageType==='state')a.states++;
      if(messageType==='simTick')a.ticks++;
      // Difference of intervals cancels clock offset. Includes transport and
      // dispatch jitter, not a one-way latency estimate.
      if(Number.isSafeInteger(payload.sentMs)&&payload.sentMs>=0){
        if(a.sent!=null&&payload.sentMs>=a.sent&&payload.sentMs-a.sent<10000)
          a.drift=Math.max(a.drift,receivedAt-a.received-(payload.sentMs-a.sent));
        a.sent=payload.sentMs;a.received=receivedAt;
      }
    }
    const meta = await this.room.getMeta();
    if (!meta) return;
    if (Number(meta.protocol) !== PROTOCOL_VERSION) {
      sendJson(socket, {
        t: 'notice',
        tone: 'error',
        text: 'MATCH UPDATED · REOPEN BREACH AND CREATE A NEW MATCH',
      });
      socket.close(4009, 'MATCH UPDATED · CREATE A NEW MATCH');
      return;
    }
    await this.room.ensureSimulation(meta);
    let me = socket.deserializeAttachment() || {};
    if (!me.clientId || me.replaced) return;
    const original=me;
    const resultWrite = this.room.persistence.retryLastResultPersistence(receivedAt);
    if (resultWrite) void resultWrite.catch(() => {});
    const now = receivedAt;
    if (!['ready', 'equipmentAim', 'recover'].includes(me.combatAction))
      me = {
        ...me,
        combatAction: 'ready',
        combatActionKind: '',
        combatReadyAt: 0,
      };
    const settings = {
      ...meta.settings,
      movement: modMovement(meta.settings),
    };
    me = this.room.inventory.advanceReloadForSocket(socket, me, now, settings);
    if (me.combatAction === 'recover' && now >= finiteNumber(me.combatReadyAt, 0))
      me = {
        ...me,
        combatAction: 'ready',
        combatActionKind: '',
        combatReadyAt: 0,
      };
    if (matchAllowsMovement(meta.match)) {
      me = this.room.movement.advanceTraversalState(me, now);
      me = this.room.movement.advanceLadderState(me, now);
    } else if (me.traversal || me.ladder)
      me = {
        ...me,
        traversal: null,
        ladder: null,
        verticalVelocity: 0,
        driveX:0,driveZ:0,moveSpeed: 0,
      };
    if(me!==original || me.traversal || me.ladder)socket.serializeAttachment(me);
    if (payload.t === 'name') {
      return this.room.lobbyCommands.onName({
        socket,
        payload,
        me,
        meta,
      });
    }
    if (matchMode(meta.match) === 'infection') {
      if (INFECTION_ROUND_INTENTS.includes(payload.t) && payload.round !== meta.match.infectionRound) {
        if (['fire', 'weapon', 'reload'].includes(payload.t))
          sendLoadout(socket, me, {
            action: payload.t,
            accepted: false,
            reason: 'stale_round',
          });
        return;
      }
      if (payload.t === 'infectionBuy') {
        const result = this.room.infection.purchase(
          {
            actor: me,
            socket,
          },
          String(payload.item || ''),
          now,
          true,
          {
            round: payload.round,
            sequence: payload.sequence,
          },
        );
        sendJson(socket, {
          t: 'infectionBuy',
          item: String(payload.item || ''),
          ...result,
          player: publicPlayer(me),
        });
        return;
      }
      if (payload.t === 'infectionAction') {
        if (payload.round !== meta.match.infectionRound) {
          sendJson(socket, {
            t: 'infectionAction',
            round: payload.round,
            action: payload.action,
            accepted: false,
            reason: 'stale_round',
            player: publicPlayer(me),
          });
          return;
        }
        const accepted = this.room.infection.action(
          {
            actor: me,
            socket,
          },
          String(payload.action || ''),
          now,
        );
        sendJson(socket, {
          t: 'infectionAction',
          round: payload.round,
          action: payload.action,
          accepted,
          player: publicPlayer(socket.deserializeAttachment()),
        });
        return;
      }
      if (payload.t === 'infectionClaw') {
        if (payload.round !== meta.match.infectionRound) return;
        this.room.infection.action(
          {
            actor: me,
            socket,
          },
          'fire',
          now,
        );
        return;
      }
      if (payload.t === 'replaySkip') return;
      if (payload.t === 'throw' || payload.t === 'equipmentAction') return;
      if (
        ['team', 'killstreak', 'killstreakLoadout'].includes(payload.t) ||
        (payload.t === 'loadout' && !matchAllowsLobbyEdits(meta.match))
      )
        return;
      if (
        ['fire', 'throw', 'equipmentAction', 'reload', 'weapon'].includes(payload.t) &&
        (me.infected ||
          meta.match.infectionPhase !== 'active' ||
          now < (me.infectionReadyAt || 0) ||
          now < (me.frozenUntil || 0))
      )
        return;
      if (
        ['weapon', 'fire'].includes(payload.t) &&
        !me.infected &&
        (!playerCanEquip(me, payload.weapon) || (payload.weapon === me.primaryWeapon && !me.primaryOwned))
      )
        return;
    }
    if (payload.t === 'killstreakLoadout') {
      return this.room.playerCommands.onKillstreakLoadout({
        socket,
        payload,
        me,
        meta,
      });
    }
    if (payload.t === 'replaySkip') {
      return this.room.playerCommands.onReplaySkip({
        payload,
        socket,
        me,
        meta,
        now,
      });
    }
    if(this.room.killstreakEffects?.some(e=>e.kind==='devourer'&&e.ownerId===me.clientId&&now<e.endsAt)&&
       ['fire','melee','throw','equipmentAction','reload','weapon','traverse','ladder'].includes(payload.t))return;
    if(payload.t==='devourerControl'){this.room.rewards.devourerCommand(socket,me,payload,now);return;}
    if (payload.t === 'supplyInteract') {
      this.room.rewards.supplyInteract(socket,me,payload,now);
      return;
    }
    if (payload.t === 'killstreak') {
      return this.room.playerCommands.onKillstreak({
        socket,
        payload,
        me,
        meta,
        now,
      });
    }
    if (payload.t === 'ping' && Number.isSafeInteger(payload.positionProbe) && payload.positionProbe > 0) {
      // Recovery is read-only. Never submit a predicted destination to
      // validateHumanState after a gap in the stream.
      const { x, y, z, grounded, crouched, verticalVelocity, ladder, traversal } = publicPlayer(me);
      sendJson(socket, {
        t: 'moveAck',
        probe: payload.positionProbe,
        session: meta.match.sessionId,
        pose: {
          x,
          y,
          z,
          grounded,
          crouched,
          verticalVelocity,
          ladder,
          traversal,
          alive: me.hp > 0,
        },
      });
      await this.room.simulation.stepSimulation(now, meta);
      return;
    }
    if (payload.t === 'state') {
      return this.room.movementCommands.onState({
        socket,
        payload,
        me,
        meta,
        now,
        settings,
      });
    }
    if (payload.t === 'ladder') {
      return this.room.movementCommands.onLadder({
        socket,
        payload,
        me,
        meta,
        now,
      });
    }
    if (payload.t === 'traverse') {
      return this.room.movementCommands.onTraverse({
        socket,
        payload,
        me,
        meta,
        now,
      });
    }
    if (payload.t === 'simTick') {
      return this.room.movementCommands.onSimTick({
        meta,
        now,
      });
    }
    if (payload.t === 'chat') {
      return this.room.lobbyCommands.onChat({
        payload,
        me,
        meta,
        now,
      });
    }
    if (payload.t === 'equipmentAction') {
      return this.room.playerCommands.onEquipmentAction({
        socket,
        payload,
        me,
        meta,
        now,
      });
    }
    if (payload.t === 'melee') {
      return this.room.playerCommands.onMelee({socket,payload,me,meta,now,settings});
    }
    if (payload.t === 'fire') {
      return this.room.playerCommands.onFire({
        socket,
        payload,
        me,
        meta,
        now,
        settings,
      });
    }
    if (payload.t === 'throw') {
      return this.room.playerCommands.onThrow({
        socket,
        payload,
        me,
        meta,
        now,
      });
    }
    if (payload.t === 'reload') {
      return this.room.playerCommands.onReload({
        socket,
        payload,
        me,
        now,
        settings,
      });
    }
    if (payload.t === 'weapon') {
      return this.room.playerCommands.onWeapon({
        socket,
        payload,
        me,
        now,
      });
    }
    if (payload.t === 'loadout') {
      return this.room.playerCommands.onLoadout({
        socket,
        payload,
        me,
        meta,
      });
    }
    if (payload.t === 'lobbySetup') return this.room.lobbyCommands.onLobbySetup({socket,payload,me,meta,now});
    if (payload.t === 'startMatch') {
      return this.room.lobbyCommands.onStartMatch({
        socket,
        payload,
        me,
        meta,
        now,
        settings,
      });
    }
    if (payload.t === 'returnLobby') {
      return this.room.lobbyCommands.onReturnLobby({
        socket,
        me,
        meta,
        now,
      });
    }
    if (payload.t === 'god') {
      return this.room.lobbyCommands.onGod({
        socket,
        payload,
        me,
        meta,
      });
    }
    if (payload.t === 'team') {
      return this.room.lobbyCommands.onTeam({
        socket,
        payload,
        me,
        meta,
        now,
      });
    }
    if (payload.t === 'adminPlayer') {
      return this.room.lobbyCommands.onAdminPlayer({
        socket,
        payload,
        me,
        meta,
      });
    }
    if (payload.t === 'adminSettings') {
      return this.room.lobbyCommands.onAdminSettings({
        socket,
        payload,
        me,
        meta,
        settings,
      });
    }
    if (payload.t === 'adminBots') {
      return this.room.lobbyCommands.onAdminBots({
        socket,
        payload,
        me,
        meta,
      });
    }
    if (payload.t === 'ping') {
      return this.room.movementCommands.onPing({
        socket,
        payload,
        me,
        meta,
        now,
      });
    }
  }
}
