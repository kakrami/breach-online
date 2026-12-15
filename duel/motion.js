import { floorAt, LIMIT, RADIUS } from '../duel/arena.js';
export const HZ = 60,
  STEP = 1 / HZ,
  MAX_FRAME_STEPS = 6,
  // 300 ms round trip + two 50 ms snapshots + a 100 ms catch-up frame.
  MAX_PENDING = HZ / 2,
  // Keep the room's catch-up and airborne-silence rules independent of latency.
  INPUT_GRACE = 15;
export const STEP_HEIGHT = 0.5;
export const WALK_SPEED = 4.6,
  SPRINT_SPEED = 8.4;
const JUMP_BUFFER = 6,
  LEDGE_GRACE = 5;
export const neutral = { x: 0, z: 0, jump: false, sprint: false, pulse: false };
export function spawn(slot) {
  return {
    x: 0,
    y: 0,
    z: slot ? -12 : 12,
    yaw: slot ? Math.PI : 0,
    pitch: -0.03,
    vy: 0,
    grounded: true,
    jumpHeld: false,
    jumpBuffer: 0,
    ledgeGrace: 0,
  };
}
const GRAVITY = 23;
const JUMP_SPEED = Math.sqrt(2 * GRAVITY * 1.6);
const edge = LIMIT - RADIUS;
const confine = (x) => Math.max(-edge, Math.min(edge, x));

// Move against the same block footprint used for support. A sprint tick
// spans at most 14 cm. Split it to keep corner checks within 12 cm.
function sweep(x, y, z, dx, dz, supported) {
  const count = Math.max(1, Math.ceil(Math.hypot(dx, dz) / 0.12));
  const sx = dx / count,
    sz = dz / count;
  function tryMove(nx, nz) {
    const floor = floorAt(nx, nz);
    if (floor > y + (supported ? STEP_HEIGHT : 0) + 0.0001) return false;
    if (supported && y - floor > STEP_HEIGHT) supported = false;
    if (supported) y = floor;
    x = nx;
    z = nz;
    return true;
  }
  for (let i = 0; i < count; i++) {
    const nx = confine(x + sx),
      nz = confine(z + sz);
    if (tryMove(nx, nz)) continue;
    // Slide along the dominant axis first when a corner blocks the diagonal.
    if (Math.abs(sx) >= Math.abs(sz)) {
      if (sx) tryMove(nx, z);
      if (sz) tryMove(x, nz);
    } else {
      if (sz) tryMove(x, nz);
      if (sx) tryMove(nx, z);
    }
  }
  return { x, y, z };
}

// Both processes run exactly one step per command. No browser or wall clock reads.
export function move(p, input) {
  const { x, z, yaw = p.yaw, pitch = p.pitch } = input;
  const speed = (input.sprint ? SPRINT_SPEED : WALK_SPEED) / Math.max(1, Math.hypot(x, z));
  const sin = Math.sin(yaw),
    cos = Math.cos(yaw);
  // Store the grace periods in simulation ticks so reconciliation replays
  // the same jump on the server and client. Holding a button never re-arms it.
  const pressed = input.jump && !p.jumpHeld;
  const jump = (pressed || p.jumpBuffer > 0) && (p.grounded || p.ledgeGrace > 0);
  const vy = jump ? JUMP_SPEED : p.vy;
  const height = p.y + vy * STEP - 0.5 * GRAVITY * STEP * STEP;
  const velocity = vy - GRAVITY * STEP;
  const step = sweep(
    p.x,
    Math.max(floorAt(p.x, p.z), height),
    p.z,
    (x * cos - z * sin) * speed * STEP,
    (-x * sin - z * cos) * speed * STEP,
    p.grounded && !jump,
  );
  const floor = floorAt(step.x, step.z);
  const grounded = step.y <= floor + 0.0001 && velocity <= 0;
  return {
    x: step.x,
    y: grounded ? floor : step.y,
    z: step.z,
    yaw,
    pitch,
    vy: grounded ? 0 : velocity,
    grounded,
    jumpHeld: input.jump,
    jumpBuffer: jump ? 0 : pressed ? JUMP_BUFFER : Math.max(0, (p.jumpBuffer ?? 0) - 1),
    ledgeGrace: grounded || jump ? 0 : p.grounded ? LEDGE_GRACE : Math.max(0, (p.ledgeGrace ?? 0) - 1),
  };
}
// Gravity can finish an existing jump without granting input or another press.
export function coast(p, ticks = 1) {
  for (let step = 0; step < ticks && !p.grounded; step++) p = move(p, { ...neutral, jump: p.jumpHeld });
  return p;
}
export function validInput(c) {
  return (
    c &&
    Number.isSafeInteger(c.seq) &&
    c.seq > 0 &&
    (c.idle === undefined || (Number.isSafeInteger(c.idle) && c.idle >= 0)) &&
    [c.x, c.z, c.yaw, c.pitch].every(Number.isFinite) &&
    Math.abs(c.x) <= 1 &&
    Math.abs(c.z) <= 1 &&
    Math.abs(c.yaw) <= Math.PI + 0.0001 &&
    Math.abs(c.pitch) <= 1.4 &&
    [c.jump, c.sprint, c.pulse].every((k) => typeof k === 'boolean')
  );
}
export function fixedClock(tick, onGap) {
  let previous,
    remainder = 0;
  return (now) => {
    if (previous !== undefined) {
      const elapsed = Math.max(0, (now - previous) / 1000);
      // A blocked tab cannot generate a backlog of movement. Online gravity
      // still has to account for time beyond the six-command catch-up limit.
      if (onGap) {
        remainder += elapsed;
        const lost = Math.max(0, Math.floor(remainder * HZ + 1e-9) - MAX_FRAME_STEPS);
        if (lost) {
          onGap(lost);
          remainder -= lost * STEP;
        }
      } else remainder += Math.min(MAX_FRAME_STEPS * STEP, elapsed);
    }
    previous = now;
    while (remainder + 1e-10 >= STEP) {
      tick();
      remainder -= STEP;
    }
  };
}
