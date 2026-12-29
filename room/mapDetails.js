import { hitDetails, mapDetails, geometryWithBrokenCover, detailIntersect, devourableDetails, isSolidDetailId } from '../map-detail.js';
import { createAuthoredWorldCollision } from '../authored-world-collision.js';
import { createAuthoredServerCollision } from '../authored-server-collision.js';
import { worldBundle } from '../core/world.js';
// The room owns the destruction state; canonical map geometry is never mutated.
export function restoreCover(room,meta,reset=false) {
  const field=room.infectionDirector?.field;
  if(reset&&field?.base)field.clear(false);
  const base=room.coverBase?.id===room.world.id&&!reset?room.coverBase:worldBundle(meta.mapId,room.customMapDefinition);
  room.coverBase=base;
  const state=meta.detailSession===meta.match.sessionId?meta.detailState||{}:{};
  const geometry=geometryWithBrokenCover(base.geometry,state);
  const next=geometry===base.geometry?base:{...base,geometry,worldCollision:createAuthoredWorldCollision(geometry),serverCollision:createAuthoredServerCollision(geometry),changedCover:true, navigationChangedColliders:base.geometry.WORLD_PLAYER_COLLIDERS.filter(p=>p.breakableId&&state[p.breakableId]===0||p.edibleId&&state[p.edibleId]===0)};
  if(field?.base && !reset){field.base=next;field.rebuild();}
  else room.world=next;
}
function stateFor(room){
  const meta=room.metaCache;
  if(!meta?.match?.sessionId||!room.world?.geometry)return null;
  if(meta.detailSession!==meta.match.sessionId){
    meta.detailSession=meta.match.sessionId;
    meta.detailState={};
  }
  return meta.detailState ||= {};
}
function commit(room,state,hits,at=Date.now(),source=null){
  let coverChanged=false;
  for(const h of hits){
    if(state[h.id]===h.hp)continue;
    state[h.id]=h.hp;
    if(isSolidDetailId(h.id)&&h.hp===0)coverChanged=true;
    room.replication.broadcast({t:'mapDetail',session:room.metaCache.detailSession,id:h.id,hp:h.hp,kind:h.kind,x:h.x,y:h.y,z:h.z});
    room.matchDirty=true;
    if(h.kind==='vehicle'&&h.hp===0){
      const blast={id:h.id,kind:'vehicle',x:h.x,y:h.y,z:h.z,radius:5,at,edibleId:h.edibleId||h.id.slice('vehicle-'.length)};
      room.replication.broadcast({t:'explosion',...blast});
      if(source?.ownerId)room.effects?.vehicleBurst?.(blast,source,at);
    }
  }
  if(coverChanged)restoreCover(room,room.metaCache);
}
export function damageDetailsAlong(room,bullet,a,b,until,at){
  let craft=null;
  for(const f of room.killstreakEffects||[]){
    if(!f.health||!room.damage?.activeCraft?.(f,bullet,at))continue;
    for(const p of room.damage.craftParts(f,at)){
      const box=f.kind==='ufo'?{x:p.x,y:p.y,z:p.z,w:5,h:1.5,d:5,yaw:0}:
        {x:p.x,y:p.y,z:p.z,w:3.6,h:2.6,d:5.6,yaw:p.heading};
      const t=detailIntersect(box,a,b,bullet.projectileRadius);
      if(t!=null&&t<until){craft=f;until=t;}
    }
  }
  const contact=craft?{craft,t:until}:null;
  const state=stateFor(room);if(!state)return contact;
  bullet.detailHits ||= new Set();
  const hits=hitDetails((room.coverBase?.geometry || room.infectionDirector?.field?.base?.geometry || room.world.geometry),state,a,b,until,bullet.projectileRadius,bullet.detailHits);
  commit(room,state,bullet.weapon==='soccerBall'&&bullet.attachments?.foot==='cristianoFoot'?hits.map(h=>({...h,hp:0})):hits,at,bullet);
  return contact;
}
export function breakDetailsNear(room,origin,radius,at){
  const state=stateFor(room);if(!state)return;
  const hits=[];
  const details=mapDetails(room.coverBase?.geometry || room.infectionDirector?.field?.base?.geometry || room.world.geometry);
  for(const p of details.props){
    if(state[p.id]===0||state[p.parentEdibleId]===0||Math.hypot(p.x-origin.x,p.y-origin.y,p.z-origin.z)>Math.min(5,radius))continue;
    const wall=room.world.serverCollision.segmentFirstWorldHitT(origin.x,origin.y,origin.z,p.x,p.y,p.z,0);
    if(wall!=null&&wall<.98){
      if(p.kind!=='cover')continue;
      const own=detailIntersect(p,[origin.x,origin.y,origin.z],[p.x,p.y,p.z]);
      if(own==null||wall<own-1e-5)continue;
    }
    hits.push({...p,hp:0});
  }
  for(const p of details.vehicles){
    if(state[p.id]===0||state[p.edibleId]===0||Math.hypot(p.x-origin.x,p.y-origin.y,p.z-origin.z)>Math.min(5,radius))continue;
    const a=[origin.x,origin.y,origin.z],b=[p.x,p.y,p.z];
    const wall=room.world.serverCollision.segmentFirstWorldHitT(...a,...b,0);
    if(hitDetails(room.coverBase?.geometry||room.infectionDirector?.field?.base?.geometry||room.world.geometry,state,a,b,wall??1,0).some(h=>h.id===p.id)||Math.hypot(p.x-origin.x,p.y-origin.y,p.z-origin.z)<.4)hits.push({...p,hp:0});
  }
  commit(room,state,hits,at,origin);
}

export function touchDetails(room,actor,previous,next){
  if(!actor||actor.hp<=0||Math.hypot(next.x-previous.x,next.y-previous.y,next.z-previous.z)<.005)return;
  const state=stateFor(room);if(!state)return;
  const g=room.coverBase?.geometry || room.infectionDirector?.field?.base?.geometry || room.world.geometry, height=actor.crouched?1.05:1.7;
  const a=[previous.x,previous.y+height*.52,previous.z], b=[next.x,next.y+height*.52,next.z];
  const hits=hitDetails(g,state,a,b,1,.22).filter(h=>h.kind==='glass'||h.kind==='packing').map(h=>({...h,hp:0}));
  commit(room,state,hits);
}

// Match-local scenery consumption uses the same synchronized damage state as fragile cover.
export function devourScenery(room,x,z,radius,at,source){
 const state=stateFor(room);if(!state)return;
 const g=room.coverBase?.geometry||room.infectionDirector?.field?.base?.geometry||room.world.geometry;
 const hits=[],vehicleByEdible=new Map(mapDetails(g).vehicles.map(v=>[v.edibleId,v]));
 for(const p of devourableDetails(g)){
  if(state[p.id]===0||Math.hypot(x-p.x,z-p.z)>radius+Math.min(2,p.r*.45))continue;
  const v=vehicleByEdible.get(p.id);if(v&&state[v.id]!==0)hits.push({...v,hp:0});
  hits.push({...p,hp:0});if(p.coverId)hits.push({...p,id:p.coverId,kind:'cover',hp:0});
 }
 if(hits.length)commit(room,state,hits,at,source);
}
