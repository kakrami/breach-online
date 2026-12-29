import { TACTICAL_PULSES } from './tactical-pulses.js';
export const APP_VERSION = '4.14.133';
export const BUILD_ID = '20261230T010000Z';
export const PROTOCOL_VERSION = 135;
export const ROOM_CODE_LENGTH = 4;
export const MAX_PLAYERS = 8;
export const MAX_BOTS_PER_TEAM = 10;
export const MAX_MATCH_BOTS = MAX_BOTS_PER_TEAM * 2;
export const MAX_ACTIVE_ZOMBIES = 8;

// The client owns playback and history. The server provides bot view samples,
// reserves the death window and marks the score-limit final kill.
export const REPLAY_PRE_MS = 3800;
export const REPLAY_POST_MS = 2000;
export const REPLAY_KILLCAM_POST_MS = 2400;
// CoD-style replay pacing: regular killcams stay real-time; only the final
// winning kill gets a short impact-focused slow-motion beat.
export const REPLAY_FINAL_SLOW_PRE_MS = 500;
export const REPLAY_FINAL_SLOW_POST_MS = 700;
export const REPLAY_FINAL_SLOW_RATE = 0.35;
export const REPLAY_SKIP_RESPAWN_MS = 180;

export const KILLSTREAK_SELECTION_COUNT = 3;
export const RECON_DURATION_MS = 25000;
export const SOLAR_PRESENTATION_MS = 8000;
export const SOLAR_AFTERGLOW_MS = 4000;
export const SUPPLY_FLIGHT_MS = 7350;
export const SUPPLY_CLAIM_RADIUS = 2.4;
export const SUPPLY_HOLD_MS = 1800;
export const DEVOURER_DURATION_MS = 40000;
export const DEVOURER_SCALE = 3;
export const DEVOURER_SPEED = 14;
export const DEVOURER_EMERGED_SPEED = 22;
export const DEVOURER_RISE_MS = 320;
export const UFO = Object.freeze({health:300,lift:13,approach:.28});
export const NULLIFIER = Object.freeze({arrival:6000,altitude:32,health:300,duration:30000,bloom:310,interval:780,radius:9});
export const veilAllows=(kind)=>['smoke','repair','cleanse','supply'].includes(kind);
export const KILLSTREAK_ORDER = Object.freeze(['recon', 'resupply', 'ufo', 'earthquake', 'nullifier', 'lightning', 'devourer', 'asteroids', 'solarnuke']);
export const KILLSTREAK_SPECS = Object.freeze({
  recon: Object.freeze({
    id: 'recon',
    name: 'UAV',
    short: 'UAV',
    kills: 3,
    targeted: false,
    description: 'Shows enemies for 25s. A second active UAV upgrades to Advanced UAV with facing arrows.',
  }),
  resupply: Object.freeze({
    id: 'resupply',
    name: 'SUPPLY DROP',
    short: 'SUPPLY',
    kills: 4,
    targeted: false,
    description: 'UFO drops a random streak. Hold interact to claim it before rivals.',
  }),
  ufo: Object.freeze({
    id: 'ufo',
    name: 'UFO ABDUCTION',
    short: 'UFO',
    kills: 5,
    targeted: false,
    description: 'Fast UFOs abduct exposed enemies.',
  }),
  lightning: Object.freeze({
    id: 'lightning',
    name: 'LIGHTNING STORM',
    short: 'LIGHTNING',
    kills: 8,
    targeted: false,
    description: 'Lightning electrifies structures and nearby enemies.',
  }),
  earthquake: Object.freeze({
    id: 'earthquake',
    name: 'EARTHQUAKE',
    short: 'QUAKE',
    kills: 6,
    targeted: false,
    description: 'Disrupts enemy aim and movement across the map.',
  }),
  nullifier: Object.freeze({
    id:'nullifier',name:'NULLIFIER',short:'NULL',kills:6,targeted:false,
    description:'Cast shadow clouds over the map. Exposed foes are silenced until death.',
  }),
  asteroids: Object.freeze({
    id: 'asteroids',
    name: 'ASTEROID STRIKE',
    short: 'ASTEROIDS',
    kills: 10,
    targeted: true,
    targetRadius: 28,
    impactRadius: 11.5,
    description: 'Choose a zone for a rapid meteor barrage.',
  }),
  devourer: Object.freeze({
    id: 'devourer', name: 'THE DEVOURER', short: 'WORM', kills: 8,
    targeted: false, targetRadius: 3.6 * DEVOURER_SCALE,
    description: 'Control a giant worm for 40 seconds with thermal vision. Toggle burrow or surface.',
  }),
  solarnuke: Object.freeze({
    id: 'solarnuke',
    name: 'SOLAR NUKE',
    short: 'NUKE',
    kills: 15,
    targeted: false,
    description: 'A falling sun engulfs the battlefield in molten lava.',
  }),
});
export const DEFAULT_KILLSTREAK_SELECTION = Object.freeze(['ufo', 'lightning', 'asteroids']);
export function normalizeKillstreak(value) {
  const id = String(value || '').toLowerCase();
  return KILLSTREAK_SPECS[id] ? id : '';
}
// A bonus occupies the spent supply slot temporarily without editing the class.
export function displayedKillstreaks(selection, bonus, available = []) {
  const slots = normalizeKillstreakSelection(selection);
  const id = normalizeKillstreak(bonus);
  return id && id !== 'resupply' && !slots.includes(id)
    ? (slots.includes('resupply') && !available.includes('resupply') ? slots.map(kind => kind === 'resupply' ? id : kind) : [...slots,id]) : slots;
}
export function normalizeKillstreakSelection(value, { fill = true } = {}) {
  const picked = [];
  for (const raw of Array.isArray(value) ? value : []) {
    const id = normalizeKillstreak(raw);
    if (id && !picked.includes(id)) picked.push(id);
    if (picked.length >= KILLSTREAK_SELECTION_COUNT) break;
  }
  if (fill) {
    for (const id of [...DEFAULT_KILLSTREAK_SELECTION, ...KILLSTREAK_ORDER]) {
      if (picked.length >= KILLSTREAK_SELECTION_COUNT) break;
      if (!picked.includes(id)) picked.push(id);
    }
  }
  return KILLSTREAK_ORDER.filter((id) => picked.includes(id)).slice(0, KILLSTREAK_SELECTION_COUNT);
}

export const OFFICIAL_MAP_ORDER = Object.freeze(['highlands', 'depot', 'yard', 'rig', 'switchback', 'foundry']);
export const MAP_ORDER = [...OFFICIAL_MAP_ORDER, 'moon', 'custom-map'];
export const DEFAULT_MAP_ID = 'highlands';
export const MAPS = Object.freeze({
  moon: Object.freeze({ id: 'moon', name: 'LUNAR OUTPOST', short: 'LUNAR OUTPOST' }),
  highlands: Object.freeze({ id: 'highlands', name: 'HIGHLANDS', short: 'HIGHLANDS' }),
  depot: Object.freeze({ id: 'depot', name: 'FREIGHT DEPOT', short: 'DEPOT' }),
  yard: Object.freeze({ id: 'yard', name: 'CONTAINER YARD', short: 'YARD' }),
  rig: Object.freeze({ id: 'rig', name: 'DUST RIG', short: 'RIG' }),
  switchback: Object.freeze({ id: 'switchback', name: 'SWITCHBACK', short: 'SWITCHBACK' }),
  foundry: Object.freeze({ id: 'foundry', name: 'FOUNDRY', short: 'FOUNDRY' }),
  'custom-map': Object.freeze({ id: 'custom-map', name: 'CUSTOM MAP', short: 'CUSTOM' }),
});
export function normalizeMapId(value) {
  const id = String(value || '').toLowerCase();
  return MAPS[id] ? id : DEFAULT_MAP_ID;
}
export function mapSpec(value) {
  return MAPS[normalizeMapId(value)];
}

