import { hitDetails, mapDetails } from '../map-detail.js';
// The room owns a sparse per-match state. Fragile dressing never changes
// actor damage, navigation, or the structural map colliders.
function stateFor(room){
  const meta=room.metaCache;
  if(!meta?.match?.sessionId||!room.world?.geometry)return null;
  if(meta.detailSession!==meta.match.sessionId){
    meta.detailSession=meta.match.sessionId;
    meta.detailState={};
  }
  return meta.detailState ||= {};
}
function commit(room,state,hits){
  for(const h of hits){
    if(state[h.id]===h.hp)continue;
    state[h.id]=h.hp;
    room.replication.broadcast({t:'mapDetail',session:room.metaCache.detailSession,id:h.id,hp:h.hp,kind:h.kind,x:h.x,y:h.y,z:h.z});
    room.matchDirty=true;
  }
}
export function damageDetailsAlong(room,bullet,a,b,until){
  const state=stateFor(room);if(!state)return;
  bullet.detailHits ||= new Set();
  commit(room,state,hitDetails((room.infectionDirector?.field?.base?.geometry || room.world.geometry),state,a,b,until,bullet.projectileRadius,bullet.detailHits));
}
export function breakDetailsNear(room,origin,radius){
  const state=stateFor(room);if(!state)return;
  const hits=[];
  for(const p of mapDetails(room.infectionDirector?.field?.base?.geometry || room.world.geometry).props){
    if(state[p.id]===0||Math.hypot(p.x-origin.x,p.y-origin.y,p.z-origin.z)>Math.min(5,radius))continue;
    const wall=room.world.serverCollision.segmentFirstWorldHitT(origin.x,origin.y,origin.z,p.x,p.y,p.z,0);
    if(wall!=null&&wall<.98)continue;
    hits.push({...p,hp:0});
  }
  commit(room,state,hits);
}

export function touchDetails(room,actor,previous,next){
  if(!actor||actor.hp<=0||Math.hypot(next.x-previous.x,next.y-previous.y,next.z-previous.z)<.005)return;
  const state=stateFor(room);if(!state)return;
  const g=room.infectionDirector?.field?.base?.geometry || room.world.geometry, height=actor.crouched?1.05:1.7;
  const a=[previous.x,previous.y+height*.52,previous.z], b=[next.x,next.y+height*.52,next.z];
  const hits=hitDetails(g,state,a,b,1,.22).filter(h=>h.kind==='glass'||h.kind==='packing').map(h=>({...h,hp:0}));
  commit(room,state,hits);
}
