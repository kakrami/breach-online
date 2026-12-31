import { normalizePlayerName as safeName } from '../player-name.js';
import {
  MAX_BOTS_PER_TEAM,
  MAX_MATCH_BOTS,
  normalizeKillstreakSelection,
  normalizeMapId,
  WEAPON_ORDER,
  normalizeLoadoutClassId,
  normalizeLoadoutClasses,
  loadoutClassById,
  normalizeWorldSettings,
  normalizeGameMode,
  gameModeSpec,
} from '../game-config.js';
import { normalizeTeam } from '../team-model.js';
import { limitedTeams, roomRules, normalizeMatchRules, defaultMatchState, publicMatchState } from '../match-model.js';
import { matchAllowsLobbyEdits } from '../gameplay-phase.js';
import { safeBotDifficulty } from '../bot-ai.js';
import { sanitizeUploadedMapDefinition } from '../uploaded-map.js';
import { finiteNumber, clamp } from '../core/math.js';
import { sendJson } from '../core/http.js';
import { publicPlayer, sendLoadout, publicBot } from '../core/snapshots.js';
import { safeChatText, safeClientId } from '../core/identity.js';
import { matchUsesTeams, isRoomAdmin, matchMode } from '../core/rules.js';
import { FALLBACK_CUSTOM_MAP_DEFINITION, worldBundle } from '../core/world.js';
import { normalizeLoadout, refreshUnlimitedResources } from '../core/inventory.js';
import { teamOccupancy, makeBots, spawnedPlayerState, spawnForTeam, reconcileBots } from '../core/roster.js';
export class LobbyCommandsService {
  constructor(room) {
    this.room = room;
  }
  onName({ socket, payload, me, meta }) {
    const rev = Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(finiteNumber(payload.rev, 0))));
    if (me.nameRevision > 0 && rev <= me.nameRevision) {
      sendJson(socket, {
        t: 'name',
        accepted: false,
        name: me.name,
        rev,
        reason: 'stale',
      });
      return;
    }
    if (rev > 0) {
      me.nameRevision = rev;
      socket.serializeAttachment(me);
    }
    if (!matchAllowsLobbyEdits(meta.match)) {
      sendJson(socket, {
        t: 'name',
        accepted: false,
        name: me.name,
        rev,
        reason: 'locked',
      });
      return;
    }
    if (typeof payload.name !== 'string') {
      sendJson(socket, {
        t: 'name',
        accepted: false,
        name: me.name,
        rev,
        reason: 'invalid',
      });
      return;
    }
    // Identity is bound to this authenticated socket; payload target fields
    // are never consulted, and reconnects retain this authoritative value.
    me.name = safeName(payload.name);
    socket.serializeAttachment(me);
    sendJson(socket, {
      t: 'name',
      accepted: true,
      name: me.name,
      rev,
    });
    this.room.replication.broadcast({
      t: 'lobbyPlayer',
      player: publicPlayer(me),
    });
    return;
  }
  onChat({ payload, me, meta, now }) {
    const text = safeChatText(payload.text);
    if (!text) return;
    const channel = payload.channel === 'team' && matchUsesTeams(meta.match) ? 'team' : 'all';
    const message = {
      t: 'chat',
      id: me.clientId,
      name: safeName(me.name),
      team: normalizeTeam(me.team),
      channel,
      text,
      at: now,
    };
    if (channel === 'team') {
      for (const target of this.room.liveSockets())
        if (normalizeTeam(target.deserializeAttachment()?.team) === message.team) sendJson(target, message);
    } else this.room.replication.broadcast(message);
    return;
  }
  onReady({socket,me,meta,payload}) {
    if(!matchAllowsLobbyEdits(meta.match)||isRoomAdmin(meta,me.clientId)||
       typeof payload.ready!=='boolean'||payload.session!==(meta.match.sessionId||'')||
       payload.revision!==(meta.lobbySetupRevision||0))return;
    if(!!me.lobbyReady===payload.ready)return;
    me.lobbyReady=payload.ready;
    socket.serializeAttachment(me);
    this.room.replication.broadcast({t:'lobbyReady',id:me.clientId,ready:me.lobbyReady});
  }
  clearReadiness(meta){
    if(!matchAllowsLobbyEdits(meta.match))return;
    for(const peer of this.room.liveSockets()){
      const p=peer.deserializeAttachment();
      if(!p.lobbyReady)continue;
      p.lobbyReady=false;
      peer.serializeAttachment(p);
      this.room.replication.broadcast({t:'lobbyReady',id:p.clientId,ready:false});
    }
  }
  rosterFits(rules,blue,red){
    if(!limitedTeams(rules.mode))return true;
    const n=teamOccupancy(this.room.liveSockets().map(s=>s.deserializeAttachment()),blue,red);
    return Math.max(n.blue,n.red)<=rules.teamLimit;
  }
  lobbySetupSnapshot(meta, extra = {}) {
    return {t:'lobbySetup', revision:Number(meta.lobbySetupRevision)||0,
      match:publicMatchState(meta.match), mapId:meta.mapId,
      customMapDefinition:this.room.persistence.roomCustomMapPayload(meta),
      botConfig:{blueBots:meta.blueBots||0,redBots:meta.redBots||0,difficulty:safeBotDifficulty(meta.botDifficulty)},
      settings:meta.settings, custom:this.room.isCustomMatch(meta), ...extra};
  }
  async onLobbySetup({socket,payload,me,meta,now}) {
    const live=!matchAllowsLobbyEdits(meta.match);
    if (!isRoomAdmin(meta,me.clientId) || (live ?
        !['active','warmup'].includes(meta.match.status) || payload.session!==meta.match.sessionId : !!payload.session)) {
      sendJson(socket,this.lobbySetupSnapshot(meta,{accepted:false,by:me.clientId,rev:payload.rev}));return;
    }
    const patch=payload.patch||{}, old=meta.match,
      mode=normalizeGameMode(patch.mode??old.mode), spec=gameModeSpec(mode),
      rules=normalizeMatchRules({mode,...roomRules({
        teamLimit:patch.teamLimit??old.teamLimit,
        keepStreaks:patch.keepStreaks??old.keepStreaks,
        loopStreaks:patch.loopStreaks??old.loopStreaks}),scoreLimit:patch.scoreLimit??(mode===old.mode?old.scoreLimit:spec.scoreLimit),
        timeLimitMs:patch.timeLimitMs??(mode===old.mode?old.timeLimitMs:spec.timeLimitMs),
        minimapRevealAll:patch.minimapRevealAll??old.minimapRevealAll,
        minimapDirectional:patch.minimapDirectional??old.minimapDirectional});
    const mapId=mode==='moon'?'moon':normalizeMapId(patch.mapId??(meta.mapId==='moon'?'highlands':meta.mapId));
    let blue=clamp(Math.floor(finiteNumber(patch.blueBots,meta.blueBots||0)),0,MAX_BOTS_PER_TEAM),
      red=clamp(Math.floor(finiteNumber(patch.redBots,meta.redBots||0)),0,MAX_BOTS_PER_TEAM);
    if(spec.cooperative)blue=red=0;
    if(blue+red>MAX_MATCH_BOTS){sendJson(socket,this.lobbySetupSnapshot(meta,{accepted:false,by:me.clientId,rev:payload.rev}));return;}
    if(!this.rosterFits(rules,blue,red)){
      sendJson(socket,this.lobbySetupSnapshot(meta,{accepted:false,by:me.clientId,rev:payload.rev,reason:'Team limit exceeded'}));return;
    }
    if(live){
      const reject=text=>sendJson(socket,{t:'notice',tone:'error',text});
      const restart=mode!==old.mode||mapId!==meta.mapId||!!patch.customMapDefinition;
      if(restart){
        if(payload.confirm!=='restart')return reject('Confirm a new round first');
        return this.onStartMatch({socket,me,meta,now,payload:{setup:{
          mode,mapId,customMapDefinition:patch.customMapDefinition,rules,settings:meta.settings,
          bots:{blueBots:blue,redBots:red,difficulty:meta.botDifficulty},
          minimap:{revealAll:rules.minimapRevealAll,directional:rules.minimapDirectional}
        }}},true);
      }
      const botsChanged=blue!==meta.blueBots||red!==meta.redBots;
      if(botsChanged&&(spec.cooperative||mode==='infection'))return reject('Roster fixed for this mode');
      const active=old.status==='active', timed=['team','player'].includes(spec.scoreType);
      const endsAt=active&&timed&&rules.timeLimitMs!==old.timeLimitMs?old.startedAt+rules.timeLimitMs:old.endsAt;
      const expired=active&&timed&&endsAt<=now&&rules.timeLimitMs<old.timeLimitMs;
      let winner;
      if(active&&timed&&rules.scoreLimit<old.scoreLimit){
        if(spec.scoreType==='team'){
          if(Math.max(old.blueScore,old.redScore)>=rules.scoreLimit)
            winner=old.blueScore===old.redScore?'draw':old.blueScore>old.redScore?'blue':'red';
        }else{
          const [top,next]=this.room.persistence.resultPlayers(old,now).sort((a,b)=>b.kills-a.kills);
          if(top?.kills>=rules.scoreLimit)winner=top.kills===next?.kills?'draw':{winnerId:top.id,winnerName:top.name};
        }
      }
      if((expired||winner)&&payload.confirm!=='end'){
        return sendJson(socket,{t:'lobbySetup',session:old.sessionId,confirmEnd:expired?
          {timeLimitMs:rules.timeLimitMs}:{scoreLimit:rules.scoreLimit}});
      }
      Object.assign(old,rules,{endsAt,updatedAt:now});
      meta.botDifficulty=safeBotDifficulty(patch.difficulty??meta.botDifficulty);
      meta.lobbySetupRevision=(Number(meta.lobbySetupRevision)||0)+1;
      if(botsChanged)await this.reconcileLiveBots(meta,blue,red);
      if(winner)this.room.rounds.finishMatch(meta,winner,'score',now);
      else if(expired)this.room.rounds.stepMatch(now,meta);
      await this.room.putMeta(meta);
      const snapshot=this.lobbySetupSnapshot(meta,{accepted:true,by:me.clientId});
      delete snapshot.customMapDefinition;
      this.room.replication.broadcast(snapshot);
      if(botsChanged||patch.teamLimit!=null)await this.room.presence.updateDirectory(this.room.liveSockets().length,meta);
      return;
    }
    try {
      if(mapId==='custom-map' && patch.customMapDefinition){
        const definition=sanitizeUploadedMapDefinition(patch.customMapDefinition);
        const nextWorld=worldBundle(mapId,definition);
        await this.room.persistence.storeCustomMap(definition,meta);
        this.room.world=nextWorld;
      }else if(mapId!==meta.mapId){
        if(mapId==='custom-map'&&!this.room.customMapDefinition)throw Error('No custom map');
        this.room.world=worldBundle(mapId,this.room.customMapDefinition);
      }
    } catch {
      sendJson(socket,this.lobbySetupSnapshot(meta,{accepted:false,by:me.clientId,rev:payload.rev}));return;
    }
    meta.mapId=mapId;
    this.clearReadiness(meta);
    meta.match={...old,...rules,updatedAt:now};
    meta.settings=normalizeWorldSettings({...meta.settings,mod:mode==='moon'?'moon':'normal'});
    meta.blueBots=blue;meta.redBots=red;meta.botDifficulty=safeBotDifficulty(patch.difficulty??meta.botDifficulty);
    meta.lobbySetupRevision=(Number(meta.lobbySetupRevision)||0)+1;
    const snapshot=this.lobbySetupSnapshot(meta,{accepted:true,by:me.clientId,rev:payload.rev});
    if (!('customMapDefinition' in patch) && !('mapId' in patch)) delete snapshot.customMapDefinition;
    await this.room.putMeta(meta);
    this.room.replication.broadcast(snapshot);
    await this.room.presence.updateDirectory(this.room.liveSockets().length,meta);
  }
  async onStartMatch({ socket, payload, me, meta, now, settings }, restarting=false) {
    if (!isRoomAdmin(meta, me.clientId)) {
      sendJson(socket, {
        t: 'notice',
        tone: 'error',
        text: 'ADMIN REQUIRED',
      });
      return;
    }
    if (!restarting && !matchAllowsLobbyEdits(meta.match)) {
      sendJson(socket, {
        t: 'notice',
        tone: 'error',
        text: 'MATCH ALREADY STARTED',
      });
      return;
    }
    let setup = payload.setup && typeof payload.setup === 'object' ? payload.setup : null;
    if (setup && payload.useRoomSetup) setup={...setup,mode:meta.match.mode,mapId:meta.mapId,
      customMapDefinition:this.room.persistence.roomCustomMapPayload(meta),
      rules:{...roomRules(meta.match),scoreLimit:meta.match.scoreLimit,timeLimitMs:meta.match.timeLimitMs},
      bots:{blueBots:meta.blueBots||0,redBots:meta.redBots||0,difficulty:meta.botDifficulty},
      minimap:{revealAll:meta.match.minimapRevealAll,directional:meta.match.minimapDirectional},
      settings:meta.settings};
    if (!setup || !setup.rules || !setup.bots || !setup.minimap || !setup.settings) {
      sendJson(socket, {
        t: 'notice',
        tone: 'error',
        text: 'MATCH SETUP INCOMPLETE',
      });
      return;
    }
    const mode = normalizeGameMode(setup.mode),
      rules = normalizeMatchRules({
        mode,
        ...roomRules(restarting?setup.rules:meta.match),
        scoreLimit: setup.rules.scoreLimit,
        timeLimitMs: setup.rules.timeLimitMs,
        minimapRevealAll: !!setup.minimap.revealAll,
        minimapDirectional: !!setup.minimap.directional,
      });
    const blueBots = clamp(Math.floor(finiteNumber(setup.bots.blueBots, 0)), 0, MAX_BOTS_PER_TEAM),
      redBots = clamp(Math.floor(finiteNumber(setup.bots.redBots, 0)), 0, MAX_BOTS_PER_TEAM);
    if(!this.rosterFits(rules,blueBots,redBots)){
      sendJson(socket,{t:'notice',tone:'error',text:'Team limit exceeded'});return;
    }
    if (blueBots + redBots > MAX_MATCH_BOTS) {
      sendJson(socket, {
        t: 'notice',
        tone: 'error',
        text: `Maximum ${MAX_MATCH_BOTS} bots per match.`,
      });
      return;
    }
    if (mode === 'infection' && this.room.liveSockets().length + blueBots + redBots < 2) {
      sendJson(socket, {
        t: 'notice',
        tone: 'error',
        text: 'INFECTION NEEDS TWO PARTICIPANTS · Add a bot or invite another player.',
      });
      return;
    }
    const nextMapId = mode === 'moon' ? 'moon' : normalizeMapId(setup.mapId);
    if (nextMapId === 'custom-map') {
      try {
        const incoming =
          setup.customMapDefinition ||
          this.room.customMapDefinition ||
          (await this.room.persistence.loadStoredCustomMap(meta)) ||
          FALLBACK_CUSTOM_MAP_DEFINITION;
        const validated = sanitizeUploadedMapDefinition(incoming);
        const nextWorld = worldBundle(nextMapId, validated);
        await this.room.persistence.storeCustomMap(validated, meta);
        this.room.world = nextWorld;
      } catch (error) {
        sendJson(socket, {
          t: 'notice',
          tone: 'error',
          text: `CUSTOM MAP REJECTED · ${String(error?.message || 'invalid map').slice(0, 120)}`,
        });
        return;
      }
    } else this.room.world = worldBundle(nextMapId);
    meta.mapId = nextMapId;
    meta.settings = normalizeWorldSettings({
      ...(meta.settings?.cheats ? {...setup.settings,cheats:true} : {}),
      mod: mode === 'moon' ? 'moon' : 'normal',
    });
    meta.blueBots = gameModeSpec(mode).cooperative ? 0 : blueBots;
    meta.redBots = gameModeSpec(mode).cooperative ? 0 : redBots;
    meta.botDifficulty = safeBotDifficulty(setup.bots.difficulty);
    meta.match = defaultMatchState(now, rules);
    if (setup.loadout && typeof setup.loadout === 'object') {
      const base = normalizeLoadout(me),
        classes = normalizeLoadoutClasses(setup.loadoutClasses ?? me.loadoutClasses, base),
        classId = normalizeLoadoutClassId(setup.classId ?? me.activeClassId),
        next = normalizeLoadout(setup.loadout, loadoutClassById(classes, classId, base)),
        idx = classes.findIndex((item) => item.id === classId);
      if (idx >= 0)
        classes[idx] = {
          ...classes[idx],
          ...next,
        };
      me.loadoutClasses = classes;
      me.pendingClassId = classId;
      me.pendingLoadout = next;
    }
    me.killstreakSelection = normalizeKillstreakSelection(setup.killstreakSelection ?? me.killstreakSelection);
    socket.serializeAttachment(me);
    const ready = this.room.rounds.prepareRound(meta, now);
    if (!ready && mode !== 'infection') {
      this.room.bots = makeBots(this.room.world, meta.blueBots, meta.redBots, mode);
      this.room.rounds.returnMatchToLobby(meta, now);
      this.room.replication.broadcast({
        t: 'notice',
        tone: 'error',
        text: 'No clear starting positions. Reduce the roster or choose another map.',
      });
    } else if (mode === 'infection' && (!ready || meta.match.infectionWaitReason === 'safe_spawns')) {
      this.room.rounds.returnMatchToLobby(meta, now);
      this.room.replication.broadcast({
        t: 'infectionStartBlocked',
        message: 'This map cannot safely fit this Infection roster. Choose another map or reduce participants.',
      });
    }
    await this.room.putMeta(meta);
    if (matchMode(meta.match) !== 'infection') await this.room.ctx.storage.put('bots', this.room.bots);
    await this.room.presence.updateDirectory(this.room.liveSockets().length, meta);
    return;
  }
  async onReturnLobby({ socket, me, meta, now }) {
    // Returning the room to its lobby is a match-wide action. Only an admin
    // may end everybody's current match; guests leave their own session from
    // the client instead of being able to interrupt the room for all players.
    if (!isRoomAdmin(meta, me.clientId)) {
      sendJson(socket, {
        t: 'notice',
        tone: 'error',
        text: 'ADMIN REQUIRED',
      });
      return;
    }
    if (matchAllowsLobbyEdits(meta.match)) {
      sendJson(socket, {
        t: 'notice',
        text: 'ALREADY IN LOBBY',
      });
      return;
    }
    this.room.rounds.returnMatchToLobby(meta, now);
    await this.room.putMeta(meta);
    if (matchMode(meta.match) !== 'infection') await this.room.ctx.storage.put('bots', this.room.bots);
    return;
  }
  async onGod({ socket, payload, me, meta }) {
    if(payload.enabled&&!meta.settings?.cheats)return;
    if (!isRoomAdmin(meta, me.clientId)) {
      sendJson(socket, {
        t: 'notice',
        tone: 'error',
        text: 'ADMIN REQUIRED',
      });
      sendJson(socket, {
        t: 'god',
        id: me.clientId,
        enabled: !!me.godMode,
      });
      return;
    }
    if (me.godMode || payload.enabled) meta.match.cheatsUsed = true;
    me.godMode = !!payload.enabled;
    me.godEpoch=meta.godEpoch||0;
    if (me.godMode) refreshUnlimitedResources(me);
    socket.serializeAttachment(me);
    await this.room.putMeta(meta);
    await this.room.presence.updateDirectory(this.room.liveSockets().length, meta);
    this.room.replication.broadcast({
      t: 'god',
      id: me.clientId,
      enabled: me.godMode,
      custom: this.room.isCustomMatch(meta),
    });
    if (me.godMode)
      sendJson(socket, {
        t: 'equipment',
        equipment: me.equipment,
        unlimited: true,
      });
    sendLoadout(socket, me, {
      action: 'god',
      accepted: true,
      unlimited: !!me.godMode,
    });
    return;
  }
  async onTeam({ socket, payload, me, meta, now }) {
    const mode = matchMode(meta.match),
      spec = gameModeSpec(mode),
      nextTeam = normalizeTeam(payload.team),
      currentTeam = normalizeTeam(me.team);
    if(payload.targetId && payload.targetId!==me.clientId)return;
    if(mode==='infection')return;
    if(limitedTeams(mode)&&nextTeam!==currentTeam){
      const count=teamOccupancy(this.room.liveSockets(socket).map(s=>s.deserializeAttachment()),meta.blueBots||0,meta.redBots||0);
      if(count[nextTeam]>=roomRules(meta.match).teamLimit){
        sendJson(socket,{t:'notice',tone:'error',text:'Team full'});return;
      }
    }
    if (spec.cooperative) {
      sendJson(socket, {
        t: 'notice',
        text: 'ALL SURVIVORS PLAY TOGETHER',
      });
      return;
    }
    if (!spec.teamBased) {
      me.pendingTeam = '';
      socket.serializeAttachment(me);
      sendLoadout(socket, me, {
        action: 'team',
        accepted: false,
        reason: 'free_for_all',
        pendingTeam: '',
      });
      sendJson(socket, {
        t: 'notice',
        text: 'TEAMS DISABLED IN FFA',
      });
      return;
    }
    if (matchAllowsLobbyEdits(meta.match)) {
      if (nextTeam !== currentTeam) {
        const sameTeam = this.room
          .liveSockets(socket)
          .filter((s) => normalizeTeam((s.deserializeAttachment() || {}).team) === nextTeam).length;
        const moved = spawnedPlayerState(me, spawnForTeam(this.room.world, nextTeam, sameTeam), nextTeam, now, {
          resetStats: false,
        });
        moved.lobbyReady=false;
        moved.kills = me.kills;
        moved.deaths = me.deaths;
        me = moved;
        socket.serializeAttachment(me);
      }
      me.pendingTeam = '';
      socket.serializeAttachment(me);
      sendLoadout(socket, me, {
        action: 'team',
        accepted: true,
        pendingTeam: '',
      });
      this.room.replication.broadcast({
        t: 'lobbyPlayer',
        player: publicPlayer(me),
      });
      await this.room.presence.updateDirectory(this.room.liveSockets().length, meta);
      return;
    }
    // God Mode is an explicit live-edit state: team changes take effect in place
    // instead of killing/respawning or waiting for the next life.
    if (me.godMode) {
      me.team = nextTeam;
      me.pendingTeam = '';
      socket.serializeAttachment(me);
      sendLoadout(socket, me, {
        action: 'team',
        accepted: true,
        pendingTeam: '',
      });
      this.room.replication.broadcast({
        t: 'lobbyPlayer',
        player: publicPlayer(me),
      });
      await this.room.presence.updateDirectory(this.room.liveSockets().length, meta);
      return;
    }
    if (nextTeam === currentTeam) {
      me.pendingTeam = '';
      socket.serializeAttachment(me);
      sendLoadout(socket, me, {
        action: 'team',
        accepted: true,
        pendingTeam: '',
      });
      sendJson(socket, {
        t: 'teamQueued',
        id: me.clientId,
        team: currentTeam,
        pendingTeam: '',
      });
      return;
    }
    me.pendingTeam = nextTeam;
    socket.serializeAttachment(me);
    sendLoadout(socket, me, {
      action: 'team',
      accepted: true,
      pendingTeam: nextTeam,
    });
    sendJson(socket, {
      t: 'teamQueued',
      id: me.clientId,
      team: currentTeam,
      pendingTeam: nextTeam,
    });
    return;
  }
  async onAdminPlayer({ socket, payload, me, meta }) {
    if (!isRoomAdmin(meta, me.clientId)) {
      sendJson(socket, {
        t: 'notice',
        tone: 'error',
        text: 'ADMIN REQUIRED',
      });
      return;
    }
    const targetId = safeClientId(payload.targetId);
    const targetSocket = this.room.ctx.getWebSockets().find((s) => {
      const p = s.deserializeAttachment() || {};
      return p.clientId === targetId && !p.replaced;
    });
    const action = String(payload.action || '');
    if(action==='kick'){
      if(me.clientId!==meta.ownerClientId||!targetId||targetId===me.clientId){
        sendJson(socket,{t:'notice',tone:'error',text:'HOST REQUIRED'});return;
      }
      // Remove from the authoritative roster immediately. Mark replaced before
      // close so the ordinary reconnect departure cannot restore the kicked actor.
      if(targetSocket){
        const actor=targetSocket.deserializeAttachment()||{};
        targetSocket.serializeAttachment({...actor,replaced:true});
        sendJson(targetSocket,{t:'notice',tone:'error',text:'REMOVED BY HOST'});
        try{targetSocket.close(4003,'Removed by host');}catch{}
      }
      this.room.persistence.pendingScores.delete(targetId);
      await this.room.ctx.storage.delete('reconnect:'+targetId);
      meta.adminClientIds=(meta.adminClientIds||[]).filter(id=>id!==targetId);
      this.room.replication.broadcast({t:'leave',id:targetId});
      await this.room.putMeta(meta);
      await this.room.presence.updateDirectory(this.room.liveSockets().length,meta);
      return;
    }
    if (!targetSocket) {
      sendJson(socket, {
        t: 'notice',
        tone: 'error',
        text: 'PLAYER DISCONNECTED',
      });
      return;
    }
    let target = targetSocket.deserializeAttachment() || {};
    if (action === 'god') {
      if(payload.enabled&&!meta.settings?.cheats)return;
      if (target.godMode || payload.enabled) meta.match.cheatsUsed = true;
      target.godMode = !!payload.enabled;
      target.godEpoch=meta.godEpoch||0;
      if (target.godMode) refreshUnlimitedResources(target);
      targetSocket.serializeAttachment(target);
      await this.room.putMeta(meta);
      await this.room.presence.updateDirectory(this.room.liveSockets().length, meta);
      this.room.replication.broadcast({
        t: 'god',
        id: target.clientId,
        enabled: target.godMode,
        custom: this.room.isCustomMatch(meta),
      });
      if (target.godMode) {
        sendJson(targetSocket, {
          t: 'equipment',
          equipment: target.equipment,
          unlimited: true,
        });
      }
      sendLoadout(targetSocket, target, {
        action: 'god',
        accepted: true,
        unlimited: !!target.godMode,
      });
      return;
    }
    if (action === 'admin') {
      if(me.clientId!==meta.ownerClientId){
        sendJson(socket,{t:'notice',tone:'error',text:'HOST REQUIRED'});return;
      }
      const enabled = !!payload.enabled;
      if (targetId === me.clientId) {
        sendJson(socket, {
          t: 'notice',
          tone: 'error',
          text: 'CANNOT CHANGE OWN ROLE',
        });
        return;
      }
      if (targetId === meta.ownerClientId && !enabled) {
        sendJson(socket, {
          t: 'notice',
          tone: 'error',
          text: 'HOST ROLE LOCKED',
        });
        return;
      }
      const admins = new Set(meta.adminClientIds);
      if (enabled) admins.add(targetId);
      else admins.delete(targetId);
      admins.add(meta.ownerClientId);
      meta.adminClientIds = [...admins];
      target.lobbyReady=false;
      target.admin = isRoomAdmin(meta, targetId);
      const godDisabled = !target.admin && target.godMode;
      if (godDisabled) target.godMode = false;
      targetSocket.serializeAttachment(target);
      await this.room.putMeta(meta);
      await this.room.presence.updateDirectory(this.room.liveSockets().length, meta);
      if (godDisabled) {
        this.room.replication.broadcast({
          t: 'god',
          id: targetId,
          enabled: false,
          custom: this.room.isCustomMatch(meta),
        });
        sendLoadout(targetSocket, target, {
          action: 'god',
          accepted: true,
          unlimited: false,
        });
      }
      if(matchAllowsLobbyEdits(meta.match))sendJson(targetSocket,this.lobbySetupSnapshot(meta));
      this.room.replication.broadcast({
        t: 'adminRole',
        id: targetId,
        enabled: target.admin,
        owner: targetId === meta.ownerClientId,
      });
      return;
    }
    return;
  }
  async onAdminSettings({ socket, payload, me, meta, settings }) {
    if (!isRoomAdmin(meta, me.clientId)) {
      sendJson(socket, {
        t: 'settings',
        accepted: false,
        reason: 'HOST ACCESS REQUIRED',
        rev: payload.rev || 0,
        by: me.clientId,
        settings: normalizeWorldSettings(meta.settings),
        custom: this.room.isCustomMatch(meta),
      });
      return;
    }
    if(payload.section==='cheats'){
      const enabled=payload.enabled===true;
      meta.settings=normalizeWorldSettings({...(enabled?meta.settings:{}),mod:meta.settings?.mod,cheats:enabled});
      if(!enabled){
        // Invalidate grants on disconnected players too. A later re-enable
        // must not restore a grant from a previous room configuration.
        meta.godEpoch=(meta.godEpoch||0)+1;
        for(const peer of this.room.liveSockets()){
          const player=peer.deserializeAttachment();
          if(!player?.godMode)continue;
          player.godMode=false;
          peer.serializeAttachment(player);
          this.room.replication.broadcast({t:'god',id:player.clientId,enabled:false,custom:this.room.isCustomMatch(meta)});
          sendJson(peer,{t:'equipment',equipment:player.equipment,unlimited:false});
        }
      }
      await this.room.putMeta(meta);
      this.room.replication.broadcast({t:'settings',settings:meta.settings,accepted:true,section:'cheats',by:me.clientId,rev:payload.rev||0,custom:this.room.isCustomMatch(meta)});
      await this.room.presence.updateDirectory(this.room.liveSockets().length,meta);
      return;
    }
    if(!meta.settings?.cheats){
      sendJson(socket,{t:'settings',accepted:false,settings:normalizeWorldSettings(meta.settings),reason:'Enable Cheats first',by:me.clientId,rev:payload.rev||0});
      return;
    }
    const section = payload.section === 'advanced'  ? 'advanced' : 'gameplay';
    const patch =
      payload.patch && typeof payload.patch === 'object'
        ? payload.patch
        : payload.settings && typeof payload.settings === 'object'
          ? payload.settings
          : {};
    const current = normalizeWorldSettings(meta.settings);
    const merged =
      section === 'advanced'
        ? {
            ...current,
            weapons: Object.fromEntries(
              WEAPON_ORDER.map((name) => [
                name,
                {
                  ...current.weapons[name],
                  ...(patch.weapons?.[name] || {}),
                },
              ]),
            ),
          }
        : {
            ...current,
            movement: {
              ...current.movement,
              ...(patch.movement || {}),
            },
            combat: {
              ...current.combat,
              ...(patch.combat || {}),
            },
          };
    const nextSettings = normalizeWorldSettings({
      ...merged,
      mod: matchMode(meta.match) === 'moon' ? 'moon' : 'normal',
    });
    if (!matchAllowsLobbyEdits(meta.match) && JSON.stringify(current) !== JSON.stringify(nextSettings))
      meta.match.cheatsUsed = true;
    if(matchAllowsLobbyEdits(meta.match)&&JSON.stringify(current)!==JSON.stringify(nextSettings)){
      this.clearReadiness(meta);
      meta.lobbySetupRevision=(Number(meta.lobbySetupRevision)||0)+1;
    }
    meta.settings = nextSettings;
    await this.room.putMeta(meta);
    this.room.replication.broadcast({
      t: 'settings',
      settings: nextSettings,
      lobbySetupRevision:meta.lobbySetupRevision||0,
      accepted: true,
      rev: payload.rev || 0,
      section,
      by: me.clientId,
      custom: this.room.isCustomMatch(meta),
    });
    await this.room.presence.updateDirectory(this.room.liveSockets().length, meta);
    return;
  }
  async reconcileLiveBots(meta,blueBots,redBots) {
    meta.blueBots=blueBots;
    meta.redBots=redBots;
    this.room.bots = reconcileBots(this.room.world, this.room.bots, blueBots, redBots, matchMode(meta.match));
    const activeBotIds = new Set(this.room.bots.map((bot) => bot.id));
    for (const [id, bullet] of [...this.room.bullets.entries()]) {
      if (String(bullet.ownerId || '').startsWith('bot-') && !activeBotIds.has(bullet.ownerId))
        this.room.projectiles.endBullet(id, 'bot-removed');
    }
    await this.room.ctx.storage.put('bots', this.room.bots);
    const config = {
      blueBots,
      redBots,
      difficulty: meta.botDifficulty,
    };
    this.room.replication.broadcast({
      t: 'bots',
      config,
      bots: this.room.bots.map(publicBot),
    });
    const players = this.room.ctx.getWebSockets().filter((s) => {
      const p = s.deserializeAttachment() || {};
      return p.clientId && !p.replaced;
    }).length;
    await this.room.presence.updateDirectory(players, meta);
    return;
  }
}