// Fictional game weapons. Family identifies the shared action contract.
// Every ID has an independent authored model, inventory and game tuning.
export const WEAPON_VARIANTS = Object.freeze({
  vanguard: { family: 'assault', name: 'VANGUARD', role: 'Steady all-rounder', palette: 0x59717b, stripe: 0xbecbd3, tone: 0.93, spec: { mag: 24, damage: 33, cooldownMs: 105, recoilPitch: 0.007, recoilYaw: 0.0038, adsInMs: 168 }, accuracy: { hipDeg: 1.55, fireDeg: 0.14 } },
  kestrel: { family: 'assault', name: 'KESTREL', role: 'Agile carbine', palette: 0x737d58, stripe: 0xe8b856, tone: 1.11, spec: { mag: 26, damage: 29, cooldownMs: 80, adsInMs: 148, adsMoveSpeedScale: 1.0, minDamageScale: 0.56 }, accuracy: { hipDeg: 1.45, fireDeg: 0.24 } },
  cyclone: { family: 'ump', name: 'CYCLONE', role: 'Fast compact skirmisher', palette: 0x46636c, stripe: 0x92cbbf, tone: 1.12, spec: { mag: 22, damage: 26, cooldownMs: 65, reloadMs: 1160, adsInMs: 120, minDamageScale: 0.49 }, accuracy: { hipDeg: 1.05, fireDeg: 0.28 } },
  sentry: { family: 'machineGun', name: 'SENTRY', role: 'Mobile support', palette: 0x5b626f, stripe: 0xceb482, tone: 0.87, spec: { mag: 48, damage: 32, cooldownMs: 108, reloadMs: 2700, adsInMs: 248, adsMoveSpeedScale: 0.86 }, accuracy: { hipDeg: 2.35, fireDeg: 0.18 } },
  warden: { family: 'battleRifle', name: 'WARDEN', role: 'Deliberate precision', palette: 0x586257, stripe: 0xb8b9a8, tone: 0.91, spec: { mag: 4, damage: 90, cooldownMs: 1240, reloadMs: 2250, adsInMs: 224 }, accuracy: { hipDeg: 4.0, fireDeg: 0.08 } },
  oracle: { family: 'sniper', name: 'ORACLE', role: 'Faster follow-up, lower damage', palette: 0x526779, stripe: 0xa8b0bf, tone: 1.08, spec: { mag: 7, damage: 82, cooldownMs: 720, adsInMs: 220, reloadMs: 2100 }, accuracy: { hipDeg: 6.5 } },
  sidekick: { family: 'pistol', name: 'SIDEKICK', role: 'Quick backup', palette: 0x697565, stripe: 0xc6b88c, tone: 1.12, spec: { mag: 18, damage: 28, cooldownMs: 145, reloadMs: 920, adsInMs: 112 }, accuracy: { hipDeg: 1.18 } },
  ember: { family: 'pistol', name: 'EMBER', role: 'Deliberate backup', palette: 0x795b50, stripe: 0xe2a26e, tone: 0.87, spec: { mag: 8, damage: 43, cooldownMs: 245, reloadMs: 1220, adsInMs: 148 }, accuracy: { hipDeg: 1.5, fireDeg: 0.32 } },
  scatter: { family: 'shotgun', name: 'SCATTER', role: 'Light close-range option', palette: 0x5f6d64, stripe: 0xc2c6ae, tone: 1.09, spec: { mag: 5, damage: 12.5, cooldownMs: 700, adsInMs: 135, reloadMs: 580 }, accuracy: { hipDeg: 4.6, adsDeg: 2.7 } },
  maul: { family: 'semiShotgun', name: 'MAUL', role: 'Heavier follow-up option', palette: 0x62606f, stripe: 0xc1a3c5, tone: 0.88, spec: { mag: 5, damage: 14, cooldownMs: 485, reloadMs: 1930, adsInMs: 185 }, accuracy: { hipDeg: 4.8, adsDeg: 2.8 } },
  raptor: { family: 'assault', name: 'RAPTOR', role: 'Light assault rifle · fast handling, small magazine', palette: 0x51615a, stripe: 0xe3b968, tone: 1.04, spec: { mag: 18, damage: 39, cooldownMs: 108, reloadMs: 1450, adsInMs: 136, adsMoveSpeedScale: 1.04, minDamageScale: 0.51 }, accuracy: { hipDeg: 1.6, fireDeg: .31 } },
  ion: { family: 'pistol', name: 'ION', role: 'Fast compact sidearm · light hits, rapid follow-up', palette: 0x535e70, stripe: 0x5bd6d1, tone: 1.19, spec: { mag: 13, damage: 24, cooldownMs: 95, reloadMs: 1050, adsInMs: 105, automatic: true, minDamageScale: .46 }, accuracy: { hipDeg: 1.7, fireDeg: .37, fireMaxDeg: 1.4 } },
  bulwark: { family: 'machineGun', name: 'BULWARK', role: 'Heavy support · deep magazine, slow handling', palette: 0x535650, stripe: 0xb9a17b, tone: .80, spec: { mag: 100, damage: 30, cooldownMs: 110, reloadMs: 4350, adsInMs: 385, adsMoveSpeedScale: .65, sprintOutMs: 385 }, accuracy: { hipDeg: 2.8, fireDeg: .16, fireMaxDeg: 1.6 } },
});
export function weaponFamily(weapon) {
  return WEAPON_VARIANTS[weapon]?.family || weapon;
}
export const WEAPON_ORDER = [
  'pistol',
  'akimbo1887',
  'assault',
  'ump',
  'machineGun',
  'shotgun',
  'semiShotgun',
  'battleRifle',
  'sniper',
  'grenadeLauncher',
  'rpg',
  ...Object.keys(WEAPON_VARIANTS),
  'soccerBall',
];
export const PRIMARY_WEAPONS = ['assault', 'vanguard', 'kestrel', 'ump', 'cyclone', 'machineGun', 'sentry', 'battleRifle', 'warden', 'sniper', 'oracle', 'raptor', 'bulwark', 'soccerBall'];
export const SECONDARY_WEAPONS = ['pistol', 'sidekick', 'ember', 'akimbo1887', 'shotgun', 'scatter', 'semiShotgun', 'maul', 'grenadeLauncher', 'rpg', 'ion'];

