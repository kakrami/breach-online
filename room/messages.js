import {veilAllows} from '../game-config.js';
import { INFECTION_ROUND_INTENTS } from '../infection-rules.js';
import { MAX_PLAYERS, PROTOCOL_VERSION, modMovement } from '../game-config.js';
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
  // Opted-in live sockets only. Nothing is copied to room storage or replay.
  voiceDrop(socket){
    if(!this.voice?.delete(socket))return;
    this.voiceRoster();
  }
  voiceRoster(){
    const members=Array.from(this.voice.values(),v=>({id:v.id,name:v.name,session:v.session}));
    for(const [s,v] of this.voice)sendJson(s,{t:'voice',op:'roster',members,self:v.session});
  }
  roomVoice(socket,p,now){
    const me=socket.deserializeAttachment();
    if(!me?.clientId||me.replaced||me.bot||this.room.departures?.has(socket))return;
    const members=this.voice??=new Map(),v=members.get(socket);
    if(p.op==='leave'){this.voiceDrop(socket);return;}
    const limits=this.voiceLimits??=new WeakMap();
    let limit=limits.get(socket);
    if(!limit||now-limit.at>=10000){limit={at:now,count:0,joins:0};limits.set(socket,limit);}
    if(++limit.count>80)return;
    if(p.op==='join'){
      if(++limit.joins>3){sendJson(socket,{t:'voice',op:'busy'});return;}
      if(!v){
        for(const [other,entry] of members)if(entry.id===me.clientId)this.voiceDrop(other);
        if(members.size>=MAX_PLAYERS){sendJson(socket,{t:'voice',op:'full'});return;}
        members.set(socket,{id:me.clientId,name:me.name,session:crypto.randomUUID()});
      }
      if(v){sendJson(socket,{t:"voice",op:"roster",members:Array.from(members.values()),self:v.session});return;}
      this.voiceRoster();
      // Optional server-only, short-lived TURN REST credentials. No key is sent.
      const env=this.room.env;
      if(env?.VOICE_TURN_SECRET&&/^turns?:[a-z0-9.-]+(:\d+)?(\?transport=(tcp|udp))?$/i.test(env.VOICE_TURN_URL||'')){
        const session=members.get(socket).session;
        this.room.ctx.waitUntil(this.turn(socket,session,env).catch(()=>{}));
      }
      return;
    }
    if(!v||p.from!==v.session||p.op!=='signal')return;
    const data=p.data;
    let clean;
    if(['offer','answer'].includes(data?.type)&&typeof data.sdp==='string'&&
       data.sdp.startsWith('v=0')&&data.sdp.split(/^m=/m).length===2&&/^m=audio /m.test(data.sdp))
      clean={type:data.type,sdp:data.sdp};
    else if(typeof data?.candidate==='string'&&data.candidate.startsWith('candidate:')&&data.candidate.length<1024&&
      typeof data.sdpMid==='string'&&data.sdpMid.length<32)
      clean={candidate:data.candidate,sdpMid:data.sdpMid,sdpMLineIndex:0};
    else return;
    for(const [dest,peer] of members)if(dest!==socket&&peer.session===p.to){
      const current=dest.deserializeAttachment();
      if(current?.clientId===peer.id&&!current.replaced)
        sendJson(dest,{t:'voice',op:'signal',from:v.session,to:peer.session,data:clean});
      break;
    }
  }
  async turn(socket,session,env){
    const enc=new TextEncoder(),username=Math.floor(Date.now()/1000+3600)+':'+session;
    const key=await crypto.subtle.importKey('raw',enc.encode(env.VOICE_TURN_SECRET),{name:'HMAC',hash:'SHA-1'},false,['sign']);
    const mac=await crypto.subtle.sign('HMAC',key,enc.encode(username));
    if(this.voice.get(socket)?.session===session)
      sendJson(socket,{t:'voice',op:'turn',session,urls:env.VOICE_TURN_URL,username,credential:btoa(String.fromCharCode(...new Uint8Array(mac)))});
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
    if(payload.t==='voice'){
      if(messageBytes<=12288)this.roomVoice(socket,payload,receivedAt);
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
    if (payload.t==='lobbyReady')return this.room.lobbyCommands.onReady({socket,me,meta,payload});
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
    if(this.room.rewards?.veil?.(me.clientId,now)){
      if(['fire','melee'].includes(payload.t)||payload.t==='devourerControl'&&payload.action==='attack')return;
      if((payload.t==='throw'||payload.t==='equipmentAction'&&payload.action==='begin')&&!veilAllows(payload.kind)){
        if(payload.t==='throw'){
          if(me.combatAction==='equipmentAim')socket.serializeAttachment({...me,combatAction:'ready',combatActionKind:'',combatReadyAt:0});
          sendJson(socket,{t:'throwAck',id:String(payload.id||'').slice(0,24),accepted:false,reason:'nullified'});
        }else sendJson(socket,{t:'equipmentAction',action:'begin',kind:payload.kind,accepted:false,reason:'nullified'});
        return;
      }
      if(payload.t==='killstreak'&&!['resupply','recon'].includes(payload.kind)){
        sendJson(socket,{t:'killstreakAck',kind:payload.kind,accepted:false,reason:'nullified'});return;
      }
    }
    if(this.room.killstreakEffects?.some(e=>['devourer','nullifier'].includes(e.kind)&&e.ownerId===me.clientId&&now<e.endsAt)&&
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
    // Older clients still send the bot-only command. Use the same room rules.
    if(payload.t==='adminBots'&&meta.match.sessionId){
      const {blueBots,redBots,difficulty}=payload;
      return this.room.lobbyCommands.onLobbySetup({socket,me,meta,now,
        payload:{session:meta.match.sessionId,patch:{blueBots,redBots,difficulty}}});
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
