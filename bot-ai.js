import { weaponFamily, WEAPON_VARIANTS } from './game-config.js';
const TAU = Math.PI * 2;
const finite = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);
const clamp = (v, min, max) => Math.max(min, Math.min(max, v));

export const BOT_WEAPONS = Object.freeze([
  'assault',
  'ump',
  'machineGun',
  'shotgun',
  'semiShotgun',
  'battleRifle',
  'sniper',
  ...Object.keys(WEAPON_VARIANTS).filter(id => WEAPON_VARIANTS[id].family !== 'pistol'),
]);

export const BOT_DIFFICULTIES = Object.freeze({
  easy: Object.freeze({
    moveRun: 0.45,
    moveWalk: 0.57,
    strafe: 0.0,
    range: 19,
    awarenessRange: 32,
    awarenessFacing: 0.17, // About a 160-degree field of view.
    awarenessNear: 5,
    targetMemoryMs: 900,
    equipmentEnabled: false,
    closeBurstBonus: false,
    shotScatterDeg: 20,
    singleShotPause: true,
    infectionClawMs: 1800,
    waveSpeedScale: 0.8,
    waveDamageScale: 0.65,
    waveDelayScale: 1.6,
    fireScale: 1.6,
    reactionBase: 1000,
    reactionJitter: 500,
    aimTurnDegPerSec: 75,
    aimNoiseDeg: 5.5,
    aimToleranceDeg: 9.0,
    burstMin: 1,
    burstMax: 2,
    burstPauseMin: 1300,
    burstPauseMax: 1800,
    equipmentMinMs: 18000,
    equipmentMaxMs: 26000,
  }),
  normal: Object.freeze({
    moveRun: 0.76,
    moveWalk: 0.9,
    strafe: 0.42,
    range: 30,
    fireScale: 1.0,
    reactionBase: 185,
    reactionJitter: 150,
    aimTurnDegPerSec: 225,
    aimNoiseDeg: 1.05,
    aimToleranceDeg: 3.0,
    burstMin: 3,
    burstMax: 6,
    burstPauseMin: 190,
    burstPauseMax: 380,
    equipmentMinMs: 13500,
    equipmentMaxMs: 21000,
  }),
  hard: Object.freeze({
    moveRun: 0.96,
    moveWalk: 1,
    strafe: 0.72,
    range: 38,
    fireScale: 1,
    reactionBase: 92,
    reactionJitter: 75,
    aimTurnDegPerSec: 325,
    aimNoiseDeg: 0.55,
    aimToleranceDeg: 1.8,
    burstMin: 4,
    burstMax: 8,
    burstPauseMin: 130,
    burstPauseMax: 280,
    equipmentMinMs: 11000,
    equipmentMaxMs: 18000,
  }),
  elite: Object.freeze({
    moveRun: 1,
    moveWalk: 1,
    strafe: 0.92,
    range: 46,
    fireScale: 1,
    reactionBase: 58,
    reactionJitter: 42,
    aimTurnDegPerSec: 430,
    aimNoiseDeg: 0.3,
    aimToleranceDeg: 1.15,
    burstMin: 5,
    burstMax: 10,
    burstPauseMin: 95,
    burstPauseMax: 220,
    equipmentMinMs: 9000,
    equipmentMaxMs: 15500,
  }),
});

export function safeBotDifficulty(value) {
  const key = String(value || 'normal').toLowerCase();
  return Object.prototype.hasOwnProperty.call(BOT_DIFFICULTIES, key) ? key : 'normal';
}
export function normalizeAngle(value) {
  let angle = finite(value, 0);
  while (angle > Math.PI) angle -= TAU;
  while (angle < -Math.PI) angle += TAU;
  return angle;
}
export function approachAngle(current, target, maxStep) {
  const delta = normalizeAngle(finite(target) - finite(current));
  return normalizeAngle(finite(current) + clamp(delta, -Math.abs(maxStep), Math.abs(maxStep)));
}
export function approachValue(current, target, maxStep) {
  const delta = finite(target) - finite(current);
  return finite(current) + clamp(delta, -Math.abs(maxStep), Math.abs(maxStep));
}