export const ATTACHMENT_SLOTS = Object.freeze([
  'optic',
  'muzzle',
  'barrel',
  'magazine',
  'underbarrel',
  'stock',
  'display',
  'foot',
]);
// Digital HUD styles are fictional presentation options, independent of hardware.
const displayPreset = (id, name, short, description, shape, color, weight) => Object.freeze({
  id, name, short, description, slot: 'display',
  compatible: Object.freeze(['pistol', 'akimbo1887', 'assault', 'ump', 'machineGun', 'shotgun', 'semiShotgun', 'battleRifle', 'sniper', 'rpg']),
  display: Object.freeze({ shape, color, weight }),
});
export const ATTACHMENTS = Object.freeze({
  messiFoot:Object.freeze({id:'messiFoot',slot:'foot',name:"MESSI'S LEFT FOOT",short:'10 · LEFT',description:'Wide target cone · curves around nearby edges · close to medium range',compatible:Object.freeze(['soccerBall']),mods:Object.freeze({bulletSpeed:36/34})}),
  cristianoFoot:Object.freeze({id:'cristianoFoot',slot:'foot',name:"CRISTIANO'S RIGHT FOOT",short:'7 · RIGHT',description:'Power kick · all ranges · breaks through destructible cover',compatible:Object.freeze(['soccerBall']),mods:Object.freeze({bulletSpeed:60/34,reloadMs:1.1053,cooldownMs:1.1053,falloffEnd:55/24})}),
  displayHalo: displayPreset('displayHalo', 'HALO', 'HALO', 'Open segmented ring · clear center', 'ring', '#6de9f4', 1.7),
  displayCompass: displayPreset('displayCompass', 'COMPASS', 'COMPASS', 'Diagonal ticks · white', 'diagonal', '#ffffff', 1.65),
  displayFrame: displayPreset('displayFrame', 'FRAME', 'FRAME', 'Corner brackets · amber', 'bracket', '#ffc56c', 1.7),
  displayFocus: displayPreset('displayFocus', 'FOCUS', 'FOCUS', 'Small dot with faint spread marks', 'focus', '#e5f5ee', 1.1),
  displayContrast: displayPreset('displayContrast', 'HIGH CONTRAST', 'CONTRAST', 'Broad outlined cross · yellow', 'cross', '#ffea68', 2.9),
  displaySignal: displayPreset('displaySignal', 'SIGNAL', 'SIGNAL', 'Double-bar cross · cyan', 'double', '#43dfea', 1.65),
  displayOrbit: displayPreset('displayOrbit', 'ORBIT', 'ORBIT', 'Four radial dots · violet', 'dots', '#d7b2ff', 2.2),
  displaySlate: displayPreset('displaySlate', 'SLATE', 'SLATE', 'Thin cross · desaturated teal', 'cross', '#b0dbd7', 1.05),
  // These are fictional arcade loadout modules; effects and names describe
  // Breach's own game rules rather than modifications to real equipment.
  riftLens: Object.freeze({
    id:'riftLens', slot:'optic', name:'RIFT LENS', short:'RIFT',
    description:'Wider view · quicker aim · slower reload',
    compatible:Object.freeze(['pistol','assault','ump','shotgun','semiShotgun','machineGun','battleRifle']),
    adsFov:58, mods:Object.freeze({adsInMs:.91,reloadMs:1.10}),
  }),
  prismLens: Object.freeze({
    id:'prismLens', slot:'optic', name:'PRISM LENS', short:'PRISM',
    description:'Open 2× zoom · slower aim and movement',
    compatible:Object.freeze(['assault','ump','machineGun','battleRifle','semiShotgun']),
    adsFov:35, mods:Object.freeze({adsInMs:1.20}), adsMoveAdd:-.07,
  }),
  tempoCell: Object.freeze({
    id:'tempoCell', slot:'magazine', name:'TEMPO CELL', short:'TEMPO',
    description:'Faster fire · smaller mag · slower reload',
    compatible:Object.freeze(['pistol','assault','ump','machineGun','semiShotgun']),
    mods:Object.freeze({cooldownMs:.87,reloadMs:1.16}),
    magAdd:Object.freeze({pistol:-2,assault:-6,ump:-6,machineGun:-12,semiShotgun:-2}),
  }),
  surgeCell: Object.freeze({
    id:'surgeCell', slot:'magazine', name:'SURGE CELL', short:'SURGE',
    description:'More damage · slower fire · smaller mag',
    compatible:Object.freeze(['pistol','assault','ump','machineGun']),
    mods:Object.freeze({damage:1.13,cooldownMs:1.24}),
    magAdd:Object.freeze({pistol:-3,assault:-5,ump:-5,machineGun:-10}),
  }),
  relayModule: Object.freeze({
    id:'relayModule', slot:'underbarrel', name:'RELAY MODULE', short:'RELAY',
    description:'Quicker reload · slower aim',
    compatible:Object.freeze(['assault','ump','machineGun','semiShotgun','shotgun','battleRifle']),
    mods:Object.freeze({reloadMs:.84,adsInMs:1.17}),
  }),
  dashModule: Object.freeze({
    id:'dashModule', slot:'underbarrel', name:'DASH MODULE', short:'DASH',
    description:'Quicker sprint recovery · slower reload',
    compatible:Object.freeze(['assault','ump','machineGun','semiShotgun','shotgun','battleRifle','sniper']),
    mods:Object.freeze({sprintOutMs:.78,sprintAdsMs:.82,reloadMs:1.14}),
  }),
  redDot: Object.freeze({
    id: 'redDot',
    slot: 'optic',
    name: 'RED DOT',
    short: 'RDS',
    compatible: Object.freeze([
      'battleRifle',
      'pistol',
      'assault',
      'ump',
      'machineGun',
      'shotgun',
      'semiShotgun',
    ]),
    mods: Object.freeze({ adsInMs: 1.06 }),
    adsFov: 44,
  }),
  holoSight: Object.freeze({
    id: 'holoSight',
    slot: 'optic',
    name: 'HOLOGRAPHIC SIGHT',
    short: 'HOLO',
    compatible: Object.freeze(['battleRifle', 'assault', 'ump', 'machineGun', 'semiShotgun']),
    mods: Object.freeze({ adsInMs: 1.1 }),
    adsFov: 40,
  }),
  combatOptic: Object.freeze({
    id: 'combatOptic',
    slot: 'optic',
    name: '3× COMBAT OPTIC',
    short: '3X',
    compatible: Object.freeze(['battleRifle', 'assault', 'machineGun', 'semiShotgun']),
    mods: Object.freeze({ adsInMs: 1.16 }),
    adsMoveAdd: -0.04,
    adsFov: 27,
    zoomLabel: '3X',
  }),
  precisionScope6x: Object.freeze({
    id: 'precisionScope6x',
    slot: 'optic',
    name: 'PRECISION 6X',
    short: '6X',
    compatible: Object.freeze(['sniper']),
    mods: Object.freeze({ adsInMs: 1.04 }),
    adsFov: 12.5,
    zoomLabel: '6X',
  }),
  longRangeScope8x: Object.freeze({
    id: 'longRangeScope8x',
    slot: 'optic',
    name: 'LONG-RANGE 8X',
    short: '8X',
    compatible: Object.freeze(['sniper']),
    mods: Object.freeze({ adsInMs: 1.1 }),
    adsFov: 9.5,
    zoomLabel: '8X',
  }),
  thermalScope4x: Object.freeze({
    id: 'thermalScope4x',
    slot: 'optic',
    name: 'THERMAL 4X',
    short: 'T4X',
    compatible: Object.freeze(['assault', 'ump', 'machineGun', 'shotgun', 'sniper', 'rpg']),
    mods: Object.freeze({ adsInMs: 1.06 }),
    adsFov: 18,
    zoomLabel: '4X',
    thermalMode: 'orange',
  }),
  thermalScope6x: Object.freeze({
    id: 'thermalScope6x',
    slot: 'optic',
    name: 'THERMAL 6X',
    short: 'T6X',
    compatible: Object.freeze(['assault', 'ump', 'machineGun', 'shotgun', 'sniper', 'rpg']),
    mods: Object.freeze({ adsInMs: 1.1 }),
    adsFov: 12.5,
    zoomLabel: '6X',
    thermalMode: 'white',
  }),
  suppressor: Object.freeze({
    id: 'suppressor',
    slot: 'muzzle',
    name: 'SUPPRESSOR',
    short: 'SUP',
    compatible: Object.freeze([
      'battleRifle',
      'pistol',
      'akimbo1887',
      'assault',
      'ump',
      'machineGun',
      'shotgun',
      'sniper',
    ]),
    mods: Object.freeze({ bulletSpeed: 0.93, falloffStart: 0.9, falloffEnd: 0.9, adsInMs: 1.04 }),
    soundScale: 0.84,
  }),
  compensator: Object.freeze({
    id: 'compensator',
    slot: 'muzzle',
    name: 'COMPENSATOR',
    short: 'COMP',
    compatible: Object.freeze(['pistol', 'assault', 'ump', 'machineGun']),
    mods: Object.freeze({
      recoilPitch: 0.82,
      recoilYaw: 0.82,
      recoilMaxPitch: 0.82,
      recoilMaxYaw: 0.82,
      adsInMs: 1.08,
    }),
  }),
  shotgunChoke: Object.freeze({
    id: 'shotgunChoke',
    slot: 'muzzle',
    name: 'SHOTGUN CHOKE',
    short: 'CHOKE',
    compatible: Object.freeze(['shotgun', 'semiShotgun']),
    mods: Object.freeze({ adsInMs: 1.1 }),
    accuracyMods: Object.freeze({ hipDeg: 0.72, adsDeg: 0.72, moveDeg: 0.85, airborneDeg: 0.9, slideDeg: 0.9 }),
  }),
  heavyBarrel: Object.freeze({
    id: 'heavyBarrel',
    slot: 'barrel',
    name: 'HEAVY BARREL',
    short: 'HEAVY',
    compatible: Object.freeze(['assault', 'ump', 'machineGun', 'sniper']),
    mods: Object.freeze({
      bulletSpeed: 1.12,
      falloffStart: 1.15,
      falloffEnd: 1.15,
      adsInMs: 1.12,
      sprintOutMs: 1.08,
    }),
    adsMoveAdd: -0.04,
  }),
  shortBarrel: Object.freeze({
    id: 'shortBarrel',
    slot: 'barrel',
    name: 'SHORT BARREL',
    short: 'SHORT',
    compatible: Object.freeze(['assault', 'ump']),
    mods: Object.freeze({
      bulletSpeed: 0.9,
      falloffStart: 0.86,
      falloffEnd: 0.86,
      adsInMs: 0.9,
      sprintOutMs: 0.86,
      recoilYaw: 1.08,
      recoilMaxYaw: 1.08,
    }),
    adsMoveAdd: 0.05,
  }),
  shotgunLongBarrel: Object.freeze({
    id: 'shotgunLongBarrel',
    slot: 'barrel',
    name: 'LONG BARREL',
    short: 'LONG',
    compatible: Object.freeze(['akimbo1887', 'shotgun', 'semiShotgun']),
    mods: Object.freeze({
      bulletSpeed: 1.08,
      falloffStart: 1.22,
      falloffEnd: 1.22,
      adsInMs: 1.12,
      sprintOutMs: 1.1,
    }),
    accuracyMods: Object.freeze({ hipDeg: 0.9, adsDeg: 0.88, moveDeg: 0.94 }),
  }),
  extendedMag: Object.freeze({
    id: 'extendedMag',
    slot: 'magazine',
    name: 'EXTENDED MAG',
    short: 'EXT',
    compatible: Object.freeze([
      'battleRifle',
      'pistol',
      'assault',
      'ump',
      'machineGun',
      'semiShotgun',
      'sniper',
    ]),
    mods: Object.freeze({ reloadMs: 1.12 }),
    modsByWeapon: Object.freeze({ pistol: Object.freeze({ reloadMs: 1.12, adsInMs: 1.06 }) }),
    magAdd: Object.freeze({
      battleRifle: 2,
      pistol: 6,
      assault: 15,
      ump: 15,
      machineGun: 25,
      semiShotgun: 4,
      sniper: 2,
    }),
  }),
  fmj: Object.freeze({
    id: 'fmj',
    slot: 'magazine',
    name: 'FMJ',
    short: 'FMJ',
    compatible: Object.freeze(['battleRifle', 'pistol', 'assault', 'ump', 'machineGun', 'sniper']),
    mods: Object.freeze({}),
    // Abstract Breach perk: one eligible authored panel per shot.
    coverPass: true,
    coverPassScale: 0.60,
    description: 'Passes one light cover panel; reduced damage afterward.',
  }),
  fastMag: Object.freeze({
    id: 'fastMag',
    slot: 'magazine',
    name: 'FAST MAG',
    short: 'FAST',
    compatible: Object.freeze([
      'battleRifle',
      'pistol',
      'akimbo1887',
      'assault',
      'ump',
      'semiShotgun',
      'sniper',
    ]),
    mods: Object.freeze({ reloadMs: 0.78, adsInMs: 1.06 }),
    modsByWeapon: Object.freeze({
      pistol: Object.freeze({ reloadMs: 0.78 }),
      akimbo1887: Object.freeze({ reloadMs: 0.78 }),
    }),
    magAdd: Object.freeze({ pistol: -3 }),
  }),
  verticalGrip: Object.freeze({
    id: 'verticalGrip',
    slot: 'underbarrel',
    name: 'VERTICAL GRIP',
    short: 'GRIP',
    compatible: Object.freeze(['assault', 'ump', 'machineGun']),
    mods: Object.freeze({
      recoilPitch: 0.84,
      recoilYaw: 0.84,
      recoilMaxPitch: 0.84,
      recoilMaxYaw: 0.84,
      adsInMs: 1.08,
    }),
  }),
  angledGrip: Object.freeze({
    id: 'angledGrip',
    slot: 'underbarrel',
    name: 'ANGLED GRIP',
    short: 'ANG',
    compatible: Object.freeze(['assault', 'ump', 'machineGun']),
    mods: Object.freeze({
      adsInMs: 0.88,
      sprintOutMs: 0.92,
      recoilPitch: 1.08,
      recoilYaw: 1.08,
      recoilMaxPitch: 1.08,
      recoilMaxYaw: 1.08,
    }),
  }),
  bipod: Object.freeze({
    id: 'bipod',
    slot: 'underbarrel',
    name: 'BIPOD',
    short: 'BIPOD',
    compatible: Object.freeze(['machineGun']),
    mods: Object.freeze({}),
    conditionalRecoilScale: 0.55,
  }),
  laser: Object.freeze({
    id: 'laser',
    slot: 'underbarrel',
    name: 'LASER',
    short: 'LASER',
    compatible: Object.freeze([
      'battleRifle',
      'pistol',
      'akimbo1887',
      'assault',
      'ump',
      'machineGun',
      'shotgun',
      'semiShotgun',
      'sniper',
      'rpg',
    ]),
    mods: Object.freeze({}),
    accuracyMods: Object.freeze({
      hipDeg: 0.82,
      adsDeg: 0.95,
      moveDeg: 0.84,
      airborneDeg: 0.84,
      slideDeg: 0.84,
      fireDeg: 0.92,
      fireMaxDeg: 0.92,
    }),
  }),
  lightweightStock: Object.freeze({
    id: 'lightweightStock',
    slot: 'stock',
    name: 'LIGHTWEIGHT STOCK',
    short: 'LIGHT',
    compatible: Object.freeze(['akimbo1887', 'assault', 'ump', 'machineGun']),
    mods: Object.freeze({ recoilYaw: 1.12, recoilMaxYaw: 1.12 }),
    adsMoveAdd: 0.08,
    adsMoveAddByWeapon: Object.freeze({ akimbo1887: -0.08 }),
  }),
  fullStock: Object.freeze({
    id: 'fullStock',
    slot: 'stock',
    name: 'FULL STOCK',
    short: 'FULL',
    compatible: Object.freeze(['assault', 'ump', 'machineGun']),
    mods: Object.freeze({
      recoilPitch: 0.88,
      recoilYaw: 0.84,
      recoilMaxPitch: 0.88,
      recoilMaxYaw: 0.84,
      adsInMs: 1.08,
    }),
    adsMoveAdd: -0.08,
  }),
  compactStock: Object.freeze({
    id: 'compactStock',
    slot: 'stock',
    name: 'COMPACT STOCK',
    short: 'COMPCT',
    compatible: Object.freeze(['assault', 'ump']),
    mods: Object.freeze({
      adsInMs: 0.92,
      sprintOutMs: 0.9,
      recoilPitch: 1.12,
      recoilYaw: 1.24,
      recoilMaxPitch: 1.12,
      recoilMaxYaw: 1.24,
    }),
    adsMoveAdd: 0.1,
  }),
});
export function attachmentSpec(id) {
  return ATTACHMENTS[String(id || '')] || null;
}
function attachmentFieldForWeapon(item, field, weapon) {
  const map = item?.[`${field}ByWeapon`];
  if (map && Object.prototype.hasOwnProperty.call(map, weapon)) return map[weapon];
  if (map && Object.prototype.hasOwnProperty.call(map, weaponFamily(weapon))) return map[weaponFamily(weapon)];
  return item?.[field];
}
export function attachmentModsForWeapon(itemOrId, weapon) {
  const item = typeof itemOrId === 'string' ? attachmentSpec(itemOrId) : itemOrId;
  return attachmentFieldForWeapon(item, 'mods', weapon) || {};
}
export function attachmentAccuracyModsForWeapon(itemOrId, weapon) {
  const item = typeof itemOrId === 'string' ? attachmentSpec(itemOrId) : itemOrId;
  return attachmentFieldForWeapon(item, 'accuracyMods', weapon) || {};
}
export function attachmentAdsMoveAddForWeapon(itemOrId, weapon) {
  const item = typeof itemOrId === 'string' ? attachmentSpec(itemOrId) : itemOrId;
  const value = attachmentFieldForWeapon(item, 'adsMoveAdd', weapon);
  return Number.isFinite(Number(value)) ? Number(value) : 0;
}
export function attachmentOptionsForWeapon(weapon, slot = '') {
  const safe = Object.prototype.hasOwnProperty.call(WEAPON_SPECS, weapon) ? weapon : 'pistol',
    wanted = String(slot || '');
  return Object.values(ATTACHMENTS)
    .filter((item) => (!wanted || item.slot === wanted) && (item.compatible.includes(safe) || item.compatible.includes(weaponFamily(safe))))
    .map((item) =>
      safe === 'akimbo1887' && item.id === 'fastMag' ? { ...item, name: 'SHELL CARRIER' } : item,
    );
}
export function normalizeWeaponAttachments(weapon, value = {}) {
  const safe = Object.prototype.hasOwnProperty.call(WEAPON_SPECS, weapon) ? weapon : 'pistol',
    raw = value && typeof value === 'object' ? value : {},
    out = {};
  for (const slot of ATTACHMENT_SLOTS) {
    const id = String(raw[slot] || ''),
      spec = ATTACHMENTS[id];
    out[slot] = spec && spec.slot === slot && (spec.compatible.includes(safe) || spec.compatible.includes(weaponFamily(safe))) ? id : '';
  }
  if(safe!=='soccerBall')delete out.foot;
  return out;
}
export function attachmentIdsForWeapon(weapon, value = {}) {
  const normalized = normalizeWeaponAttachments(weapon, value);
  return ATTACHMENT_SLOTS.map((slot) => normalized[slot]).filter(Boolean);
}
export function weaponHasAttachment(weapon, value, id) {
  return attachmentIdsForWeapon(weapon, value).includes(String(id || ''));
}
function applyNumericMods(target, mods) {
  for (const [key, mult] of Object.entries(mods || {})) {
    if (Number.isFinite(Number(target[key])) && Number.isFinite(Number(mult)))
      target[key] = Number(target[key]) * Number(mult);
  }
}
export function resolveWeaponSpec(weapon, attachments = {}) {
  const safe = Object.prototype.hasOwnProperty.call(WEAPON_SPECS, weapon) ? weapon : 'pistol',
    out = { ...WEAPON_SPECS[safe] },
    normalized = normalizeWeaponAttachments(safe, attachments);
  for (const id of attachmentIdsForWeapon(safe, normalized)) {
    const item = ATTACHMENTS[id];
    applyNumericMods(out, attachmentModsForWeapon(item, safe));
    if (item.adsFov != null) out.adsFov = Number(item.adsFov);
    const adsMoveAdd = attachmentAdsMoveAddForWeapon(item, safe);
    if (adsMoveAdd)
      out.adsMoveSpeedScale = Math.max(0.5, Math.min(1.25, Number(out.adsMoveSpeedScale || 1) + adsMoveAdd));
    const magAdd = item.magAdd?.[safe] ?? item.magAdd?.[weaponFamily(safe)];
    if (magAdd) out.mag = Math.max(1, Math.round(Number(out.mag || 1) + Number(magAdd)));
  }
  for (const key of ['mag', 'reloadMs', 'cooldownMs', 'adsInMs', 'adsOutMs', 'sprintOutMs', 'sprintAdsMs'])
    if (Number.isFinite(Number(out[key])))
      out[key] = Math.max(key === 'mag' ? 1 : 0, Math.round(Number(out[key])));
  return out;
}
export function resolveWeaponAccuracy(weapon, attachments = {}) {
  const safe = Object.prototype.hasOwnProperty.call(WEAPON_ACCURACY, weapon) ? weapon : 'pistol',
    out = { ...WEAPON_ACCURACY[safe] };
  for (const id of attachmentIdsForWeapon(safe, attachments))
    applyNumericMods(out, attachmentAccuracyModsForWeapon(ATTACHMENTS[id], safe));
  return out;
}
// Preserve the next beat of a held burst across frame boundaries. Carry at
// most one 30 Hz frame. Missed rounds never build up during a stall.
export function nextFireDeadline(now, due, interval, repeating) {
  const slip = now - due;
  if (!repeating || !due || slip >= interval) return now + interval;
  return Math.max(due, now - Math.min(34, interval * 0.45)) + interval;
}

