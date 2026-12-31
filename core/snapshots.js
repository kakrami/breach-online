import { infectionCash, infectionPublicState } from '../infection-rules.js';
import {
  SECONDARY_WEAPONS,
  normalizeMelee,
  normalizeWeaponAttachments,
  normalizeLoadoutClassId,
  normalizeLoadoutClasses,
} from '../game-config.js';
import { normalizeTeam } from '../team-model.js';
import { finiteNumber, clamp } from './math.js';
import {
  safeWeapon,
  actorPrimaryWeapon,
  safeSecondaryWeapon,
  safeTactical,
  safeLethal,
  normalizeLoadout,
  safeBotWeapon,
} from './inventory.js';
import { sendJson } from './http.js';
export function publicLadderState(value) {
  const ladder = value && typeof value === 'object' ? value : null;
  if (!ladder || !ladder.id) return null;
  return {
    id: String(ladder.id),
    seq: Math.max(0, Math.floor(finiteNumber(ladder.seq, 0))),
    phase: 'climb',
    entry: ladder.entry === 'top' ? 'top' : 'bottom',
  };
}
export function publicPlayer(attachment) {
  return {
    id: attachment.clientId,
    name: attachment.name,
    team: normalizeTeam(attachment.team),
    bot: false,
    hp: attachment.hp,
    ufoDeath: attachment.hp <= 0 && !!attachment.ufoDeath,
    ...infectionPublicState(attachment),
    primaryOwned: attachment.primaryOwned !== false,
    medkits: Number(attachment.medkits) || 0,
    infected: !!attachment.infected,
    attackAt: Number(attachment.attackAt) || 0,
    cash: infectionCash(attachment.cash),
    armor: Number(attachment.armor) || 0,
    maxHp: Number(attachment.maxHp) || 100,
    wastedUntil: attachment.wastedUntil || 0,
    replayDeathAt: attachment.replayDeathAt || 0,
    x: attachment.x,
    y: attachment.y,
    z: attachment.z,
    yaw: attachment.yaw,
    pitch: attachment.pitch,
    ads: !!attachment.ads,
    adsAmount: clamp(finiteNumber(attachment.adsAmount, +!!attachment.ads), 0, 1),
    crouched: !!attachment.crouched,
    sprinting: !!attachment.sprinting,
    sliding: !!attachment.sliding,
    weapon: safeWeapon(attachment.weapon),
    primaryWeapon: actorPrimaryWeapon(attachment),
    secondaryWeapon: safeSecondaryWeapon(attachment.secondaryWeapon),
    primaryAttachments: normalizeWeaponAttachments(
      actorPrimaryWeapon(attachment),
      attachment.primaryAttachments,
    ),
    secondaryAttachments: normalizeWeaponAttachments(
      safeSecondaryWeapon(attachment.secondaryWeapon),
      attachment.secondaryAttachments,
    ),
    tactical: safeTactical(attachment.tactical),
    lethal: safeLethal(attachment.lethal),
    melee: normalizeMelee(attachment.melee),
    meleeReadyAt: attachment.meleeReadyAt || 0,
    activeClassId: normalizeLoadoutClassId(attachment.activeClassId),
    pendingClassId: attachment.pendingClassId ? normalizeLoadoutClassId(attachment.pendingClassId) : '',
    pendingLoadout: attachment.pendingLoadout
      ? normalizeLoadout(attachment.pendingLoadout, {
          primaryWeapon: attachment.primaryWeapon,
          secondaryWeapon: attachment.secondaryWeapon,
          primaryAttachments: attachment.primaryAttachments,
          secondaryAttachments: attachment.secondaryAttachments,
          tactical: attachment.tactical,
          lethal: attachment.lethal,
          melee: attachment.melee,
        })
      : null,
    pendingTeam: attachment.pendingTeam ? normalizeTeam(attachment.pendingTeam) : '',
    ammo: attachment.ammo,
    equipment: attachment.equipment,
    reloadAt: attachment.reloadAt || 0,
    reloadWeapon: attachment.reloadWeapon || '',
    combatRev: 0,
    kills: Math.max(0, Math.floor(finiteNumber(attachment.kills, 0))),
    deaths: Math.max(0, Math.floor(finiteNumber(attachment.deaths, 0))),
    godMode: !!attachment.godMode,
    admin: !!attachment.admin,
    ...(attachment.lobbyReady?{lobbyReady:true}:{}),
    grounded: attachment.serverGrounded !== false,
    verticalVelocity: finiteNumber(attachment.verticalVelocity, 0),
    jumpSeq: Math.max(0, Math.floor(finiteNumber(attachment.lastJumpSeq, 0))),
    traversal: attachment.traversal
      ? {
          mode: attachment.traversal.mode,
          role: attachment.traversal.role || '',
          seq: attachment.traversal.seq,
          startX: attachment.traversal.startX,
          startY: attachment.traversal.startY,
          startZ: attachment.traversal.startZ,
          endX: attachment.traversal.endX,
          endY: attachment.traversal.endY,
          endZ: attachment.traversal.endZ,
          peakY: attachment.traversal.peakY,
          startedAt: attachment.traversal.startedAt,
          durationMs: attachment.traversal.durationMs,
          endGrounded: attachment.traversal.endGrounded !== false,
          exitVelocityY: Number(attachment.traversal.exitVelocityY) || 0,
          portalId: String(attachment.traversal.portalId || ''),
          affordanceId: String(attachment.traversal.affordanceId || ''),
          viewMaxY: Number.isFinite(Number(attachment.traversal.viewMaxY))
            ? Number(attachment.traversal.viewMaxY)
            : null,
        }
      : null,
    ladder: publicLadderState(attachment.ladder),
  };
}
export function publicBot(bot) {
  return {
    id: bot.id,
    name: bot.name,
    team: normalizeTeam(bot.team),
    bot: true,
    infected: !!bot.infected,
    boss: !!bot.boss,
    bossTier: bot.bossTier || 0,
    bossScale: bot.bossScale || 1,
    bossKind: bot.bossKind || '',
    bossPhase: bot.bossPhase || 'chase',
    bossPhaseStartedAt: bot.bossPhaseStartedAt || 0,
    bossPhaseEndsAt: bot.bossPhaseEndsAt || 0,
    bossAttackYaw: bot.bossAttackYaw || 0,
    bossAttackWidth: bot.bossAttackWidth || 0,
    bossAttackDistance: bot.bossAttackDistance || 0,
    weakpointUntil: bot.weakpointUntil || 0,
    telegraphUntil: bot.telegraphUntil || 0,
    bossAttackReach: Number(bot.bossAttackReach) || 0,
    bossWindupMs: Number(bot.bossWindupMs) || 0,
    zombie: !!bot.zombie,
    attackAt: Number(bot.attackAt) || 0,
    maxHp: Number(bot.maxHp) || 100,
    hp: bot.hp,
    ufoDeath: bot.hp <= 0 && !!bot.ufoDeath,
    ...infectionPublicState(bot),
    cash: infectionCash(bot.cash),
    armor: bot.armor || 0,
    primaryOwned: bot.primaryOwned !== false,
    medkits: bot.medkits || 0,
    wastedUntil: bot.wastedUntil || 0,
    x: bot.x,
    y: bot.y,
    z: bot.z,
    // A retreating bot can move backwards while tracking a player.
    // Keep navigation facing private to the simulation.
    yaw:
      bot.targetId && !bot.zombie && !bot.boss && !bot.infected ? finiteNumber(bot.aimYaw, bot.yaw) : bot.yaw,
    pitch: clamp(finiteNumber(bot.aimPitch, 0), -1.4, 1.4),
    weapon: safeBotWeapon(bot.weapon || bot.primaryWeapon),
    primaryWeapon: safeBotWeapon(bot.primaryWeapon || bot.weapon),
    secondaryWeapon: SECONDARY_WEAPONS.includes(safeBotWeapon(bot.weapon || bot.primaryWeapon))
      ? safeBotWeapon(bot.weapon || bot.primaryWeapon)
      : 'pistol',
    tactical: safeTactical(bot.tactical),
    lethal: safeLethal(bot.lethal),
    pendingLoadout: null,
    ads: !!bot.ads,
    sprinting: !!bot.sprinting,
    crouched: false,
    sliding: false,
    ammo: bot.ammo,
    reloadAt: bot.reloadAt || 0,
    reloadWeapon: bot.reloadWeapon || '',
    kills: Math.max(0, Math.floor(finiteNumber(bot.kills, 0))),
    deaths: Math.max(0, Math.floor(finiteNumber(bot.deaths, 0))),
    traversal: bot.traversal
      ? {
          mode: bot.traversal.mode,
          role: bot.traversal.role || '',
          seq: bot.traversal.seq,
          startX: bot.traversal.startX,
          startY: bot.traversal.startY,
          startZ: bot.traversal.startZ,
          endX: bot.traversal.endX,
          endY: bot.traversal.endY,
          endZ: bot.traversal.endZ,
          peakY: bot.traversal.peakY,
          startedAt: bot.traversal.startedAt,
          durationMs: bot.traversal.durationMs,
          endGrounded: bot.traversal.endGrounded !== false,
          exitVelocityY: Number(bot.traversal.exitVelocityY) || 0,
          portalId: String(bot.traversal.portalId || ''),
          affordanceId: String(bot.traversal.affordanceId || ''),
          viewMaxY: Number.isFinite(Number(bot.traversal.viewMaxY)) ? Number(bot.traversal.viewMaxY) : null,
        }
      : null,
    ladder: publicLadderState(bot.ladder),
  };
}
export function sendLoadout(socket, me, extra = {}) {
  const base = normalizeLoadout(me),
    includeClasses = extra.action === 'loadout' || extra.includeClasses === true,
    payload = {
      t: 'loadout',
      weapon: safeWeapon(me.weapon),
      primaryWeapon: actorPrimaryWeapon(me),
      secondaryWeapon: safeSecondaryWeapon(me.secondaryWeapon),
      primaryAttachments: normalizeWeaponAttachments(actorPrimaryWeapon(me), me.primaryAttachments),
      secondaryAttachments: normalizeWeaponAttachments(
        safeSecondaryWeapon(me.secondaryWeapon),
        me.secondaryAttachments,
      ),
      tactical: safeTactical(me.tactical),
      lethal: safeLethal(me.lethal),
      melee: normalizeMelee(me.melee),
      meleeReadyAt: me.meleeReadyAt || 0,
      pendingLoadout: me.pendingLoadout ? normalizeLoadout(me.pendingLoadout, base) : null,
      ammo: me.ammo,
      equipment: me.equipment,
      reloadAt: me.reloadAt || 0,
      reloadWeapon: me.reloadWeapon || '',
      ...extra,
    };
  if (includeClasses)
    Object.assign(payload, {
      loadoutClasses: normalizeLoadoutClasses(me.loadoutClasses, base),
      activeClassId: normalizeLoadoutClassId(me.activeClassId),
      pendingClassId: me.pendingClassId ? normalizeLoadoutClassId(me.pendingClassId) : '',
    });
  sendJson(socket, payload);
}
