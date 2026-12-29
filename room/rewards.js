import {advanceDevourer} from './devourer-navigation.js';
import {devourScenery} from './mapDetails.js';
import { NULLIFIER as N, UFO, KILLSTREAK_SPECS, normalizeKillstreak, RECON_DURATION_MS, SOLAR_PRESENTATION_MS, SOLAR_AFTERGLOW_MS, SUPPLY_FLIGHT_MS, SUPPLY_CLAIM_RADIUS, SUPPLY_HOLD_MS, DEVOURER_DURATION_MS, DEVOURER_SCALE, DEVOURER_SPEED, DEVOURER_EMERGED_SPEED, DEVOURER_RISE_MS } from '../game-config.js';
import { normalizeTeam } from '../team-model.js';
import {
  matchMode,
  matchUsesTeams,
  combatantsAreFriendly,
  killstreakState,
  normalizeKillstreakList,
  actorIsOutdoors,
  rectDistance2D,
  structureRoofY,
} from '../core/rules.js';
import { finiteNumber, clamp } from '../core/math.js';
import { sendJson } from '../core/http.js';
const RESUPPLY_CLAIM_DURATION_MS = 24000;
const SUPPLY_POOL = [['recon',30],['ufo',24],['earthquake',20],['lightning',14],['asteroids',9],['devourer',3],['solarnuke',1]];
function supplyReward(available) {
  const pool = SUPPLY_POOL.filter(([id]) => !available.includes(id));
  let roll = Math.random() * pool.reduce((sum,row)=>sum+row[1],0);
  for(const [id,weight] of pool) if((roll-=weight)<0) return id;
  return pool.at(-1)?.[0] || '';
}
export class RewardsService {
  constructor(room) {
    this.room = room;
  }
  mutableCombatant(id) {
    for (const socket of this.room.ctx.getWebSockets()) {
      const actor = socket.deserializeAttachment() || {};
      if (actor.clientId === id && !actor.replaced)
        return {
          actor,
          socket,
          isBot: false,
        };
    }
    const actor = this.room.bots.find((bot) => bot.id === id);
    return actor
      ? {
          actor,
          socket: null,
          isBot: true,
        }
      : null;
  }
  killstreakEnemies(ownerId, ownerTeam, now = Date.now()) {
    const mode = matchMode(this.room.metaCache?.match),
      out = [];
    for (const socket of this.room.ctx.getWebSockets()) {
      const actor = socket.deserializeAttachment() || {},
        id = actor.clientId;
      if (
        !id ||
        actor.replaced ||
        id === ownerId ||
        actor.hp <= 0 ||
        now < finiteNumber(actor.wastedUntil, 0) ||
        now < finiteNumber(actor.spawnProtectedUntil, 0) ||
        actor.godMode ||
        combatantsAreFriendly(mode, ownerId, ownerTeam, id, actor.team)
      )
        continue;
      out.push({
        actor,
        socket,
        isBot: false,
        id,
      });
    }
    for (const actor of this.room.bots) {
      const id = actor.id;
      if (
        !id ||
        id === ownerId ||
        actor.hp <= 0 ||
        now < finiteNumber(actor.wastedUntil, 0) ||
        now < finiteNumber(actor.spawnProtectedUntil, 0) ||
        combatantsAreFriendly(mode, ownerId, ownerTeam, id, actor.team)
      )
        continue;
      out.push({
        actor,
        socket: null,
        isBot: true,
        id,
      });
    }
    return out;
  }
  sendKillstreakState(socket, player, extra = {}) {
    sendJson(socket, {
      t: 'killstreakState',
      ...killstreakState(player),
      ...extra,
    });
  }
  // A private team/owner-scoped entitlement, with no combat or world effect.
  activeRecon(player, now) {
    const match = this.room.metaCache?.match;
    if (!player?.clientId || player.replaced || match?.status !== 'active') return null;
    const teamBased = matchUsesTeams(match);
    const eligible = (effect) =>
      effect.kind === 'recon' &&
      effect.session === match.sessionId &&
      effect.wave === (match.wave || 0) &&
      now < effect.endsAt &&
      (teamBased ? normalizeTeam(player.team) === effect.ownerTeam : effect.ownerId === player.clientId);
    return this.room.killstreakEffects.find(eligible);
  }
  reconSnapshot(player, now = Date.now()) {
    const effect=this.activeRecon(player,now);
    return effect
      ? {
          advanced:!!effect.advanced,
          session: effect.session,
          wave: effect.wave,
          ownerTeam: effect.ownerTeam,
          ownerId: effect.ownerId,
          endsAt: effect.endsAt,
        }
      : null;
  }
  resupplySnapshot(player, now = Date.now()) {
    const match = this.room.metaCache?.match;
    if (!player?.clientId || player.replaced || match?.status !== 'active') return [];
    return this.room.killstreakEffects.filter(effect =>
      effect.kind === 'resupply' && !effect.claimed && now < effect.endsAt &&
      effect.session === match.sessionId && effect.wave === (match.wave || 0),
    ).map(effect => ({
      t: 'killstreakFx', phase: 'start', kind: 'resupply', id: effect.id,
      ownerId: effect.ownerId, ownerTeam: effect.ownerTeam,
      x: effect.x, y: effect.y, z: effect.z, radius: effect.radius,
      startedAt: effect.startedAt, endsAt: effect.endsAt,
      landedAt: effect.landedAt, reward:now>=effect.landedAt?effect.reward:undefined, beaconFrom:effect.beaconFrom,beaconAt:effect.beaconAt, claimedLocally: false, quiet: true,
    }));
  }
  activateKillstreak(socket, player, kind, now, target = {}) {
    const id = normalizeKillstreak(kind),
      spec = KILLSTREAK_SPECS[id];
    if (!spec || matchMode(this.room.metaCache?.match) === 'infection') return false;
    if (this.room.killstreakEffects.some(e=>['nullifier','devourer'].includes(e.kind)&&e.ownerId===player.clientId&&now<e.endsAt))return false;
    if (
      (id === 'earthquake' || id === 'solarnuke') &&
      this.room.killstreakEffects.some((effect) => effect.kind === id && now < effect.endsAt)
    )
      return false;
    const available = normalizeKillstreakList(player.killstreakAvailable, { unique: true }),
      index = available.indexOf(id);
    const bonus = player.killstreakBonus === id;
    if (index < 0 && !bonus) return false;
    // A player can bank one mystery reward, and cannot call a second crate
    // before collecting the first or using the previous bonus.
    let drop = null;
    if (id === 'resupply') {
      if (player.killstreakBonus || this.room.killstreakEffects.some(e=>e.kind==='resupply'&&e.ownerId===player.clientId&&now<e.endsAt)) return false;
      drop = this.supplyLanding(player,true);
      if (!drop) return false;
    }
    let wormSpawn=null;
    if(id==='devourer'){
      const g=this.room.world.geometry,c=this.room.world.worldCollision,px=finiteNumber(player.x,0),pz=finiteNumber(player.z,0),limit=(g.ARENA_LIMIT||80)-2;
      for(const radius of [0,3,6,10,16,24]){
        for(let i=0;i<(radius?12:1);i++){
          const angle=i*Math.PI/6+finiteNumber(player.yaw,0);
          const x=clamp(px-Math.sin(angle)*radius,-limit,limit),z=clamp(pz-Math.cos(angle)*radius,-limit,limit),y=g.terrainHeight(x,z);
          if(c?.worldBlockedAt(x,z,y,2.6,1.25)||!actorIsOutdoors(this.room.world,{x,y,z}))continue;
          wormSpawn={x,y,z};break;
        }
        if(wormSpawn)break;
      }
      if(!wormSpawn)return false;
    }
    const mapLimit = Math.max(
      8,
      finiteNumber(
        this.room.world.geometry.MINIMAP_LIMIT,
        this.room.world.geometry.ARENA_LIMIT || this.room.world.geometry.ARENA_LIMIT,
      ),
    );
    let x = 0,
      z = 0;
    if (spec.targeted) {
      x = clamp(finiteNumber(target.x, NaN), -mapLimit, mapLimit);
      z = clamp(finiteNumber(target.z, NaN), -mapLimit, mapLimit);
      if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
    }
    if (bonus) player.killstreakBonus = '';
    else available.splice(index, 1);
    player.killstreakAvailable = available;
    socket.serializeAttachment(player);
    this.sendKillstreakState(socket, player, {
      used: id,
    });
    const effectId = crypto.randomUUID().replace(/-/g, '').slice(0, 12),
      base = {
        id: effectId,
        kind: id,
        ownerId: player.clientId,
        ownerTeam: normalizeTeam(player.team),
        startedAt: now,
      };
    if (id === 'recon') {
      const match = this.room.metaCache?.match;
      const existing=this.activeRecon(player,now);
      const effect=existing||{...base,session:match?.sessionId,wave:match?.wave||0};
      effect.advanced=!!existing;
      effect.ownerId=player.clientId;
      effect.endsAt=now+RECON_DURATION_MS;
      if(!existing)this.room.killstreakEffects.push(effect);
      for (const recipient of this.room.ctx.getWebSockets()) {
        const recon = this.reconSnapshot(recipient.deserializeAttachment(), now);
        if (recon && recon.ownerId === effect.ownerId && recon.endsAt === effect.endsAt)
          sendJson(recipient, { t: 'reconPulse', ...recon });
      }
      return true;
    } else if (id === 'resupply') {
      x = drop.x;
      z = drop.z;
      const effect = {
        ...base,
        x,
        y: drop.y,
        z,
        session: this.room.metaCache?.match?.sessionId,
        wave: this.room.metaCache?.match?.wave || 0,
        radius: SUPPLY_CLAIM_RADIUS,
        landedAt: now + SUPPLY_FLIGHT_MS + 650,
        beaconFrom: {x:finiteNumber(player.x,0),y:finiteNumber(player.y,0)+1.4,z:finiteNumber(player.z,0)},
        beaconAt: now+650,
        endsAt: now + SUPPLY_FLIGHT_MS + 650 + RESUPPLY_CLAIM_DURATION_MS,
        reward:supplyReward([]),revealed:false,
        nextAt: now,
        claims: new Map(),
      };
      this.room.killstreakEffects.push(effect);
    } else if (id === 'ufo')
      this.room.killstreakEffects.push({
        ...base,
        health:UFO.health, endsAt: now + 14100,
        nextAt: now + 7000,
        maxVictims: 3,
        victims: [],
        abductions: [],
      });
    else if (id === 'lightning')
      this.room.killstreakEffects.push({
        ...base,
        endsAt: now + 7500,
        nextAt: now + 2600,
        strikes: 0,
        maxStrikes: 5,
      });
    else if (id === 'asteroids') {
      // One center impact, eight evenly-spaced outer impacts. Unlike a
      // purely random cluster, the indicated target circle has reliable coverage.
      const impacts = [],
        targetRadius = spec.targetRadius,
        impactRadius = spec.impactRadius,
        spread = Math.max(0, targetRadius - impactRadius),
        offset = Math.random() * Math.PI * 2;
      for (let i = 0; i < 9; i++) {
        // Alternate opposite sectors to cover the full zone immediately.
        const angle = offset + ((i - 1) * 3 % 8) * Math.PI / 4,
          radius = i === 0 ? 0 : spread,
          ix = clamp(x + Math.cos(angle) * radius, -mapLimit, mapLimit),
          iz = clamp(z + Math.sin(angle) * radius, -mapLimit, mapLimit),
          warnAt = now + 1800 + i * 225;
        // At a map corner several projected impacts can collapse to the same
        // point. Do not warn or apply the identical blast more than once.
        if (impacts.some((impact) => Math.hypot(ix - impact.x, iz - impact.z) < 0.01)) continue;
        impacts.push({
          index: i,
          x: ix,
          z: iz,
          warnAt,
          impactAt: warnAt + 3200,
          warned: false,
          done: false,
        });
      }
      this.room.killstreakEffects.push({
        ...base,
        x,
        z,
        radius: targetRadius,
        impactRadius,
        endsAt: impacts.at(-1).impactAt + 300,
        impacts,
      });
    } else if(id==='nullifier'){
      x=player.x;z=player.z;
      const world=this.room.world,g=world.geometry;
      let y=g.terrainHeight(x,z)+N.altitude;
      for(const roof of g.BUILDINGS||[])y=Math.max(y,structureRoofY(world,roof)+7);
      this.room.killstreakEffects.push({...base,x,z,y,health:N.health,
        session:this.room.metaCache.match.sessionId,ownerSocket:socket,heading:player.yaw||0,
        inputAt:0,dx:0,dz:0,lastAt:now,lastBroadcast:now+N.arrival,next:now+N.arrival,endsAt:now+N.arrival+N.duration});
    } else if (id === 'devourer') {
      this.room.killstreakEffects.push({...base,...wormSpawn,heading:finiteNumber(player.yaw,0),
        moveX:0,moveZ:0,inputAt:now,endsAt:now+DEVOURER_DURATION_MS,lastAt:now,lastBroadcast:0,lastSense:0,attack:null,desiredHeading:finiteNumber(player.yaw,0),
        swallowed:0,ownerSocket:socket,session:this.room.metaCache?.match?.sessionId});
    } else if (id === 'earthquake') {
      const seed = Math.floor(Math.random() * 0x7fffffff);
      this.room.killstreakEffects.push({
        ...base,
        endsAt: now + 8860,
        nextAt: now + 1500,
        pulses: 0,
        seed,
      });
    } else if (id === 'solarnuke') {
      this.room.killstreakEffects.push({
        ...base,
        endsAt: now + SOLAR_PRESENTATION_MS + SOLAR_AFTERGLOW_MS,
        blastAt: now + SOLAR_PRESENTATION_MS,
        blasted: false,
      });
    }
    const activeEffect = this.room.killstreakEffects[this.room.killstreakEffects.length - 1];
    this.room.replication.broadcast({
      t: 'killstreakFx',
      phase: 'start',
      kind: id,
      id: effectId,
      ownerId: player.clientId,
      ownerTeam: normalizeTeam(player.team),
      x: id==='devourer'?activeEffect.x:x,
      y: finiteNumber(activeEffect.y, 0),health:activeEffect.health,
      z: id==='devourer'?activeEffect.z:z,
      heading:activeEffect.heading,travelHeading:activeEffect.heading,swallowed:activeEffect.swallowed,
      radius: Math.max(0, finiteNumber(activeEffect.radius, finiteNumber(spec.targetRadius, 0))),
      startedAt: now,
      endsAt: activeEffect.endsAt,
      landedAt: finiteNumber(activeEffect.landedAt, 0),
      beaconFrom:activeEffect.beaconFrom,beaconAt:activeEffect.beaconAt,
      blastAt: finiteNumber(activeEffect.blastAt, 0),
      seed: Math.floor(finiteNumber(activeEffect.seed, 0)),
    });
    return true;
  }
  supplyLanding(player, throwBeacon=false) {
    const g = this.room.world.geometry, c = this.room.world.serverCollision;
    const px = finiteNumber(player.x,0), pz = finiteNumber(player.z,0), py = finiteNumber(player.y,0);
    const limit = Math.max(8,finiteNumber(g.ARENA_LIMIT,100));
    const yaw=finiteNumber(player.yaw,0);
    for (const r of (throwBeacon?[10,6,3,0,16,24]:[0,3,6,10,16,24])) {
      for(let i=0;i<(r ? 12 : 1);i++){
        const a = -yaw-Math.PI/2+i*Math.PI/6;
        const x = px+Math.cos(a)*r, z=pz+Math.sin(a)*r;
        if(Math.max(Math.abs(x),Math.abs(z))>limit-1.2)continue;
        const y = g.worldSupportHeight?.(x,z,py,false,.25) ?? py;
        if(!Number.isFinite(y)||Math.abs(y-py)>4)continue;
        if(this.room.world.worldCollision?.worldBlockedAt(x,z,y,1.7,.5))continue;
        if(c?.segmentFirstWorldOcclusionT(x,y+.85,z,x,y+45,z)!=null)continue;
        if(throwBeacon){
          let last=[px,py+1.4,pz], clear=true;
          for(let j=1;j<=8;j++){
            const t=j/8, pt=[px+(x-px)*t,py+1.4+(y+.12-py-1.4)*t+Math.sin(Math.PI*t)*2.2,pz+(z-pz)*t];
            if(c?.segmentFirstWorldOcclusionT(...last,...pt)!=null){clear=false;break;}
            last=pt;
          }
          // Indoors, a safe visible path may not exist; do not waste streak.
          if(!clear)continue;
        }
        return {x,y,z};
      }
    }
    return null;
  }
  supplyClaimEligible(effect, actor, now) {
    const match=this.room.metaCache?.match;
    return !!actor?.clientId && !actor.replaced && actor.hp>0 && !actor.killstreakBonus &&
      !effect.claimed && now>=effect.landedAt && now<effect.endsAt &&
      match?.status==='active' && match.sessionId===effect.session && (match.wave||0)===effect.wave &&
      now>=finiteNumber(actor.wastedUntil,0) && now>=finiteNumber(actor.abductedUntil,0) &&
      Math.hypot(actor.x-effect.x,actor.z-effect.z)<=effect.radius && Math.abs(actor.y-effect.y)<=1.4 &&
      this.room.world.serverCollision?.segmentFirstWorldOcclusionT(actor.x,actor.y+.8,actor.z,effect.x,effect.y+.8,effect.z)==null;
  }
  supplyInteract(socket, actor, payload, now) {
    const effect=this.room.killstreakEffects.find(e=>e.kind==='resupply'&&e.id===String(payload.id||''));
    if(!effect)return false;
    const id=actor.clientId;
    if(payload.held!==true){effect.claims.delete(id);return true;}
    if(!this.supplyClaimEligible(effect,actor,now)){effect.claims.delete(id);return false;}
    const old=effect.claims.get(id);
    if(!old||now-old.last>650||old.hp!==actor.hp||old.socket!==socket)effect.claims.set(id,{start:now,last:now,hp:actor.hp,socket});
    else old.last=now;
    return true;
  }
  applyResupply(effect, now) {
    if (effect.claimed || now >= effect.endsAt || now < effect.landedAt || now < effect.nextAt) return;
    effect.nextAt=now+100;
    if(!effect.revealed){
      effect.revealed=true;
      this.room.replication.broadcast({t:'killstreakFx',kind:'resupply',phase:'landed',id:effect.id,reward:effect.reward});
    }
    const contenders=[];
    for(const [id,claim] of effect.claims){
      const entry=this.mutableCombatant(id);
      if(!entry?.socket || entry.socket!==claim.socket || now-claim.last>650 ||
        claim.hp!==entry.actor.hp || !this.supplyClaimEligible(effect,entry.actor,now)){
        effect.claims.delete(id);
        sendJson(claim.socket,{t:'killstreakFx',kind:'resupply',phase:'progress',id:effect.id,progress:0});
        continue;
      }
      const progress=Math.min(1,(now-claim.start)/SUPPLY_HOLD_MS);
      sendJson(entry.socket,{t:'killstreakFx',kind:'resupply',phase:'progress',id:effect.id,progress});
      if(progress>=1)contenders.push({entry,claim});
    }
    contenders.sort((a,b)=>a.claim.start-b.claim.start);
    if(!contenders.length)return;
    const {actor,socket}=contenders[0].entry;
    const reward=effect.reward;
    if(!reward)return;
    actor.killstreakBonus=reward;
    socket.serializeAttachment(actor);
    this.sendKillstreakState(socket,actor);
    sendJson(socket,{t:'killstreakFx',kind:'resupply',phase:'receipt',id:effect.id,ownerId:effect.ownerId,ownerTeam:effect.ownerTeam,reward});
    effect.claimed=true;
    effect.claims.clear();
    effect.endsAt=Math.max(now+300,effect.landedAt+1350);
    this.room.replication.broadcast({t:'killstreakFx',kind:'resupply',phase:'claimed',id:effect.id,ownerId:effect.ownerId,ownerTeam:effect.ownerTeam,endsAt:effect.endsAt});
  }
  // Surface clearance uses the head's width, ignoring only genuinely consumable props.
  devourerClear(x,z) {
    const world=this.room.world,y=world.geometry.terrainHeight(x,z),c=world.worldCollision;
    const blocked=c?.worldBlockerAt?c.worldBlockerAt(x,z,y,10.5,5.55,true):c?.worldBlockedAt(x,z,y,10.5,5.55);
    return !blocked&&actorIsOutdoors(world,{x,y,z});
  }
  veil(id,now){
    return this.room.killstreakEffects?.find(v=>v.kind==='veil'&&v.target===id&&!v.cleared);
  }
  clearVeil(id,now,attacker){
    const v=this.veil(id,now);if(!v)return;
    v.cleared=true;
    const ally=attacker&&attacker!==v.ownerId&&this.mutableCombatant(attacker);
    const assist=ally&&combatantsAreFriendly(matchMode(this.room.metaCache.match),v.ownerId,v.ownerTeam,attacker,ally.actor.team);
    this.room.replication.broadcast({t:'killstreakFx',kind:'nullifier',phase:'clear',target:id,ownerId:v.ownerId,assist:!!assist});
  }
  shadowPacket(f,phase){
    return {t:'killstreakFx',kind:'nullifier',id:f.id,phase,health:f.health,ownerId:f.ownerId,ownerTeam:f.ownerTeam,
      x:f.x,y:f.y,z:f.z,heading:f.heading,startedAt:f.startedAt,endsAt:f.endsAt,next:f.next};
  }
  shadowSnapshot(now=Date.now()){
    const out=[];
    for(const f of this.room.killstreakEffects||[]){
      if(f.kind==='veil'&&!f.cleared)out.push({kind:'nullifier',phase:'restore',targets:[f.target],ownerId:f.ownerId,ownerTeam:f.ownerTeam});
      if(f.kind==='nullifier'&&f.endsAt>now&&this.mutableCombatant(f.ownerId)?.socket===f.ownerSocket)out.push({...this.shadowPacket(f,'move'),quiet:true});
    }
    return out;
  }
  stepShadow(f,now){
    const owner=this.mutableCombatant(f.ownerId);
    if(!owner||owner.actor.hp<=0||owner.socket!==f.ownerSocket||f.session!==this.room.metaCache.match.sessionId){f.cancelled=true;f.endsAt=now;return;}
    if(f.cloud&&now>=f.cloud.at)this.bloomShadow(f,now);
    const dt=clamp((now-f.lastAt)/1000,0,.2),limit=Math.max(4,this.room.world.geometry.ARENA_LIMIT-N.radius);
    f.lastAt=now;
    if(now-f.inputAt<350){
      f.x=clamp(f.x+dt*16*f.dx,-limit,limit);f.z=clamp(f.z+dt*16*f.dz,-limit,limit);
    }
    if(now-f.lastBroadcast>=100&&now<f.endsAt){
      f.lastBroadcast=now;this.room.replication.broadcast(this.shadowPacket(f,'move'));
    }
  }
  shadowCommand(f,p,now){
    if(now<f.startedAt+N.arrival)return false;
    if(f.destroyed)return false;
    if(p.action==='steer'&&[p.x,p.z,p.heading].every(Number.isFinite)){
      const d=Math.max(1,Math.hypot(p.x,p.z));
      f.dx=p.x/d;f.dz=p.z/d;f.heading=p.heading;f.inputAt=now;return true;
    }
    if(p.action!=='attack'||f.cloud||now+N.bloom>=f.endsAt||now<f.next||this.veil(f.ownerId,now))return false;
    const {x,z}=p,g=this.room.world.geometry;
    if(!Number.isFinite(x)||!Number.isFinite(z)||Math.max(Math.abs(x),Math.abs(z))>g.ARENA_LIMIT)return false;
    const surfaceY=p.surfaceY;
    if(!Number.isFinite(surfaceY)||surfaceY>f.y||surfaceY<g.terrainHeight(x,z)-.25)return false;
    const ox=f.x,oy=f.y-1.2,oz=f.z;
    const u=this.room.world.serverCollision.segmentFirstWorldOcclusionT(ox,oy,oz,x,surfaceY-.12,z);
    if(u==null)return false;
    const center={x:ox+(x-ox)*u,z:oz+(z-oz)*u,surfaceY:oy+(surfaceY-.12-oy)*u};
    f.next=now+N.interval;
    f.cloud={...center,castAt:now,at:now+N.bloom};
    this.room.replication.broadcast({...this.shadowPacket(f,'cast'),...center,originX:f.x,originZ:f.z,targets:[],at:now});return true;
  }
  bloomShadow(f,now){
    const {x,z,castAt,surfaceY:y}=f.cloud;f.cloud=null;
    const world=this.room.world;
    const targets=[];
    for(const {id,actor} of this.killstreakEnemies(f.ownerId,f.ownerTeam,now)){
      if(Math.hypot(actor.x-x,actor.z-z)>N.radius||!actorIsOutdoors(world,actor)||
        !world.serverCollision.blastHasLineOfSight(x,y+1,z,actor.x,actor.y+1,actor.z)||
        this.veil(id,now))continue;
      this.room.killstreakEffects.push({kind:'veil',target:id,ownerId:f.ownerId,ownerTeam:f.ownerTeam});
      targets.push(id);
    }
    if(targets.length)this.room.replication.broadcast({...this.shadowPacket(f,'bloom'),x,z,castAt,targets,at:now});
  }
  devourerCommand(socket, actor, payload, now) {
    const effect=this.room.killstreakEffects.find(e=>['devourer','nullifier'].includes(e.kind)&&e.id===payload.id&&e.ownerId===actor.clientId);
    if(!effect||socket!==effect.ownerSocket||actor.hp<=0||actor.replaced||now>=effect.endsAt||effect.session!==this.room.metaCache?.match?.sessionId)return false;
    if(effect.kind==='nullifier')return this.shadowCommand(effect,payload,now);
    if(payload.action==='exit')return false;
    if(payload.action==='attack'){
      if(effect.attack)effect.attack=null;
      else {
        if(!this.devourerClear(effect.x,effect.z)){
          sendJson(socket,{t:'devourerNotice',reason:'cover'});return false;
        }
        effect.attack={startedAt:now,impactAt:now+DEVOURER_RISE_MS,endsAt:effect.endsAt,nextBite:now+DEVOURER_RISE_MS};
      }
      this.room.replication.broadcast({t:'killstreakFx',kind:'devourer',phase:'emerge',id:effect.id,ownerId:effect.ownerId,ownerTeam:effect.ownerTeam,x:effect.x,y:effect.y,z:effect.z,heading:effect.heading,attack:effect.attack,endsAt:effect.endsAt});
      return true;
    }
    if(payload.action!=='steer'||!Number.isFinite(payload.x)||!Number.isFinite(payload.z)||!Number.isFinite(payload.heading))return false;
    // The camera is free to look independently. Backward stick travel does not reverse the creature.
    const x=clamp(payload.x,-1,1),z=clamp(payload.z,-1,1),n=Math.max(1,Math.hypot(x,z));
    const forward=-Math.sin(payload.heading)*x-Math.cos(payload.heading)*z;
    const speed=forward<-.035?0:Math.hypot(x,z)/n;
    if(speed>.04)effect.desiredHeading=Math.atan2(-x,-z);
    effect.throttle=speed;effect.inputAt=now;
    return true;
  }
  stepDevourer(effect,now,settings){
    const owner=this.mutableCombatant(effect.ownerId);
    if(!owner||owner.actor.hp<=0||owner.actor.replaced||owner.socket!==effect.ownerSocket||now>=effect.endsAt){effect.endsAt=now;return;}
    const dt=Math.min(.2,Math.max(0,(now-effect.lastAt)/1000));effect.lastAt=now;
    const g=this.room.world.geometry,limit=Math.max(8,g.ARENA_LIMIT||80)-(effect.attack?5.65:2);
    const active=now-effect.inputAt<420,ox=effect.x,oz=effect.z;
    if(active&&effect.throttle>.04){
      const distance=(effect.attack?DEVOURER_EMERGED_SPEED:DEVOURER_SPEED)*effect.throttle*dt;
      const clear=(x,z)=>Math.abs(x)<=limit&&Math.abs(z)<=limit&&(!effect.attack||this.devourerClear(x,z));
      const collision=this.room.world.worldCollision;
      const slide=effect.attack&&collision?.slideAlongContact?
        (x,z,y,dx,dz)=>collision.slideAlongContact(x,z,g.terrainHeight(x,z),dx,dz,10.5,5.55,true,g.terrainHeight(x+dx,z+dz)):null;
      const blocked=effect.attack&&collision?.worldMoveBlockedAt?
        (x,z,y,fx,fz)=>Math.abs(x)>limit||Math.abs(z)>limit||
          !actorIsOutdoors(this.room.world,{x,y:g.terrainHeight(x,z),z})||
          collision.worldMoveBlockedAt(x,z,g.terrainHeight(x,z),fx,fz,10.5,5.55,g.terrainHeight(fx,fz),true):null;
      advanceDevourer(effect,dt,distance,clear,slide,blocked);
      effect.y=g.terrainHeight(effect.x,effect.z);
    }
    effect.moving=Math.hypot(effect.x-ox,effect.z-oz)>.001;
    effect.travelHeading=effect.heading;
    const attack=effect.attack;
    if(attack&&now>=attack.impactAt)devourScenery(this.room,effect.x,effect.z,5.5,now,effect);
    if(attack&&now>=attack.nextBite){
      const dx=-Math.sin(effect.heading),dz=-Math.cos(effect.heading),mx=effect.x+dx*1.5,mz=effect.z+dz*1.5;
      const candidates=this.killstreakEnemies(effect.ownerId,effect.ownerTeam,now).map(entry=>({entry,d:Math.hypot(entry.actor.x-mx,entry.actor.z-mz)})).sort((a,b)=>a.d-b.d);
      for(const {entry,d} of candidates){
        const a=entry.actor;
        if(d>KILLSTREAK_SPECS.devourer.targetRadius||Math.abs(a.y-effect.y)>2.1||!actorIsOutdoors(this.room.world,a))continue;
        if((a.x-effect.x)*dx+(a.z-effect.z)*dz<-1.15*DEVOURER_SCALE)continue;
        if(this.room.world.serverCollision?.segmentFirstWorldOcclusionT(a.x,a.y+.9,a.z,a.x,a.y+12,a.z)!=null)continue;
        if(this.room.world.serverCollision?.blastHasLineOfSight(effect.x,effect.y+1.1,effect.z,a.x,a.y+.9,a.z)===false)continue;
        attack.nextBite=now+350;effect.swallowed++;
        const victim={x:a.x,y:a.y,z:a.z,team:a.team};
        const cinematic={kind:'devourer',id:effect.id,x:effect.x,y:effect.y,z:effect.z,heading:effect.heading,victim,warnAt:attack.startedAt,impactAt:now,attack:{...attack}};
        this.room.replication.broadcast({t:'killstreakFx',kind:'devourer',phase:'swallow',id:effect.id,ownerId:effect.ownerId,ownerTeam:effect.ownerTeam,x:effect.x,y:effect.y,z:effect.z,heading:effect.heading,victim,at:now,attack,swallowed:effect.swallowed,endsAt:effect.endsAt});
        const args=[a,effect.ownerId,999,'devourer',{x:0,y:0,z:0},now,'',settings,{distance:d,cinematic,source:{x:effect.x,y:effect.y,z:effect.z}}];
        if(entry.isBot)this.room.damage.damageBot(...args);else this.room.damage.damageHuman(entry.socket,...args);
        if(!this.room.killstreakEffects.includes(effect))return;
        break;
      }
    }
    // Aggregate into world-oriented sectors: count and proximity strengthen the cue.
    // Only the owner receives it; no identities or exact positions are transmitted.
    if(now-effect.lastSense>=250){
      effect.lastSense=now;
      const bins=Array(12).fill(0);
      for(const {actor:a} of this.killstreakEnemies(effect.ownerId,effect.ownerTeam,now)){
        const dx=a.x-effect.x,dz=a.z-effect.z,d=Math.hypot(dx,dz);
        const angle=Math.atan2(-dx,-dz),at=((angle/(2*Math.PI)*bins.length)%bins.length+bins.length)%bins.length;
        const i=Math.floor(at),f=at-i,weight=.09+.77*Math.exp(-d/29);
        bins[i]+=weight*(1-f);bins[(i+1)%bins.length]+=weight*f;
      }
      sendJson(owner.socket,{t:'killstreakFx',kind:'devourer',phase:'sense',id:effect.id,levels:bins.map(n=>Math.round(100*(1-Math.exp(-n)))/100)});
    }
    if(now-effect.lastBroadcast>=80){
      effect.lastBroadcast=now;
      this.room.replication.broadcast({t:'killstreakFx',kind:'devourer',phase:'move',id:effect.id,ownerId:effect.ownerId,ownerTeam:effect.ownerTeam,x:effect.x,y:effect.y,z:effect.z,
        heading:effect.heading,travelHeading:effect.travelHeading,moving:effect.moving,attack:effect.attack,endsAt:effect.endsAt,swallowed:effect.swallowed});
    }
  }
  killstreakStructures() {
    const buildings = (this.room.world.geometry.BUILDINGS || []).map((item) => ({
      ...item,
      streakStructure: 'building',
    }));
    const boxes = (this.room.world.geometry.STATIC_BOXES || [])
      .filter((item) => finiteNumber(item.h, 0) >= 2.35 && String(item.kind || '') !== 'boundary')
      .map((item) => ({
        ...item,
        streakStructure: 'structure',
      }));
    return [...buildings, ...boxes];
  }
  applyKillstreakArea(
    ownerId,
    ownerTeam,
    x,
    y,
    z,
    radius,
    maxDamage,
    weapon,
    now,
    settings,
    { lineOfSight = true, cinematic=null } = {},
  ) {
    for (const entry of this.killstreakEnemies(ownerId, ownerTeam, now)) {
      const actor = entry.actor,
        tx = finiteNumber(actor.x, 0),
        ty = finiteNumber(actor.y, 0) + 1,
        tz = finiteNumber(actor.z, 0),
        dx = tx - x,
        dy = ty - y,
        dz = tz - z,
        d = Math.hypot(dx, dy, dz);
      if (d > radius) continue;
      if (lineOfSight && !this.room.world.serverCollision.blastHasLineOfSight(x, y, z, tx, ty, tz)) continue;
      const damage = this.room.effects.blastDamage(maxDamage, d, radius, 0.18, 0.28),
        horizontal = Math.hypot(dx, dz) || 1,
        force = 0.36 + 0.72 * Math.sqrt(clamp(damage / maxDamage, 0, 1)),
        knockback = {
          x: (dx / horizontal) * 7.2 * force,
          z: (dz / horizontal) * 7.2 * force,
          y: 2.0 + 3.6 * force,
        };
      if (entry.isBot)
        this.room.damage.damageBot(actor, ownerId, damage, weapon, knockback, now, '', settings, {
          distance: d,
          blast: true,
          cinematic,
          source: {
            x,
            y,
            z,
          },
        });
      else
        this.room.damage.damageHuman(entry.socket, actor, ownerId, damage, weapon, knockback, now, '', settings, {
          distance: d,
          blast: true,
          cinematic,
          source: {
            x,
            y,
            z,
          },
        });
    }
  }
  stepUfoKillstreak(effect, now, settings) {
    if (!effect.destroyed && now >= effect.nextAt && effect.victims.length < effect.maxVictims && now + 3200 <= effect.endsAt) {
      const candidates = this.killstreakEnemies(effect.ownerId, effect.ownerTeam, now).filter(
        (entry) => {
          const actor = entry.actor;
          return (
            !actor.traversal && !actor.ladder &&
            actorIsOutdoors(this.room.world, actor) &&
            this.room.world.worldCollision.resolveCeilingCollision(
              actor.y, actor.y + 13, actor.x, actor.z, 1.8, 0.34,
            ).hit === false &&
            now >= finiteNumber(actor.abductedUntil, 0) &&
            !effect.victims.includes(entry.id)
          );
        },
      );
      if (candidates.length) {
        const entry = candidates[Math.floor(Math.random() * candidates.length)],
          actor = entry.actor,
          killAt = now + 3200;
        Object.assign(actor, {
          abductedUntil: killAt, abductedBy: effect.ownerId,
          ads: false, adsAmount: 0, crouched: false, sprinting: false, sliding: false,
          slideUntil: 0, driveX: 0, driveZ: 0, moveSpeed: 0,
          verticalVelocity: 0, knockVelocityX: 0, knockVelocityZ: 0,
        });
        if (entry.socket) {
          entry.socket.serializeAttachment(actor);
          sendJson(entry.socket, { t: 'killstreakControl', kind: 'ufo', until: killAt });
        }
        effect.victims.push(entry.id);
        effect.abductions.push({
          targetId: entry.id, startAt: now, killAt,
          x:actor.x,y:actor.y,z:actor.z,
          deaths: finiteNumber(actor.deaths, 0), done: false,
        });
        this.room.replication.broadcast({
          t: 'killstreakFx', phase: 'ufoAbduct', kind: 'ufo', id: effect.id,
          ownerId: effect.ownerId, targetId: entry.id, x: actor.x, y: actor.y, z: actor.z,
          startAt: now, killAt,
        });
      }
      effect.nextAt = now + 520;
    }
    for (const abduction of effect.abductions) {
      if (abduction.done) continue;
      if (this.room.metaCache?.match?.status === 'ended') break;
      const entry = this.mutableCombatant(abduction.targetId);
      const actor = entry?.actor;
      const sameLife = actor && actor.hp > 0 &&
        finiteNumber(actor.deaths, 0) === abduction.deaths &&
        actor.abductedBy === effect.ownerId &&
        actor.abductedUntil === abduction.killAt;
      if (sameLife && !effect.destroyed && now < abduction.killAt) continue;
      abduction.done = true;
      // Never target a different life after a respawn or reconnect.
      let captured = false;
      if (sameLife) {
        actor.abductedUntil = 0;
        actor.abductedBy = '';
        if (entry.socket) entry.socket.serializeAttachment(actor);
      }
      if (sameLife&&!effect.destroyed) {
        const knockback = { x: 0, z: 0, y: 0 },
          metadata = { distance: 0, source: null, sourceTeam: effect.ownerTeam,
            cinematic:{kind:'ufo',id:effect.id,targetId:abduction.targetId,x:actor.x,y:actor.y,z:actor.z,startAt:abduction.startAt,killAt:abduction.killAt} };
        captured = !!(entry.isBot
          ? this.room.damage.damageBot(actor, effect.ownerId, 999, 'ufo', knockback, now, '', settings, metadata)
          : this.room.damage.damageHuman(entry.socket, actor, effect.ownerId, 999, 'ufo', knockback, now, '', settings, metadata));
        captured = captured && actor.hp <= 0;
      }
      if (entry?.socket && !captured)
        sendJson(entry.socket, { t: 'killstreakControl', kind: 'ufo', until: 0, cancelled: true });
      this.room.replication.broadcast({
        t: 'killstreakFx', phase: captured ? 'ufoCaptured' : 'ufoCancelled',
        kind: 'ufo', id: effect.id, ownerId: effect.ownerId,
        targetId: abduction.targetId, destroyed:!!effect.destroyed, at: now,
      });
    }
  }
  stepLightningKillstreak(effect, now, settings) {
    if (effect.strikes >= effect.maxStrikes || now < effect.nextAt) return;
    const structures = this.killstreakStructures();
    if (!structures.length) {
      effect.strikes = effect.maxStrikes;
      return;
    }
    const enemies = this.killstreakEnemies(effect.ownerId, effect.ownerTeam, now);
    let structure = null,
      target = null;
    if (enemies.length) {
      const scored = enemies
        .map((entry) => {
          let best = null,
            bestD = Infinity;
          for (const item of structures) {
            const d = rectDistance2D(entry.actor.x, entry.actor.z, item);
            if (d < bestD) {
              bestD = d;
              best = item;
            }
          }
          return {
            entry,
            structure: best,
            d: bestD,
          };
        })
        .sort((a, b) => a.d - b.d);
      const near = scored.filter((row) => row.d <= 7.5);
      const pick = near.slice(0, 4);
      if (pick.length) {
        const row = pick[Math.floor(Math.random() * pick.length)];
        structure = row.structure;
        target = row.entry.actor;
      }
    }
    if (!structure) structure = structures[Math.floor(Math.random() * structures.length)];
    const halfW = Math.max(0.2, finiteNumber(structure.w, 1) / 2),
      halfD = Math.max(0.2, finiteNumber(structure.d, 1) / 2),
      x = target
        ? clamp(finiteNumber(target.x, structure.x), structure.x - halfW, structure.x + halfW)
        : structure.x + (Math.random() - 0.5) * halfW * 1.5,
      z = target
        ? clamp(finiteNumber(target.z, structure.z), structure.z - halfD, structure.z + halfD)
        : structure.z + (Math.random() - 0.5) * halfD * 1.5,
      y = structureRoofY(this.room.world, structure) + 0.12,
      radius = 6.6;
    const strike = {
      t: 'killstreakFx',
      phase: 'lightningStrike',
      kind: 'lightning',
      id: effect.id,
      ownerId: effect.ownerId,
      x,
      y,
      z,
      radius,
      at: now,
      structureX: structure.x,
      structureZ: structure.z,
      structureW: structure.w,
      structureD: structure.d,
      structureRoofY: y,
      structureKind: structure.streakStructure || 'structure',
    };
    this.room.replication.broadcast(strike);
    for (const entry of this.killstreakEnemies(effect.ownerId, effect.ownerTeam, now)) {
      const actor = entry.actor,
        boltD = Math.hypot(finiteNumber(actor.x, 0) - x, finiteNumber(actor.z, 0) - z),
        structureD = rectDistance2D(actor.x, actor.z, structure),
        d = Math.min(boltD, structureD + 0.55 * boltD);
      if (d > radius) continue;
      const damage = this.room.effects.blastDamage(130, d, radius, 0.24, 0.25),
        dx = finiteNumber(actor.x, 0) - x,
        dz = finiteNumber(actor.z, 0) - z,
        horizontal = Math.hypot(dx, dz) || 1,
        force = 0.34 + 0.68 * Math.sqrt(clamp(damage / 130, 0, 1)),
        knockback = {
          x: (dx / horizontal) * 5.8 * force,
          z: (dz / horizontal) * 5.8 * force,
          y: 2.4 + 3.2 * force,
        };
      if (entry.isBot)
        this.room.damage.damageBot(actor, effect.ownerId, damage, 'lightning', knockback, now, '', settings, {
          distance: d,
          blast: true,
          cinematic:strike,
          source: {
            x,
            y,
            z,
          },
        });
      else
        this.room.damage.damageHuman(
          entry.socket,
          actor,
          effect.ownerId,
          damage,
          'lightning',
          knockback,
          now,
          '',
          settings,
          {
            distance: d,
            blast: true,
          cinematic:strike,
            source: {
              x,
              y,
              z,
            },
          },
        );
    }
    this.room.spawns.noteExplosion(
      {
        x,
        z,
        team: effect.ownerTeam,
        id: effect.id,
        kind: 'lightning',
      },
      now,
    );
    effect.strikes++;
    effect.nextAt = now + 650 + Math.floor(Math.random() * 190);
  }
  stepAsteroidKillstreak(effect, now, settings) {
    const radius = effect.impactRadius || KILLSTREAK_SPECS.asteroids.impactRadius;
    for (const impact of effect.impacts) {
      if (!impact.warned && now >= impact.warnAt) {
        impact.warned = true;
        const y = this.room.world.geometry.worldSupportHeight(impact.x, impact.z, 1000, false, 0.05);
        this.room.replication.broadcast({
          t: 'killstreakFx',
          phase: 'asteroidIncoming',
          kind: 'asteroids',
          id: effect.id,
          ownerId: effect.ownerId,
          x: impact.x,
          y,
          z: impact.z,
          impactIndex: impact.index,
          warnAt: impact.warnAt,
          impactAt: impact.impactAt,
          radius,
        });
      }
      if (impact.done || now < impact.impactAt) continue;
      impact.done = true;
      const y = this.room.world.geometry.worldSupportHeight(impact.x, impact.z, 1000, false, 0.05) + 0.15;
      this.applyKillstreakArea(
        effect.ownerId,
        effect.ownerTeam,
        impact.x,
        y,
        impact.z,
        radius,
        155,
        'asteroids',
        now,
        settings,
        {
          lineOfSight: true,
          cinematic:{kind:'asteroids',id:effect.id,impactIndex:impact.index,x:impact.x,y,z:impact.z,radius,warnAt:impact.warnAt,impactAt:impact.impactAt},
        },
      );
      this.room.spawns.noteExplosion(
        {
          x: impact.x,
          z: impact.z,
          team: effect.ownerTeam,
          id: effect.id,
          kind: 'asteroids',
        },
        now,
      );
      this.room.replication.broadcast({
        t: 'killstreakFx',
        phase: 'asteroidImpact',
        kind: 'asteroids',
        id: effect.id,
        ownerId: effect.ownerId,
        x: impact.x,
        y,
        z: impact.z,
        radius,
        impactIndex: impact.index,
        at: now,
      });
    }
  }
  stepEarthquakeKillstreak(effect, now) {
    if (now < effect.nextAt || now >= effect.endsAt) return;
    const phase = 1.02 + 0.24 * Math.sin(effect.pulses * 1.73 + (effect.seed % 97) * 0.11),
      angle = (effect.seed % 6283) / 1000 + effect.pulses * 1.91,
      strength = Math.max(0.82, phase),
      pushMagnitude = 2.65,
      pushX = Math.cos(angle) * pushMagnitude * strength,
      pushZ = Math.sin(angle) * pushMagnitude * strength;
    for (const entry of this.killstreakEnemies(effect.ownerId, effect.ownerTeam, now)) {
      const actor = entry.actor;
      if (entry.isBot) {
        // Separate from ordinary hit knockback, which has different bot rules.
        actor.quakeVelocityX = clamp(finiteNumber(actor.quakeVelocityX, 0) + pushX, -7.5, 7.5);
        actor.quakeVelocityZ = clamp(finiteNumber(actor.quakeVelocityZ, 0) + pushZ, -7.5, 7.5);
        actor.quakeControlUntil = Math.min(effect.endsAt, now + 760);
        actor.quakeSeed = effect.seed;
        actor.quakeStrength = strength;
      } else if (entry.socket) {
        actor.knockVelocityX = clamp(finiteNumber(actor.knockVelocityX, 0) + pushX, -7.5, 7.5);
        actor.knockVelocityZ = clamp(finiteNumber(actor.knockVelocityZ, 0) + pushZ, -7.5, 7.5);
        entry.socket.serializeAttachment(actor);
        sendJson(entry.socket, {
          t: 'killstreakControl',
          kind: 'earthquake',
          until: Math.min(effect.endsAt, now + 760),
          seed: effect.seed,
          pushX,
          pushZ,
          strength,
        });
      }
    }
    effect.pulses++;
    effect.nextAt = now + 520;
  }
  stepSolarNukeKillstreak(effect, now, settings) {
    if (effect.blasted || now < effect.blastAt) return;
    effect.blasted = true;
    for (const entry of this.killstreakEnemies(effect.ownerId, effect.ownerTeam, now)) {
      const actor = entry.actor,
        dx = finiteNumber(actor.x, 0),
        dz = finiteNumber(actor.z, 0),
        horizontal = Math.hypot(dx, dz) || 1,
        knockback = {
          x: (dx / horizontal) * 7.5,
          z: (dz / horizontal) * 7.5,
          y: 7.8,
        };
      if (entry.isBot)
        this.room.damage.damageBot(actor, effect.ownerId, 999, 'solarnuke', knockback, now, '', settings, {
          distance: 0,
          blast: true,
          cinematic:{kind:'solarnuke',id:effect.id,x:0,y:this.room.world.geometry.worldSupportHeight(0,0,1000,false),z:0,startedAt:effect.startedAt,blastAt:effect.blastAt},
          source: null,
        });
      else
        this.room.damage.damageHuman(
          entry.socket,
          actor,
          effect.ownerId,
          999,
          'solarnuke',
          knockback,
          now,
          '',
          settings,
          {
            distance: 0,
            blast: true,
          cinematic:{kind:'solarnuke',id:effect.id,x:0,y:this.room.world.geometry.worldSupportHeight(0,0,1000,false),z:0,startedAt:effect.startedAt,blastAt:effect.blastAt},
            source: null,
          },
        );
    }
    this.room.replication.broadcast({
      t: 'killstreakFx',
      phase: 'solarBlast',
      kind: 'solarnuke',
      id: effect.id,
      ownerId: effect.ownerId,
      ownerTeam: effect.ownerTeam,
      at: now,
    });
  }
  stepKillstreaks(now, settings) {
    for (let i = this.room.killstreakEffects.length - 1; i >= 0; i--) {
      const effect = this.room.killstreakEffects[i];
      if (!effect) break;
      if(effect.kind==='veil'){
        if(effect.cleared)this.room.killstreakEffects.splice(i,1);
        continue;
      }
      if (effect.kind === 'ufo') this.stepUfoKillstreak(effect, now, settings);
      else if (effect.kind === 'resupply') this.applyResupply(effect, now);
      else if(effect.kind==='nullifier')this.stepShadow(effect,now);
      else if (effect.kind === 'devourer') this.stepDevourer(effect, now, settings);
      else if (effect.kind === 'lightning') this.stepLightningKillstreak(effect, now, settings);
      else if (effect.kind === 'asteroids') this.stepAsteroidKillstreak(effect, now, settings);
      else if (effect.kind === 'earthquake') this.stepEarthquakeKillstreak(effect, now);
      else if (effect.kind === 'solarnuke') this.stepSolarNukeKillstreak(effect, now, settings);
      if (!this.room.killstreakEffects.includes(effect)) break;
      const complete =
        effect.kind === 'ufo'
          ? now >= effect.endsAt && effect.abductions.every((item) => item.done)
          : effect.kind === 'lightning'
            ? effect.strikes >= effect.maxStrikes || now >= effect.endsAt
            : effect.kind === 'asteroids'
              ? effect.impacts.every((item) => item.done) || now >= effect.endsAt + 1000
              : now >= effect.endsAt;
      if (complete) {
        if (!['recon','veil'].includes(effect.kind)&&!effect.destroyed) this.room.replication.broadcast({
          t: 'killstreakFx',
          phase: 'end',
          cancelled:effect.cancelled,
          kind: effect.kind,
          id: effect.id,
          ownerId: effect.ownerId,
          at: now,
        });
        this.room.killstreakEffects.splice(i, 1);
      }
    }
  }
}
