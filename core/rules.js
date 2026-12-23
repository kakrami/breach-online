import { PLAYER_HEIGHT } from '../world-geometry.js';
import {
  normalizeKillstreak,
  normalizeKillstreakSelection,
  DEFAULT_WORLD_SETTINGS,
  normalizeWorldSettings,
  normalizeGameMode,
  gameModeSpec,
} from '../game-config.js';
import { normalizeTeam } from '../team-model.js';
import { finiteNumber } from './math.js';
import { safeClientId } from './identity.js';
export function worldSettingsAreDefault(value) {
  return (
    JSON.stringify(normalizeWorldSettings(value)) ===
    JSON.stringify(normalizeWorldSettings(DEFAULT_WORLD_SETTINGS))
  );
}
export function matchMode(value) {
  return normalizeGameMode(value?.mode ?? value);
}
export function matchUsesTeams(value) {
  return !!gameModeSpec(matchMode(value)).teamBased;
}
export function combatantsAreFriendly(mode, ownerId, ownerTeam, targetId, targetTeam) {
  return ownerId !== targetId && matchUsesTeams(mode) && normalizeTeam(ownerTeam) === normalizeTeam(targetTeam);
}
export function normalizeKillstreakList(value, { unique = false } = {}) {
  const out = [];
  for (const raw of Array.isArray(value) ? value : []) {
    const id = normalizeKillstreak(raw);
    if (!id) continue;
    if (unique && out.includes(id)) continue;
    out.push(id);
    if (out.length >= 8) break;
  }
  return out;
}
export function killstreakState(player) {
  const selection = normalizeKillstreakSelection(player?.killstreakSelection),
    selected = new Set(selection);
  const bonus = normalizeKillstreak(player?.killstreakBonus);
  const available = normalizeKillstreakList(player?.killstreakAvailable, { unique: true }).filter(id => selected.has(id));
  if (bonus && bonus !== 'resupply' && !available.includes(bonus)) available.push(bonus);
  return {
    bonus: bonus === 'resupply' ? '' : bonus,
    streak: Math.max(0, Math.floor(finiteNumber(player?.killstreakKills, 0))),
    selection,
    available,
    earned: normalizeKillstreakList(player?.killstreakEarned, {
      unique: true,
    }).filter((id) => selected.has(id)),
  };
}
export function structureRoofY(world, structure) {
  const base = world.geometry.terrainHeight(finiteNumber(structure?.x, 0), finiteNumber(structure?.z, 0));
  if (Number.isFinite(Number(structure?.floorH)) && Number.isFinite(Number(structure?.levels)))
    return base + Number(structure.floorH) * Math.max(1, Number(structure.levels));
  return base + Math.max(0, finiteNumber(structure?.h, 0));
}
export function actorIsOutdoors(world, actor) {
  if (!actor) return false;
  const x = finiteNumber(actor.x, 0),
    z = finiteNumber(actor.z, 0),
    headY = finiteNumber(actor.y, 0) + PLAYER_HEIGHT * 0.72;
  for (const b of world.geometry.BUILDINGS || []) {
    const halfW = finiteNumber(b.w, 0) / 2,
      halfD = finiteNumber(b.d, 0) / 2;
    if (Math.abs(x - b.x) > halfW - 0.12 || Math.abs(z - b.z) > halfD - 0.12) continue;
    if (headY < structureRoofY(world, b) - 0.08) return false;
  }
  return true;
}
export function rectDistance2D(x, z, rect) {
  const dx = Math.max(Math.abs(x - finiteNumber(rect?.x, 0)) - Math.max(0, finiteNumber(rect?.w, 0)) / 2, 0),
    dz = Math.max(Math.abs(z - finiteNumber(rect?.z, 0)) - Math.max(0, finiteNumber(rect?.d, 0)) / 2, 0);
  return Math.hypot(dx, dz);
}
export function normalizeAdminIds(meta) {
  const owner = safeClientId(meta?.ownerClientId);
  const raw = Array.isArray(meta?.adminClientIds) ? meta.adminClientIds : [];
  const out = [];
  for (const id of [owner, ...raw]) {
    const safe = safeClientId(id);
    if (safe && !out.includes(safe)) out.push(safe);
  }
  return out;
}
export function isRoomAdmin(meta, clientId) {
  return !!clientId && meta.adminClientIds.includes(clientId);
}
