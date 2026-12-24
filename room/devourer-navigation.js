// A small, bounded local route planner for a surfaced fantasy creature.
// Called only when its normal movement encounters solid scenery.
const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
const bearing=(a,b)=>Math.atan2(a.x-b.x,a.z-b.z);
export function devourerSegmentClear(clear,a,b,spacing=1.25){
 const d=Math.hypot(b.x-a.x,b.z-a.z),n=Math.max(1,Math.ceil(d/spacing));
 for(let i=1;i<=n;i++){const t=i/n;if(!clear(a.x+(b.x-a.x)*t,a.z+(b.z-a.z)*t))return false;}
 return true;
}
export function planDevourerDetour(clear,origin,heading){
 const step=2.25,r=18,stride=2*r+1,center=r*stride+r;
 const seen=new Map([[center,{x:origin.x,z:origin.z,i:0,j:0,parent:-1,cost:0}]]),queue=[center];
 const dx=-Math.sin(heading),dz=-Math.cos(heading);
 let best=center,score=-Infinity;
 const directions=[[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];
 for(let head=0;head<queue.length;head++){
  const key=queue[head],a=seen.get(key),vx=a.x-origin.x,vz=a.z-origin.z;
  const forward=vx*dx+vz*dz,lateral=Math.abs(vx*dz-vz*dx);
  // Favor sustained forward progress rather than the closest possible sideways step.
  const value=forward-.18*lateral-.10*a.cost;
  if(key!==center&&value>score){best=key;score=value;}
  for(const [di,dj] of directions){
   const i=a.i+di,j=a.j+dj;if(Math.abs(i)>r||Math.abs(j)>r)continue;
   const k=(i+r)*stride+j+r;if(seen.has(k))continue;
   const b={x:origin.x+i*step,z:origin.z+j*step,i,j,parent:key,cost:a.cost+Math.hypot(di,dj)*step};
   if(!devourerSegmentClear(clear,a,b))continue;
   seen.set(k,b);queue.push(k);
  }
 }
 if(best===center)return [];
 let path=[];for(let k=best;k!==center;k=seen.get(k).parent)path.unshift(seen.get(k));
 // Shorten the grid path using direct, collision-swept segments.
 const simplified=[];let a=origin;
 for(let i=0;i<path.length;){
  let j=path.length-1;while(j>i&&!devourerSegmentClear(clear,a,path[j]))j--;
  simplified.push({x:path[j].x,z:path[j].z});a=path[j];i=j+1;
 }
 return simplified;
}
export function advanceDevourer(effect,dt,distance,clear,now){
 const desired=effect.desiredHeading,origin={x:effect.x,z:effect.z};
 let route=effect.detour;
 if(route&&Math.abs(wrap(route.heading-desired))>.95){route=effect.detour=null;effect.detourRetryAt=0;}
 if(route){
  while(route.points.length&&Math.hypot(route.points[0].x-origin.x,route.points[0].z-origin.z)<.15)route.points.shift();
  if(!route.points.length||!devourerSegmentClear(clear,origin,route.points[0]))route=effect.detour=null;
 }
 // Probe ahead to begin steering before bumping into the wall.
 const ahead={x:origin.x-Math.sin(desired)*Math.max(distance,8),z:origin.z-Math.cos(desired)*Math.max(distance,8)};
 if(!route&&!devourerSegmentClear(clear,origin,ahead)&&now>=(effect.detourRetryAt||0)){
  const points=planDevourerDetour(clear,origin,desired);
  effect.detourRetryAt=now+650;
  if(points.length)route=effect.detour={heading:desired,points};
 }
 const target=route?.points[0],wanted=target?bearing(origin,target):desired;
 const error=wrap(wanted-effect.heading),turn=Math.max(-dt*5.8,Math.min(dt*5.8,error));
 const h=wrap(effect.heading+turn);effect.heading=h;
 // Turn in place if necessary instead of moving backward or cutting a corner.
 if(Math.abs(wrap(wanted-h))>(route?.points.length ? .12 : .50))return;
 const travel=target?Math.min(distance,Math.hypot(target.x-origin.x,target.z-origin.z)):distance;
 const end={x:origin.x-Math.sin(h)*travel,z:origin.z-Math.cos(h)*travel};
 if(devourerSegmentClear(clear,origin,end)){effect.x=end.x;effect.z=end.z;return;}
 // A turn can graze a corner even with a valid route; advance by a safe fraction.
 for(const q of [.65,.4,.2]){
   const near={x:origin.x+(end.x-origin.x)*q,z:origin.z+(end.z-origin.z)*q};
   if(devourerSegmentClear(clear,origin,near)){effect.x=near.x;effect.z=near.z;return;}
 }
 effect.detour=null;
 // If a new obstacle appears, replan promptly; avoid searching every server tick.
 effect.detourRetryAt=Math.min(effect.detourRetryAt||0,now+120);
}
