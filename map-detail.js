import {devourableProp,devourablePropId,freshVehicle,vehicleDamageId} from './object-catalog.js';
// World-space authored details derived from the same rectangular surfaces as the map.
// Fragile props plus selected builder-authored timber cover.
const cache = new WeakMap(), binsCache=new WeakMap();
const angle = p => (Number(p.rot)||0)*Math.PI/180;
const point=(p,u,v)=>{const a=angle(p);return {x:p.x+u*Math.cos(a)-v*Math.sin(a),z:p.z+u*Math.sin(a)+v*Math.cos(a)}};
export function mapDetails(world) {
  if (cache.has(world)) return cache.get(world);
  const props=[], signs=[], fixtures=[], utilities=[];
  const sid=new Set();
  function sign(p,theme,index) {
    const bot=Number(p.minY??p.bottomY), top=Number(p.maxY??p.topY);
    if (!Number.isFinite(bot)||top-bot<1.4||Math.max(p.w||0,p.d||0)<2.4) return;
    const long=p.w>=p.d, width=long?p.w:p.d;
    const h=Math.min(.72,(top-bot)*.35), w=Math.min(2.4,width*.49,h*3.2);
    if(w<.9)return;
    const y=bot+Math.min((top-bot)*.58,1.65);
    if (y-h/2<world.terrainHeight(p.x,p.z)+.1) return;
    // Two exposed opposite faces. Offsets are local to the solid face.
    for(const side of [-1,1]){
      const loc=point(p,long?0:side*(p.w/2+.021),long?side*(p.d/2+.021):0);
      const yaw=-angle(p)+(long?(side===1?0:Math.PI):(side===1?Math.PI/2:-Math.PI/2));
      const key=[Math.round(loc.x*2),Math.round(loc.z*2),Math.round(y*2)].join(':');
      if(sid.has(key))continue; sid.add(key);
      signs.push({...loc,y,w,h,yaw,theme,index:index%6});
    }
  }
  const staticParts=world.STATIC_PARTS||[];
  // Use purpose-built facade pieces and selected exterior faces, not random floating clutter.
  const theme=world.TERRAIN_THEME||'highlands';
  for(const [i,p] of staticParts.entries()){
    const role=String(p.role||'');
    if(p.breakableId){
      props.push({id:p.breakableId,kind:'cover',appearance:p.role,x:p.x,z:p.z,y:(p.minY+p.maxY)/2,
        w:p.w,h:p.maxY-p.minY,d:p.d,yaw:-angle(p),hp:4});
      continue;
    }
    if(p.hideRender||p.type!=='box')continue;
    if(!p.edibleId&&((theme==='flat'&&['ochreWall','plasterWall'].includes(role)&&i%19===0)
       ||(['yard','rig','moon'].includes(theme)&&['checkpointBody','shed','barrier','habitatPanel','industrialPanel'].includes(role)&&i%2===0))){
      const h=p.maxY-p.minY, long=p.w>=p.d;
      if(h>2.1&&Math.max(p.w,p.d)>2.2){
        const loc=point(p,0+(long?Math.min(p.w*.27,.8):p.w/2+.075),long?p.d/2+.075:Math.min(p.d*.27,.8));
        utilities.push({...loc,y:p.maxY-.42,w:.44,h:.32,d:.13,yaw:-angle(p)+(long?0:Math.PI/2)});
      }
    }
    if(!p.edibleId&&(/^container/.test(role) || ['shed','checkpointBody','dumpsterBody','fuelTankCenter','tank','pipe','habitatPanel','industrialPanel'].includes(role) ||
       (['ochreWall','plasterWall','brokenWall','barrier'].includes(role)&&i%7===0)))
      sign(p,theme,i);
    if(!['crate','woodenCrate','supplyCase'].includes(role))continue;
    if(!p.supportTop||p.w<1.1||p.d<1.1||p.maxY-world.terrainHeight(p.x,p.z)>2.2)continue;
    // Small breakable packing box fastened to a corner; cannot interfere with traversal.
    const loc=point(p,p.w*.28,p.d*.26), size=Math.min(.62,p.w*.23,p.d*.23);
    props.push({id:'pack-'+i,kind:'packing',parentEdibleId:p.edibleId,...loc,y:p.maxY+size*.24,w:size,h:size*.48,d:size*.78,yaw:-angle(p),hp:2});
  }
  for(const [i,o] of (world.STATIC_BOXES||[]).entries()){
    if(!['stoneShelter','loadingShelter','serviceShelter','lunarHabitat'].includes(o.kind))continue;
    const long=o.w>=o.d, height=world.terrainHeight(o.x,o.z)+o.yOffset+o.h-.19;
    const a=angle(o),L=Math.max(o.w,o.d);
    for(const k of [-.27,.27]){
      const loc=point(o,long?L*k:0,long?0:L*k);
      fixtures.push({...loc,kind:'ceilingLight',y:world.terrainHeight(o.x,o.z)+o.yOffset+o.h-Math.min(.28,o.h*.10)-.035,w:.70,h:.07,d:.24,yaw:-a});
    }
    if(o.kind==='lunarHabitat'){
      const L=Math.max(o.w,o.d),W=Math.min(o.w,o.d),skin=Math.min(.32,W*.09),paneW=L*.44-Math.min(.55,L*.14);
      for(const side of [-1,1])for(const k of [-1,1]){
        const u=k*L*.22,v=side*(W-skin)/2,loc=point(o,long?u:v,long?v:u);
        props.push({id:'habitat-glass-'+o.id+'-'+side+'-'+k,kind:'glass',...loc,y:world.terrainHeight(o.x,o.z)+o.yOffset+o.h*.545,w:paneW,h:o.h*.35-.06,d:.035,yaw:-angle(o)+(long?0:Math.PI/2),hp:1});
      }
    }
    for(const side of [-1,1]){
      const loc=point(o,long?side*(o.w/2+.02):0,long?0:side*(o.d/2+.02));
      signs.push({...loc,y:height,w:Math.min(2.3,(long?o.d:o.w)*.65),h:.30,yaw:-angle(o)+(long?side*Math.PI/2:(side===1?0:Math.PI)),theme,index:i%6});
    }
  }
  for(const [i,p] of (world.BUILDING_PARTS||[]).entries()){
    if(p.role!=='wall'||i%9!==0)continue;
    sign(p,theme,i);
    const top=p.topY,bot=p.bottomY;
    if(top-bot<2.1||Math.max(p.w,p.d)<2.25)continue;
    const long=p.w>=p.d, side=1;
    const loc=point(p,long?Math.min(p.w*.28,1):side*(p.w/2+.075),long?side*(p.d/2+.075):Math.min(p.d*.28,1));
    const y=top-.32;
    if(y<world.terrainHeight(loc.x,loc.z)+1.8)continue;
    utilities.push({...loc,y,w:.46,h:.3,d:.13,yaw:-angle(p)+(long?0:Math.PI/2)});
  }
  for(const [i,p] of (world.BUILDING_WINDOW_PORTALS||[]).entries()){
    if(p.level>1||i%2!==0)continue;
    const w=p.width-.17,h=p.topY-p.bottomY-.18;
    if(w<.4||h<.4)continue;
    props.push({id:'pane-'+p.id,kind:'glass',x:p.cx,z:p.cz,y:(p.topY+p.bottomY)/2,w,h,d:.036,yaw:Math.atan2(p.nx,p.nz),hp:1});
  }
  // Additional small roof-mounted utility units on the actual existing sheds.
  for(const [i,p] of staticParts.entries()){
    if(!['shed','checkpointRoof'].includes(p.role)||p.type!=='box'||p.hideRender||p.w<2||p.d<2)continue;
    const loc=point(p,p.w*.22,-p.d*.22);
    fixtures.push({...loc,y:p.maxY+.19,w:.86,d:.68,h:.38,yaw:-angle(p)});
  }
  const vehicles=(world.STATIC_BOXES||[]).filter(freshVehicle).map(o=>({id:vehicleDamageId(o),edibleId:devourablePropId(o),kind:'vehicle',x:o.x,z:o.z,y:world.terrainHeight(o.x,o.z)+o.yOffset+o.h*.5,hp:4}));
  const result={vehicles,props:[...props.filter(p=>p.kind==='cover'),...props.filter(p=>p.kind!=='cover').slice(0,192)],signs:signs.slice(0,140),fixtures:fixtures.slice(0,48),utilities:utilities.slice(0,48)};cache.set(world,result);return result;
}
// Preserve canonical terrain/supports and remove only the explicitly tagged solid timber pieces.
// The input geometry remains immutable and shared between rooms.
export const isSolidDetailId=id=>id.startsWith('cover-')||id.startsWith('eat-');
export function geometryWithBrokenCover(base,state={}) {
  if(!Object.keys(state).some(id=>isSolidDetailId(id)&&state[id]===0))return base;
  const intact=p=>(!p.breakableId||state[p.breakableId]!==0)&&(!p.edibleId||state[p.edibleId]!==0);
  const edible=o=>!devourableProp(o)||state[devourablePropId(o)]!==0;
  return {...base,STATIC_BOXES:(base.STATIC_BOXES||[]).filter(edible),
    NATURAL_OBSTACLES:(base.NATURAL_OBSTACLES||[]).filter(intact),
    STATIC_PARTS:(base.STATIC_PARTS||[]).filter(p=>!p.edibleId||state[p.edibleId]!==0),
    STATIC_PLAYER_COLLIDERS:(base.STATIC_PLAYER_COLLIDERS||[]).filter(intact),
    NATURAL_PLAYER_COLLIDERS:(base.NATURAL_PLAYER_COLLIDERS||[]).filter(intact),
    STATIC_SUPPORTS:(base.STATIC_SUPPORTS||[]).filter(intact),
    NATURAL_SUPPORTS:(base.NATURAL_SUPPORTS||[]).filter(intact),
    WORLD_PLAYER_COLLIDERS:base.WORLD_PLAYER_COLLIDERS.filter(intact),
    STATIC_PROJECTILE_COLLIDERS:base.STATIC_PROJECTILE_COLLIDERS.filter(intact),
    worldSurfaceHeights:(x,z,r)=>base.worldSurfaceHeights(x,z,r,state),
    worldSupportHeight:(x,z,y,c,r)=>base.worldSupportHeight(x,z,y,c,r,state),
    worldStepUpHeight:(x,z,y,h,r)=>base.worldStepUpHeight(x,z,y,h,r,state)};
}
export function devourableDetails(world){
 const props=(world.STATIC_BOXES||[]).filter(devourableProp).map(o=>({id:devourablePropId(o),kind:'scenery',x:o.x,z:o.z,y:world.terrainHeight(o.x,o.z)+o.yOffset+o.h/2,r:Math.hypot(o.w,o.d)/2,coverId:['breakableCrate','breakableFence'].includes(o.kind)?'cover-'+o.id:null}));
 const natural=(world.NATURAL_OBSTACLES||[]).map(o=>({id:o.edibleId,kind:'scenery',x:o.x,z:o.z,y:world.naturalGroundBase(o.type,o.x,o.z,o.r)+o.h*.5,r:o.r}));
 return [...props,...natural].filter(p=>p.id);
}
export function detailIntersect(p,a,b,r=0) {
  const c=Math.cos(p.yaw),s=Math.sin(p.yaw);
  const loc=v=>{const x=v[0]-p.x,z=v[2]-p.z;return [x*c-z*s,v[1]-p.y,x*s+z*c]};
  const u=loc(a),v=loc(b),half=[p.w/2+r,p.h/2+r,p.d/2+r];
  let lo=0,hi=1;
  for(let i=0;i<3;i++){
    const d=v[i]-u[i];
    if(Math.abs(d)<1e-9){if(Math.abs(u[i])>half[i])return null;continue;}
    let t=(-half[i]-u[i])/d,q=(half[i]-u[i])/d;
    if(t>q)[t,q]=[q,t];
    lo=Math.max(lo,t);hi=Math.min(hi,q);
    if(hi<lo)return null;
  }
  return lo;
}
export function hitDetails(world,state,a,b,until=1,r=0,seen=new Set()) {
  const hits=[];
  let bins=binsCache.get(world);
  const cell=x=>Math.floor(x/8);
  if(!bins){
    bins=new Map();
    const details=mapDetails(world), vehicles=new Map(details.vehicles.map(p=>[p.edibleId,p]));
    const vehicleParts=(world.STATIC_PROJECTILE_COLLIDERS||[]).filter(p=>vehicles.has(p.edibleId)&&p.type==='box').map(p=>({...vehicles.get(p.edibleId),x:p.x,z:p.z,y:(p.minY+p.maxY)/2,w:p.w,h:p.maxY-p.minY,d:p.d,yaw:-angle(p),parentEdibleId:p.edibleId}));
    for(const p of [...details.props,...vehicleParts]){
      const r=Math.hypot(p.w,p.d)*.5;
      for(let x=cell(p.x-r);x<=cell(p.x+r);x++)for(let z=cell(p.z-r);z<=cell(p.z+r);z++){
        const key=x+','+z;if(!bins.has(key))bins.set(key,[]);bins.get(key).push(p);
      }
    }
    binsCache.set(world,bins);
  }
  for(let x=cell(Math.min(a[0],b[0])-r);x<=cell(Math.max(a[0],b[0])+r);x++)
  for(let z=cell(Math.min(a[2],b[2])-r);z<=cell(Math.max(a[2],b[2])+r);z++)
  for(const p of bins.get(x+','+z)||[]){
    if(state[p.id]===0||state[p.parentEdibleId]===0||seen.has(p.id))continue;
    // Broad phase before local slab clip.
    const margin=Math.hypot(p.w,p.d)*.5+r;
    if(p.x<Math.min(a[0],b[0])-margin||p.x>Math.max(a[0],b[0])+margin||
       p.z<Math.min(a[2],b[2])-margin||p.z>Math.max(a[2],b[2])+margin||
       p.y<Math.min(a[1],b[1])-p.h/2-r||p.y>Math.max(a[1],b[1])+p.h/2+r)continue;
    const t=detailIntersect(p,a,b,r);
    if(t!=null&&t<=until+1e-6){seen.add(p.id);const center=p.kind==='vehicle'?mapDetails(world).vehicles.find(v=>v.id===p.id):p;hits.push({id:p.id,hp:Math.max(0,(state[p.id]??p.hp)-1),t,kind:p.kind,x:center.x,y:center.y,z:center.z});}
  }
  return hits;
}
