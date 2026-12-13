import { PLAYER_HEIGHT } from '../world-geometry.js';
import { weaponHeatAfterDelay, weaponHeatAfterShot, CROUCH_HEIGHT } from '../game-config.js';
import * as HighlandsServerCollision from '../server-collision.js';
import { MAX_LAG_COMPENSATION_MS, MAX_CLIENT_COMBAT_CLOCK_LEAD_MS } from './limits.js';
export function round3(value) {
  return Math.round(value * 1000) / 1000;
}
export function finiteNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}
export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}
export function activeFlashPower(player, now = Date.now()) {
  const until = finiteNumber(player?.flashUntil, 0);
  if (until <= now) return 0;
  const duration = Math.max(1, finiteNumber(player?.flashDurationMs, until - now));
  const remaining = clamp((until - now) / duration, 0, 1);
  return clamp(finiteNumber(player?.flashPower, 0), 0, 1) * remaining;
}
export function spreadShotAngles(yaw, pitch, radius) {
  if (!(radius > 0))
    return {
      yaw,
      pitch,
    };
  const distance = Math.sqrt(Math.random()) * radius;
  const angle = Math.random() * Math.PI * 2;
  const pitchOffset = Math.sin(angle) * distance;
  const yawScale = Math.max(0.32, Math.cos(pitch));
  return {
    yaw: yaw + (Math.cos(angle) * distance) / yawScale,
    pitch: clamp(pitch + pitchOffset, -1.4, 1.4),
  };
}
export function shotgunPelletAngles(yaw, pitch, radius, index, pellets, rotation = 0) {
  if (index <= 0 || !(radius > 0) || pellets <= 1)
    return {
      yaw,
      pitch,
    };
  // Stable center-weighted pattern: one guaranteed center pellet, three inner
  // pellets, then the remaining pellets on an outer ring. A random rotation
  // keeps successive blasts organic without letting RNG decide whether a
  // perfectly centered close-range pump shot registers enough pellets to kill.
  const innerCount = Math.min(3, Math.max(0, pellets - 1)),
    outerCount = Math.max(1, pellets - 1 - innerCount);
  let radial, angle;
  if (index <= innerCount) {
    radial = 0.34 * radius;
    angle = rotation + (index - 1) * ((Math.PI * 2) / innerCount);
  } else {
    const outerIndex = index - innerCount - 1;
    radial = 0.72 * radius;
    angle = rotation + Math.PI / 4 + outerIndex * ((Math.PI * 2) / outerCount);
  }
  const yawScale = Math.max(0.32, Math.cos(pitch));
  return {
    yaw: yaw + (Math.cos(angle) * radial) / yawScale,
    pitch: clamp(pitch + Math.sin(angle) * radial, -1.4, 1.4),
  };
}
export function sanitizeCombatTimestamp(value, now) {
  return clamp(finiteNumber(value, now), now - MAX_LAG_COMPENSATION_MS, now + MAX_CLIENT_COMBAT_CLOCK_LEAD_MS);
}
export function normalizeAngle(value) {
  let angle = Number(value) || 0;
  while (angle > Math.PI) angle -= Math.PI * 2;
  while (angle < -Math.PI) angle += Math.PI * 2;
  return angle;
}
export function safeShotAim(me, payload) {
  // Movement/body state and combat aim are deliberately separate. The client
  // sends its exact camera/recoil ray with the fire request; sanitise it here
  // without feeding recoil back into the movement state machine. This keeps
  // bullets aligned with the visible sight while preserving stable movement.
  const baseYaw = finiteNumber(me.yaw, 0),
    basePitch = clamp(finiteNumber(me.pitch, 0), -1.4, 1.4);
  return {
    yaw: normalizeAngle(finiteNumber(payload.yaw, baseYaw)),
    pitch: clamp(finiteNumber(payload.pitch, basePitch), -1.4, 1.4),
  };
}
export function shotVector(yaw, pitch) {
  const cp = Math.cos(pitch);
  return {
    x: -Math.sin(yaw) * cp,
    y: Math.sin(pitch),
    z: -Math.cos(yaw) * cp,
  };
}
export function shotLaunchPose(
  me,
  yaw,
  pitch,
  crouched = false,
  weapon = 'pistol',
  segmentFirstWorldHitTFn = HighlandsServerCollision.segmentFirstWorldHitT,
  projectileRadius = 0,
) {
  const dir = shotVector(yaw, pitch),
    eyeHeight = crouched ? CROUCH_HEIGHT : PLAYER_HEIGHT,
    eye = {
      x: me.x,
      y: me.y + eyeHeight,
      z: me.z,
    },
    ballistic = {
      x: eye.x + dir.x * 0.18,
      y: eye.y + dir.y * 0.18,
      z: eye.z + dir.z * 0.18,
    };
  // Hitscan/small-arms fire remains reticle-authoritative. Launchers instead
  // originate at the physical tube/barrel and converge toward the reticle ray.
  // This preserves center-screen intent at range while nearby cover can block
  // the actual projectile body before it clears the weapon.
  if (weapon !== 'grenadeLauncher' && weapon !== 'rpg')
    return {
      x: ballistic.x,
      y: ballistic.y,
      z: ballistic.z,
      dx: dir.x,
      dy: dir.y,
      dz: dir.z,
      muzzleBlocked: false,
    };
  const r = Math.max(0, finiteNumber(projectileRadius, 0)),
    right = {
      x: Math.cos(yaw),
      z: -Math.sin(yaw),
    },
    forward = {
      x: -Math.sin(yaw),
      z: -Math.cos(yaw),
    },
    rpg = weapon === 'rpg',
    side = rpg ? 0.2 : 0.23,
    forwardOffset = rpg ? 0.58 : 0.47,
    down = rpg ? 0.14 : 0.2;
  const muzzle = {
      x: me.x + right.x * side + forward.x * forwardOffset,
      y: eye.y - down,
      z: me.z + right.z * side + forward.z * forwardOffset,
    },
    far = {
      x: eye.x + dir.x * 120,
      y: eye.y + dir.y * 120,
      z: eye.z + dir.z * 120,
    };
  const eyeHit = segmentFirstWorldHitTFn(eye.x, eye.y, eye.z, far.x, far.y, far.z, 0),
    aimT = eyeHit == null ? 1 : Math.max(0.002, eyeHit),
    aim = {
      x: eye.x + (far.x - eye.x) * aimT,
      y: eye.y + (far.y - eye.y) * aimT,
      z: eye.z + (far.z - eye.z) * aimT,
    };
  let dx = aim.x - muzzle.x,
    dy = aim.y - muzzle.y,
    dz = aim.z - muzzle.z,
    len = Math.hypot(dx, dy, dz);
  if (len < 0.001) {
    dx = dir.x;
    dy = dir.y;
    dz = dir.z;
    len = 1;
  }
  dx /= len;
  dy /= len;
  dz /= len;
  const clear = {
      x: muzzle.x + dx * 0.42,
      y: muzzle.y + dy * 0.42,
      z: muzzle.z + dz * 0.42,
    },
    blocked = segmentFirstWorldHitTFn(muzzle.x, muzzle.y, muzzle.z, clear.x, clear.y, clear.z, r) != null;
  return {
    x: muzzle.x,
    y: muzzle.y,
    z: muzzle.z,
    dx,
    dy,
    dz,
    muzzleBlocked: blocked,
  };
}
export function decayedFireHeat(me, weapon, now) {
  const heats = me.fireHeat && typeof me.fireHeat === 'object' ? me.fireHeat : {},
    times = me.fireHeatAt && typeof me.fireHeatAt === 'object' ? me.fireHeatAt : {},
    last = Math.max(0, finiteNumber(times[weapon], 0));
  return weaponHeatAfterDelay(weapon, finiteNumber(heats[weapon], 0), last ? now - last : 0);
}
export function storeFireHeat(me, weapon, now, preShotHeat) {
  me.fireHeat = {
    ...(me.fireHeat && typeof me.fireHeat === 'object' ? me.fireHeat : {}),
    [weapon]: weaponHeatAfterShot(weapon, preShotHeat),
  };
  me.fireHeatAt = {
    ...(me.fireHeatAt && typeof me.fireHeatAt === 'object' ? me.fireHeatAt : {}),
    [weapon]: now,
  };
}