export function botWeaponRole(weapon, profile) {
  const p = profile || BOT_DIFFICULTIES.normal,
    range = Math.max(8, finite(p.range, 30));
  const role = (() => {
    switch (weaponFamily(weapon)) {
      case 'ump':
        return { preferred: 7, engage: Math.min(32, range * 1.06), adsMin: 6, retreatBelow: 2.8 };
      case 'machineGun':
        return { preferred: 14, engage: Math.max(32, range * 1.12), adsMin: 9, retreatBelow: 7.5 };
      case 'shotgun':
        return { preferred: 4.5, engage: Math.min(18, range), adsMin: 6.5, retreatBelow: 0 };
      case 'semiShotgun':
        return { preferred: 6.2, engage: Math.min(21, range), adsMin: 7.5, retreatBelow: 0 };
      case 'battleRifle':
        return { preferred: 21, engage: Math.max(36, range * 1.15), adsMin: 7, retreatBelow: 10 };
      case 'sniper':
        return { preferred: 25, engage: Math.max(40, range * 1.3), adsMin: 11, retreatBelow: 13 };
      default:
        return { preferred: 11, engage: Math.max(30, range), adsMin: 7, retreatBelow: 5.5 };
    }
  })();
  if (p.awarenessRange) {
    role.engage = Math.min(role.engage, range);
    role.preferred = Math.min(role.preferred, role.engage * 0.72);
  }
  return role;
}

// Difficulty-specific awareness is independent of collision/line of sight.
export function botCanNotice(profile, bot, dx, dz, tracked = false) {
  if (!profile.awarenessRange) return true;
  const d = Math.hypot(dx, dz);
  if (d > profile.awarenessRange) return false;
  if (d <= profile.awarenessNear || tracked) return true;
  return (-Math.sin(bot.yaw) * dx - Math.cos(bot.yaw) * dz) / d >= profile.awarenessFacing;
}

export function targetThreatScore(candidate, currentTargetId = '') {
  if (!candidate) return Infinity;
  const distance = Math.sqrt(Math.max(0, finite(candidate.d2, 0))),
    target = candidate.target || {},
    current = String(candidate.id || target.clientId || target.id || '') === String(currentTargetId || '');
  const hp = clamp(finite(target.hp, 100), 0, 100),
    targetYaw = finite(target.yaw, 0),
    toBotYaw = Math.atan2(
      -(finite(candidate.botX) - finite(target.x)),
      -(finite(candidate.botZ) - finite(target.z)),
    ),
    facing = Math.cos(normalizeAngle(targetYaw - toBotYaw));
  let score = distance;
  if (current) score -= 8.5;
  if (facing > 0.55) score -= 3.5 * facing;
  score -= (100 - hp) * 0.018;
  return score;
}

export function chooseVisibleBotTarget(
  candidates,
  currentTargetId = '',
  lockUntil = 0,
  now = Date.now(),
  canSee = () => true,
) {
  const visible = (candidates || []).filter((item) => item?.visible);
  if (!visible.length) return null;
  for (const item of visible) {
    item.id = String(item.id || item.target?.clientId || item.target?.id || '');
    item.score = targetThreatScore(item, currentTargetId);
  }
  visible.sort((a, b) => a.score - b.score);
  // Score first, then test visibility only until a winner is known.
  const current = visible.find((item) => item.id === String(currentTargetId || ''));
  const keep = current && canSee(current);
  if (keep && now < finite(lockUntil, 0)) return current;
  for (const item of visible) {
    if (keep && (item === current || item.score > current.score - 5.5)) return current;
    if (item !== current && canSee(item)) return item;
  }
  return null;
}

