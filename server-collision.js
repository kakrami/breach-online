import * as world from './world-geometry.js';
import { createAuthoredServerCollision } from './authored-server-collision.js';
export const {
  projectileSegmentHitZone,
  segmentFirstObstacleT,
  segmentFirstWorldHitT,
  segmentFirstArcadeCoverHit,
  segmentFirstWorldOcclusionT,
  blastHasLineOfSight,
  vehicleEffectVisible,
  segmentHitsObstacle,
  actorHasLineOfSight,
} = createAuthoredServerCollision(world);