export function resolveWeaponRules(settings, weapon, attachments = {}) {
  const safe = Object.prototype.hasOwnProperty.call(WEAPON_SPECS, weapon) ? weapon : 'pistol',
    base = WEAPON_SPECS[safe],
    spec = resolveWeaponSpec(safe, attachments),
    defaults = DEFAULT_WORLD_SETTINGS.weapons[safe],
    rules = settings?.weapons?.[safe] || defaults;
  const value = (key) => (Number.isFinite(Number(rules[key])) ? Number(rules[key]) : defaults[key]);
  return {
    ...rules,
    spec,
    mag: spec.mag,
    damage: (value('damage') * spec.damage) / base.damage,
    speed: (value('speed') * spec.bulletSpeed) / base.bulletSpeed,
    reloadMs: (value('reloadMs') * spec.reloadMs) / base.reloadMs,
    cooldownMs: (value('cooldownMs') * spec.cooldownMs) / base.cooldownMs,
  };
}
export function attachmentSoundScale(weapon, attachments = {}) {
  let scale = 1;
  for (const id of attachmentIdsForWeapon(weapon, attachments)) {
    const value = Number(ATTACHMENTS[id]?.soundScale);
    if (Number.isFinite(value)) scale *= value;
  }
  return Math.max(0.2, Math.min(1, scale));
}
export const WEAPON_SPECS = {
  soccerBall:{name:'SOCCER BALL',short:'BALL',type:'ARCADE PRIMARY',mag:1,damage:100,playerPenetrationRetention:0,reloadMs:1900,cooldownMs:1900,bulletSpeed:34,lifetimeMs:3500,adsFov:70,adsInMs:100,adsOutMs:100,adsMoveSpeedScale:1,sprintOutMs:150,sprintAdsMs:100,pellets:1,headshotMultiplier:1,headshotMinDamage:100,falloffStart:24,falloffEnd:24,minDamageScale:1,recoilPitch:0,recoilYaw:0,firstShotRecoilScale:0,recoilMaxPitch:0,recoilRecovery:16,recoilRecoveryDelayMs:0,projectileRadius:.14},
  // Combat baseline: fast close-range lethality with clear handling/range roles.
  // adsInMs/adsOutMs drive the actual ADS transition and adsMoveSpeedScale is
  // enforced by both client prediction and server movement validation.
  pistol: {
    name: 'GLOCK 19',
    short: 'G19',
    type: 'PISTOL',
    mag: 15,
    damage: 34,
    playerPenetrationRetention: 0.4,
    reloadMs: 1050,
    cooldownMs: 170,
    bulletSpeed: 320,
    lifetimeMs: 2600,
    adsFov: 54,
    adsInMs: 130,
    adsOutMs: 105,
    adsMoveSpeedScale: 1.0,
    sprintOutMs: 95,
    sprintAdsMs: 85,
    pellets: 1,
    headshotMultiplier: 1.55,
    headshotMinDamage: 0,
    falloffStart: 22,
    falloffEnd: 52,
    minDamageScale: 0.68,
    recoilPitch: 0.0188,
    recoilYaw: 0.0062,
    firstShotRecoilScale: 0.46,
    recoilMaxPitch: 0.048,
    recoilRecovery: 16.5,
    recoilRecoveryDelayMs: 42,
  },
  akimbo1887: {
    name: 'WINCHESTER 1887 · DUAL',
    short: '1887 ×2',
    type: 'LEVER-ACTION SHOTGUNS',
    mag: 14,
    damage: 14,
    playerPenetrationRetention: 0.16,
    reloadMs: 2900,
    cooldownMs: 1250,
    bulletSpeed: 295,
    lifetimeMs: 1300,
    adsFov: 70,
    adsInMs: 0,
    adsOutMs: 0,
    adsMoveSpeedScale: 1.0,
    sprintOutMs: 175,
    sprintAdsMs: 0,
    pellets: 8,
    headshotMultiplier: 1.0,
    headshotMinDamage: 0,
    falloffStart: 6,
    falloffEnd: 17,
    minDamageScale: 0.28,
    recoilPitch: 0.04,
    recoilYaw: 0.0092,
    firstShotRecoilScale: 0.78,
    recoilMaxPitch: 0.064,
    recoilRecovery: 9.6,
    recoilRecoveryDelayMs: 85,
    akimbo: true,
  },
  assault: {
    name: 'FN SCAR-L',
    short: 'SCAR-L',
    type: 'ASSAULT RIFLE',
    mag: 30,
    damage: 36,
    playerPenetrationRetention: 0.66,
    reloadMs: 1550,
    cooldownMs: 95,
    bulletSpeed: 390,
    lifetimeMs: 2400,
    adsFov: 46,
    adsInMs: 185,
    adsOutMs: 145,
    adsMoveSpeedScale: 0.92,
    sprintOutMs: 165,
    sprintAdsMs: 140,
    pellets: 1,
    headshotMultiplier: 1.45,
    headshotMinDamage: 0,
    falloffStart: 36,
    falloffEnd: 86,
    minDamageScale: 0.66,
    recoilPitch: 0.0092,
    recoilYaw: 0.005,
    firstShotRecoilScale: 0.28,
    recoilMaxPitch: 0.084,
    recoilMaxYaw: 0.039,
    recoilRecovery: 11.3,
    recoilRecoveryDelayMs: 55,
    automatic: true,
  },
  ump: {
    name: 'HK UMP45',
    short: 'UMP45',
    type: 'SUBMACHINE GUN',
    mag: 30,
    damage: 35,
    playerPenetrationRetention: 0.5,
    reloadMs: 1350,
    cooldownMs: 75,
    bulletSpeed: 340,
    lifetimeMs: 2300,
    adsFov: 49,
    adsInMs: 140,
    adsOutMs: 115,
    adsMoveSpeedScale: 1.02,
    sprintOutMs: 115,
    sprintAdsMs: 100,
    pellets: 1,
    headshotMultiplier: 1.5,
    headshotMinDamage: 0,
    falloffStart: 18,
    falloffEnd: 48,
    minDamageScale: 0.55,
    recoilPitch: 0.0074,
    recoilYaw: 0.0046,
    firstShotRecoilScale: 0.24,
    recoilMaxPitch: 0.068,
    recoilMaxYaw: 0.034,
    recoilRecovery: 14.5,
    recoilRecoveryDelayMs: 40,
    automatic: true,
  },
  machineGun: {
    name: 'M249',
    short: 'M249',
    type: 'LIGHT MACHINE GUN',
    mag: 75,
    damage: 35,
    playerPenetrationRetention: 0.82,
    reloadMs: 3700,
    cooldownMs: 95,
    bulletSpeed: 410,
    lifetimeMs: 2500,
    adsFov: 48,
    adsInMs: 300,
    adsOutMs: 225,
    adsMoveSpeedScale: 0.78,
    sprintOutMs: 320,
    sprintAdsMs: 270,
    pellets: 1,
    headshotMultiplier: 1.45,
    headshotMinDamage: 0,
    falloffStart: 42,
    falloffEnd: 105,
    minDamageScale: 0.76,
    recoilPitch: 0.0088,
    recoilYaw: 0.0065,
    firstShotRecoilScale: 0.32,
    recoilMaxPitch: 0.076,
    recoilMaxYaw: 0.052,
    recoilRecovery: 9.4,
    recoilRecoveryDelayMs: 68,
    automatic: true,
  },
  shotgun: {
    name: 'REMINGTON 870',
    short: '870',
    type: 'PUMP-ACTION SHOTGUN',
    mag: 6,
    damage: 15,
    playerPenetrationRetention: 0.18,
    centerPelletDamageScale: 2.0,
    reloadMs: 650,
    cooldownMs: 850,
    bulletSpeed: 315,
    lifetimeMs: 1250,
    adsFov: 52,
    adsInMs: 170,
    adsOutMs: 140,
    adsMoveSpeedScale: 0.96,
    sprintOutMs: 175,
    sprintAdsMs: 150,
    pellets: 8,
    headshotMultiplier: 1.05,
    headshotMinDamage: 0,
    falloffStart: 8.5,
    falloffEnd: 20,
    minDamageScale: 0.28,
    recoilPitch: 0.0405,
    recoilYaw: 0.0095,
    firstShotRecoilScale: 0.8,
    recoilMaxPitch: 0.061,
    recoilRecovery: 9.4,
    recoilRecoveryDelayMs: 82,
    shellReload: true,
  },
  semiShotgun: {
    name: 'SAIGA-12',
    short: 'SAIGA-12',
    type: 'SEMI-AUTO SHOTGUN',
    mag: 8,
    damage: 11.5,
    playerPenetrationRetention: 0.14,
    centerPelletDamageScale: 1.75,
    reloadMs: 1750,
    cooldownMs: 330,
    bulletSpeed: 315,
    lifetimeMs: 1250,
    adsFov: 51,
    adsInMs: 165,
    adsOutMs: 135,
    adsMoveSpeedScale: 0.97,
    sprintOutMs: 165,
    sprintAdsMs: 145,
    pellets: 8,
    headshotMultiplier: 1.05,
    headshotMinDamage: 0,
    falloffStart: 6.5,
    falloffEnd: 18.5,
    minDamageScale: 0.28,
    recoilPitch: 0.0285,
    recoilYaw: 0.0115,
    firstShotRecoilScale: 0.56,
    recoilMaxPitch: 0.07,
    recoilRecovery: 9.2,
    recoilRecoveryDelayMs: 68,
  },
  battleRifle: {
    name: 'BATTLE RIFLE',
    short: 'BR',
    type: 'BOLT-ACTION RIFLE',
    mag: 6,
    damage: 80,
    playerPenetrationRetention: 0.78,
    reloadMs: 2050,
    cooldownMs: 1000,
    bulletSpeed: 620,
    lifetimeMs: 2200,
    adsFov: 43,
    adsInMs: 205,
    adsOutMs: 150,
    adsMoveSpeedScale: 0.86,
    sprintOutMs: 215,
    sprintAdsMs: 165,
    pellets: 1,
    headshotMultiplier: 1.5,
    headshotMinDamage: 0,
    falloffStart: 65,
    falloffEnd: 140,
    minDamageScale: 0.72,
    recoilPitch: 0.046,
    recoilYaw: 0.008,
    firstShotRecoilScale: 0.78,
    recoilMaxPitch: 0.074,
    recoilRecovery: 9.2,
    recoilRecoveryDelayMs: 95,
    action: 'bolt',
  },
  sniper: {
    name: 'SVD DRAGUNOV',
    short: 'SVD',
    type: 'SEMI-AUTO SNIPER RIFLE',
    mag: 5,
    damage: 115,
    playerPenetrationRetention: 0.92,
    lowerBodyDamageScale: 0.76,
    armDamageScale: 0.72,
    reloadMs: 1950,
    cooldownMs: 1100,
    bulletSpeed: 760,
    lifetimeMs: 2000,
    adsFov: 18,
    adsInMs: 250,
    adsOutMs: 175,
    adsMoveSpeedScale: 0.72,
    sprintOutMs: 290,
    sprintAdsMs: 190,
    pellets: 1,
    headshotMultiplier: 1.5,
    headshotMinDamage: 0,
    falloffStart: 145,
    falloffEnd: 230,
    minDamageScale: 0.9,
    recoilPitch: 0.066,
    recoilYaw: 0.0112,
    firstShotRecoilScale: 0.84,
    recoilMaxPitch: 0.087,
    recoilRecovery: 7.9,
    recoilRecoveryDelayMs: 100,
  },
  grenadeLauncher: {
    name: 'M79',
    short: 'M79',
    type: 'GRENADE LAUNCHER',
    mag: 1,
    damage: 25,
    playerPenetrationRetention: 0,
    reloadMs: 1800,
    cooldownMs: 1200,
    bulletSpeed: 34,
    lifetimeMs: 3000,
    adsFov: 52,
    adsInMs: 220,
    adsOutMs: 175,
    adsMoveSpeedScale: 0.88,
    sprintOutMs: 240,
    sprintAdsMs: 200,
    pellets: 1,
    headshotMultiplier: 1,
    headshotMinDamage: 0,
    falloffStart: 999,
    falloffEnd: 1000,
    minDamageScale: 1,
    recoilPitch: 0.045,
    recoilYaw: 0.0085,
    firstShotRecoilScale: 0.78,
    recoilMaxPitch: 0.068,
    recoilRecovery: 8.2,
    recoilRecoveryDelayMs: 105,
    projectileGravity: 13.5,
    projectileRadius: 0.11,
    launchPitchDeg: 5.0,
    explosionRadius: 5.0,
    explosionDamage: 115,
  },
  rpg: {
    name: 'RPG-7',
    short: 'RPG-7',
    type: 'ROCKET LAUNCHER',
    mag: 1,
    damage: 30,
    playerPenetrationRetention: 0,
    reloadMs: 2650,
    cooldownMs: 1650,
    bulletSpeed: 52,
    lifetimeMs: 4300,
    adsFov: 50,
    adsInMs: 300,
    adsOutMs: 230,
    adsMoveSpeedScale: 0.76,
    sprintOutMs: 320,
    sprintAdsMs: 270,
    pellets: 1,
    headshotMultiplier: 1,
    headshotMinDamage: 0,
    falloffStart: 999,
    falloffEnd: 1000,
    minDamageScale: 1,
    recoilPitch: 0.0535,
    recoilYaw: 0.0075,
    firstShotRecoilScale: 0.84,
    recoilMaxPitch: 0.076,
    recoilRecovery: 7.4,
    recoilRecoveryDelayMs: 115,
    projectileGravity: 0,
    projectileRadius: 0.085,
    explosionRadius: 6.2,
    explosionDamage: 150,
  },
};
for (const [id, variant] of Object.entries(WEAPON_VARIANTS)) {
  WEAPON_SPECS[id] = {
    ...WEAPON_SPECS[variant.family], ...variant.spec,
    name: variant.name, short: variant.name, role: variant.role,
  };
}
// Accuracy is centered on the reticle. Movement, stance, airborne state and
// sustained-fire heat widen the cone around that center; they never offset the
// cone sideways from the player's aim direction.
export const WEAPON_ACCURACY = {
  soccerBall:{hipDeg:0,adsDeg:0,moveDeg:0,adsMoveScale:0,airborneDeg:0,crouchScale:1,slideDeg:0,fireDeg:0,fireMaxDeg:0,heatRecoveryMs:200},
  pistol: {
    hipDeg: 1.05,
    adsDeg: 0.08,
    moveDeg: 0.56,
    adsMoveScale: 0.33,
    airborneDeg: 1.45,
    crouchScale: 0.78,
    slideDeg: 0.66,
    fireDeg: 0.25,
    fireMaxDeg: 0.92,
    heatRecoveryMs: 155,
  },
  akimbo1887: {
    hipDeg: 5.1,
    adsDeg: 5.1,
    moveDeg: 1.0,
    adsMoveScale: 1,
    airborneDeg: 2.1,
    crouchScale: 0.9,
    slideDeg: 1.1,
    fireDeg: 0.08,
    fireMaxDeg: 0.28,
    heatRecoveryMs: 255,
  },
  assault: {
    hipDeg: 1.8,
    adsDeg: 0.06,
    moveDeg: 0.88,
    adsMoveScale: 0.29,
    airborneDeg: 1.82,
    crouchScale: 0.78,
    slideDeg: 1.04,
    fireDeg: 0.18,
    fireMaxDeg: 0.9,
    heatRecoveryMs: 205,
  },
  ump: {
    hipDeg: 1.25,
    adsDeg: 0.09,
    moveDeg: 0.55,
    adsMoveScale: 0.25,
    airborneDeg: 1.48,
    crouchScale: 0.8,
    slideDeg: 0.7,
    fireDeg: 0.22,
    fireMaxDeg: 1.08,
    heatRecoveryMs: 175,
  },
  machineGun: {
    hipDeg: 2.6,
    adsDeg: 0.075,
    moveDeg: 1.24,
    adsMoveScale: 0.4,
    airborneDeg: 2.42,
    crouchScale: 0.74,
    slideDeg: 1.48,
    fireDeg: 0.19,
    fireMaxDeg: 0.96,
    heatRecoveryMs: 280,
  },
  shotgun: {
    hipDeg: 4.3,
    adsDeg: 2.25,
    moveDeg: 0.92,
    adsMoveScale: 0.48,
    airborneDeg: 1.52,
    crouchScale: 0.86,
    slideDeg: 0.72,
    fireDeg: 0.04,
    fireMaxDeg: 0.14,
    heatRecoveryMs: 230,
  },
  semiShotgun: {
    hipDeg: 5.0,
    adsDeg: 3.0,
    moveDeg: 1.05,
    adsMoveScale: 0.53,
    airborneDeg: 1.7,
    crouchScale: 0.89,
    slideDeg: 0.84,
    fireDeg: 0.18,
    fireMaxDeg: 0.72,
    heatRecoveryMs: 270,
  },
  battleRifle: {
    hipDeg: 3.4,
    adsDeg: 0.035,
    moveDeg: 1.1,
    adsMoveScale: 0.26,
    airborneDeg: 2.5,
    crouchScale: 0.76,
    slideDeg: 1.35,
    fireDeg: 0.05,
    fireMaxDeg: 0.16,
    heatRecoveryMs: 290,
  },
  sniper: {
    hipDeg: 7.0,
    adsDeg: 0.02,
    moveDeg: 1.85,
    adsMoveScale: 0.24,
    airborneDeg: 3.6,
    crouchScale: 0.74,
    slideDeg: 2.25,
    fireDeg: 0.04,
    fireMaxDeg: 0.12,
    heatRecoveryMs: 330,
  },
  grenadeLauncher: {
    hipDeg: 1.5,
    adsDeg: 0.24,
    moveDeg: 0.82,
    adsMoveScale: 0.4,
    airborneDeg: 1.75,
    crouchScale: 0.85,
    slideDeg: 1.1,
    fireDeg: 0.04,
    fireMaxDeg: 0.08,
    heatRecoveryMs: 350,
  },
  rpg: {
    hipDeg: 2.0,
    adsDeg: 0.3,
    moveDeg: 1.02,
    adsMoveScale: 0.44,
    airborneDeg: 2.1,
    crouchScale: 0.88,
    slideDeg: 1.3,
    fireDeg: 0.04,
    fireMaxDeg: 0.08,
    heatRecoveryMs: 390,
  },
};
for (const [id, variant] of Object.entries(WEAPON_VARIANTS))
  WEAPON_ACCURACY[id] = { ...WEAPON_ACCURACY[variant.family], ...variant.accuracy };

