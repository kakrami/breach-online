// Original industrial works: a closed factory hall, service court, sheltered
// loading bays and a traversable elevated gantry. No external asset dependency.
const P=[];
const put=(id,kind,x,z,w,d,h,yOffset=0,rot=0)=>P.push({id,kind,x,z,w,d,h,yOffset,rot,exactBase:true});
const wall=(id,x,z,w,d,h=5.6,y=0)=>put(id,'warehousePanel',x,z,w,d,h,y);
const frame=(id,x,z,w,d,h,y=0)=>put(id,'steelColumn',x,z,w,d,h,y);
const base=(id,x,z,w,d,h,y=0)=>put(id,'concretePanel',x,z,w,d,h,y);
// A connected footprint with real enclosure, rather than props scattered across a field.
for(const sign of [-1,1]){
  base('perimeter-side-'+sign,sign*44,0,1,86,4.8);
  base('perimeter-end-'+sign,0,sign*43,88,1,4.8);
}
// Main works: 30 x 25 m, through doors in the two short elevations and both long walls.
for(const sign of [-1,1]){
  for(const dx of [-1,1]) {
    wall('hall-end-'+sign+'-'+dx,dx*10,sign*12.5,10,.5);
    base('hall-end-plinth-'+sign+'-'+dx,dx*10,sign*12.5,10,.56,.65);
  }
  frame('hall-door-header-'+sign,0,sign*12.5,10,.5,1.2,4.4);
  for(const dz of [-1,1]){
    wall('hall-side-'+sign+'-'+dz,sign*15,dz*8.5,.5,8);
    base('hall-side-plinth-'+sign+'-'+dz,sign*15,dz*8.5,.56,8,.65);
  }
  frame('hall-side-header-'+sign,sign*15,0,.5,9,1.1,4.5);
  for(const z of [-12, -4.5,4.5,12]){
    frame('hall-post-'+sign+'-'+z,sign*14.5,z,.55,.55,5.6);
  }
}
// Ceiling slab drives the shared indoor lighting bake; a roof edge and visible framed underside.
put('hall-roof','ceilingSlab',0,0,31.2,26.1,.32,5.6);
for(const z of [-10,-5,0,5,10])frame('hall-crossbeam-'+z,0,z,30,.38,.44,5.12);
for(const x of [-13,13]){
  frame('hall-roof-edge-'+x,x,0,.40,26.3,.28,5.83);
  for(const z of [-8,0,8])put('hall-lamp-'+x+'-'+z,'wallLantern',x,z,.37,.37,.62,4.1);
}
// Gantry connects an east and west raised service landing. Clear passage under it.
put('gantry-deck','gratedDeck',0,0,20,4.2,.28,2.9);
for(const sign of [-1,1]){
  put('gantry-rail-'+sign,'metalParapet',0,sign*2,20,.2,1,3.18);
  for(const z of [-1.8,1.8])frame('gantry-upright-'+sign+'-'+z,sign*9.8,z,.45,.45,2.90);
  put('gantry-landing-'+sign,'gratedDeck',sign*12,0,4,5.6,.28,2.9);
  for(const z of [-sign*2.7])put('gantry-landing-rail-'+sign+'-'+z,'metalParapet',sign*12,z,4,.2,1,3.18);
}
const elevationObjects=[
  // At x ±12 the staircase joins a landing at z ±2.8.
  // A 2.25 m toe clearance provides a usable turn from the hall floor.
  {id:'west-gantry-stairs',kind:'stairs',x:-12,z:-6.4,w:3.5,d:7.2,rise:3.18,steps:15,rot:0},
  {id:'east-gantry-stairs',kind:'stairs',x:12,z:6.4,w:3.5,d:7.2,rise:3.18,steps:15,rot:180},
];
// Stair cheeks track the existing smooth support surface, with no open fall side.
for (const [label,x,z,rot] of [['west',-12,-6.4,0],['east',12,6.4,180]]) {
  for(const side of [-1,1])for(let i=0;i<15;i++){
    const t=(i+.5)/15, dz=(t-.5)*7.2*(rot? -1:1);
    put(label+'-stair-cheek-'+side+'-'+i,'steelColumn',x+side*1.89,z+dz,.22,7.2/15+.02,t*3.18+.88);
  }
}
// Outlying freight dispatch shed and covered service station.
put('dispatch','loadingShelter',-28,12,14,7,4.3);
put('service','serviceShelter',29,-12,14,7,4.3);
for(const [side,x,z] of [['west',-30,-25],['east',30,25]]){
  base(side+'-loading-dock',x,z,13,5,.65);
  put(side+'-roller-door','loadingDoor',x,z+2.7,8,.3,3.1,.65);
  wall(side+'-loading-back',x,z+2.9,13,.5,4.5);
  put(side+'-awning','ceilingSlab',x,z,13,7,.26,4.7);
  for(const dx of [-6,6])frame(side+'-awning-post-'+dx,x+dx,z-2.8,.40,.40,4.7);
  for(const dx of [-4,4])put(side+'-stock-'+dx,'supplyCase',x+dx,z,.95,1.1,.96,.65);
}
put('painted-transit-blue','openContainerBlue',-30,-7,11.8,3.2,2.85);
put('painted-transit-green','openContainerGreen',30,7,11.8,3.2,2.85);
const rows=z=>[-8,-4,0,4,8].flatMap(x=>[[x,z,0,z<0?180:0],[x,z+(z<0?3:-3),0,z<0?180:0]]);
export const FOUNDRY_MAP={
 schema:'breach-authored-map',schemaVersion:3,meta:{id:'foundry',name:'FOUNDRY'},theme:'yard',
 arenaLimit:45,minimapLimit:45,terrain:{preset:'flat'},
 roads:[{kind:'service',x:0,z:-31,w:82,d:7},{kind:'service',x:0,z:31,w:82,d:7},{kind:'alley',x:-22,z:0,w:67,d:4,rot:90},{kind:'alley',x:22,z:0,w:67,d:4,rot:90}],
 staticBoxes:P,buildings:[],elevationObjects,naturalObstacles:[],
 spawnSets:{blue:rows(-37),red:rows(37),ffa:[...rows(-37),...rows(37),[-32,0,0,90],[32,0,0,270],[0,-19,0,0],[0,19,0,180]]},
 combatFlowNodes:[{x:0,z:0,y:0},{x:-8,z:0,y:3.18},{x:8,z:0,y:3.18},{x:0,z:-18},{x:0,z:18},{x:-22,z:0},{x:22,z:0},{x:-22,z:-18},{x:22,z:18}],
};
