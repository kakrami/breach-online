import { resolveWeaponRules } from '../game-config.js';
import { isInfectionPrimaryWeapon } from '../infection-rules.js';
import {
  WEAPON_ORDER,
  PRIMARY_WEAPONS,
  SECONDARY_WEAPONS,
  WEAPON_SPECS,
  normalizeWeaponAttachments,
  resolveWeaponSpec,
  EQUIPMENT_CAPS,
  normalizeTactical,
  normalizeLethal,
  equipmentForLoadout,
  normalizeLoadoutDefinition,
} from '../game-config.js';
import { BOT_WEAPONS } from '../bot-ai.js';
import { finiteNumber, clamp } from './math.js';
export function safeWeapon(value) {
  return Object.prototype.hasOwnProperty.call(WEAPON_SPECS, value) ? value : 'pistol';
}
export function safePrimaryWeapon(value) {
  const weapon = safeWeapon(value);
  return PRIMARY_WEAPONS.includes(weapon) ? weapon : 'assault';
}
export function actorPrimaryWeapon(player) {
  return player?.infectionRound > 0 && isInfectionPrimaryWeapon(player.primaryWeapon)
    ? player.primaryWeapon
    : safePrimaryWeapon(player?.primaryWeapon);
}
export function safeBotWeapon(value) {
  const weapon = safeWeapon(value);
  return BOT_WEAPONS.includes(weapon) ? weapon : 'assault';
}
export function safeSecondaryWeapon(value) {
  const weapon = safeWeapon(value);
  return SECONDARY_WEAPONS.includes(weapon) ? weapon : 'pistol';
}
export function playerCanEquip(player, weapon) {
  const safe = safeWeapon(weapon);
  return safe === safeSecondaryWeapon(player?.secondaryWeapon) || safe === actorPrimaryWeapon(player);
}
export function safeEquipmentKind(value) {
  return Object.prototype.hasOwnProperty.call(EQUIPMENT_CAPS, value) ? value : 'flash';
}
export function safeTactical(value) {
  return normalizeTactical(value);
}
export function safeLethal(value) {
  return normalizeLethal(value);
}
export function normalizeLoadout(
  value,
  fallback = {
    primaryWeapon: 'assault',
    secondaryWeapon: 'pistol',
    primaryAttachments: {},
    secondaryAttachments: {},
    tactical: 'flash',
    lethal: 'sticky',
  },
) {
  return normalizeLoadoutDefinition(value, fallback);
}
export function attachmentsForPlayerWeapon(player, weapon) {
  const safe = safeWeapon(weapon);
  return safe === actorPrimaryWeapon(player)
    ? normalizeWeaponAttachments(safe, player?.primaryAttachments)
    : safe === safeSecondaryWeapon(player?.secondaryWeapon)
      ? normalizeWeaponAttachments(safe, player?.secondaryAttachments)
      : normalizeWeaponAttachments(safe, {});
}
export function effectiveWeaponRules(settings, player, weapon) {
  const safe = safeWeapon(weapon);
  return resolveWeaponRules(settings, safe, attachmentsForPlayerWeapon(player, safe));
}
export function freshAmmo(player = null) {
  return Object.fromEntries(
    WEAPON_ORDER.map((name) => [
      name,
      resolveWeaponSpec(name, player ? attachmentsForPlayerWeapon(player, name) : {}).mag,
    ]),
  );
}
export function normalizeFireReady(value) {
  const v = value && typeof value === 'object' ? value : {},
    out = Object.fromEntries(WEAPON_ORDER.map((name) => [name, Math.max(0, finiteNumber(v[name], 0))]));
  out.akimbo1887Left = Math.max(0, finiteNumber(v.akimbo1887Left, 0));
  out.akimbo1887Right = Math.max(0, finiteNumber(v.akimbo1887Right, 0));
  return out;
}
export function normalizeAmmo(value, player = null) {
  const v = value && typeof value === 'object' ? value : {};
  return Object.fromEntries(
    WEAPON_ORDER.map((name) => {
      const mag = resolveWeaponSpec(name, player ? attachmentsForPlayerWeapon(player, name) : {}).mag;
      return [name, clamp(Math.floor(finiteNumber(v[name], mag)), 0, mag)];
    }),
  );
}
export function freshEquipment(tactical = 'flash', lethal = 'sticky') {
  return equipmentForLoadout(safeTactical(tactical), safeLethal(lethal));
}
export function normalizeEquipment(v) {
  v = v && typeof v === 'object' ? v : {};
  return Object.fromEntries(
    Object.entries(EQUIPMENT_CAPS).map(([name, cap]) => [
      name,
      clamp(Math.floor(finiteNumber(v[name], cap)), 0, cap),
    ]),
  );
}
export function refreshUnlimitedResources(me) {
  if (!me?.godMode) return;
  me.ammo = freshAmmo(me);
  me.equipment =
    me.infectionRound > 0
      ? {
          flash: 0,
          smoke: 0,
          sticky: 0,
          frag: 0,
        }
      : freshEquipment(me.tactical, me.lethal);
  me.reloadAt = 0;
  me.reloadWeapon = '';
}