function clamp01(value) {
  return Math.max(0, Math.min(1, Number(value) || 0));
}
export function weaponHeatAfterDelay(weapon, heat, deltaMs) {
  const accuracy = WEAPON_ACCURACY[weapon] || WEAPON_ACCURACY.pistol,
    recovery = Math.max(40, Number(accuracy.heatRecoveryMs) || 200),
    dt = Math.max(0, Number(deltaMs) || 0);
  return Math.max(0, (Number(heat) || 0) * Math.exp(-dt / recovery));
}
export function weaponHeatAfterShot(weapon, heat) {
  const accuracy = WEAPON_ACCURACY[weapon] || WEAPON_ACCURACY.pistol,
    maxHeat = Math.max(
      1,
      (Number(accuracy.fireMaxDeg) || 0) / Math.max(0.001, Number(accuracy.fireDeg) || 0.001),
    );
  return Math.min(maxHeat, Math.max(0, Number(heat) || 0) + 1);
}
export function weaponSpreadRadians(
  weapon,
  moveSpeed,
  runSpeed,
  adsAmount = 0,
  crouched = false,
  airborne = false,
  shotHeat = 0,
  sliding = false,
  attachments = {},
) {
  const accuracy = resolveWeaponAccuracy(weapon, attachments),
    ads = clamp01(adsAmount),
    moveRatio = Math.max(0, Math.min(1, (Number(moveSpeed) || 0) / Math.max(0.1, Number(runSpeed) || 0.1)));
  // CoD-style iron/scope ADS is sight-authoritative for single-projectile guns:
  // at full ADS the visible sight point is the shot direction. Recoil moves that
  // aim ray; a hidden random cone must not move the bullet away from the post.
  if (
    ads >= 0.985 &&
    (['pistol', 'assault', 'ump', 'machineGun', 'sniper'].includes(weaponFamily(weapon)))
  )
    return 0;
  const base = accuracy.hipDeg + (accuracy.adsDeg - accuracy.hipDeg) * ads,
    moveScale = 1 + (accuracy.adsMoveScale - 1) * ads;
  let degrees = base + accuracy.moveDeg * moveRatio * moveScale;
  if (airborne) degrees += accuracy.airborneDeg * (1 - 0.18 * ads);
  if (sliding && !airborne) degrees += Math.max(0, Number(accuracy.slideDeg) || 0) * (1 - 0.28 * ads);
  else if (crouched && !airborne) degrees *= accuracy.crouchScale;
  const firePenalty =
    Math.min(accuracy.fireMaxDeg, Math.max(0, Number(shotHeat) || 0) * accuracy.fireDeg) * (1 - 0.42 * ads);
  degrees += firePenalty;
  return (Math.max(0, degrees) * Math.PI) / 180;
}

