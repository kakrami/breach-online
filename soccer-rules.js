import {actorScale} from './actor-rules.js';
// Breach's fictional arcade ball. Both styles are mutually exclusive.
export const SOCCER_STYLES=Object.freeze({
  messiFoot:Object.freeze({range:24,speed:36,recovery:1900,corner:3.8,lockAngle:23,breakCover:false}),
  cristianoFoot:Object.freeze({range:55,speed:60,recovery:2100,corner:0,lockAngle:15,breakCover:true}),
});
const DEFAULT_STYLE=Object.freeze({range:24,speed:34,recovery:1900,corner:0,lockAngle:15,breakCover:false});
export const soccerStyle=(attachments={})=>SOCCER_STYLES[attachments.foot]||DEFAULT_STYLE;
const sub=(a,b)=>[a[0]-b[0],a[1]-b[1],a[2]-b[2]],len=v=>Math.hypot(...v),dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const clear=(collision,a,b,style)=>style.breakCover && collision.segmentFirstSolidSoccerT
  ?collision.segmentFirstSolidSoccerT(...a,...b,.14)==null
  :collision.segmentFirstWorldHitT(...a,...b,.14)==null;
export function soccerPath(origin,target,collision,style) {
  if(clear(collision,origin,target,style))return [target];
  if(!style.corner)return null;
  const d=sub(target,origin),h=Math.hypot(d[0],d[2]);if(h<.5)return null;
  const right=[-d[2]/h,0,d[0]/h];
  // An edge peek is only legal if the entire curved arcade path clears geometry.
  // Limited lateral displacement prevents seeing or hitting deep behind walls.
  for(const offset of [...new Set([.8,1.4,2.0,2.6,3.2,style.corner].filter(v=>v<=style.corner))])for(const sign of [-1,1]){
    const points=[];
    for(let i=1;i<=12;i++){
      const t=i/12, bend=Math.sin(t*Math.PI)*offset*sign;
      points.push(origin.map((v,j)=>v+d[j]*t+right[j]*bend));
    }
    if(points.every((p,i)=>clear(collision,i?points[i-1]:origin,p,style)))return points;
  }
  return null;
}
export function soccerActorPoint(a) {
  return [a.x,a.y+1.66*(a.crouched?.65:1)*actorScale(a),a.z];
}
// The arcade ball keeps its original lock. Preserve its planned curve until
// it can reach the moving target along a clear final segment.
export function soccerRefreshPath(position,path,actor,collision,style,origin=position) {
  if(!actor||actor.hp<=0||actor.replaced||!path?.length)return path;
  const target=soccerActorPoint(actor);
  if(len(sub(target,origin))>style.range)return path;
  if(path.length===1&&clear(collision,position,target,style))return [target];
  if(path.length>1&&clear(collision,path[path.length-2],target,style))
    return [...path.slice(0,-1),target];
  return path;
}
export function soccerTarget(origin,direction,actors,collision,style) {
  const candidates=[];
  for(const a of actors){
    if(a.hp<=0||a.replaced)continue;
    const target=soccerActorPoint(a), d=sub(target,origin),distance=len(d);
    if(distance>style.range||distance<.15)continue;
    const facing=dot(direction,d)/distance;
    if(facing<Math.cos(style.lockAngle*Math.PI/180))continue;
    candidates.push({actor:a,target,distance,facing});
  }
  candidates.sort((a,b)=>b.facing-a.facing||a.distance-b.distance);
  for(const c of candidates){
    const path=soccerPath(origin,c.target,collision,style);
    if(path)return {...c,path,hidden:collision.segmentFirstWorldHitT(...origin,...c.target,.02)!=null};
  }
  return null;
}
export function soccerDirection(position,path,speed) {
  if(!path?.length)return null;
  const d=sub(path[0],position),l=len(d);return l>1e-6?{velocity:d.map(v=>v/l*speed),distance:l}:null;
}

export function soccerLockRadius(height,fov,style){return (height*.5)*Math.tan(style.lockAngle*Math.PI/180)/Math.tan((Number(fov)||70)*Math.PI/360);}
