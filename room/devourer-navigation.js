import {sweepHorizontalMovement} from '../movement-model.js';
// Use the existing character controller's sweep and slide behavior.
// Collision may remove motion into a surface; it never chooses a route or
// rotates the player toward an unrelated destination.
const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
export function advanceDevourer(effect,dt,distance,clear,slideAlongContact=null,blockedAt=null){
 const desired=effect.desiredHeading;
 effect.heading=wrap(desired);
 const dx=-Math.sin(desired)*distance,dz=-Math.cos(desired)*distance;
 const move=sweepHorizontalMovement({
  x:effect.x,y:effect.y||0,z:effect.z,dx,dz,grounded:false,
  arenaLimit:10000,stepDistance:.25,followDrop:0,
  blockedAt:blockedAt||((x,z)=>!clear(x,z)),slideAlongContact,
  // Contact sliding is handled by the same input-preserving sweep as a player.
 });
 effect.x=move.x;effect.z=move.z;
}