export function weaponDamageAtDistance(weapon, baseDamage, distance, headshot = false, attachments = {}) {
  const spec = resolveWeaponSpec(weapon, attachments),
    base = Math.max(0, Number(baseDamage) || 0),
    d = Math.max(0, Number(distance) || 0);
  const start = Math.max(0, Number(spec.falloffStart) || 0),
    end = Math.max(start + 0.001, Number(spec.falloffEnd) || start + 0.001),
    minScale = Math.max(0, Math.min(1, Number(spec.minDamageScale) || 1));
  const t = Math.max(0, Math.min(1, (d - start) / (end - start))),
    scaled = base * (1 - (1 - minScale) * t);
  if (!headshot) return scaled;
  return Math.max(
    Number(spec.headshotMinDamage) || 0,
    scaled * Math.max(1, Number(spec.headshotMultiplier) || 1),
  );
}

export function weaponZoneDamageScale(weapon, zone = 'upper') {
  const spec = WEAPON_SPECS[weapon] || WEAPON_SPECS.pistol;
  if (zone === 'lower') return Math.max(0, Math.min(1, Number(spec.lowerBodyDamageScale) || 1));
  if (zone === 'arm') return Math.max(0, Math.min(1, Number(spec.armDamageScale) || 1));
  return 1;
}

