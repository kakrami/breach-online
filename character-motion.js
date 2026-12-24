import { MOVEMENT_FEEL, GROUND_FOLLOW_DROP, CROUCH_HEIGHT } from './game-config.js';
import { advanceKnockback, advanceVerticalMotion, sweepHorizontalMovement } from './movement-model.js';

export const STEP = 1 / 60;
export const MAX_BATCH = 10;
export const SLIDE = 1,
  CROUCH = 2,
  BRAKE = 4;
export const MAX_PENDING = 60;

// One clock for the playable character. There is no simulation debt after suspension.
export function movementClock() {
  let remainder = 0;
  return {
    reset() {
      remainder = 0;
    },
    advance(elapsed, tick) {
      remainder += Math.min(6 * STEP, Math.max(0, elapsed));
      while (remainder >= STEP - 1e-10) {
        remainder -= STEP;
        tick(STEP);
      }
    },
  };
}

// Integrate the acceleration ramp, then cruise at the requested velocity
// for the rest of the step. Using the final velocity throughout the step
// makes stopping distance depend on the display refresh rate.
export function groundStep(vx, vz, tx, tz, acceleration, dt) {
  const ax = tx - vx,
    az = tz - vz;
  const duration = Math.hypot(ax, az) / acceleration;
  const ramp = Math.min(dt, duration);
  const fraction = duration > 0 ? ramp / duration : 1;
  const x = vx + ax * fraction,
    z = vz + az * fraction;
  return { x, z, dx: x * dt - (x - vx) * ramp * 0.5, dz: z * dt - (z - vz) * ramp * 0.5 };
}

// The wire carries a requested horizontal velocity, stance and an input attenuation.
// Never use the reported destination to move the authoritative capsule.
export function checkedDrive(raw, maxSpeed, canSlide, forceCrouch) {
  if (!Array.isArray(raw) || raw.length !== 4 || !raw.every(Number.isFinite)) return null;
  const [x, z, flags, travel] = raw;
  const factor = Math.min(1, maxSpeed / (Math.hypot(x, z) || 1));
  const allowed = CROUCH | BRAKE | (canSlide ? SLIDE : 0);
  return [
    x * factor,
    z * factor,
    (flags & allowed) | (forceCrouch ? CROUCH : 0),
    Math.max(0, Math.min(1, travel)),
  ];
}

export function motionSpace(geometry, collision, actorBlocks) {
  return {
    geometry,
    collision,
    actorBlocks,
    sweep(p, dx, dz, height, crouched) {
      const radius = geometry.PLAYER_RADIUS;
      return sweepHorizontalMovement({
        x: p.x,
        y: p.y,
        z: p.z,
        dx,
        dz,
        grounded: p.grounded,
        arenaLimit: geometry.ARENA_LIMIT,
        followDrop: geometry.AUTHORED_HEIGHTFIELD?.size > 129 ? geometry.MAX_STEP_HEIGHT : GROUND_FOLLOW_DROP,
        maxStepHeight: geometry.MAX_STEP_HEIGHT,
        supportHeight: (x, z, y) => collision.worldFootingHeight(x, z, y, y, crouched),
        stepUpHeight: (x, z, y, step) => geometry.worldStepUpHeight(x, z, y, step, radius),
        slideAlongContact:typeof collision.slideAlongContact==='function'?(x,z,y,dx,dz,targetY)=>collision.slideAlongContact(x,z,y,dx,dz,height,radius,false,targetY):null,
        blockedAt: (x, z, y, fromX, fromZ, fromY) =>
          collision.worldMoveBlockedAt(x, z, y, fromX, fromZ, height, radius, fromY) ||
          actorBlocks(x, z, y, fromX, fromZ, height),
      });
    },
  };
}

// Pure with respect to game state. The renderer, sound and network never run in replay.
export function stepCharacter(p, drive, rules, space, dt = STEP) {
  const [tx, tz, flags, travel] = drive;
  const crouched = !!(flags & CROUCH),
    sliding = !!(flags & SLIDE);
  const height = crouched ? CROUCH_HEIGHT : space.geometry.PLAYER_HEIGHT;
  const moving = Math.hypot(tx, tz) > 0.04 * rules.runSpeed;
  let vx = p.vx,
    vz = p.vz,
    ground;
  if (sliding) {
    vx = tx;
    vz = tz;
  } else if (p.grounded) {
    const accel =
      flags & BRAKE
        ? MOVEMENT_FEEL.groundBraking * 1.45
        : moving
          ? MOVEMENT_FEEL.groundAcceleration
          : MOVEMENT_FEEL.groundBraking;
    ground = groundStep(vx, vz, tx, tz, accel, dt);
    vx = ground.x;
    vz = ground.z;
  } else if (moving) {
    const change = Math.hypot(tx - vx, tz - vz);
    const weight = Math.min(1, (MOVEMENT_FEEL.airAcceleration * dt) / (change || 1));
    vx += (tx - vx) * weight;
    vz += (tz - vz) * weight;
    const scale = Math.min(1, rules.runSpeed / (Math.hypot(vx, vz) || 1));
    vx *= scale;
    vz *= scale;
  }
  const knock = advanceKnockback(p.kx, p.kz, dt);
  const dx = (ground?.dx ?? vx * dt) * travel + knock.dx;
  const dz = (ground?.dz ?? vz * dt) * travel + knock.dz;
  const walk = space.sweep(p, dx, dz, height, crouched);
  let { x, y, z } = walk;
  if (ground && walk.blocked) {
    if (Math.abs(x - p.x) < 1e-6 && Math.abs(dx) > 1e-5) vx = 0;
    if (Math.abs(z - p.z) < 1e-6 && Math.abs(dz) > 1e-5) vz = 0;
  }
  const vertical = advanceVerticalMotion(y, p.vy, rules.gravity, dt);
  const ceiling = (space.collision.resolveCeilingCollision || space.geometry.resolveCeilingCollision)(
    y, vertical.y, x, z, height, space.geometry.PLAYER_RADIUS,
  );
  let vy = ceiling.hit && vertical.velocity > 0 ? 0 : vertical.velocity;
  const floor = space.collision.worldFootingHeight(x, z, ceiling.y, y, crouched);
  y = ceiling.y;
  const grounded = vy <= 0 && (y <= floor + 1e-7 || (walk.grounded && y < floor + 0.3));
  const landing = grounded && !walk.grounded ? -vy : 0;
  if (grounded) {
    y = floor;
    vy = 0;
    const exit = space.collision.recoverBoxOverlap(x, y, z, height);
    if (exit && !space.actorBlocks(exit.x, exit.z, exit.y, x, z, height)) ({ x, y, z } = exit);
  }
  return {
    x,
    y,
    z,
    vx,
    vz,
    vy,
    grounded,
    kx: knock.xVelocity,
    kz: knock.zVelocity,
    blocked: walk.blocked,
    landing,
    ceiling: ceiling.hit,
  };
}
