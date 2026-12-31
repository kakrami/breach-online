import { PLAYER_HEIGHT } from '../world-geometry.js';
import {
  MAX_BOTS_PER_TEAM,
  MAX_MATCH_BOTS,
  normalizeKillstreakSelection,
  normalizeLoadoutClassId,
  normalizeLoadoutClasses,
  loadoutClassById,
  normalizeGameMode,
  gameModeSpec,
} from '../game-config.js';
import { normalizeTeam, teamLabel } from '../team-model.js';
import { BOT_WEAPONS } from '../bot-ai.js';
import {
  normalizeLoadout,
  freshAmmo,
  freshEquipment,
  normalizeFireReady,
  normalizeAmmo,
  normalizeEquipment,
  safeTactical,
  safeLethal,
} from './inventory.js';
import { finiteNumber, clamp } from './math.js';
import { MOVE_BUDGET_INITIAL_SEC } from './limits.js';
import { normalizeKillstreakList } from './rules.js';
// Reserve a queued move without vacating the current seat before respawn.
export function teamOccupancy(people,blue=0,red=0) {
  const counts={blue,red};
  for(const p of people){
    if(!p?.clientId||p.replaced)continue;
    counts[normalizeTeam(p.team)]++;
    if(p.pendingTeam&&normalizeTeam(p.pendingTeam)!==normalizeTeam(p.team))
      counts[normalizeTeam(p.pendingTeam)]++;
  }
  return counts;
}
export function spawnForTeam(world, team, index) {
  return world.spawns.spawnForMode('tdm', normalizeTeam(team), index, world.geometry.terrainHeight);
}
export function spawnForMode(world, mode, team, index) {
  return world.spawns.spawnForMode(
    normalizeGameMode(mode),
    normalizeTeam(team),
    index,
    world.geometry.terrainHeight,
  );
}
export function spawnedPlayerState(player, spawn, team, now, { resetStats = false } = {}) {
  const classes = normalizeLoadoutClasses(player?.loadoutClasses, player),
    nextClassId = player?.pendingClassId
      ? normalizeLoadoutClassId(player.pendingClassId)
      : normalizeLoadoutClassId(player?.activeClassId),
    classLoadout = loadoutClassById(classes, nextClassId, player),
    active = normalizeLoadout(player?.pendingLoadout || classLoadout, player);
  const next = {
    ...player,
    ...spawn,
    actorDetour: null,
    botAirborne: false,
    team,
    yaw: finiteNumber(spawn?.yaw, finiteNumber(player?.yaw, 0)),
    pitch: 0,
    spawnProtectedUntil: Math.max(0, finiteNumber(spawn?.spawnProtectedUntil, 0)),
    pendingTeam: '',
    loadoutClasses: classes,
    activeClassId: nextClassId,
    pendingClassId: '',
    pendingLoadout: null,
    primaryWeapon: active.primaryWeapon,
    secondaryWeapon: active.secondaryWeapon,
    primaryAttachments: active.primaryAttachments,
    secondaryAttachments: active.secondaryAttachments,
    tactical: active.tactical,
    lethal: active.lethal,
    melee: active.melee,
    meleeReadyAt: 0,
    hp: 100,
    wastedUntil: 0,
    replayDeathAt: 0,
    regenAt: 0,
    weapon: active.primaryWeapon,
    ammo: freshAmmo(active),
    equipment: freshEquipment(active.tactical, active.lethal),
    reloadAt: 0,
    reloadWeapon: '',
    fireReadyAt: normalizeFireReady(),
    weaponReadyAt: 0,
    equipmentReadyAt: 0,
    equipmentDisruptedUntil: 0,
    combatAction: 'ready',
    combatActionKind: '',
    combatReadyAt: 0,
    sprintFireReadyAt: 0,
    ads: false,
    adsAmount: 0,
    crouched: false,
    sprinting: false,
    sliding: false,
    slideUntil: 0,
    driveX:0,driveZ:0,moveSpeed: 0,
    verticalVelocity: 0,
    serverGrounded: true,
    lastGroundedAt: now,
    lastVerticalAt: now,
    lastStateAt: now,
    movementClockAt: now,
    lastMovementClientAt: now,
    lastStateSeq: 0,
    moveBudgetSec: MOVE_BUDGET_INITIAL_SEC,
    flashUntil: 0,
    flashPower: 0,
    flashDurationMs: 0,
    fireHeat: {},
    fireHeatAt: {},
    knockVelocityX: 0,
    knockVelocityZ: 0,
    velocityX: 0,
    velocityZ: 0,
    traversal: null,
    lastTraverseSeq: 0,
    ladder: null,
    lastLadderSeq: 0,
    killstreakBonus: player?.killstreakBonus || '',
    killstreakSelection: normalizeKillstreakSelection(player?.killstreakSelection),
    killstreakKills: Math.max(0, Math.floor(finiteNumber(player?.killstreakKills, 0))),
    killstreakAvailable: normalizeKillstreakList(player?.killstreakAvailable, { unique: true }).filter((id) =>
      normalizeKillstreakSelection(player?.killstreakSelection).includes(id),
    ),
    killstreakEarned: normalizeKillstreakList(player?.killstreakEarned, {
      unique: true,
    }).filter((id) => normalizeKillstreakSelection(player?.killstreakSelection).includes(id)),
    abductedUntil: 0,
    abductedBy: '',
    ufoDeath: false,
  };
  if (resetStats)
    Object.assign(next, {
      lobbyReady:false,
      kills: 0,
      deaths: 0,
      multiKillCount: 0,
      lastKillAt: 0,
      killstreakKills: 0,
      killstreakBonus: '',
      killstreakAvailable: [],
      killstreakEarned: [],
    });
  return next;
}
export function makeBot(world, team, teamIndex, mode = 'tdm', spawnIndex = teamIndex, spawnOverride = null) {
  team = normalizeTeam(team);
  const spawn = spawnOverride || spawnForMode(world, mode, team, spawnIndex),
    ffa = !gameModeSpec(mode).teamBased,
    roleIndex = ffa ? Math.abs(spawnIndex) : Math.abs(teamIndex),
    primaryWeapon = BOT_WEAPONS[roleIndex % BOT_WEAPONS.length] || 'assault';
  const label = teamLabel(team),
    tactical = roleIndex % 3 === 0 ? 'smoke' : 'flash',
    lethal = roleIndex % 2 === 0 ? 'frag' : 'sticky';
  return {
    id: `bot-${team}-${teamIndex + 1}`,
    name: ffa || mode === 'infection' ? `Bot ${spawnIndex + 1}` : `${label} Bot ${teamIndex + 1}`,
    team,
    ...spawn,
    yaw: finiteNumber(spawn.yaw, 0),
    aimYaw: finiteNumber(spawn.yaw, 0),
    aimPitch: 0,
    hp: 100,
    wastedUntil: 0,
    replayDeathAt: 0,
    spawnProtectedUntil: Math.max(0, finiteNumber(spawn.spawnProtectedUntil, 0)),
    velocityX: 0,
    velocityZ: 0,
    driveX:0,driveZ:0,moveSpeed: 0,
    sprinting: false,
    ads: false,
    nextShotAt: 0,
    ammo: freshAmmo(),
    reloadAt: 0,
    reloadWeapon: '',
    weapon: primaryWeapon,
    primaryWeapon,
    tactical,
    lethal,
    equipment: freshEquipment(tactical, lethal),
    regenAt: 0,
    kills: 0,
    deaths: 0,
    traversal: null,
    traverseSeq: 0,
    ladder: null,
    ladderSeq: 0,
    targetId: '',
    targetLockUntil: 0,
    reactionReadyAt: 0,
    aimNoiseYaw: 0,
    aimNoisePitch: 0,
    aimNoiseUntil: 0,
    burstShotsLeft: 0,
    burstPauseUntil: 0,
    fireHeat: 0,
    fireHeatAt: 0,
    combatRecoverUntil: 0,
    nextEquipmentAt: 0,
    navX: spawn.x,
    navZ: spawn.z,
    navUntil: 0,
    navNodeIndex: -1,
    lastMovedAt: 0,
    lastSeenTargetId: '',
    lastSeenAt: 0,
    lastKnownX: spawn.x,
    lastKnownY: spawn.y,
    lastKnownZ: spawn.z,
    patrolX: spawn.x,
    patrolY: spawn.y,
    patrolZ: spawn.z,
    patrolUntil: 0,
    patrolNodeIndex: -1,
    previousPatrolNode: -1,
  };
}
export function makeBots(world, blueBots, redBots, mode = 'tdm') {
  blueBots = clamp(Math.floor(finiteNumber(blueBots, 0)), 0, MAX_BOTS_PER_TEAM);
  redBots = clamp(Math.floor(finiteNumber(redBots, 0)), 0, MAX_BOTS_PER_TEAM);
  const bots = [];
  let spawnIndex = 0;
  for (let i = 0; i < blueBots; i += 1) bots.push(makeBot(world, 'blue', i, mode, spawnIndex++));
  for (let i = 0; i < redBots; i += 1) bots.push(makeBot(world, 'red', i, mode, spawnIndex++));
  return bots;
}
export function reconcileBots(world, existing, blueBots, redBots, mode = 'tdm') {
  const prior = new Map((Array.isArray(existing) ? existing : []).map((bot) => [bot.id, bot]));
  return makeBots(world, blueBots, redBots, mode).map((fresh) => {
    const old = prior.get(fresh.id);
    if (!old) return fresh;
    // A stored FFA role includes the player offset from the original round.
    const primaryWeapon = BOT_WEAPONS.includes(old.primaryWeapon) ? old.primaryWeapon : fresh.primaryWeapon;
    const candidateX = clamp(
        finiteNumber(old.x, fresh.x),
        -world.geometry.ARENA_LIMIT,
        world.geometry.ARENA_LIMIT,
      ),
      candidateZ = clamp(finiteNumber(old.z, fresh.z), -world.geometry.ARENA_LIMIT, world.geometry.ARENA_LIMIT),
      candidateY = world.geometry.worldSupportHeight(
        candidateX,
        candidateZ,
        finiteNumber(old.y, fresh.y),
        false,
        0.34,
      ),
      poseValid = !world.worldCollision.worldBlockedAt(candidateX, candidateZ, candidateY, PLAYER_HEIGHT, 0.34),
      x = poseValid ? candidateX : fresh.x,
      z = poseValid ? candidateZ : fresh.z,
      y = poseValid ? candidateY : fresh.y;
    return {
      ...fresh,
      ...old,
      id: fresh.id,
      name: !gameModeSpec(mode).teamBased && /^Bot [0-9]+$/.test(old.name) ? old.name : fresh.name,
      team: fresh.team,
      x,
      y,
      z,
      yaw: finiteNumber(old.yaw, fresh.yaw),
      aimYaw: finiteNumber(old.aimYaw, finiteNumber(old.yaw, fresh.aimYaw)),
      aimPitch: clamp(finiteNumber(old.aimPitch, 0), -1.2, 1.2),
      ammo: normalizeAmmo(old.ammo),
      equipment: normalizeEquipment(old.equipment ?? fresh.equipment),
      tactical: safeTactical(old.tactical ?? fresh.tactical),
      lethal: safeLethal(old.lethal ?? fresh.lethal),
      weapon: primaryWeapon,
      primaryWeapon,
      traversal: poseValid ? old.traversal : null,
      ladder: poseValid ? old.ladder : null,
      navX: x,
      navZ: z,
      navUntil: 0,
      navNodeIndex: -1,
      lastMovedAt: 0,
    };
  });
}
export function botCountsFromMeta(meta) {
  const blueBots = clamp(Math.floor(finiteNumber(meta?.blueBots, 0)), 0, MAX_BOTS_PER_TEAM);
  const redBots = clamp(Math.floor(finiteNumber(meta?.redBots, 0)), 0, MAX_BOTS_PER_TEAM);
  return {
    blueBots,
    redBots,
    botCount: Math.min(MAX_MATCH_BOTS, blueBots + redBots),
  };
}
export function botRosterMatchesConfig(world, existing, blueBots, redBots, mode = 'tdm') {
  if (!Array.isArray(existing)) return false;
  const expected = makeBots(world, blueBots, redBots, mode);
  if (existing.length !== expected.length) return false;
  const actual = new Map(existing.map((bot) => [String(bot?.id || ''), bot]));
  if (actual.size !== expected.length) return false;
  return expected.every((bot) => {
    const saved = actual.get(bot.id);
    return !!saved && String(saved.team || '').toLowerCase() === bot.team;
  });
}