export const MOVEMENT_FEEL = Object.freeze({
  groundAcceleration: 80,
  groundBraking: 108,
  airAcceleration: 16,
  coyoteTimeMs: 105,
  jumpBufferMs: 130,
  sprintSpeedMultiplier: 1.28,
  sprintMinForward: 0.35,
  sprintMinInput: 0.55,
  slideDurationMs: 650,
  slideStartSpeedMultiplier: 1.72,
  slideEndSpeedMultiplier: 0.1,
  slideSteer: 0.12,
  slideRecoveryMs: 200,
  slideServerGraceMs: 900,
});

export const WEAPON_SWITCH_MS = 280;

export const CROUCH_HEIGHT = 1.08;
export const CROUCH_SPEED_MULTIPLIER = 0.62;
export const TACTICAL_EQUIPMENT = ['flash', 'smoke', ...Object.keys(TACTICAL_PULSES)];
export const LETHAL_EQUIPMENT = ['sticky', 'frag'];
export const EQUIPMENT_CAPS = Object.fromEntries([...TACTICAL_EQUIPMENT, ...LETHAL_EQUIPMENT].map(id => [id, 1]));
export const EQUIPMENT_SPECS = Object.freeze({
  ...Object.fromEntries(Object.entries(TACTICAL_PULSES).map(([id, spec]) => [id, Object.freeze({ ...spec, slot: 'tactical' })])),
  flash: Object.freeze({ name: 'FLASHBANG', short: 'FLASH', slot: 'tactical' }),
  smoke: Object.freeze({ name: 'SMOKE GRENADE', short: 'SMOKE', slot: 'tactical' }),
  sticky: Object.freeze({ name: 'SEMTEX', short: 'SEMTEX', slot: 'lethal' }),
  frag: Object.freeze({ name: 'FRAG GRENADE', short: 'FRAG', slot: 'lethal' }),
});
export function normalizeTactical(value) {
  return TACTICAL_EQUIPMENT.includes(value) ? value : 'flash';
}
export function normalizeLethal(value) {
  return LETHAL_EQUIPMENT.includes(value) ? value : 'sticky';
}
export function equipmentForLoadout(tactical = 'flash', lethal = 'sticky') {
  const out = Object.fromEntries(Object.keys(EQUIPMENT_CAPS).map((name) => [name, 0]));
  const t = normalizeTactical(tactical),
    l = normalizeLethal(lethal);
  out[t] = EQUIPMENT_CAPS[t];
  out[l] = EQUIPMENT_CAPS[l];
  return out;
}

export const LOADOUT_CLASS_COUNT = 5;
export const LOADOUT_CLASS_IDS = Object.freeze(
  Array.from({ length: 10 }, (_, i) => `class${i + 1}`),
);
const LOADOUT_CLASS_PRESETS = Object.freeze([
  Object.freeze({
    name: 'CLASS 1',
    primaryWeapon: 'assault',
    secondaryWeapon: 'pistol',
    tactical: 'flash',
    lethal: 'sticky',
  }),
  Object.freeze({
    name: 'CLASS 2',
    primaryWeapon: 'ump',
    secondaryWeapon: 'pistol',
    tactical: 'flash',
    lethal: 'frag',
  }),
  Object.freeze({
    name: 'CLASS 3',
    primaryWeapon: 'machineGun',
    secondaryWeapon: 'pistol',
    tactical: 'smoke',
    lethal: 'sticky',
  }),
  Object.freeze({
    name: 'CLASS 4',
    primaryWeapon: 'assault',
    secondaryWeapon: 'shotgun',
    tactical: 'flash',
    lethal: 'frag',
  }),
  Object.freeze({
    name: 'CLASS 5',
    primaryWeapon: 'sniper',
    secondaryWeapon: 'pistol',
    tactical: 'smoke',
    lethal: 'sticky',
  }),
]);
// Arcade melee choices are separate from firearm inventory/ammunition.
export const MELEE_ORDER = Object.freeze(['sword', 'commando', 'glove']);
export const MELEE_SPECS = Object.freeze({
  sword: Object.freeze({name:'Ninja Sword',short:'Ninja Sword',description:'One-hit sweeping strike. Longer recovery.',damage:100,reach:2.45,cone:.50,cooldownMs:950,push:2,lift:0}),
  commando: Object.freeze({name:'Commando',short:'Commando',description:'Fast, precise one-hit strike.',damage:100,reach:1.9,cone:.65,cooldownMs:575,push:1,lift:0}),
  glove: Object.freeze({name:'Punching Glove',short:'Glove',description:'One-hit punch at close range.',damage:100,reach:1.65,cone:.45,cooldownMs:410,push:3.5,lift:.4}),
});
export function normalizeMelee(value, fallback='commando') {
  return MELEE_ORDER.includes(value) ? value : MELEE_ORDER.includes(fallback) ? fallback : 'commando';
}
export function normalizeLoadoutClassId(value) {
  const id = String(value || '');
  return LOADOUT_CLASS_IDS.includes(id) ? id : LOADOUT_CLASS_IDS[0];
}
export function normalizeLoadoutClassName(value, index = 0) {
  const clean = String(value || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 18);
  return clean || `CLASS ${Math.max(1, Math.min(LOADOUT_CLASS_IDS.length, Number(index) + 1))}`;
}
export function normalizeLoadoutDefinition(
  value = {},
  fallback = {
    primaryWeapon: 'assault',
    secondaryWeapon: 'pistol',
    primaryAttachments: {},
    secondaryAttachments: {},
    tactical: 'flash',
    lethal: 'sticky',
  },
) {
  const v = value && typeof value === 'object' ? value : {},
    f = fallback && typeof fallback === 'object' ? fallback : {};
  const requestedPrimary = String(v.primaryWeapon || ''),
    requestedSecondary = String(v.secondaryWeapon || '');
  const fallbackPrimary = PRIMARY_WEAPONS.includes(f.primaryWeapon) ? f.primaryWeapon : 'assault',
    fallbackSecondary = SECONDARY_WEAPONS.includes(f.secondaryWeapon) ? f.secondaryWeapon : 'pistol';
  // v1.44.74 migration: launchers and shotguns moved from the primary pool to the
  // secondary pool. Preserve a saved legacy primary (and its attachments) by
  // moving it into the secondary slot instead of silently replacing it.
  const migratedSecondary =
    SECONDARY_WEAPONS.includes(requestedPrimary) && !PRIMARY_WEAPONS.includes(requestedPrimary)
      ? requestedPrimary
      : '';
  const primaryWeapon = PRIMARY_WEAPONS.includes(requestedPrimary) ? requestedPrimary : fallbackPrimary;
  const secondaryWeapon =
    migratedSecondary ||
    (SECONDARY_WEAPONS.includes(requestedSecondary) ? requestedSecondary : fallbackSecondary);
  const primaryAttachmentSource = PRIMARY_WEAPONS.includes(requestedPrimary)
    ? (v.primaryAttachments ?? f.primaryAttachments)
    : primaryWeapon === f.primaryWeapon
      ? f.primaryAttachments
      : {};
  const secondaryAttachmentSource = migratedSecondary
    ? (v.primaryAttachments ?? (migratedSecondary === f.primaryWeapon ? f.primaryAttachments : {}))
    : (v.secondaryAttachments ?? f.secondaryAttachments);
  return {
    primaryWeapon,
    secondaryWeapon,
    primaryAttachments: normalizeWeaponAttachments(primaryWeapon, primaryAttachmentSource),
    secondaryAttachments: normalizeWeaponAttachments(secondaryWeapon, secondaryAttachmentSource),
    tactical: normalizeTactical(v.tactical ?? f.tactical),
    lethal: normalizeLethal(v.lethal ?? f.lethal),
    melee: normalizeMelee(v.melee, f.melee),
  };
}
export function defaultLoadoutClasses(baseLoadout = null) {
  const out = [];
  for (let i = 0; i < LOADOUT_CLASS_COUNT; i++) {
    const preset = LOADOUT_CLASS_PRESETS[i] || LOADOUT_CLASS_PRESETS[0],
      seed =
        i === 0 && baseLoadout
          ? normalizeLoadoutDefinition(baseLoadout, preset)
          : normalizeLoadoutDefinition(preset, preset);
    out.push({ id: LOADOUT_CLASS_IDS[i], name: normalizeLoadoutClassName(preset.name, i), ...seed });
  }
  return out;
}
export function normalizeLoadoutClasses(value, baseLoadout = null) {
  const fallback = defaultLoadoutClasses(baseLoadout),
    raw = Array.isArray(value) ? value : [];
  // Preserve identity and order across deletion, duplication and legacy saves.
  const unique=new Map();
  for(const item of raw.slice(0,10))
    if(LOADOUT_CLASS_IDS.includes(item?.id)&&!unique.has(item.id))unique.set(item.id,item);
  const ids=unique.size? [...unique.keys()] : LOADOUT_CLASS_IDS.slice(0,LOADOUT_CLASS_COUNT);
  return ids.map((id,i)=>{
    const source=unique.get(id)||raw[i]||fallback[i],
      loadout=normalizeLoadoutDefinition(source,fallback[i]||fallback[0]);
    return { id, name: normalizeLoadoutClassName(source?.name, i), ...loadout };
  });
}
export function loadoutClassById(classes, id, baseLoadout = null) {
  const normalized = normalizeLoadoutClasses(classes, baseLoadout),
    safeId = normalizeLoadoutClassId(id);
  return normalized.find((item) => item.id === safeId) || normalized[0];
}