export function botReactionDelay(profile, random = Math.random) {
  const p = profile || BOT_DIFFICULTIES.normal;
  return Math.max(0, Math.round(finite(p.reactionBase, 180) + random() * finite(p.reactionJitter, 140)));
}
export function botBurstSize(profile, distance, weapon, random = Math.random) {
  const p = profile || BOT_DIFFICULTIES.normal,
    min = Math.max(1, Math.floor(finite(p.burstMin, 3))),
    max = Math.max(min, Math.floor(finite(p.burstMax, 6)));
  let lo = min,
    hi = max;
  if (distance > 26) {
    hi = Math.max(lo, Math.ceil(hi * 0.65));
  } else if (p.closeBurstBonus !== false && distance < 9 && (['ump', 'assault'].includes(weaponFamily(weapon)))) lo = Math.min(hi, lo + 1);
  return lo + Math.floor(random() * (hi - lo + 1));
}
export function botBurstPause(profile, random = Math.random) {
  const p = profile || BOT_DIFFICULTIES.normal,
    min = finite(p.burstPauseMin, 180),
    max = Math.max(min, finite(p.burstPauseMax, 380));
  return Math.round(min + random() * (max - min));
}
export function botEquipmentDelay(profile, random = Math.random) {
  const p = profile || BOT_DIFFICULTIES.normal,
    min = finite(p.equipmentMinMs, 13000),
    max = Math.max(min, finite(p.equipmentMaxMs, 21000));
  return Math.round(min + random() * (max - min));
}
export function botAimNoiseRadians(profile, ads = false) {
  const deg = Math.max(0, finite(profile?.aimNoiseDeg, 1)) * (ads ? 0.48 : 1);
  return (deg * Math.PI) / 180;
}
export function botAimToleranceRadians(profile, ads = false) {
  const deg = Math.max(0.1, finite(profile?.aimToleranceDeg, 3)) * (ads ? 0.82 : 1);
  return (deg * Math.PI) / 180;
}

export function trackBotTarget(bot, target, now, profile, random = Math.random) {
  const id = String(target.clientId || target.id || '');
  if (id !== bot.targetId || now - finite(bot.lastSeenAt, 0) > 250) {
    bot.targetId = id;
    bot.targetLockUntil = now + 700 + random() * 650;
    bot.reactionReadyAt = now + botReactionDelay(profile, random);
    bot.burstShotsLeft = 0;
    bot.burstPauseUntil = 0;
    bot.aimNoiseUntil = 0;
  }
  bot.lastSeenTargetId = id;
  bot.lastSeenAt = now;
  bot.lastKnownX = target.x;
  bot.lastKnownY = target.y;
  bot.lastKnownZ = target.z;
}

export function aimBotAtTarget(
  bot,
  target,
  now,
  dt,
  profile,
  eyeHeight = 1.28,
  targetEyeHeight = 1.05,
  random = Math.random,
) {
  if (now >= finite(bot.aimNoiseUntil, 0)) {
    const noise = botAimNoiseRadians(profile, bot.ads);
    bot.aimNoiseYaw = (random() * 2 - 1) * noise;
    bot.aimNoisePitch = (random() * 2 - 1) * noise * 0.68;
    bot.aimNoiseUntil = now + 320 + random() * 360;
  }
  const dx = target.x - bot.x,
    dz = target.z - bot.z,
    dy = target.y + targetEyeHeight - bot.y - eyeHeight;
  const yaw = Math.atan2(-dx, -dz),
    pitch = Math.atan2(dy, Math.hypot(dx, dz));
  if (now >= finite(bot.reactionReadyAt, 0)) {
    const step = ((profile.aimTurnDegPerSec * Math.PI) / 180) * Math.max(0, dt);
    bot.aimYaw = approachAngle(bot.aimYaw ?? bot.yaw, yaw + finite(bot.aimNoiseYaw), step);
    bot.aimPitch = approachValue(bot.aimPitch, pitch + finite(bot.aimNoisePitch), step * 0.72);
  }
  return Math.hypot(normalizeAngle(yaw - (bot.aimYaw ?? bot.yaw)), pitch - finite(bot.aimPitch));
}