export const GAME_MODE_ORDER = ['tdm', 'ffa', 'moon', 'infection', 'zombies', 'sandbox'];
export const DEFAULT_GAME_MODE = 'tdm';
export const GAME_MODES = Object.freeze({
  moon: Object.freeze({
    id: 'moon',
    name: 'MOON DEATHMATCH',
    short: 'MOON DM',
    teamBased: false,
    scoreType: 'player',
    scoreLimit: 20,
    timeLimitMs: 8 * 60 * 1000,
    mapId: 'moon',
    mod: 'moon',
  }),
  infection: Object.freeze({
    id: 'infection',
    name: 'INFECTION',
    short: 'INFECTION',
    teamBased: true,
    cooperative: false,
    scoreType: 'survival',
    scoreLimit: 0,
    timeLimitMs: 180000,
  }),
  tdm: Object.freeze({
    id: 'tdm',
    name: 'TEAM DEATHMATCH',
    short: 'TDM',
    teamBased: true,
    scoreType: 'team',
    scoreLimit: 30,
    timeLimitMs: 8 * 60 * 1000,
  }),
  ffa: Object.freeze({
    id: 'ffa',
    name: 'FREE FOR ALL',
    short: 'FFA',
    teamBased: false,
    scoreType: 'player',
    scoreLimit: 20,
    timeLimitMs: 8 * 60 * 1000,
  }),
  zombies: Object.freeze({
    id: 'zombies',
    name: 'ZOMBIE WAVES',
    short: 'WAVES',
    teamBased: true,
    cooperative: true,
    scoreType: 'waves',
    scoreLimit: 0,
    timeLimitMs: 0,
  }),
  sandbox: Object.freeze({
    id: 'sandbox',
    name: 'SANDBOX',
    short: 'SANDBOX',
    teamBased: true,
    scoreType: 'none',
    scoreLimit: 0,
    timeLimitMs: 0,
  }),
});
export function normalizeGameMode(value) {
  const id = String(value || '').toLowerCase();
  return Object.hasOwn(GAME_MODES, id) ? id : DEFAULT_GAME_MODE;
}
export function gameModeSpec(value) {
  return GAME_MODES[normalizeGameMode(value)];
}
export function gameModeIsTeamBased(value) {
  return !!gameModeSpec(value).teamBased;
}
export const DEFAULT_MATCH_RULES = {
  mode: DEFAULT_GAME_MODE,
  scoreLimit: GAME_MODES.tdm.scoreLimit,
  timeLimitMs: GAME_MODES.tdm.timeLimitMs,
  minimapRevealAll: false,
  minimapDirectional: false,
};
export const ZOMBIE_WAVE_BREAK_MS = 8000;
export function zombieWaveSpec(wave, players = 1) {
  const level = Math.max(1, Math.floor(Number(wave) || 1)),
    people = Math.max(1, Math.min(MAX_PLAYERS, Math.floor(Number(players) || 1)));
  return {
    count: Math.min(80, 6 + (level - 1) * 3 + (people - 1) * 2),
    health: Math.min(500, 100 + (level - 1) * 20),
    speed: Math.min(6.8, 3.4 + (level - 1) * 0.18),
    damage: Math.min(40, 20 + (level - 1) * 2),
    attackMs: 1000,
    reach: 1.45,
  };
}
export const MATCH_WARMUP_MS = 8000;
export const MATCH_END_MS = 7000;
// A score-ending final replay needs capture time + playback + visible standings.
export const FINAL_REPLAY_MATCH_END_MS = 13000;

export const GAME_MOD_ORDER = Object.freeze(['normal']);
export const GAME_MODS = Object.freeze({
  normal: Object.freeze({
    id: 'normal',
    name: 'Normal',
    gravityScale: 1,
    jumpHeightScale: 1,
    environment: 'normal',
  }),
  moon: Object.freeze({
    id: 'moon',
    name: 'Moon',
    gravityScale: 0.35,
    jumpHeightScale: 2,
    environment: 'moon',
  }),
});
export function normalizeGameMod(value) {
  const id = String(value || '').toLowerCase();
  return Object.hasOwn(GAME_MODS, id) ? id : 'normal';
}
export function gameModSpec(value) {
  return GAME_MODS[normalizeGameMod(value)];
}
// Resolve from stored base tuning, never from previously scaled movement.
export function modMovement(settings) {
  const movement = settings.movement,
    mod = gameModSpec(settings.mod);
  return {
    ...movement,
    gravity: movement.gravity * mod.gravityScale,
    jumpHeight: movement.jumpHeight * mod.jumpHeightScale,
  };
}
export function modGravity(gravity, settings) {
  return gravity * gameModSpec(settings?.mod).gravityScale;
}

export const DEFAULT_WORLD_SETTINGS = {
  mod: 'normal',
  movement: { runSpeed: 8.4, walkSpeed: 4.6, jumpHeight: 1.6, gravity: 23 },
  combat: { regenDelayMs: 5000, regenPerSecond: 50, respawnMs: 2800 },
  weapons: Object.fromEntries(
    WEAPON_ORDER.map((name) => {
      const spec = WEAPON_SPECS[name];
      return [
        name,
        {
          damage: spec.damage,
          speed: spec.bulletSpeed,
          reloadMs: spec.reloadMs,
          cooldownMs: spec.cooldownMs,
          recoilScale: 100,
        },
      ];
    }),
  ),
};

export function normalizeWorldSettings(value) {
  const v = value && typeof value === 'object' ? value : {},
    movement = v.movement && typeof v.movement === 'object' ? v.movement : {},
    combat = v.combat && typeof v.combat === 'object' ? v.combat : {},
    weapons = v.weapons && typeof v.weapons === 'object' ? v.weapons : {};
  const number = (value, fallback) => (Number.isFinite(Number(value)) ? Number(value) : fallback);
  const bounded = (value, min, max, fallback) => Math.max(min, Math.min(max, number(value, fallback)));
  const weapon = (name) => {
    const src = weapons[name] && typeof weapons[name] === 'object' ? weapons[name] : {},
      def = DEFAULT_WORLD_SETTINGS.weapons[name];
    return {
      damage: bounded(src.damage, 1, 400, def.damage),
      speed: bounded(src.speed, 10, 800, def.speed),
      reloadMs: Math.round(bounded(src.reloadMs, 100, 5000, def.reloadMs)),
      cooldownMs: Math.round(bounded(src.cooldownMs, 50, 2500, def.cooldownMs)),
      recoilScale: bounded(src.recoilScale, 0, 300, def.recoilScale),
    };
  };
  const runSpeed = bounded(movement.runSpeed, 3, 16, DEFAULT_WORLD_SETTINGS.movement.runSpeed);
  return {
    mod: normalizeGameMod(v.mod),
    cheats: v.cheats===true,
    movement: {
      runSpeed,
      walkSpeed: Math.min(
        runSpeed,
        bounded(movement.walkSpeed, 1.5, 9, DEFAULT_WORLD_SETTINGS.movement.walkSpeed),
      ),
      jumpHeight: bounded(movement.jumpHeight, 0.4, 5, DEFAULT_WORLD_SETTINGS.movement.jumpHeight),
      gravity: bounded(movement.gravity, 8, 40, DEFAULT_WORLD_SETTINGS.movement.gravity),
    },
    combat: {
      regenDelayMs: Math.round(
        bounded(combat.regenDelayMs, 0, 15000, DEFAULT_WORLD_SETTINGS.combat.regenDelayMs),
      ),
      regenPerSecond: bounded(combat.regenPerSecond, 0, 100, DEFAULT_WORLD_SETTINGS.combat.regenPerSecond),
      respawnMs: Math.round(bounded(combat.respawnMs, 1000, 10000, DEFAULT_WORLD_SETTINGS.combat.respawnMs)),
    },
    weapons: Object.fromEntries(WEAPON_ORDER.map((name) => [name, weapon(name)])),
  };
}

export const EQUIPMENT_THROW_COMMIT_MS = 135;
export const EQUIPMENT_WEAPON_RECOVER_MS = 285;
export const TACTICAL_THROW_SPEED = 23.5;
export const TACTICAL_THROW_LOFT = 6.4;
export const TACTICAL_GRAVITY = 18;
export const EQUIPMENT_COLLISION_RADII = Object.freeze({ flash: 0.09, smoke: 0.1, sticky: 0.11, frag: 0.12 });
export function equipmentCollisionRadius(kind) {
  return Number(EQUIPMENT_COLLISION_RADII[String(kind || '')]) || 0.1;
}
export const FLASH_RADIUS = 18;
export const STICKY_RADIUS = 7.2;
export const STICKY_MAX_DAMAGE = 145;
export const FRAG_RADIUS = 7.8;
export const FRAG_MAX_DAMAGE = 150;
export const SMOKE_RADIUS = 9.6;
export const SMOKE_DURATION_MS = 14000;
export const SMOKE_LOS_RADIUS_SCALE = 0.88;
export const SMOKE_GROW_MS = 750;
export const SMOKE_START_SCALE = 0.54;
export const GROUND_FOLLOW_DROP = 0.32;
