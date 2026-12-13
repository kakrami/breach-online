import {actorDetour} from './bot-steering.js';
import {normalizePlayerName as safeName} from './player-name.js';
import {createLastResult,restoreLastResult} from './last-result.js';
import {createBotNavigator} from './bot-navigation.js';
import {resolveWeaponRules} from './game-config.js';
import {damageSource} from './combat-feedback.js';
import { bossSpec, bossKindForWave, bossAttackGeometry, bossAttackContains, bossWeakpointActive, BOSS_WEAKPOINT, MOON_SUPPLY } from './moon-boss-rules.js';
import { actorScale, actorDimensions, roleMovement } from './actor-rules.js';
import {isInfectionPrimaryWeapon, infectionAbilityActive, INFECTION_ROUND_INTENTS, INFECTION, infectionCash, infectionPublicState } from './infection-rules.js';
import { InfectionDirector } from './infection-mode.js';
import { infectionConnectionState } from './infection-inventory.js';
import { PLAYER_HEIGHT, PLAYER_RADIUS, ARENA_LIMIT, MAX_STEP_HEIGHT } from './world-geometry.js';
import * as HighlandsGeometry from './world-geometry.js';
import * as DepotGeometry from './world-geometry-depot.js';
import * as YardGeometry from './world-geometry-yard.js';
import * as RigGeometry from './world-geometry-rig.js';
import * as MoonGeometry from './world-geometry-moon.js';
import * as MoonSpawns from './spawn-director-moon.js';
import * as MoonWorldCollision from './world-collision-moon.js';
import * as MoonServerCollision from './server-collision-moon.js';
import {
  APP_VERSION, BUILD_ID, PROTOCOL_VERSION, ROOM_CODE_LENGTH, MAX_PLAYERS, MAX_BOTS_PER_TEAM, MAX_MATCH_BOTS, MAX_ACTIVE_ZOMBIES, REPLAY_RESPAWN_TIMEOUT_MS, REPLAY_SKIP_RESPAWN_MS, KILLSTREAK_SPECS, KILLSTREAK_SELECTION_COUNT, normalizeKillstreak, normalizeKillstreakSelection, DEFAULT_MAP_ID, normalizeMapId, mapSpec,
  WEAPON_ORDER, PRIMARY_WEAPONS, SECONDARY_WEAPONS, WEAPON_SPECS, normalizeWeaponAttachments, resolveWeaponSpec, weaponSpreadRadians, weaponHeatAfterDelay, weaponHeatAfterShot, weaponDamageAtDistance, weaponZoneDamageScale, CROUCH_HEIGHT, CROUCH_SPEED_MULTIPLIER, EQUIPMENT_CAPS, EQUIPMENT_SPECS, TACTICAL_EQUIPMENT, LETHAL_EQUIPMENT, normalizeTactical, normalizeLethal, equipmentForLoadout, LOADOUT_CLASS_COUNT, LOADOUT_CLASS_IDS, normalizeLoadoutClassId, normalizeLoadoutClassName, normalizeLoadoutDefinition, defaultLoadoutClasses, normalizeLoadoutClasses, loadoutClassById, DEFAULT_WORLD_SETTINGS, normalizeWorldSettings, modMovement, modGravity, MOVEMENT_FEEL, WEAPON_SWITCH_MS, EQUIPMENT_WEAPON_RECOVER_MS,
  DEFAULT_MATCH_RULES, GAME_MODES, zombieWaveSpec, ZOMBIE_WAVE_BREAK_MS, normalizeGameMode, gameModeSpec, MATCH_WARMUP_MS, MATCH_END_MS, TACTICAL_THROW_SPEED, TACTICAL_THROW_LOFT, TACTICAL_GRAVITY, equipmentCollisionRadius, FLASH_RADIUS, STICKY_RADIUS, STICKY_MAX_DAMAGE, FRAG_RADIUS, FRAG_MAX_DAMAGE, SMOKE_RADIUS, SMOKE_DURATION_MS, SMOKE_LOS_RADIUS_SCALE, SMOKE_GROW_MS, SMOKE_START_SCALE, GROUND_FOLLOW_DROP
} from './game-config.js';
import { normalizeTeam, teamLabel } from './team-model.js';
import { normalizeMatchRules, defaultMatchState, normalizeMatchState, publicMatchState, matchRulesAreDefault } from './match-model.js';
import { MATCH_STATUS, matchAllowsLobbyEdits, matchAllowsMovement, matchAllowsCombat, matchAllowsRespawn, matchPreservesReconnectPosition } from './gameplay-phase.js';
import * as HighlandsSpawns from './spawn-director.js';
import * as DepotSpawns from './spawn-director-depot.js';
import * as YardSpawns from './spawn-director-yard.js';
import * as RigSpawns from './spawn-director-rig.js';
import { MAX_PLAYER_PHYSICS_STEP_SEC, advanceVerticalMotion, advanceKnockback, sweepHorizontalMovement, createTraversalPlan, traversalPose, tacticalThrowVelocity, LADDER_CLIMB_SPEED, ladderById, ladderClimbPoint, ladderBottomExitPoint, ladderTopExitPoint, findLadderEntry, ladderClimbStep } from './movement-model.js';
import * as HighlandsServerCollision from './server-collision.js';
import * as DepotServerCollision from './server-collision-depot.js';
import * as YardServerCollision from './server-collision-yard.js';
import * as RigServerCollision from './server-collision-rig.js';
import * as HighlandsWorldCollision from './world-collision.js';
import * as DepotWorldCollision from './world-collision-depot.js';
import * as YardWorldCollision from './world-collision-yard.js';
import * as RigWorldCollision from './world-collision-rig.js';
import { BOT_WEAPONS, BOT_DIFFICULTIES, safeBotDifficulty, approachAngle as botApproachAngle, approachValue as botApproachValue, botWeaponRole, chooseVisibleBotTarget, trackBotTarget, aimBotAtTarget, botBurstSize, botBurstPause, botEquipmentDelay, botAimNoiseRadians, botAimToleranceRadians } from './bot-ai.js';
import { CUSTOM_MAP_DEFINITION } from './authored-map-custom.js';
import { createAuthoredWorldGeometry } from './authored-world-geometry.js';
import { createAuthoredWorldCollision } from './authored-world-collision.js';
import { createAuthoredServerCollision } from './authored-server-collision.js';
import { createAuthoredSpawnDirector } from './authored-spawn-director.js';
import { sanitizeUploadedMapDefinition, sanitizeBuilderDraftDefinition, customMapSerializedSize, customMapFingerprint, customMapSummary } from './uploaded-map.js';

const GAME_VERSION = APP_VERSION;
const FALLBACK_CUSTOM_MAP_DEFINITION=sanitizeUploadedMapDefinition(CUSTOM_MAP_DEFINITION);
function compileCustomWorld(definitionInput){
  const definition=sanitizeUploadedMapDefinition(definitionRaw(definitionInput));
  const geometry=createAuthoredWorldGeometry(definition);
  return Object.freeze({id:'custom-map',geometry,spawns:createAuthoredSpawnDirector(definition),worldCollision:createAuthoredWorldCollision(geometry),serverCollision:createAuthoredServerCollision(geometry),definition});
}
function definitionRaw(value){return value&&typeof value==='object'?value:FALLBACK_CUSTOM_MAP_DEFINITION;}
const FallbackCustomWorld=compileCustomWorld(FALLBACK_CUSTOM_MAP_DEFINITION);
const WORLD_BUNDLES = Object.freeze({
  highlands:Object.freeze({id:'highlands',geometry:HighlandsGeometry,spawns:HighlandsSpawns,worldCollision:HighlandsWorldCollision,serverCollision:HighlandsServerCollision}),
  depot:Object.freeze({id:'depot',geometry:DepotGeometry,spawns:DepotSpawns,worldCollision:DepotWorldCollision,serverCollision:DepotServerCollision}),
  yard:Object.freeze({id:'yard',geometry:YardGeometry,spawns:YardSpawns,worldCollision:YardWorldCollision,serverCollision:YardServerCollision}),
  rig:Object.freeze({id:'rig',geometry:RigGeometry,spawns:RigSpawns,worldCollision:RigWorldCollision,serverCollision:RigServerCollision}),
  moon:Object.freeze({id:'moon',geometry:MoonGeometry,spawns:MoonSpawns,worldCollision:MoonWorldCollision,serverCollision:MoonServerCollision}),
  'custom-map':FallbackCustomWorld,
});
function worldBundle(value,customDefinition=null){const id=normalizeMapId(value);if(id==='custom-map'&&customDefinition)return compileCustomWorld(customDefinition);return WORLD_BUNDLES[id]||WORLD_BUNDLES[DEFAULT_MAP_ID];}
const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const MAX_MESSAGE_BYTES = 24 * 1024;
const MAX_CUSTOM_MAP_MESSAGE_BYTES = 1024 * 1024;
const CUSTOM_MAP_STORAGE_CHUNK_CHARS = 48000;
const ROOM_MAX_LIFETIME_MS = 12 * 60 * 60 * 1000;
const LAST_RESULT_RETRY_MS = 5 * 1000;
const EMPTY_ROOM_GRACE_MS = 10 * 60 * 1000;
const ALARM_MIN_FUTURE_MS = 5 * 1000;
const DIRECTORY_LEASE_MS = 30 * 1000;
const DIRECTORY_HEARTBEAT_MS = 10 * 1000;
const DIRECTORY_RETRY_MS = 5 * 1000;
const DIRECTORY_LOOKUP_TIMEOUT_MS = 1000;
const DIRECTORY_BATCH_TIMEOUT_MS = 2000;
const DIRECTORY_LOOKUP_CONCURRENCY = 4;
const DIRECTORY_LOOKUP_MAX = 30;
const DIRECTORY_PAGE_SIZE = 30;

async function fetchDirectoryDeadline(stub, url, init = {}, parentSignal = null, readResponse = response => response) {
  const controller = new AbortController();
  let rejectAbort;
  const aborted = new Promise((_, reject) => { rejectAbort = reject; });
  const abort = () => { controller.abort(); rejectAbort(new Error('Directory request timed out')); };
  const timer = setTimeout(abort, DIRECTORY_LOOKUP_TIMEOUT_MS);
  if (parentSignal?.aborted) abort();
  else parentSignal?.addEventListener('abort', abort, {once:true});
  try { return await Promise.race([Promise.resolve().then(() => stub.fetch(url, {...init, signal:controller.signal})).then(readResponse), aborted]); }
  finally { clearTimeout(timer); parentSignal?.removeEventListener('abort', abort); }
}
const SIM_MIN_STEP_MS = 16;
const SIM_FIXED_STEP_MS = 1000 / 30;
const SIM_MAX_CATCHUP_MS = 400;
const MOVE_BUDGET_INITIAL_SEC = 0.04;
const LADDER_BUDGET_INITIAL_SEC = 0.09;
const MOVE_BUDGET_MAX_SEC = 0.18;
const SPRINT_SPEED_MULTIPLIER = MOVEMENT_FEEL.sprintSpeedMultiplier;
const SPRINT_MIN_FORWARD = MOVEMENT_FEEL.sprintMinForward;
const SPRINT_MIN_INPUT = MOVEMENT_FEEL.sprintMinInput;
const SLIDE_START_SPEED_MULTIPLIER = MOVEMENT_FEEL.slideStartSpeedMultiplier;
const SLIDE_SERVER_GRACE_MS = MOVEMENT_FEEL.slideServerGraceMs;
const MAX_STATE_ELAPSED_SEC = 0.40;
const BOT_PERSIST_INTERVAL_MS = 10 * 1000;
const BULLET_MAX_SEGMENT_DISTANCE = 6;
const COMBAT_HISTORY_WINDOW_MS = 650;
const COMBAT_HISTORY_MAX_SAMPLES = 40;
const COMBAT_HISTORY_EXTRAPOLATION_MS = 70;
const MAX_LAG_COMPENSATION_MS = 240;
const MAX_TARGET_REWIND_MS = 220;
const MAX_CLIENT_COMBAT_CLOCK_LEAD_MS = 35;
const MIN_PLAYER_PENETRATION_ENERGY = .12;
const THROWABLE_BROADCAST_MS = 33;
const EXPLOSIVE_PROJECTILE_BROADCAST_MS = 45;
const SERVER_VERTICAL_MAX_CATCHUP_SEC = .40;
const SERVER_COYOTE_TIME_MS = MOVEMENT_FEEL.coyoteTimeMs + 5;
const BOT_TARGET_MEMORY_MS = 3200;
const BOT_PATROL_STALL_MS = 3200;
const BOT_PATROL_MAX_MS = 24000;
const RECONNECT_GRACE_MS = 45 * 1000;
const HEALTH_REGEN_TICK_MS = 100;
const MULTI_KILL_WINDOW_MS = 4500;
const CREATE_RATE_WINDOW_MS = 60 * 1000;
const CREATE_RATE_MAX_PER_CLIENT = 5;
const CREATE_RATE_MAX_GLOBAL = 60;
const WEAPON_SWITCH_LOCK_MS = WEAPON_SWITCH_MS;
const JOIN_TICKET_TTL_MS = 30 * 1000;
const JOIN_TICKET_MAX = 64;
const JOIN_TICKET_RATE_WINDOW_MS = 60 * 1000;
const JOIN_TICKET_RATE_MAX_TOTAL = 80;
const JOIN_TICKET_RATE_MAX_PER_CLIENT = 10;
const MAX_CLIENT_IDENTITIES = 64;
function worldSettingsAreDefault(value) {
  return JSON.stringify(normalizeWorldSettings(value)) === JSON.stringify(normalizeWorldSettings(DEFAULT_WORLD_SETTINGS));
}

function configuredOrigins(env) {
  const raw = String(env.GAME_ORIGINS || env.GAME_ORIGIN || "*");
  return raw.split(',').map((value) => value.trim()).filter(Boolean);
}

function isOriginAllowed(request, env) {
  const origin = request.headers.get("Origin") || "";
  if (!origin) return true;
  const allowed = configuredOrigins(env);
  return allowed.includes('*') || allowed.includes(origin);
}

function responseOrigin(request, env) {
  const origin = request.headers.get("Origin") || "";
  const allowed = configuredOrigins(env);
  if (allowed.includes('*')) return '*';
  return origin && allowed.includes(origin) ? origin : '';
}

function corsHeaders(request, env) {
  const headers = {
    "access-control-allow-methods": "GET, POST, OPTIONS",
    "access-control-allow-headers": "Content-Type",
    "cache-control": "no-store",
    vary: "Origin",
  };
  const origin = responseOrigin(request, env);
  if (origin) headers["access-control-allow-origin"] = origin;
  return headers;
}

function json(request, env, data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...corsHeaders(request, env),
      "content-type": "application/json; charset=utf-8",
    },
  });
}

function sendJson(socket, data) { try { socket.send(JSON.stringify(data)); return true; } catch { return false; } }

function parseJson(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === "object" ? value : null;
  } catch {
    return null;
  }
}

function makeRoomCode() {
  const bytes = new Uint8Array(ROOM_CODE_LENGTH);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (value) => ROOM_ALPHABET[value % ROOM_ALPHABET.length]).join("");
}

function normalizeRoomCode(value) {
  return String(value || "")
    .toUpperCase()
    .replace(/[^A-HJ-NP-Z2-9]/g, "")
    .slice(0, ROOM_CODE_LENGTH);
}

function safeClientId(value) {
  return String(value || "")
    .replace(/[^A-Za-z0-9_-]/g, "")
    .slice(0, 80);
}

function safeClientAuth(value) {
  return String(value || "")
    .replace(/[^A-Fa-f0-9]/g, "")
    .slice(0, 128);
}

function safeJoinTicket(value) {
  return String(value || "")
    .replace(/[^A-Fa-f0-9]/g, "")
    .slice(0, 64);
}

function makeJoinTicket() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(value) {
  const bytes = new TextEncoder().encode(String(value || ""));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function normalizeClientAuthHashes(meta) {
  const raw = meta?.clientAuthHashes && typeof meta.clientAuthHashes === 'object' ? meta.clientAuthHashes : {};
  const out = {};
  for (const [id, hash] of Object.entries(raw)) {
    const safeId = safeClientId(id);
    const safeHash = String(hash || '').toLowerCase().replace(/[^a-f0-9]/g, '').slice(0, 64);
    if (safeId && safeHash.length === 64) out[safeId] = safeHash;
  }
  return out;
}

function safeChatText(value) {
  return String(value ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
}

function round3(value){return Math.round(value*1000)/1000;}

function finiteNumber(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function matchMode(value){return normalizeGameMode(value?.mode??value);}
function matchUsesTeams(value){return !!gameModeSpec(matchMode(value)).teamBased;}
function combatantsAreFriendly(mode,ownerId,ownerTeam,targetId,targetTeam){return ownerId!==targetId&&matchUsesTeams(mode)&&normalizeTeam(ownerTeam)===normalizeTeam(targetTeam);}

function normalizeKillstreakList(value,{unique=false}={}){
  const out=[];for(const raw of Array.isArray(value)?value:[]){const id=normalizeKillstreak(raw);if(!id)continue;if(unique&&out.includes(id))continue;out.push(id);if(out.length>=8)break;}return out;
}
function killstreakState(player){const selection=normalizeKillstreakSelection(player?.killstreakSelection),selected=new Set(selection);return{streak:Math.max(0,Math.floor(finiteNumber(player?.killstreakKills,0))),selection,available:normalizeKillstreakList(player?.killstreakAvailable).filter(id=>selected.has(id)),earned:normalizeKillstreakList(player?.killstreakEarned,{unique:true}).filter(id=>selected.has(id))};}
function structureRoofY(world,structure){
  const base=world.geometry.terrainHeight(finiteNumber(structure?.x,0),finiteNumber(structure?.z,0));
  if(Number.isFinite(Number(structure?.floorH))&&Number.isFinite(Number(structure?.levels)))return base+Number(structure.floorH)*Math.max(1,Number(structure.levels));
  return base+Math.max(0,finiteNumber(structure?.h,0));
}
function actorIsOutdoors(world,actor){
  if(!actor)return false;const x=finiteNumber(actor.x,0),z=finiteNumber(actor.z,0),headY=finiteNumber(actor.y,0)+PLAYER_HEIGHT*.72;
  for(const b of world.geometry.BUILDINGS||[]){const halfW=finiteNumber(b.w,0)/2,halfD=finiteNumber(b.d,0)/2;if(Math.abs(x-b.x)>halfW-.12||Math.abs(z-b.z)>halfD-.12)continue;if(headY<structureRoofY(world,b)-.08)return false;}
  return true;
}
function rectDistance2D(x,z,rect){const dx=Math.max(Math.abs(x-finiteNumber(rect?.x,0))-Math.max(0,finiteNumber(rect?.w,0))/2,0),dz=Math.max(Math.abs(z-finiteNumber(rect?.z,0))-Math.max(0,finiteNumber(rect?.d,0))/2,0);return Math.hypot(dx,dz);}

function normalizeAdminIds(meta) {
  const owner = safeClientId(meta?.ownerClientId);
  const raw = Array.isArray(meta?.adminClientIds) ? meta.adminClientIds : [];
  const out = [];
  for (const id of [owner, ...raw]) {
    const safe = safeClientId(id);
    if (safe && !out.includes(safe)) out.push(safe);
  }
  return out;
}
function isRoomAdmin(meta, clientId) { return !!clientId && meta.adminClientIds.includes(clientId); }

function safeWeapon(value) {
  return Object.prototype.hasOwnProperty.call(WEAPON_SPECS, value) ? value : "pistol";
}
function safePrimaryWeapon(value) {
  const weapon = safeWeapon(value);
  return PRIMARY_WEAPONS.includes(weapon) ? weapon : 'assault';
}
function actorPrimaryWeapon(player){return player?.infectionRound>0&&isInfectionPrimaryWeapon(player.primaryWeapon)?player.primaryWeapon:safePrimaryWeapon(player?.primaryWeapon);}
function safeBotWeapon(value) {
  const weapon = safeWeapon(value);
  return BOT_WEAPONS.includes(weapon) ? weapon : 'assault';
}
function safeSecondaryWeapon(value){const weapon=safeWeapon(value);return SECONDARY_WEAPONS.includes(weapon)?weapon:'pistol';}
function playerCanEquip(player, weapon) {
  const safe = safeWeapon(weapon);
  return safe === safeSecondaryWeapon(player?.secondaryWeapon) || safe === actorPrimaryWeapon(player);
}

function safeEquipmentKind(value){return Object.prototype.hasOwnProperty.call(EQUIPMENT_CAPS,value)?value:'flash';}
function safeTactical(value){return normalizeTactical(value);}
function safeLethal(value){return normalizeLethal(value);}
function normalizeLoadout(value,fallback={primaryWeapon:'assault',secondaryWeapon:'pistol',primaryAttachments:{},secondaryAttachments:{},tactical:'flash',lethal:'sticky'}){return normalizeLoadoutDefinition(value,fallback);}
function attachmentsForPlayerWeapon(player,weapon){const safe=safeWeapon(weapon);return safe===actorPrimaryWeapon(player)?normalizeWeaponAttachments(safe,player?.primaryAttachments):safe===safeSecondaryWeapon(player?.secondaryWeapon)?normalizeWeaponAttachments(safe,player?.secondaryAttachments):normalizeWeaponAttachments(safe,{});}
function effectiveWeaponRules(settings,player,weapon){const safe=safeWeapon(weapon);return resolveWeaponRules(settings,safe,attachmentsForPlayerWeapon(player,safe));}
function freshAmmo(player=null){return Object.fromEntries(WEAPON_ORDER.map(name=>[name,resolveWeaponSpec(name,player?attachmentsForPlayerWeapon(player,name):{}).mag]));}
function normalizeFireReady(value){const v=value&&typeof value==='object'?value:{},out=Object.fromEntries(WEAPON_ORDER.map(name=>[name,Math.max(0,finiteNumber(v[name],0))]));out.akimbo1887Left=Math.max(0,finiteNumber(v.akimbo1887Left,0));out.akimbo1887Right=Math.max(0,finiteNumber(v.akimbo1887Right,0));return out;}
function normalizeAmmo(value,player=null){const v=value&&typeof value==="object"?value:{};return Object.fromEntries(WEAPON_ORDER.map(name=>{const mag=resolveWeaponSpec(name,player?attachmentsForPlayerWeapon(player,name):{}).mag;return[name,clamp(Math.floor(finiteNumber(v[name],mag)),0,mag)]}));}
function freshEquipment(tactical='flash',lethal='sticky'){return equipmentForLoadout(safeTactical(tactical),safeLethal(lethal));}
function normalizeEquipment(v){v=v&&typeof v==="object"?v:{};return Object.fromEntries(Object.entries(EQUIPMENT_CAPS).map(([name,cap])=>[name,clamp(Math.floor(finiteNumber(v[name],cap)),0,cap)]));}
function refreshUnlimitedResources(me){
  if(!me?.godMode)return;
  me.ammo=freshAmmo(me);me.equipment=me.infectionRound>0?{flash:0,smoke:0,sticky:0,frag:0}:freshEquipment(me.tactical,me.lethal);me.reloadAt=0;me.reloadWeapon='';
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function activeFlashPower(player, now = Date.now()) {
  const until = finiteNumber(player?.flashUntil, 0);
  if (until <= now) return 0;
  const duration = Math.max(1, finiteNumber(player?.flashDurationMs, until - now));
  const remaining = clamp((until - now) / duration, 0, 1);
  return clamp(finiteNumber(player?.flashPower, 0), 0, 1) * remaining;
}

function spreadShotAngles(yaw, pitch, radius) {
  if (!(radius > 0)) return { yaw, pitch };
  const distance = Math.sqrt(Math.random()) * radius;
  const angle = Math.random() * Math.PI * 2;
  const pitchOffset = Math.sin(angle) * distance;
  const yawScale = Math.max(0.32, Math.cos(pitch));
  return {
    yaw: yaw + Math.cos(angle) * distance / yawScale,
    pitch: clamp(pitch + pitchOffset, -1.4, 1.4),
  };
}

function shotgunPelletAngles(yaw,pitch,radius,index,pellets,rotation=0){
  if(index<=0||!(radius>0)||pellets<=1)return{yaw,pitch};
  // Stable center-weighted pattern: one guaranteed center pellet, three inner
  // pellets, then the remaining pellets on an outer ring. A random rotation
  // keeps successive blasts organic without letting RNG decide whether a
  // perfectly centered close-range pump shot registers enough pellets to kill.
  const innerCount=Math.min(3,Math.max(0,pellets-1)),outerCount=Math.max(1,pellets-1-innerCount);
  let radial,angle;
  if(index<=innerCount){radial=.34*radius;angle=rotation+(index-1)*(Math.PI*2/innerCount);}
  else{const outerIndex=index-innerCount-1;radial=.72*radius;angle=rotation+Math.PI/4+outerIndex*(Math.PI*2/outerCount);}
  const yawScale=Math.max(.32,Math.cos(pitch));
  return{yaw:yaw+Math.cos(angle)*radial/yawScale,pitch:clamp(pitch+Math.sin(angle)*radial,-1.4,1.4)};
}
function sanitizeCombatTimestamp(value,now){return clamp(finiteNumber(value,now),now-MAX_LAG_COMPENSATION_MS,now+MAX_CLIENT_COMBAT_CLOCK_LEAD_MS);}

function normalizeAngle(value){let angle=Number(value)||0;while(angle>Math.PI)angle-=Math.PI*2;while(angle<-Math.PI)angle+=Math.PI*2;return angle;}
function safeShotAim(me,payload){
  // Movement/body state and combat aim are deliberately separate. The client
  // sends its exact camera/recoil ray with the fire request; sanitise it here
  // without feeding recoil back into the movement state machine. This keeps
  // bullets aligned with the visible sight while preserving stable movement.
  const baseYaw=finiteNumber(me.yaw,0),basePitch=clamp(finiteNumber(me.pitch,0),-1.4,1.4);
  return{yaw:normalizeAngle(finiteNumber(payload.yaw,baseYaw)),pitch:clamp(finiteNumber(payload.pitch,basePitch),-1.4,1.4)};
}
function shotVector(yaw,pitch){const cp=Math.cos(pitch);return{x:-Math.sin(yaw)*cp,y:Math.sin(pitch),z:-Math.cos(yaw)*cp};}
function shotLaunchPose(me,yaw,pitch,crouched=false,weapon='pistol',segmentFirstWorldHitTFn=HighlandsServerCollision.segmentFirstWorldHitT,projectileRadius=0){
  const dir=shotVector(yaw,pitch),eyeHeight=(crouched?CROUCH_HEIGHT:PLAYER_HEIGHT),eye={x:me.x,y:me.y+eyeHeight,z:me.z},ballistic={x:eye.x+dir.x*.18,y:eye.y+dir.y*.18,z:eye.z+dir.z*.18};
  // Hitscan/small-arms fire remains reticle-authoritative. Launchers instead
  // originate at the physical tube/barrel and converge toward the reticle ray.
  // This preserves center-screen intent at range while nearby cover can block
  // the actual projectile body before it clears the weapon.
  if(weapon!=='grenadeLauncher'&&weapon!=='rpg')return{x:ballistic.x,y:ballistic.y,z:ballistic.z,dx:dir.x,dy:dir.y,dz:dir.z,muzzleBlocked:false};
  const r=Math.max(0,finiteNumber(projectileRadius,0)),right={x:Math.cos(yaw),z:-Math.sin(yaw)},forward={x:-Math.sin(yaw),z:-Math.cos(yaw)},rpg=weapon==='rpg',side=rpg?.20:.23,forwardOffset=rpg?.58:.47,down=rpg?.14:.20;
  const muzzle={x:me.x+right.x*side+forward.x*forwardOffset,y:eye.y-down,z:me.z+right.z*side+forward.z*forwardOffset},far={x:eye.x+dir.x*120,y:eye.y+dir.y*120,z:eye.z+dir.z*120};
  const eyeHit=segmentFirstWorldHitTFn(eye.x,eye.y,eye.z,far.x,far.y,far.z,0),aimT=eyeHit==null?1:Math.max(.002,eyeHit),aim={x:eye.x+(far.x-eye.x)*aimT,y:eye.y+(far.y-eye.y)*aimT,z:eye.z+(far.z-eye.z)*aimT};
  let dx=aim.x-muzzle.x,dy=aim.y-muzzle.y,dz=aim.z-muzzle.z,len=Math.hypot(dx,dy,dz);if(len<.001){dx=dir.x;dy=dir.y;dz=dir.z;len=1;}dx/=len;dy/=len;dz/=len;
  const clear={x:muzzle.x+dx*.42,y:muzzle.y+dy*.42,z:muzzle.z+dz*.42},blocked=segmentFirstWorldHitTFn(muzzle.x,muzzle.y,muzzle.z,clear.x,clear.y,clear.z,r)!=null;
  return{x:muzzle.x,y:muzzle.y,z:muzzle.z,dx,dy,dz,muzzleBlocked:blocked};
}
function decayedFireHeat(me,weapon,now){const heats=me.fireHeat&&typeof me.fireHeat==='object'?me.fireHeat:{},times=me.fireHeatAt&&typeof me.fireHeatAt==='object'?me.fireHeatAt:{},last=Math.max(0,finiteNumber(times[weapon],0));return weaponHeatAfterDelay(weapon,finiteNumber(heats[weapon],0),last?now-last:0);}
function storeFireHeat(me,weapon,now,preShotHeat){me.fireHeat={...(me.fireHeat&&typeof me.fireHeat==='object'?me.fireHeat:{}),[weapon]:weaponHeatAfterShot(weapon,preShotHeat)};me.fireHeatAt={...(me.fireHeatAt&&typeof me.fireHeatAt==='object'?me.fireHeatAt:{}),[weapon]:now};}

function publicLadderState(value){
  const ladder=value&&typeof value==='object'?value:null;if(!ladder||!ladder.id)return null;
  return {id:String(ladder.id),seq:Math.max(0,Math.floor(finiteNumber(ladder.seq,0))),phase:'climb',entry:ladder.entry==='top'?'top':'bottom'};
}

function publicPlayer(attachment) {
  return {
    id: attachment.clientId,
    name: attachment.name,
    team: normalizeTeam(attachment.team),
    bot: false,
    hp: attachment.hp,
    ...infectionPublicState(attachment),
    primaryOwned:attachment.primaryOwned!==false,medkits:Number(attachment.medkits)||0,
    infected:!!attachment.infected,attackAt:Number(attachment.attackAt)||0,cash:infectionCash(attachment.cash),armor:Number(attachment.armor)||0,maxHp:Number(attachment.maxHp)||100,
    wastedUntil: attachment.wastedUntil || 0,
    x: attachment.x,
    y: attachment.y,
    z: attachment.z,
    yaw: attachment.yaw,
    pitch: attachment.pitch,
    ads: !!attachment.ads,
    crouched: !!attachment.crouched,
    sprinting: !!attachment.sprinting,
    sliding: !!attachment.sliding,
    weapon: safeWeapon(attachment.weapon),
    primaryWeapon: actorPrimaryWeapon(attachment),
    secondaryWeapon: safeSecondaryWeapon(attachment.secondaryWeapon),
    primaryAttachments: normalizeWeaponAttachments(actorPrimaryWeapon(attachment),attachment.primaryAttachments),
    secondaryAttachments: normalizeWeaponAttachments(safeSecondaryWeapon(attachment.secondaryWeapon),attachment.secondaryAttachments),
    tactical: safeTactical(attachment.tactical),
    lethal: safeLethal(attachment.lethal),
    activeClassId: normalizeLoadoutClassId(attachment.activeClassId),
    pendingClassId: attachment.pendingClassId ? normalizeLoadoutClassId(attachment.pendingClassId) : '',
    pendingLoadout: attachment.pendingLoadout ? normalizeLoadout(attachment.pendingLoadout,{primaryWeapon:attachment.primaryWeapon,secondaryWeapon:attachment.secondaryWeapon,primaryAttachments:attachment.primaryAttachments,secondaryAttachments:attachment.secondaryAttachments,tactical:attachment.tactical,lethal:attachment.lethal}) : null,
    pendingTeam: attachment.pendingTeam ? normalizeTeam(attachment.pendingTeam) : '',
    ammo: attachment.ammo,
    equipment: attachment.equipment,
    reloadAt: attachment.reloadAt || 0,
    reloadWeapon: attachment.reloadWeapon || "",
    combatRev: 0,
    kills: Math.max(0, Math.floor(finiteNumber(attachment.kills, 0))),
    deaths: Math.max(0, Math.floor(finiteNumber(attachment.deaths, 0))),
    godMode: !!attachment.godMode,
    admin: !!attachment.admin,
    grounded: attachment.serverGrounded !== false,
    verticalVelocity: finiteNumber(attachment.verticalVelocity, 0),
    jumpSeq: Math.max(0, Math.floor(finiteNumber(attachment.lastJumpSeq, 0))),
    traversal: attachment.traversal ? {mode:attachment.traversal.mode,role:attachment.traversal.role||'',seq:attachment.traversal.seq,startX:attachment.traversal.startX,startY:attachment.traversal.startY,startZ:attachment.traversal.startZ,endX:attachment.traversal.endX,endY:attachment.traversal.endY,endZ:attachment.traversal.endZ,peakY:attachment.traversal.peakY,startedAt:attachment.traversal.startedAt,durationMs:attachment.traversal.durationMs,endGrounded:attachment.traversal.endGrounded!==false,exitVelocityY:Number(attachment.traversal.exitVelocityY)||0,portalId:String(attachment.traversal.portalId||''),affordanceId:String(attachment.traversal.affordanceId||''),viewMaxY:Number.isFinite(Number(attachment.traversal.viewMaxY))?Number(attachment.traversal.viewMaxY):null} : null,
    ladder: publicLadderState(attachment.ladder),
  };
}

function publicBot(bot) {
  return {
    id: bot.id,
    name: bot.name,
    team: normalizeTeam(bot.team),
    bot: true,
    infected:!!bot.infected,boss:!!bot.boss,bossTier:bot.bossTier||0,bossScale:bot.bossScale||1,bossKind:bot.bossKind||'',bossPhase:bot.bossPhase||'chase',bossPhaseStartedAt:bot.bossPhaseStartedAt||0,bossPhaseEndsAt:bot.bossPhaseEndsAt||0,bossAttackYaw:bot.bossAttackYaw||0,bossAttackWidth:bot.bossAttackWidth||0,bossAttackDistance:bot.bossAttackDistance||0,weakpointUntil:bot.weakpointUntil||0,telegraphUntil:bot.telegraphUntil||0,bossAttackReach:Number(bot.bossAttackReach)||0,bossWindupMs:Number(bot.bossWindupMs)||0,
    zombie:!!bot.zombie,attackAt:Number(bot.attackAt)||0,maxHp:Number(bot.maxHp)||100,
    hp: bot.hp,
    ...infectionPublicState(bot),cash:infectionCash(bot.cash),armor:bot.armor||0,primaryOwned:bot.primaryOwned!==false,medkits:bot.medkits||0,
    wastedUntil: bot.wastedUntil || 0,
    x: bot.x,
    y: bot.y,
    z: bot.z,
    yaw: bot.yaw,
    pitch: clamp(finiteNumber(bot.aimPitch,0),-1.4,1.4),
    weapon: safeBotWeapon(bot.weapon||bot.primaryWeapon),
    primaryWeapon: safeBotWeapon(bot.primaryWeapon||bot.weapon),
    secondaryWeapon: SECONDARY_WEAPONS.includes(safeBotWeapon(bot.weapon||bot.primaryWeapon))?safeBotWeapon(bot.weapon||bot.primaryWeapon):'pistol',
    tactical:safeTactical(bot.tactical),lethal:safeLethal(bot.lethal),pendingLoadout:null,
    ads: !!bot.ads,
    sprinting: !!bot.sprinting,
    crouched: false,
    sliding: false,
    reloadAt: bot.reloadAt || 0,
    reloadWeapon: bot.reloadWeapon || "",
    kills: Math.max(0, Math.floor(finiteNumber(bot.kills, 0))),
    deaths: Math.max(0, Math.floor(finiteNumber(bot.deaths, 0))),
    traversal: bot.traversal ? {mode:bot.traversal.mode,role:bot.traversal.role||'',seq:bot.traversal.seq,startX:bot.traversal.startX,startY:bot.traversal.startY,startZ:bot.traversal.startZ,endX:bot.traversal.endX,endY:bot.traversal.endY,endZ:bot.traversal.endZ,peakY:bot.traversal.peakY,startedAt:bot.traversal.startedAt,durationMs:bot.traversal.durationMs,endGrounded:bot.traversal.endGrounded!==false,exitVelocityY:Number(bot.traversal.exitVelocityY)||0,portalId:String(bot.traversal.portalId||''),affordanceId:String(bot.traversal.affordanceId||''),viewMaxY:Number.isFinite(Number(bot.traversal.viewMaxY))?Number(bot.traversal.viewMaxY):null} : null,
    ladder: publicLadderState(bot.ladder),
  };
}

function sendLoadout(socket, me, extra = {}) { const base=normalizeLoadout(me),includeClasses=extra.action==='loadout'||extra.includeClasses===true,payload={t:'loadout',weapon:safeWeapon(me.weapon),primaryWeapon:actorPrimaryWeapon(me),secondaryWeapon:safeSecondaryWeapon(me.secondaryWeapon),primaryAttachments:normalizeWeaponAttachments(actorPrimaryWeapon(me),me.primaryAttachments),secondaryAttachments:normalizeWeaponAttachments(safeSecondaryWeapon(me.secondaryWeapon),me.secondaryAttachments),tactical:safeTactical(me.tactical),lethal:safeLethal(me.lethal),pendingLoadout:me.pendingLoadout?normalizeLoadout(me.pendingLoadout,base):null,ammo:me.ammo,equipment:me.equipment,reloadAt:me.reloadAt||0,reloadWeapon:me.reloadWeapon||'',...extra};if(includeClasses)Object.assign(payload,{loadoutClasses:normalizeLoadoutClasses(me.loadoutClasses,base),activeClassId:normalizeLoadoutClassId(me.activeClassId),pendingClassId:me.pendingClassId?normalizeLoadoutClassId(me.pendingClassId):''});sendJson(socket,payload); }

function spawnForTeam(world,team,index){return world.spawns.spawnForMode('tdm',normalizeTeam(team),index,world.geometry.terrainHeight);}
function spawnForMode(world,mode,team,index){return world.spawns.spawnForMode(normalizeGameMode(mode),normalizeTeam(team),index,world.geometry.terrainHeight);}
function spawnedPlayerState(player,spawn,team,now,{resetStats=false}={}){
  const classes=normalizeLoadoutClasses(player?.loadoutClasses,player),nextClassId=player?.pendingClassId?normalizeLoadoutClassId(player.pendingClassId):normalizeLoadoutClassId(player?.activeClassId),classLoadout=loadoutClassById(classes,nextClassId,player),active=normalizeLoadout(player?.pendingLoadout||classLoadout,player);
  const next={
    ...player,...spawn,actorDetour:null,botAirborne:false,team,yaw:finiteNumber(spawn?.yaw,finiteNumber(player?.yaw,0)),pitch:0,spawnProtectedUntil:Math.max(0,finiteNumber(spawn?.spawnProtectedUntil,0)),pendingTeam:'',loadoutClasses:classes,activeClassId:nextClassId,pendingClassId:'',pendingLoadout:null,primaryWeapon:active.primaryWeapon,secondaryWeapon:active.secondaryWeapon,primaryAttachments:active.primaryAttachments,secondaryAttachments:active.secondaryAttachments,tactical:active.tactical,lethal:active.lethal,hp:100,wastedUntil:0,regenAt:0,
    weapon:active.primaryWeapon,ammo:freshAmmo(active),equipment:freshEquipment(active.tactical,active.lethal),reloadAt:0,reloadWeapon:'',
    fireReadyAt:normalizeFireReady(),weaponReadyAt:0,equipmentReadyAt:0,combatAction:'ready',combatActionKind:'',combatReadyAt:0,sprintFireReadyAt:0,ads:false,adsAmount:0,crouched:false,sprinting:false,sliding:false,slideUntil:0,moveSpeed:0,
    verticalVelocity:0,serverGrounded:true,lastGroundedAt:now,lastVerticalAt:now,lastStateAt:now,movementClockAt:now,lastMovementClientAt:now,lastStateSeq:0,moveBudgetSec:MOVE_BUDGET_INITIAL_SEC,
    flashUntil:0,flashPower:0,flashDurationMs:0,fireHeat:{},fireHeatAt:{},knockVelocityX:0,knockVelocityZ:0,velocityX:0,velocityZ:0,traversal:null,lastTraverseSeq:0,ladder:null,lastLadderSeq:0,
    killstreakSelection:normalizeKillstreakSelection(player?.killstreakSelection),killstreakKills:Math.max(0,Math.floor(finiteNumber(player?.killstreakKills,0))),killstreakAvailable:normalizeKillstreakList(player?.killstreakAvailable).filter(id=>normalizeKillstreakSelection(player?.killstreakSelection).includes(id)),killstreakEarned:normalizeKillstreakList(player?.killstreakEarned,{unique:true}).filter(id=>normalizeKillstreakSelection(player?.killstreakSelection).includes(id)),abductedUntil:0,abductedBy:'',
  };
  if(resetStats)Object.assign(next,{kills:0,deaths:0,multiKillCount:0,lastKillAt:0,killstreakKills:0,killstreakAvailable:[],killstreakEarned:[]});
  return next;
}

function makeBot(world,team, teamIndex, mode='tdm', spawnIndex=teamIndex, spawnOverride=null) {
  team = normalizeTeam(team);
  const spawn = spawnOverride || spawnForMode(world,mode, team, spawnIndex),ffa=!gameModeSpec(mode).teamBased,roleIndex=ffa?Math.abs(spawnIndex):Math.abs(teamIndex),primaryWeapon=BOT_WEAPONS[roleIndex%BOT_WEAPONS.length]||'assault';
  const label=teamLabel(team),tactical=roleIndex%3===0?'smoke':'flash',lethal=roleIndex%2===0?'frag':'sticky';
  return {
    id: `bot-${team}-${teamIndex + 1}`,
    name: ffa||mode==='infection'?`Bot ${spawnIndex + 1}`:`${label} Bot ${teamIndex + 1}`,
    team,
    ...spawn,
    yaw: finiteNumber(spawn.yaw,0),
    aimYaw: finiteNumber(spawn.yaw,0),
    aimPitch: 0,
    hp: 100,
    wastedUntil: 0,
    spawnProtectedUntil: Math.max(0,finiteNumber(spawn.spawnProtectedUntil,0)),
    velocityX:0,velocityZ:0,moveSpeed:0,sprinting:false,ads:false,
    nextShotAt: 0,
    ammo: freshAmmo(),
    reloadAt: 0,
    reloadWeapon: "",
    weapon: primaryWeapon,
    primaryWeapon,
    tactical,lethal,equipment:freshEquipment(tactical,lethal),
    regenAt: 0,
    kills: 0,
    deaths: 0,
    traversal: null,
    traverseSeq: 0,
    ladder: null,
    ladderSeq: 0,
    targetId:'',targetLockUntil:0,reactionReadyAt:0,aimNoiseYaw:0,aimNoisePitch:0,aimNoiseUntil:0,
    burstShotsLeft:0,burstPauseUntil:0,fireHeat:0,fireHeatAt:0,combatRecoverUntil:0,nextEquipmentAt:0,
    navX:spawn.x,navZ:spawn.z,navUntil:0,navNodeIndex:-1,lastMovedAt:0,
    lastSeenTargetId:'',lastSeenAt:0,lastKnownX:spawn.x,lastKnownZ:spawn.z,patrolX:spawn.x,patrolZ:spawn.z,patrolUntil:0,patrolNodeIndex:-1,previousPatrolNode:-1,
  };
}
function makeBots(world,blueBots, redBots, mode='tdm') {
  blueBots = clamp(Math.floor(finiteNumber(blueBots, 0)), 0, MAX_BOTS_PER_TEAM);
  redBots = clamp(Math.floor(finiteNumber(redBots, 0)), 0, MAX_BOTS_PER_TEAM);
  const bots = [];let spawnIndex=0;
  for (let i = 0; i < blueBots; i += 1) bots.push(makeBot(world,"blue", i, mode, spawnIndex++));
  for (let i = 0; i < redBots; i += 1) bots.push(makeBot(world,"red", i, mode, spawnIndex++));
  return bots;
}
function reconcileBots(world,existing, blueBots, redBots, mode='tdm') {
  const prior = new Map((Array.isArray(existing) ? existing : []).map((bot) => [bot.id, bot]));
  return makeBots(world,blueBots, redBots, mode).map((fresh) => {
    const old = prior.get(fresh.id);
    if (!old) return fresh;
    // A stored FFA role includes the player offset from the original round.
    const primaryWeapon=BOT_WEAPONS.includes(old.primaryWeapon)?old.primaryWeapon:fresh.primaryWeapon;
    const candidateX=clamp(finiteNumber(old.x,fresh.x),-world.geometry.ARENA_LIMIT,world.geometry.ARENA_LIMIT),candidateZ=clamp(finiteNumber(old.z,fresh.z),-world.geometry.ARENA_LIMIT,world.geometry.ARENA_LIMIT),candidateY=world.geometry.worldSupportHeight(candidateX,candidateZ,finiteNumber(old.y,fresh.y),false,.34),poseValid=!world.worldCollision.worldBlockedAt(candidateX,candidateZ,candidateY,PLAYER_HEIGHT,.34),x=poseValid?candidateX:fresh.x,z=poseValid?candidateZ:fresh.z,y=poseValid?candidateY:fresh.y;
    return {
      ...fresh,
      ...old,
      id: fresh.id,
      name: !gameModeSpec(mode).teamBased && /^Bot [0-9]+$/.test(old.name) ? old.name : fresh.name,
      team: fresh.team,
      x,y,z,
      yaw: finiteNumber(old.yaw,fresh.yaw),aimYaw:finiteNumber(old.aimYaw,finiteNumber(old.yaw,fresh.aimYaw)),aimPitch:clamp(finiteNumber(old.aimPitch,0),-1.2,1.2),
      ammo: normalizeAmmo(old.ammo),
      equipment: normalizeEquipment(old.equipment??fresh.equipment),
      tactical:safeTactical(old.tactical??fresh.tactical),lethal:safeLethal(old.lethal??fresh.lethal),
      weapon: primaryWeapon,
      primaryWeapon,
      traversal:poseValid?old.traversal:null,ladder:poseValid?old.ladder:null,
      navX:x,navZ:z,navUntil:0,navNodeIndex:-1,lastMovedAt:0,
    };
  });
}
function botCountsFromMeta(meta) {
  const blueBots = clamp(Math.floor(finiteNumber(meta?.blueBots, 0)), 0, MAX_BOTS_PER_TEAM);
  const redBots = clamp(Math.floor(finiteNumber(meta?.redBots, 0)), 0, MAX_BOTS_PER_TEAM);
  return { blueBots, redBots, botCount: Math.min(MAX_MATCH_BOTS, blueBots + redBots) };
}
function botRosterMatchesConfig(world,existing, blueBots, redBots, mode='tdm') {
  if (!Array.isArray(existing)) return false;
  const expected = makeBots(world,blueBots, redBots, mode);
  if (existing.length !== expected.length) return false;
  const actual = new Map(existing.map((bot) => [String(bot?.id || ''), bot]));
  if (actual.size !== expected.length) return false;
  return expected.every((bot) => {
    const saved = actual.get(bot.id);
    return !!saved && String(saved.team || '').toLowerCase() === bot.team;
  });
}

async function directoryStub(env) {
  return env.DIRECTORY.get(env.DIRECTORY.idFromName("global"));
}
async function mapLibraryStub(env) {
  return env.MAPS.get(env.MAPS.idFromName("global"));
}
function mapApiBody(body={}){return{client:safeClientId(body.client),auth:safeClientAuth(body.auth)};}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      if (!isOriginAllowed(request, env)) return new Response(null, { status: 403, headers: corsHeaders(request, env) });
      return new Response(null, { status: 204, headers: corsHeaders(request, env) });
    }

    if (url.pathname !== "/health" && !isOriginAllowed(request, env)) {
      return json(request, env, { error: "Origin not allowed." }, 403);
    }

    if (url.pathname === "/health") {
      return json(request, env, {
        ok: true,
        service: "breach-online",
        protocol: PROTOCOL_VERSION,
        game: GAME_VERSION,
        build: BUILD_ID,
        mode: "durable-object-tactical-fps-lobby-modes",
      });
    }


    if (url.pathname === "/maps/list" && request.method === "POST") {
      let body={};try{body=await request.json();}catch{}
      const response=await (await mapLibraryStub(env)).fetch("https://maps.internal/list",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
      let data={};try{data=await response.json();}catch{data={error:"Map library unavailable."};}
      return json(request,env,data,response.status);
    }
    if (url.pathname === "/maps/save" && request.method === "POST") {
      let body={};try{body=await request.json();}catch{}
      const response=await (await mapLibraryStub(env)).fetch("https://maps.internal/save",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
      let data={};try{data=await response.json();}catch{data={error:"Map save unavailable."};}
      return json(request,env,data,response.status);
    }
    if (url.pathname === "/maps/publish" && request.method === "POST") {
      let body={};try{body=await request.json();}catch{}
      const response=await (await mapLibraryStub(env)).fetch("https://maps.internal/publish",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
      let data={};try{data=await response.json();}catch{data={error:"Map publish unavailable."};}
      return json(request,env,data,response.status);
    }
    if (url.pathname === "/maps/get" && request.method === "POST") {
      let body={};try{body=await request.json();}catch{}
      const response=await (await mapLibraryStub(env)).fetch("https://maps.internal/get",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
      let data={};try{data=await response.json();}catch{data={error:"Map unavailable."};}
      return json(request,env,data,response.status);
    }
    if (url.pathname === "/maps/delete" && request.method === "POST") {
      let body={};try{body=await request.json();}catch{}
      const response=await (await mapLibraryStub(env)).fetch("https://maps.internal/delete",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(body)});
      let data={};try{data=await response.json();}catch{data={error:"Map delete unavailable."};}
      return json(request,env,data,response.status);
    }

    if (url.pathname === "/rooms" && request.method === "GET") {
      const cursor = url.searchParams.get('cursor') || '';
      if(cursor && (cursor.length!==ROOM_CODE_LENGTH || normalizeRoomCode(cursor)!==cursor))return json(request,env,{error:'Invalid match cursor.'},400);
      const response = await (await directoryStub(env)).fetch(`https://directory.internal/list${cursor?`?cursor=${encodeURIComponent(cursor)}`:''}`);
      const body = await response.json();
      return json(request, env, body, response.status);
    }

    if (url.pathname === "/rooms" && request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch {}
      const clientId = safeClientId(body.client);
      const clientAuth = safeClientAuth(body.auth);
      const protocol = Math.floor(finiteNumber(body.protocol, 0));
      if (protocol !== PROTOCOL_VERSION) return json(request, env, { error: `CLIENT UPDATE REQUIRED`, protocol: PROTOCOL_VERSION, game: GAME_VERSION, build: BUILD_ID }, 409);
      if (!clientId) return json(request, env, { error: "Missing client ID." }, 400);
      if (clientAuth.length < 32) return json(request, env, { error: "Missing client credential." }, 400);

      const directory = await directoryStub(env);
      const networkId = request.headers.get('CF-Connecting-IP') || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
      try {
        const limiter = await directory.fetch('https://directory.internal/allow-create', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ key: await sha256Hex(networkId) }),
        });
        if (limiter.status === 429) return json(request, env, { error: "MATCH CREATE RATE LIMITED" }, 429);
        if (!limiter.ok) return json(request, env, { error: "MATCH CREATE UNAVAILABLE" }, 503);
      } catch {
        return json(request, env, { error: "MATCH CREATE UNAVAILABLE" }, 503);
      }

      const ownerAuthHash = await sha256Hex(clientAuth);
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const code = makeRoomCode();
        const room = env.ROOMS.get(env.ROOMS.idFromName(code));
        const created = await room.fetch('https://room.internal/create', {
          method: "POST",
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ code, ownerClientId: clientId, ownerAuthHash }),
        });
        if (created.status === 201) {
          return json(request, env, { code }, 201);
        }
      }
      return json(request, env, { error: "MATCH CREATE FAILED" }, 503);
    }

    const ticketMatch = url.pathname.match(new RegExp(`^/rooms/([A-HJ-NP-Z2-9]{${ROOM_CODE_LENGTH}})/ticket$`, "i"));
    if (ticketMatch && request.method === "POST") {
      const code = normalizeRoomCode(ticketMatch[1]);
      let body = {};
      try { body = await request.json(); } catch {}
      const room = env.ROOMS.get(env.ROOMS.idFromName(code));
      const response = await room.fetch("https://room.internal/ticket", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      let data = {};
      try { data = await response.json(); } catch { data = { error: "Could not issue join ticket." }; }
      return json(request, env, data, response.status);
    }

    const roomMatch = url.pathname.match(new RegExp(`^/rooms/([A-HJ-NP-Z2-9]{${ROOM_CODE_LENGTH}})/socket$`, "i"));
    if (roomMatch) {
      const code = normalizeRoomCode(roomMatch[1]);
      return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(request);
    }

    return json(request, env, { error: "Not found." }, 404);
  },
};

function directoryRoomRecord(body, now = Date.now()) {
  const code = normalizeRoomCode(body.code);
  const mode=normalizeGameMode(body.mode),modeSpec=gameModeSpec(mode);
  return {
        code,
        protocol: PROTOCOL_VERSION,
        players: clamp(Math.floor(finiteNumber(body.players, 0)), 0, MAX_PLAYERS),
        blueBots: clamp(Math.floor(finiteNumber(body.blueBots, 0)), 0, MAX_BOTS_PER_TEAM),
        redBots: clamp(Math.floor(finiteNumber(body.redBots, 0)), 0, MAX_BOTS_PER_TEAM),
        botDifficulty: safeBotDifficulty(body.botDifficulty),
        mapId: normalizeMapId(body.mapId),
        mapName: String(body.mapName||'').replace(/[\u0000-\u001f\u007f]/g,'').slice(0,64),
        mode,
        blue: clamp(Math.floor(finiteNumber(body.blue, 0)), 0, MAX_PLAYERS + MAX_BOTS_PER_TEAM),
        red: clamp(Math.floor(finiteNumber(body.red, 0)), 0, MAX_PLAYERS + MAX_BOTS_PER_TEAM),
        maxPlayers: MAX_PLAYERS,
        createdAt: finiteNumber(body.createdAt, now),
        updatedAt: now,
        generation: makeJoinTicket(),
        expiresAt: finiteNumber(body.expiresAt, now + ROOM_MAX_LIFETIME_MS),
        custom: !!body.custom,
        matchStatus: String(body.matchStatus || 'waiting'),
        blueScore: Math.max(0, Math.floor(finiteNumber(body.blueScore, 0))),
        redScore: Math.max(0, Math.floor(finiteNumber(body.redScore, 0))),
        scoreLimit: modeSpec.scoreType==='none'?0:clamp(Math.floor(finiteNumber(body.scoreLimit, modeSpec.scoreLimit||DEFAULT_MATCH_RULES.scoreLimit)), 5, 100),
      };
}

function sameDirectoryGeneration(current, previous) {
  if(!current || !previous)return false;
  if(current.generation || previous.generation)return current.generation===previous.generation;
  return current.updatedAt===previous.updatedAt && current.createdAt===previous.createdAt;
}

function compareRoomCodes(a,b){return a<b?-1:a>b?1:0;}

export class WorldDirectory {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.roomsMutation = Promise.resolve();
    this.validationPromise = null;
    this.nextValidationAt = 0;
  }

  mutateRooms(change) {
    const operation = this.roomsMutation.then(async () => {
      const rooms = (await this.ctx.storage.get('rooms')) || {};
      const changed = change(rooms);
      if(changed)await this.ctx.storage.put('rooms', rooms);
      return rooms;
    });
    this.roomsMutation = operation.catch(() => {});
    return operation;
  }

  async revalidateStaleRooms() {
    if(this.validationPromise)return this.validationPromise;
    if(Date.now()<this.nextValidationAt)return;
    const operation=(async()=>{
      const snapshot=(await this.ctx.storage.get('rooms'))||{}, now=Date.now();
      const candidates=Object.entries(snapshot)
        .filter(([,room])=>room && room.players>0 && Number(room.protocol)===PROTOCOL_VERSION && room.expiresAt>now && now-finiteNumber(room.updatedAt,0)>DIRECTORY_LEASE_MS && finiteNumber(room.discoveryRetryAt,0)<=now)
        .sort(([aCode,a],[bCode,b])=>finiteNumber(a.discoveryCheckedAt,0)-finiteNumber(b.discoveryCheckedAt,0)||compareRoomCodes(aCode,bCode))
        .slice(0,DIRECTORY_LOOKUP_MAX);
      if(!candidates.length)return;
      this.nextValidationAt=Date.now()+DIRECTORY_RETRY_MS;
      const controller=new AbortController(), timer=setTimeout(()=>controller.abort(),DIRECTORY_BATCH_TIMEOUT_MS);
      const outcomes=[];let next=0;
      const work=async()=>{
        while(!controller.signal.aborted && next<candidates.length){
          const [code,previous]=candidates[next++];
          let result={code,previous,kind:'unknown',checkedAt:Date.now()};
          try{
            const stub=this.env.ROOMS.get(this.env.ROOMS.idFromName(code));
            const response=await fetchDirectoryDeadline(stub,'https://room.internal/discovery',{},controller.signal,async response=>({status:response.status,ok:response.ok,data:response.ok?await response.json():null}));
            if([404,409,410].includes(response.status))result.kind='dead';
            else if(response.ok){
              const room=response.data?.room;
              if(room && normalizeRoomCode(room.code)===code && Number(room.protocol)===PROTOCOL_VERSION && room.players>0 && finiteNumber(room.expiresAt,0)>Date.now()){
                result.kind='live';result.room=directoryRoomRecord(room,Date.now());
              }
            }
          }catch{}
          outcomes.push(result);
        }
      };
      try{await Promise.all(Array.from({length:Math.min(DIRECTORY_LOOKUP_CONCURRENCY,candidates.length)},work));}
      finally{clearTimeout(timer);controller.abort();}
      await this.mutateRooms(rooms=>{
        let changed=false;
        for(const outcome of outcomes){
          const current=rooms[outcome.code];
          if(!sameDirectoryGeneration(current,outcome.previous))continue;
          if(outcome.kind==='dead')delete rooms[outcome.code];
          else if(outcome.kind==='live')rooms[outcome.code]=outcome.room;
          else rooms[outcome.code]={...current,discoveryCheckedAt:outcome.checkedAt,discoveryRetryAt:Date.now()+DIRECTORY_RETRY_MS};
          changed=true;
        }
        return changed;
      });
    })();
    this.validationPromise=operation;
    try{return await operation;}finally{if(this.validationPromise===operation)this.validationPromise=null;}
  }

  async listRooms(cursor) {
    await this.mutateRooms(rooms=>{
      let changed=false;const now=Date.now();
      for(const [code,room]of Object.entries(rooms)){
        if(!room || room.players<=0 || Number(room.protocol)!==PROTOCOL_VERSION || finiteNumber(room.expiresAt,0)<=now){delete rooms[code];changed=true;}
      }
      return changed;
    });
    await this.revalidateStaleRooms();
    await this.roomsMutation;
    const rooms=(await this.ctx.storage.get('rooms'))||{}, now=Date.now();
    const eligible=Object.values(rooms).filter(room=>room && room.players>0 && Number(room.protocol)===PROTOCOL_VERSION && finiteNumber(room.expiresAt,0)>now);
    const incomplete=eligible.some(room=>now-finiteNumber(room.updatedAt,0)>DIRECTORY_LEASE_MS);
    const visible=eligible.filter(room=>now-finiteNumber(room.updatedAt,0)<=DIRECTORY_LEASE_MS && (!cursor || compareRoomCodes(room.code,cursor)>0)).sort((a,b)=>compareRoomCodes(a.code,b.code));
    const list=visible.slice(0,DIRECTORY_PAGE_SIZE), hasMore=visible.length>list.length;
    return {rooms:list,incomplete,hasMore,nextCursor:hasMore?list.at(-1).code:null};
  }

  async fetch(request) {
    const url = new URL(request.url), now = Date.now();
    if (url.pathname === "/allow-create" && request.method === "POST") {
      let body = {};
      try { body = await request.json(); } catch {}
      const key = String(body.key || '').toLowerCase().replace(/[^a-f0-9]/g, '').slice(0, 64);
      if (key.length !== 64) return new Response('bad key', { status: 400 });
      const rates = (await this.ctx.storage.get("createLimits")) || {};
      const cutoff = now - CREATE_RATE_WINDOW_MS;
      for (const [rateKey, entry] of Object.entries(rates)) {
        if (!entry || finiteNumber(entry.windowStart, 0) < cutoff) delete rates[rateKey];
      }
      const currentRate = (rateKey) => rates[rateKey] && finiteNumber(rates[rateKey].windowStart, 0) >= cutoff
        ? rates[rateKey]
        : { windowStart: now, count: 0 };
      const clientRate = currentRate(`client:${key}`);
      const globalRate = currentRate('global');
      if (Math.floor(finiteNumber(clientRate.count, 0)) >= CREATE_RATE_MAX_PER_CLIENT || Math.floor(finiteNumber(globalRate.count, 0)) >= CREATE_RATE_MAX_GLOBAL) {
        await this.ctx.storage.put("createLimits", rates);
        return new Response('rate limited', { status: 429 });
      }
      clientRate.count = Math.floor(finiteNumber(clientRate.count, 0)) + 1;
      globalRate.count = Math.floor(finiteNumber(globalRate.count, 0)) + 1;
      rates[`client:${key}`] = clientRate;
      rates.global = globalRate;
      await this.ctx.storage.put("createLimits", rates);
      return new Response('ok');
    }


    if (url.pathname === '/list') {
      const cursor=url.searchParams.get('cursor')||'';
      if(cursor && (cursor.length!==ROOM_CODE_LENGTH || normalizeRoomCode(cursor)!==cursor))return new Response('bad cursor',{status:400});
      return new Response(JSON.stringify(await this.listRooms(cursor)),{headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
    }
    if(url.pathname==='/upsert' && request.method==='POST'){
      const body=await request.json(), code=normalizeRoomCode(body.code);
      if(!code)return new Response('bad code',{status:400});
      if(Number(body.protocol)!==PROTOCOL_VERSION)return new Response('incompatible protocol',{status:409});
      await this.mutateRooms(rooms=>{rooms[code]=directoryRoomRecord(body,Date.now());return true;});
      return new Response('ok');
    }
    if(url.pathname==='/remove' && request.method==='POST'){
      const body=await request.json(), code=normalizeRoomCode(body.code);
      await this.mutateRooms(rooms=>{if(!code || !rooms[code])return false;delete rooms[code];return true;});
      return new Response('ok');
    }
    return new Response('not found',{status:404});
  }
}

export class MapLibrary {
  constructor(ctx, env){this.ctx=ctx;this.env=env;}
  async ownerHash(client,auth){const id=safeClientId(client),secret=safeClientAuth(auth);if(!id||secret.length<32)return null;return{id,hash:await sha256Hex(secret)};}
  async index(){return (await this.ctx.storage.get('map:index'))||{};}
  async putIndex(index){await this.ctx.storage.put('map:index',index);}
  safeId(value){const id=String(value||'').toLowerCase().replace(/[^a-z0-9_-]/g,'').slice(0,48);return /^map_[a-z0-9]{8,40}$/.test(id)?id:'';}
  newId(){const raw=globalThis.crypto?.randomUUID?.().replace(/-/g,'')||`${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;return `map_${raw.slice(0,16).toLowerCase()}`;}
  publicMeta(entry){return{id:entry.id,name:entry.name,ownerClientId:entry.ownerClientId,createdAt:entry.createdAt,updatedAt:entry.updatedAt,publishedRevision:entry.publishedRevision||0,draft:!!entry.hasDraft,schemaVersion:entry.schemaVersion||3,summary:entry.summary||{},source:'user'};}
  official(){return[
    {id:'highlands',name:'HIGHLANDS',source:'official',summary:{theme:'highlands'}},
    {id:'depot',name:'FREIGHT DEPOT',source:'official',summary:{theme:'depot'}},
    {id:'yard',name:'CONTAINER YARD',source:'official',summary:{theme:'yard'}},
    {id:'rig',name:'DUST RIG',source:'official',summary:{theme:'rig'}}
  ];}
  async fetch(request){
    const url=new URL(request.url);let body={};if(request.method==='POST'){try{body=await request.json();}catch{}}
    if(url.pathname==='/list'&&request.method==='POST'){
      const owner=await this.ownerHash(body.client,body.auth),index=await this.index();
      const mine=owner?Object.values(index).filter(e=>e.ownerClientId===owner.id&&e.ownerAuthHash===owner.hash).sort((a,b)=>b.updatedAt-a.updatedAt).map(e=>this.publicMeta(e)):[];
      return new Response(JSON.stringify({official:this.official(),mine}),{headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
    }
    if(url.pathname==='/save'&&request.method==='POST'){
      const owner=await this.ownerHash(body.client,body.auth);if(!owner)return new Response(JSON.stringify({error:'Missing map owner credential.'}),{status:401,headers:{'content-type':'application/json'}});
      let def;try{def=sanitizeBuilderDraftDefinition(body.map);}catch(error){return new Response(JSON.stringify({error:String(error?.message||'Invalid map.')}),{status:400,headers:{'content-type':'application/json'}});}
      const index=await this.index();let id=this.safeId(body.mapId);let entry=id?index[id]:null;
      if(entry&&(entry.ownerClientId!==owner.id||entry.ownerAuthHash!==owner.hash))return new Response(JSON.stringify({error:'Map is owned by another player.'}),{status:403,headers:{'content-type':'application/json'}});
      if(!entry){id=this.newId();const now=Date.now();entry={id,ownerClientId:owner.id,ownerAuthHash:owner.hash,createdAt:now,publishedRevision:0};}
      def.meta={...(def.meta||{}),id,name:String(body.name||def.meta?.name||'UNTITLED MAP').replace(/[\u0000-\u001f\u007f]/g,'').slice(0,64)||'UNTITLED MAP'};
      const now=Date.now(),summary={...customMapSummary(def),theme:def.theme};entry.name=def.meta.name;entry.updatedAt=now;entry.hasDraft=true;entry.schemaVersion=def.schemaVersion;entry.summary=summary;entry.draftFingerprint=customMapFingerprint(def);index[id]=entry;
      await this.ctx.storage.put(`map:${id}:draft`,def);await this.putIndex(index);
      return new Response(JSON.stringify({ok:true,map:this.publicMeta(entry),mapId:id}),{headers:{'content-type':'application/json; charset=utf-8'}});
    }
    if(url.pathname==='/publish'&&request.method==='POST'){
      const owner=await this.ownerHash(body.client,body.auth),id=this.safeId(body.mapId),index=await this.index(),entry=index[id];
      if(!owner||!entry||entry.ownerClientId!==owner.id||entry.ownerAuthHash!==owner.hash)return new Response(JSON.stringify({error:'Map not found.'}),{status:404,headers:{'content-type':'application/json'}});
      const draft=await this.ctx.storage.get(`map:${id}:draft`);if(!draft)return new Response(JSON.stringify({error:'Save a draft first.'}),{status:409,headers:{'content-type':'application/json'}});
      const revision=Math.max(0,Math.floor(Number(entry.publishedRevision)||0))+1,def=sanitizeUploadedMapDefinition(draft),issues=createAuthoredWorldGeometry(def).LADDER_ISSUES;if(issues.length)return new Response(JSON.stringify({error:issues[0].reason,issues}),{status:400,headers:{'content-type':'application/json'}});await this.ctx.storage.put(`map:${id}:rev:${revision}`,def);
      entry.publishedRevision=revision;entry.updatedAt=Date.now();entry.hasDraft=true;entry.publishedFingerprint=customMapFingerprint(def);index[id]=entry;await this.putIndex(index);
      return new Response(JSON.stringify({ok:true,map:this.publicMeta(entry),revision}),{headers:{'content-type':'application/json; charset=utf-8'}});
    }
    if(url.pathname==='/get'&&request.method==='POST'){
      const id=this.safeId(body.mapId),index=await this.index(),entry=index[id];if(!entry)return new Response(JSON.stringify({error:'Map not found.'}),{status:404,headers:{'content-type':'application/json'}});
      const revision=Math.max(0,Math.floor(Number(body.revision)||0));let key='';
      if(revision>0){if(revision>Number(entry.publishedRevision||0))return new Response(JSON.stringify({error:'Revision not found.'}),{status:404,headers:{'content-type':'application/json'}});key=`map:${id}:rev:${revision}`;}
      else {const owner=await this.ownerHash(body.client,body.auth);if(owner&&entry.ownerClientId===owner.id&&entry.ownerAuthHash===owner.hash&&entry.hasDraft)key=`map:${id}:draft`;else if(entry.publishedRevision>0)key=`map:${id}:rev:${entry.publishedRevision}`;else return new Response(JSON.stringify({error:'Map has not been published.'}),{status:403,headers:{'content-type':'application/json'}});}
      const def=await this.ctx.storage.get(key);if(!def)return new Response(JSON.stringify({error:'Map data missing.'}),{status:404,headers:{'content-type':'application/json'}});
      return new Response(JSON.stringify({map:this.publicMeta(entry),definition:def,revision:revision||entry.publishedRevision||0}),{headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
    }
    if(url.pathname==='/delete'&&request.method==='POST'){
      const owner=await this.ownerHash(body.client,body.auth),id=this.safeId(body.mapId),index=await this.index(),entry=index[id];if(!owner||!entry||entry.ownerClientId!==owner.id||entry.ownerAuthHash!==owner.hash)return new Response(JSON.stringify({error:'Map not found.'}),{status:404,headers:{'content-type':'application/json'}});
      const stored=await this.ctx.storage.list({prefix:`map:${id}:`}),keys=[...stored.keys()];for(let i=0;i<keys.length;i+=128)await this.ctx.storage.delete(keys.slice(i,i+128));delete index[id];await this.putIndex(index);return new Response(JSON.stringify({ok:true,mapId:id}),{headers:{'content-type':'application/json'}});
    }
    return new Response('not found',{status:404});
  }
}

export class GameRoom {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.bots = null;
    this.bullets = new Map();
    this.throwables = new Map();
    this.smokeClouds = new Map();
    this.killstreakEffects = [];
    this.lastSimAt = 0;
    this.simAccumulatorMs = 0;
    this.lastBotBroadcastAt = 0;
    this.lastPersistAt = 0;
    this.lastDirectoryHeartbeatAt = 0;
    this.lastDirectoryAttemptAt = 0;
    this.directoryLastSucceeded = false;
    this.directoryUpdatePromise = null;
    this.pendingDirectoryUpdate = null;
    this.metaCache = null;
    this.lastResultCache = undefined;
    this.lastResultLoadPromise = null;
    this.lastResultWritePromise = null;
    this.pendingLastResult = null;
    this.lastResultRetryAt = 0;
    this.customMapDefinition = null;
    this.socketRate = new WeakMap();
    this.departures = new WeakMap();
    this.joinTicketRate = { windowAt:0, total:0, clients:new Map() };
    this.matchDirty = false;
    this.recentDeaths = [];
    this.recentSpawns = [];
    this.recentGunfire = [];
    this.recentExplosions = [];
    this.combatHistory = new Map();
    this.world = worldBundle(DEFAULT_MAP_ID);
  }

  recordCombatPose(actor, at=Date.now()) {
    const id=actor?.clientId||actor?.id;if(!id)return;
    const sample={at:finiteNumber(at,Date.now()),x:finiteNumber(actor.x,0),y:finiteNumber(actor.y,0),z:finiteNumber(actor.z,0),yaw:finiteNumber(actor.yaw,0),crouched:!!actor.crouched};
    let history=this.combatHistory.get(id);if(!history){history=[];this.combatHistory.set(id,history);}
    const last=history[history.length-1];
    if(last&&sample.at<last.at-2)return;
    if(last&&Math.abs(sample.at-last.at)<1)history[history.length-1]=sample;else history.push(sample);
    const cutoff=sample.at-COMBAT_HISTORY_WINDOW_MS;while(history.length>2&&history[0].at<cutoff)history.shift();
    if(history.length>COMBAT_HISTORY_MAX_SAMPLES)history.splice(0,history.length-COMBAT_HISTORY_MAX_SAMPLES);
  }

  combatPoseAt(actor, at) {
    const id=actor?.clientId||actor?.id,history=id?this.combatHistory.get(id):null;
    if(!history?.length)return actor;
    const targetAt=finiteNumber(at,history[history.length-1].at);
    if(targetAt<=history[0].at)return{...actor,...history[0]};
    const last=history[history.length-1];
    if(targetAt>=last.at){
      if(history.length<2)return{...actor,...last};
      const prev=history[history.length-2],sampleDt=Math.max(.008,(last.at-prev.at)/1000),extraMs=Math.min(COMBAT_HISTORY_EXTRAPOLATION_MS,Math.max(0,targetAt-last.at)),extra=extraMs/1000;let vx=(last.x-prev.x)/sampleDt,vz=(last.z-prev.z)/sampleDt,vy=(last.y-prev.y)/sampleDt,planar=Math.hypot(vx,vz);
      if(planar>16){const scale=16/planar;vx*=scale;vz*=scale;}vy=clamp(vy,-13,9);const yawRate=clamp(normalizeAngle(last.yaw-prev.yaw)/sampleDt,-7,7);
      return{...actor,...last,at:last.at+extraMs,x:last.x+vx*extra,y:last.y+vy*extra,z:last.z+vz*extra,yaw:last.yaw+yawRate*extra};
    }
    for(let i=1;i<history.length;i++){
      const b=history[i];if(targetAt>b.at)continue;const a=history[i-1],span=Math.max(1,b.at-a.at),t=clamp((targetAt-a.at)/span,0,1),yawDelta=normalizeAngle(b.yaw-a.yaw);
      return{...actor,x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,z:a.z+(b.z-a.z)*t,yaw:a.yaw+yawDelta*t,crouched:t<.5?a.crouched:b.crouched};
    }
    return actor;
  }

  async loadStoredCustomMap(meta){
    if(this.customMapDefinition)return this.customMapDefinition;
    const chunks=Math.max(0,Math.min(32,Math.floor(Number(meta?.customMap?.chunks)||0)));
    if(!chunks)return null;
    let json='';
    for(let i=0;i<chunks;i++){const part=await this.ctx.storage.get(`customMap:${i}`);if(typeof part!=='string')return null;json+=part;}
    try{const def=sanitizeUploadedMapDefinition(JSON.parse(json));if(meta?.customMap?.fingerprint&&customMapFingerprint(def)!==meta.customMap.fingerprint)return null;this.customMapDefinition=def;return def;}catch{return null;}
  }

  async storeCustomMap(definition,meta){
    const def=sanitizeUploadedMapDefinition(definition),json=JSON.stringify(def),fingerprint=customMapFingerprint(def),oldChunks=Math.max(0,Math.min(32,Math.floor(Number(meta?.customMap?.chunks)||0))),parts=[];
    for(let i=0;i<json.length;i+=CUSTOM_MAP_STORAGE_CHUNK_CHARS)parts.push(json.slice(i,i+CUSTOM_MAP_STORAGE_CHUNK_CHARS));
    for(let i=0;i<parts.length;i++)await this.ctx.storage.put(`customMap:${i}`,parts[i]);
    for(let i=parts.length;i<oldChunks;i++)await this.ctx.storage.delete(`customMap:${i}`);
    const summary=customMapSummary(def);meta.customMap={name:summary.name,fingerprint,bytes:customMapSerializedSize(def),chunks:parts.length,schemaVersion:def.schemaVersion};this.customMapDefinition=def;return def;
  }

  roomCustomMapPayload(meta){return normalizeMapId(meta?.mapId)==='custom-map'&&this.customMapDefinition?this.customMapDefinition:undefined;}

  async loadLastResult(meta=this.metaCache) {
    if(this.lastResultCache!==undefined)return this.lastResultCache;
    if(this.lastResultLoadPromise)return this.lastResultLoadPromise;
    const operation=(async()=>{
      const saved=await this.ctx.storage.get('lastResult');
      if(this.lastResultCache===undefined){
        const restored=restoreLastResult(saved),expected=meta?.lastResultRef;
        const olderThanExpected=expected&&(!restored||restored.endedAt<expected.endedAt||restored.endedAt===expected.endedAt&&restored.sessionId!==expected.sessionId);
        this.lastResultCache=olderThanExpected?null:restored;
      }
      return this.lastResultCache;
    })();
    this.lastResultLoadPromise=operation;
    try{return await operation;}finally{if(this.lastResultLoadPromise===operation)this.lastResultLoadPromise=null;}
  }

  queueLastResultWrite(snapshot=null) {
    if(snapshot)this.pendingLastResult=snapshot;
    if(this.lastResultWritePromise)return this.lastResultWritePromise;
    const operation=(async()=>{
      while(this.pendingLastResult){
        const next=this.pendingLastResult;this.pendingLastResult=null;
        try{await this.ctx.storage.put('lastResult',next);this.lastResultRetryAt=0;}
        catch(error){if(!this.pendingLastResult)this.pendingLastResult=next;this.lastResultRetryAt=Date.now()+LAST_RESULT_RETRY_MS;throw error;}
      }
    })();
    const tracked=operation.finally(()=>{if(this.lastResultWritePromise===tracked)this.lastResultWritePromise=null;});
    this.lastResultWritePromise=tracked;
    // The live cache is immediate; persistence is also awaited by putMeta.
    // Keep only the current write and one newest pending summary.
    this.ctx.waitUntil?.(tracked);void tracked.catch(()=>{});
    return tracked;
  }

  retryLastResultPersistence(now=Date.now()) {
    if(this.lastResultWritePromise)return this.lastResultWritePromise;
    if(this.pendingLastResult&&now>=this.lastResultRetryAt)return this.queueLastResultWrite();
    return null;
  }

  captureLastResult(meta,now=Date.now(),{practice=false}={}) {
    const sessionId=String(meta?.match?.sessionId||'');
    if(!sessionId || !this.metaCache || this.metaCache.match?.sessionId!==sessionId)return null;
    const previous=this.lastResultCache;
    if(previous&&(previous.sessionId===sessionId||previous.endedAt>now))return previous;
    const players=[];
    for(const socket of this.liveSockets().slice(0,MAX_PLAYERS))players.push({...socket.deserializeAttachment(),bot:false});
    for(const bot of (this.bots||[]).slice(0,MAX_MATCH_BOTS))players.push({...bot,bot:true});
    const summary=createLastResult({...meta,custom:this.isCustomMatch(meta)},players,now,{practice});
    if(!summary)return null;
    this.lastResultCache=summary;meta.lastResultRef={sessionId:summary.sessionId,endedAt:summary.endedAt};
    void this.queueLastResultWrite(summary);return summary;
  }

  async getMeta() {
    if (this.metaCache){await this.loadLastResult(this.metaCache);return this.metaCache;}
    const meta = await this.ctx.storage.get("meta");
    if (meta) {
      await this.loadLastResult(meta);
      meta.adminClientIds = normalizeAdminIds(meta);
      meta.clientAuthHashes = normalizeClientAuthHashes(meta);
      meta.settings = normalizeWorldSettings(meta.settings);
      meta.mapId = normalizeMapId(meta.mapId);
      if(meta.mapId==='custom-map')this.customMapDefinition=await this.loadStoredCustomMap(meta);
      this.world = worldBundle(meta.mapId,this.customMapDefinition);
      const legacyRules=meta.match||{...DEFAULT_MATCH_RULES,mode:normalizeGameMode(meta.mode)};
      meta.match=normalizeMatchState(meta.match,Date.now(),legacyRules);
      delete meta.mode;delete meta.custom;
      this.metaCache=meta;
    }
    return meta || null;
  }

  async putMeta(meta) {
    try{await this.retryLastResultPersistence();}catch{}
    meta.adminClientIds = normalizeAdminIds(meta);
    meta.clientAuthHashes=normalizeClientAuthHashes(meta);meta.mapId=normalizeMapId(meta.mapId);if(this.world?.id!==meta.mapId)this.world=worldBundle(meta.mapId,this.customMapDefinition);delete meta.mode;delete meta.custom;
    this.metaCache=meta;
    if(matchMode(meta.match)==='infection'&&this.infectionDirector){
      await this.ctx.storage.put({meta,bots:this.bots||[],infectionSnapshot:this.infectionDirector.snapshot()});
    }else await this.ctx.storage.put("meta",meta);
  }

  liveSockets(exceptSocket = null) {
    return this.ctx.getWebSockets().filter((socket) => {
      if (socket === exceptSocket) return false;
      const attachment = socket.deserializeAttachment() || {};
      return !!attachment.clientId && !attachment.replaced;
    });
  }

  isCustomMatch(meta) {
    if (!meta) return false;
    if(meta.match?.cheatsUsed)return true;
    if (!worldSettingsAreDefault(meta.settings) || !matchRulesAreDefault(meta.match)) return true;
    return this.liveSockets().some((socket) => !!(socket.deserializeAttachment() || {}).godMode);
  }

  allowSocketMessage(socket, type, now = Date.now()) {
    const config = type === '__all__' ? { rate: 100, burst: 260 }
      : type === 'state' ? { rate: 55, burst: 220 }
      : type === 'simTick' ? { rate: 40, burst: 180 }
      : type === 'fire' ? { rate: 24, burst: 72 }
      : ['equipmentAction','throw','reload','weapon','loadout','killstreakLoadout','killstreak','replaySkip','team','name','god','startMatch','returnLobby','adminPlayer','adminSettings','adminBots'].includes(type) ? { rate: 14, burst: 22 }
      : type === 'ping' ? { rate: 8, burst: 12 }
      : type === 'chat' ? { rate: 1.5, burst: 4 }
      : { rate: 30, burst: 45 };
    let state = this.socketRate.get(socket);
    if (!state) {
      state = { buckets: new Map(), violations: 0, violationWindowAt: now };
      this.socketRate.set(socket, state);
    }
    let bucket = state.buckets.get(type);
    if (!bucket) bucket = { tokens: config.burst, at: now };
    const elapsed = Math.max(0, (now - bucket.at) / 1000);
    bucket.tokens = Math.min(config.burst, bucket.tokens + elapsed * config.rate);
    bucket.at = now;
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      state.buckets.set(type, bucket);
      return true;
    }
    state.buckets.set(type, bucket);
    // Sequenced movement/heartbeat messages can legitimately arrive in a burst
    // after a mobile/WebSocket stall. The global bucket still protects the
    // socket from sustained spam, but a drained per-type bucket must not close
    // an otherwise healthy match connection just because buffered samples flush.
    if(type==='state'||type==='simTick')return false;
    if (now - state.violationWindowAt > 10_000) {
      state.violationWindowAt = now;
      state.violations = 0;
    }
    state.violations += 1;
    if (state.violations >= 24) {
      try { socket.close(1008, 'Message rate exceeded'); } catch {}
    }
    return false;
  }

  async scheduleRoomAlarm(targetAt) {
    const now = Date.now();
    const target = finiteNumber(targetAt, 0);
    // Never schedule an alarm at or near a timestamp that has already passed.
    // A past alarm time can execute again immediately and create an alarm storm.
    if (target <= now + ALARM_MIN_FUTURE_MS) {
      await this.ctx.storage.deleteAlarm();
      return false;
    }
    const current = await this.ctx.storage.getAlarm();
    if (current != null && Math.abs(current - target) < 1000) return true;
    await this.ctx.storage.setAlarm(target);
    return true;
  }

  async cleanupRoom(meta) {
    this.metaCache = null;
    this.lastResultCache=null;this.pendingLastResult=null;
    try{await this.lastResultWritePromise;}catch{}
    this.pendingLastResult=null;this.lastResultRetryAt=0;
    if (meta?.code) await this.removeDirectory(meta.code);
    // Clear the scheduled wake-up before deleting the room state.
    try { await this.ctx.storage.deleteAlarm(); } catch {}
    await this.ctx.storage.deleteAll();
  }

  async ensureSimulation(meta) {
    if (this.bots) return;
    const counts = botCountsFromMeta(meta), mode = matchMode(meta.match);
    const stored = await this.ctx.storage.get("bots");
    if(gameModeSpec(matchMode(meta.match)).cooperative){
      this.bots=Array.isArray(stored)?stored.filter(bot=>bot?.zombie):[];
      // A missing roster is recoverable from committed wave progress.
      const alive=this.bots.filter(bot=>bot.hp>0).length;
      meta.match.waveSpawned=Math.max(0,Math.min(meta.match.waveTotal,meta.match.waveTotal-meta.match.waveRemaining+alive));
      this.lastSimAt=Date.now();this.simAccumulatorMs=0;return;
    }
    if(mode==='infection'&&meta.match.status===MATCH_STATUS.ACTIVE){
      this.bots=Array.isArray(stored)?stored:[];
      const snapshot=await this.ctx.storage.get('infectionSnapshot');
      this.infection.restore(snapshot,Date.now());
      this.lastSimAt=Date.now();this.simAccumulatorMs=0;return;
    }
    const rosterValid = botRosterMatchesConfig(this.world,stored, counts.blueBots, counts.redBots, mode);
    this.bots = reconcileBots(this.world,stored, counts.blueBots, counts.redBots, mode);
    // A room may have slept between the lobby transition and its periodic save.
    if(meta.match.status===MATCH_STATUS.WAITING)this.clearBotScores();
    if (!rosterValid) await this.ctx.storage.put("bots", this.bots);
    this.lastSimAt = Date.now();
    this.simAccumulatorMs = 0;
  }

  pruneSpawnHistory(now=Date.now()){
    const cutoff=now-12_000;
    this.recentDeaths=this.recentDeaths.filter(item=>finiteNumber(item?.at,0)>=cutoff).slice(-48);
    this.recentSpawns=this.recentSpawns.filter(item=>finiteNumber(item?.at,0)>=cutoff).slice(-48);
    this.recentGunfire=this.recentGunfire.filter(item=>finiteNumber(item?.at,0)>=now-4_000).slice(-64);
    this.recentExplosions=this.recentExplosions.filter(item=>finiteNumber(item?.at,0)>=now-6_000).slice(-32);
  }

  noteDeath(actor,now=Date.now()){
    if(!actor)return;this.pruneSpawnHistory(now);
    this.recentDeaths.push({x:finiteNumber(actor.x,0),z:finiteNumber(actor.z,0),team:normalizeTeam(actor.team),id:String(actor.clientId||actor.id||''),at:now});
  }

  noteSpawn(spawn,team,id,now=Date.now()){
    if(!spawn)return;this.pruneSpawnHistory(now);
    this.recentSpawns.push({x:finiteNumber(spawn.x,0),z:finiteNumber(spawn.z,0),team:normalizeTeam(team),id:String(id||''),cluster:String(spawn.cluster||''),at:now});
  }

  noteGunfire(shot,now=Date.now()){
    if(!shot)return;this.pruneSpawnHistory(now);
    this.recentGunfire.push({x:finiteNumber(shot.x,0),y:this.world.geometry.worldSupportHeight(finiteNumber(shot.x,0),finiteNumber(shot.z,0),finiteNumber(shot.y,this.world.geometry.terrainHeight(shot.x,shot.z))+.1),z:finiteNumber(shot.z,0),team:normalizeTeam(shot.team),id:String(shot.id||''),weapon:safeWeapon(shot.weapon),at:now});
  }

  noteExplosion(event,now=Date.now()){
    if(!event)return;this.pruneSpawnHistory(now);
    this.recentExplosions.push({x:finiteNumber(event.x,0),z:finiteNumber(event.z,0),team:normalizeTeam(event.team),id:String(event.id||''),kind:String(event.kind||'').slice(0,24),at:now});
  }

  selectSpawn(mode,team,actors=[],index=0,excludeId='',now=Date.now()){
    this.pruneSpawnHistory(now);
    const {spawns,geometry,worldCollision}=this.world;
    const active=actors.filter(a=>a&&!a.replaced&&(a.clientId||a.id)!==excludeId&&(a.hp??100)>0&&now>=(a.wastedUntil||0));
    const clearance=Math.max(2*PLAYER_RADIUS+.1,finiteNumber(spawns.SPAWN_POLICY?.minActorSeparation,2.2));
    const free=(x,y,z)=>active.every(a=>Math.hypot(x-a.x,z-a.z)>=clearance);
    const options={
      validAt:free,
      mode:normalizeGameMode(mode),team:normalizeTeam(team),actors,index,excludeId,now,
      recentDeaths:this.recentDeaths,recentSpawns:this.recentSpawns,recentGunfire:this.recentGunfire,recentExplosions:this.recentExplosions,
      projectiles:[...this.bullets.values()],throwables:[...this.throwables.values()],
      terrainHeight:this.world.geometry.terrainHeight,
      blockedAt:(x,z,y)=>this.world.worldCollision.worldBlockedAt(x,z,y,PLAYER_HEIGHT,PLAYER_RADIUS),
      lineOfSight:(spawn,actor)=>this.actorLineOfSight(spawn,actor,now),
    };
    let result=spawns.chooseSafeSpawn(options);
    // The scoring helper returns an unvalidated default when no point qualifies.
    // Keep authored starts first. For a full map, score reachable alternatives
    // with the same exposure, recent death and team-distance rules.
    if(!result?.detail){
      const ffa=mode==='ffa'||mode==='moon';
      const anchors=ffa?spawns.FFA_SPAWN_POINTS:spawns.TEAM_SPAWN_POINTS[normalizeTeam(team)];
      for(const distance of [12,6,3]){
        const extraPoints=[];
        for(const [ax,az,offset=0] of anchors)for(let i=0;i<8;i++){
          const dx=Math.cos(i*Math.PI/4)*distance,dz=Math.sin(i*Math.PI/4)*distance;
          const x=ax+dx,z=az+dz;
          if(Math.max(Math.abs(x),Math.abs(z))>geometry.ARENA_LIMIT-PLAYER_RADIUS||!free(x,0,z))continue;
          let px=ax,pz=az,y=geometry.terrainHeight(ax,az)+offset,valid=true;
          const steps=Math.ceil(distance/PLAYER_RADIUS);
          for(let j=1;j<=steps;j++){
            const nx=ax+dx*j/steps,nz=az+dz*j/steps;
            const ny=geometry.worldSupportHeight(nx,nz,y,false,PLAYER_RADIUS);
            if(!Number.isFinite(ny)||Math.abs(ny-y)>MAX_STEP_HEIGHT||
               worldCollision.worldMoveBlockedAt(nx,nz,ny,px,pz,PLAYER_HEIGHT,PLAYER_RADIUS,y)){
              valid=false;break;
            }
            px=nx;pz=nz;y=ny;
          }
          if(valid)extraPoints.push([x,z,y-geometry.terrainHeight(x,z)]);
        }
        if(extraPoints.length)result=spawns.chooseSafeSpawn({...options,extraPoints});
        if(result?.detail)break;
      }
      if(!result?.detail)return null;
    }
    const protectionMs=result.emergency?Math.max(0,finiteNumber(this.world.spawns.SPAWN_POLICY?.emergencyProtectionMs,0)):0;
    const spawn={x:result.x,y:result.y,z:result.z,yaw:finiteNumber(result.yaw,0),cluster:String(result.cluster||''),spawnProtectedUntil:protectionMs?now+protectionMs:0};this.noteSpawn(spawn,team,excludeId,now);return spawn;
  }

  freezeHumanState(player,now=Date.now()){
    const support=this.world.geometry.worldSupportHeight(player.x,player.z,player.y,false);
    return {...player,y:support,ads:false,adsAmount:0,crouched:false,sprinting:false,sliding:false,slideUntil:0,moveSpeed:0,verticalVelocity:0,serverGrounded:true,lastGroundedAt:now,lastVerticalAt:now,lastStateAt:now,movementClockAt:now,lastMovementClientAt:now,lastStateSeq:0,moveBudgetSec:MOVE_BUDGET_INITIAL_SEC,traversal:null,ladder:null,knockVelocityX:0,knockVelocityZ:0,velocityX:0,velocityZ:0,reloadAt:0,reloadWeapon:'',weaponReadyAt:0,equipmentReadyAt:0,combatAction:'ready',combatActionKind:'',combatReadyAt:0,sprintFireReadyAt:0,fireReadyAt:normalizeFireReady(),abductedUntil:0,abductedBy:''};
  }

  broadcastMatch(meta,now=Date.now(),extra={}){this.broadcast({t:'match',match:publicMatchState(meta.match,now),custom:this.isCustomMatch(meta),...extra});}

  finishMatch(meta,winner,reason,now=Date.now()){
    const match=meta.match;if(match.status==='ended')return false;
    this.clearMoonSupply(meta);
    const result=winner&&typeof winner==='object'?winner:{winner:winner||'draw'};
    Object.assign(match,{status:MATCH_STATUS.ENDED,endedAt:now,restartAt:now+MATCH_END_MS,winner:['blue','red','draw'].includes(result.winner)?result.winner:'',winnerId:safeClientId(result.winnerId||''),winnerName:String(result.winnerName||'').slice(0,24),reason:String(reason||'').slice(0,24),updatedAt:now});
    this.captureLastResult(meta,now);
    this.bullets.clear();this.throwables.clear();this.smokeClouds.clear();this.killstreakEffects.length=0;
    for(const socket of this.ctx.getWebSockets()){const p=socket.deserializeAttachment()||{};if(!p.clientId||p.replaced)continue;socket.serializeAttachment(this.freezeHumanState(p,now));}
    for(const bot of this.bots||[]){if(bot.boss)Object.assign(bot,{bossPhase:'chase',bossPhaseEndsAt:0,weakpointUntil:0,telegraphUntil:0});bot.traversal=null;bot.actorDetour=null;bot.botAirborne=false;bot.reloadAt=0;bot.reloadWeapon='';bot.moveSpeed=0;bot.knockVelocityX=0;bot.knockVelocityZ=0;bot.abductedUntil=0;bot.abductedBy='';bot.y=this.world.geometry.worldSupportHeight(bot.x,bot.z,bot.y,false);}
    meta.match=match;this.matchDirty=true;this.broadcastMatch(meta,now,{lastResult:this.lastResultCache||null});return true;
  }

  individualLeaders(){
    const rows=[];
    for(const socket of this.ctx.getWebSockets()){const p=socket.deserializeAttachment()||{};if(p.clientId&&!p.replaced)rows.push(this.findCombatant(p.clientId));}
    for(const bot of this.bots)rows.push(this.findCombatant(bot.id));
    rows.sort((a,b)=>(b.kills-a.kills)||(a.deaths-b.deaths)||a.name.localeCompare(b.name));return rows;
  }

  prepareRound(meta,now=Date.now()){
    this.clearMoonSupply(meta);
    this.lastSimAt=now;
    this.simAccumulatorMs=0;
    const old=meta.match,mode=matchMode(old);
    meta.match={...defaultMatchState(now,old),sessionId:crypto.randomUUID(),round:1,status:mode==='infection'?MATCH_STATUS.ACTIVE:MATCH_STATUS.WARMUP,startedAt:mode==='infection'?now:0,warmupEndsAt:mode==='infection'?0:now+MATCH_WARMUP_MS,mode,scoreLimit:old.scoreLimit,timeLimitMs:old.timeLimitMs,minimapRevealAll:!!old.minimapRevealAll,minimapDirectional:!!old.minimapDirectional};
    meta.match.cheatsUsed=mode!=='infection'&&this.liveSockets().some(socket=>socket.deserializeAttachment()?.godMode);
    this.bullets.clear();this.throwables.clear();this.smokeClouds.clear();this.killstreakEffects.length=0;this.recentDeaths=[];this.recentSpawns=[];this.recentGunfire=[];this.recentExplosions=[];this.combatHistory.clear();const players=[],assigned=[];let index=0;
    for(const socket of this.ctx.getWebSockets()){
      const p=socket.deserializeAttachment()||{};if(!p.clientId||p.replaced)continue;
      const team=gameModeSpec(mode).cooperative?'blue':matchUsesTeams(mode)&&p.pendingTeam?normalizeTeam(p.pendingTeam):normalizeTeam(p.team),spawn=this.selectSpawn(mode,team,assigned,index++,p.clientId,now);
      if(!spawn)return false;
      const reset=spawnedPlayerState(p,spawn,team,now,{resetStats:true});Object.assign(reset,{matchSessionId:meta.match.sessionId,infected:false,primaryOwned:true,medkits:0,infectionRound:0,cash:INFECTION.startCash,armor:0,maxHp:100});if(mode==='infection')reset.team='blue';socket.serializeAttachment(reset);players.push(publicPlayer(reset));assigned.push(reset);
    }
    this.bots=[];let botSpawnIndex=index;
    for(const [team,count] of [['blue',meta.blueBots||0],['red',meta.redBots||0]])for(let i=0;i<count;i++){
      const spawn=this.selectSpawn(mode,team,[...assigned,...this.bots],botSpawnIndex,`bot-${team}-${i+1}`,now);
      if(!spawn)return false;
      const bot=makeBot(this.world,team,i,mode,botSpawnIndex++,spawn);if(mode==='infection')bot.team='blue';this.bots.push(bot);
    }
    if(mode==='infection'){if(!this.infection.begin(meta,now,{publish:false}))return false;players.splice(0,players.length,...this.liveSockets().map(s=>publicPlayer(s.deserializeAttachment())));}
    this.matchDirty=true;
    this.broadcast({t:'matchReset',match:publicMatchState(meta.match,now),lastResult:this.lastResultCache||null,players,bots:this.bots.map(publicBot),mapId:meta.mapId,customMapDefinition:this.roomCustomMapPayload(meta),customMapName:meta.customMap?.name||undefined,settings:normalizeWorldSettings(meta.settings),botConfig:{blueBots:meta.blueBots||0,redBots:meta.redBots||0,difficulty:safeBotDifficulty(meta.botDifficulty)},custom:this.isCustomMatch(meta)});
    if(mode==='infection')this.infection.field.sync();
    return true;
  }

  clearBotScores(){
    for(const bot of this.bots||[])Object.assign(bot,{kills:0,deaths:0,multiKillCount:0,lastKillAt:0});
  }

  returnMatchToLobby(meta,now=Date.now()){
    if(matchMode(meta.match)==='sandbox'&&meta.match.status===MATCH_STATUS.ACTIVE)this.captureLastResult(meta,now,{practice:true});
    this.infectionDirector?.field.clear();
    this.clearMoonSupply(meta);
    const old=meta.match,mode=matchMode(old),players=[];
    meta.match={...defaultMatchState(now,old),sessionId:crypto.randomUUID(),round:1,status:MATCH_STATUS.WAITING,mode,scoreLimit:old.scoreLimit,timeLimitMs:old.timeLimitMs,minimapRevealAll:!!old.minimapRevealAll,minimapDirectional:!!old.minimapDirectional};
    this.bullets.clear();this.throwables.clear();this.smokeClouds.clear();this.killstreakEffects.length=0;this.recentDeaths=[];this.recentSpawns=[];this.recentGunfire=[];this.recentExplosions=[];this.combatHistory.clear();
    for(const socket of this.ctx.getWebSockets()){
      const p=socket.deserializeAttachment()||{};if(!p.clientId||p.replaced)continue;
      const team=gameModeSpec(mode).cooperative?'blue':matchUsesTeams(mode)&&p.pendingTeam?normalizeTeam(p.pendingTeam):normalizeTeam(p.team),support=this.world.geometry.worldSupportHeight(p.x,p.z,p.y,false);
      const reset=spawnedPlayerState(p,{x:p.x,y:support,z:p.z},team,now,{resetStats:true});Object.assign(reset,{matchSessionId:meta.match.sessionId,infected:false,primaryOwned:true,medkits:0,cash:INFECTION.startCash,maxHp:100,armor:0,infectionRound:0});if(mode==='infection')reset.team='blue';socket.serializeAttachment(reset);players.push(publicPlayer(reset));
    }
    this.clearBotScores();
    if(mode==='infection'){for(const bot of this.bots)Object.assign(bot,{infected:false,team:'blue',hp:100,maxHp:100,primaryOwned:true,medkits:0,armor:0,infectionRound:0});}
    if(gameModeSpec(mode).cooperative){this.bots=[];this.broadcast({t:'bots',bots:[],config:{blueBots:0,redBots:0,difficulty:safeBotDifficulty(meta.botDifficulty)}});}
    this.matchDirty=true;
    this.broadcast({t:'matchLobby',match:publicMatchState(meta.match,now),lastResult:this.lastResultCache||null,players,bots:(this.bots||[]).map(publicBot),mapId:meta.mapId,customMapDefinition:this.roomCustomMapPayload(meta),customMapName:meta.customMap?.name||undefined,custom:this.isCustomMatch(meta)});
    void this.updateDirectory(this.liveSockets().length,meta).catch(()=>{});
    return true;
  }

  moonSupplySnapshot(meta,now=Date.now()){
    const state=meta?.moonSupply,active=matchMode(meta?.match)==='moon'&&meta?.match?.status===MATCH_STATUS.ACTIVE;
    return {t:'moonSupply',flyby:active&&state?.flyby&&now<state.flyby.endsAt?state.flyby:null,pickups:active?(state?.pickups||[]).filter(p=>p.expiresAt>now):[]};
  }

  clearMoonSupply(meta){
    const existed=!!meta.moonSupply;delete meta.moonSupply;
    if(existed){this.matchDirty=true;this.broadcast({t:'moonSupply',flyby:null,pickups:[]});}
  }

  stepMoonSupply(meta,now){
    if(matchMode(meta.match)!=='moon'||meta.match.status!==MATCH_STATUS.ACTIVE){this.clearMoonSupply(meta);return;}
    if(!meta.moonSupply){meta.moonSupply={nextAt:(meta.match.startedAt||now)+MOON_SUPPLY.firstMs,sequence:0,flyby:null,pickups:[]};this.matchDirty=true;}
    const state=meta.moonSupply;let changed=false;
    const live=this.liveSockets(),actors=live.map(socket=>({socket,actor:socket.deserializeAttachment()})).filter(e=>e.actor.hp>0);
    const kept=state.pickups.filter(p=>p.expiresAt>now);if(kept.length!==state.pickups.length){state.pickups=kept;changed=true;}
    if(state.flyby&&now>=state.flyby.dropAt&&!state.flyby.dropped){
      const f=state.flyby;f.dropped=true;
      if(now<f.dropAt+MOON_SUPPLY.expiryMs&&state.pickups.length<MOON_SUPPLY.maxPickups)state.pickups.push({id:f.id,kind:f.kind,x:f.x,y:f.y,z:f.z,createdAt:f.dropAt,expiresAt:f.dropAt+MOON_SUPPLY.expiryMs});changed=true;
    }
    if(state.flyby&&now>=state.flyby.endsAt){state.flyby=null;changed=true;}
    if(!state.flyby&&now>=state.nextAt&&state.pickups.length<MOON_SUPPLY.maxPickups&&actors.length){
      const spot=this.selectSpawn('moon','blue',actors.map(e=>e.actor),state.sequence,'moon-supply',now);
      if(Number.isFinite(spot?.x)&&Number.isFinite(spot?.y)&&Number.isFinite(spot?.z)&&!this.world.worldCollision.worldBlockedAt(spot.x,spot.z,spot.y,1,.5)){
        const kind=actors.some(e=>e.actor.hp<65)?'heal':'ammo',id=`moon-supply-${++state.sequence}-${now}`;
        state.flyby={id,kind,x:spot.x,y:spot.y,z:spot.z,startedAt:now,beamAt:now+MOON_SUPPLY.approachMs,dropAt:now+MOON_SUPPLY.approachMs+MOON_SUPPLY.beamMs,endsAt:now+MOON_SUPPLY.approachMs+MOON_SUPPLY.beamMs+MOON_SUPPLY.departureMs,fromX:spot.x-45,fromZ:spot.z-30,toX:spot.x+45,toZ:spot.z+30};
      }
      state.nextAt=now+MOON_SUPPLY.intervalMs;changed=true;
    }
    for(const pickup of [...state.pickups])for(const {socket} of actors){
      const p=socket.deserializeAttachment();if(!(p.hp>0)||p.infected||p.traversal||p.ladder||now<(p.abductedUntil||0)||Math.hypot(p.x-pickup.x,p.z-pickup.z)>MOON_SUPPLY.claimRadius||Math.abs(p.y-pickup.y)>1.25||!this.world.serverCollision.actorHasLineOfSight(p,pickup))continue;
      const refill=freshAmmo(p),owned=[actorPrimaryWeapon(p),safeSecondaryWeapon(p.secondaryWeapon)];
      if(pickup.kind==='heal'){if(p.hp>=100)continue;p.hp=Math.min(100,p.hp+MOON_SUPPLY.heal);}
      else{if(!owned.some(w=>(p.ammo?.[w]||0)<refill[w]))continue;p.ammo={...p.ammo};for(const w of owned)p.ammo[w]=refill[w];p.reloadAt=0;p.reloadWeapon='';}
      state.pickups=state.pickups.filter(item=>item.id!==pickup.id);socket.serializeAttachment(p);
      sendJson(socket,{t:'moonSupplyClaim',id:pickup.id,kind:pickup.kind,hp:p.hp,ammo:p.ammo});
      if(pickup.kind==='ammo')sendLoadout(socket,p);else this.broadcast({t:'health',id:p.clientId,hp:p.hp});
      changed=true;break;
    }
    if(changed){this.matchDirty=true;this.broadcast(this.moonSupplySnapshot(meta,now));}
  }

  stepBossAttack(bot,humans,now,dt,settings,meta,moveToward,tryMove){
    if(!humans.some(({socket})=>socket.deserializeAttachment()?.hp>0)){Object.assign(bot,{bossPhase:'chase',bossPhaseEndsAt:0,telegraphUntil:0,weakpointUntil:0});return;}
    const rules=bossSpec(bot.bossKind||bossKindForWave(meta.match.wave),meta.match.wave,humans.length);
    Object.assign(bot,{bossKind:rules.kind,bossAttackReach:rules.reach,bossAttackWidth:rules.width,bossWindupMs:rules.windupMs});
    const phase=(name,duration)=>{bot.bossPhase=name;bot.bossPhaseStartedAt=now;bot.bossPhaseEndsAt=duration?now+duration:0;bot.telegraphUntil=name==='windup'?now+duration:0;bot.weakpointUntil=name==='recovery'?now+duration:0;this.matchDirty=true;};
    const recover=()=>{phase('recovery',rules.recoveryMs);bot.nextMeleeAt=now+rules.recoveryMs+500;};
    const hit=(shape)=>{for(const {socket} of humans){const p=socket.deserializeAttachment();if(p.hp<=0||bot.bossHitIds?.includes(p.clientId)||!bossAttackContains(shape,p)||!this.world.serverCollision.actorHasLineOfSight(bot,p))continue;bot.bossHitIds.push(p.clientId);const dx=p.x-bot.x,dz=p.z-bot.z,d=Math.hypot(dx,dz);this.damageHuman(socket,p,bot.id,rules.damage,'zombie',{x:dx/(d||1)*2,z:dz/(d||1)*2,y:0},now,'',settings,{distance:d,source:{x:bot.x,y:bot.y+1,z:bot.z}});}};
    if(bot.bossPhase==='recovery'){if(now<bot.bossPhaseEndsAt)return;phase('chase',0);}
    if(bot.bossPhase==='windup'){
      bot.yaw=bot.aimYaw=bot.bossAttackYaw;
      if(now<bot.bossPhaseEndsAt)return;
      phase('attack',rules.attackDurationMs);bot.attackAt=now;bot.bossHitIds=[];
      if(rules.kind==='abomination'){hit(bossAttackGeometry(bot));return;}
    }
    if(bot.bossPhase==='attack'){
      if(rules.kind==='abomination'){if(now>=bot.bossPhaseEndsAt)recover();return;}
      const shape=bossAttackGeometry(bot),step=Math.min(shape.length,rules.chargeSpeed*Math.max(0,Math.min(.05,dt))),x=bot.x,z=bot.z;
      bot.yaw=bot.aimYaw=bot.bossAttackYaw;bot.moveFacingYaw=bot.bossAttackYaw;
      tryMove(shape.dx,shape.dz,step);
      const moved=Math.hypot(bot.x-x,bot.z-z);bot.bossAttackDistance+=moved;
      // Only the physically swept segment can hit. Never damage through cover
      // at the far end of a rendered warning lane.
      hit({...shape,length:Math.min(shape.length,moved+PLAYER_RADIUS*actorScale(bot)+PLAYER_RADIUS+.14)});
      if(bot.bossChargeBlocked||moved<step*.8||bot.bossAttackDistance>=rules.reach-.05||now>=bot.bossPhaseEndsAt||bot.bossHitIds.length)recover();
      return;
    }
    bot.weakpointUntil=0;bot.bossPhase='chase';
    const target=humans.map(h=>h.socket.deserializeAttachment()).filter(p=>p.hp>0).sort((a,b)=>Math.hypot(a.x-bot.x,a.z-bot.z)-Math.hypot(b.x-bot.x,b.z-bot.z))[0];if(!target)return;
    const dx=target.x-bot.x,dz=target.z-bot.z,d=Math.hypot(dx,dz),visible=this.world.serverCollision.actorHasLineOfSight(bot,target);
    bot.yaw=bot.aimYaw=Math.atan2(-dx,-dz);bot.aimPitch=0;
    if(d<=rules.reach&&Math.abs(target.y-bot.y)<=1.25&&visible&&now>=(bot.nextMeleeAt||0)){
      bot.bossAttackYaw=bot.yaw;bot.bossAttackDistance=0;bot.bossChargeBlocked=false;phase('windup',rules.windupMs);return;
    }
    moveToward(target.x,target.z,rules.speed,.65);
  }

  infectionActors(){return [...this.liveSockets().map(socket=>({actor:socket.deserializeAttachment(),socket})),...this.bots.map(actor=>({actor,socket:null}))];}

  publishInfectionActor(entry,event='infectionRole'){
    if(entry.socket)entry.socket.serializeAttachment(entry.actor);
    this.broadcast({t:event,player:entry.socket?publicPlayer(entry.actor):publicBot(entry.actor)});
  }

  get navigator(){if(this.botNavigationWorld!==this.world){this.botNavigationWorld=this.world;this.botNavigator=createBotNavigator(this.world);}return this.botNavigator;}
  get infection(){return this.infectionDirector ||= new InfectionDirector(this);}
  infectActor(entry,now,first=false){return this.infection.convert(entry,now,first);}
  beginInfectionRound(meta,now){return this.infection.begin(meta,now);}
  stepInfection(meta,now){return this.infection.step(meta,now);}
  infectionClaw(entry,now){return this.infection.claw(entry,now);}
  refillInfectionAmmo(actor,weapon=''){const full=freshAmmo(actor);actor.ammo=weapon?{...actor.ammo,[weapon]:full[weapon]}:full;}
  makeInfectionBot(now){
    const bot=makeBot(this.world,'red',this.bots.length,'infection');
    bot.id=`infected-backfill-${now}`;bot.name='Infected reinforcement';bot.infectionBackfill=true;
    this.bots.push(bot);return bot;
  }

  beginZombieWave(meta,now){
    this.combatHistory.clear();
    const match=meta.match,sockets=this.liveSockets(),rules=zombieWaveSpec(match.wave+1,sockets.length);
    Object.assign(match,{wave:match.wave+1,waveTotal:rules.count,waveRemaining:rules.count,waveSpawned:0,nextWaveAt:0,updatedAt:now});
    this.bots=[];this.bullets.clear();this.throwables.clear();this.smokeClouds.clear();this.killstreakEffects.length=0;
    const assigned=[];
    for(const socket of sockets){
      const player=socket.deserializeAttachment(),spawn=this.selectSpawn('zombies','blue',assigned,assigned.length,player.clientId,now);
      if(!spawn){this.returnMatchToLobby(meta,now);return;}
      const reset=spawnedPlayerState(player,spawn,'blue',now);
      socket.serializeAttachment(reset);assigned.push(reset);this.broadcast({t:'respawn',player:publicPlayer(reset)});
    }
    this.fillZombieWave(meta,now);this.matchDirty=true;
  }

  fillZombieWave(meta,now){
    const match=meta.match,oldLength=this.bots.length;
    this.bots=this.bots.filter(bot=>bot.hp>0||now<bot.wastedUntil);
    let changed=this.bots.length!==oldLength;
    const humans=this.liveSockets().map(socket=>socket.deserializeAttachment()),rules=zombieWaveSpec(match.wave,humans.length);
    while(this.bots.length<MAX_ACTIVE_ZOMBIES&&match.waveSpawned<match.waveTotal){
      const index=match.waveSpawned,id=`bot-zombie-${match.wave}-${index+1}`,spawn=this.selectSpawn('ffa','red',[...humans,...this.bots],index,id,now);
      if(!spawn)break;
      match.waveSpawned++;
      const bot=makeBot(this.world,'red',index,'zombies',index,spawn);
      Object.assign(bot,{id,name:`Zombie ${index+1}`,zombie:true,maxHp:rules.health,hp:rules.health,nextMeleeAt:now+700,attackAt:0,equipment:{flash:0,smoke:0,sticky:0,frag:0}});
      if(match.wave%5===0&&index===0){const boss=bossSpec(bossKindForWave(match.wave),match.wave,humans.length);Object.assign(bot,{bossKind:boss.kind,bossPhase:'chase',bossPhaseStartedAt:now,bossPhaseEndsAt:0,bossAttackYaw:0,bossAttackWidth:boss.width,bossAttackDistance:0,weakpointUntil:0,boss:true,bossTier:boss.tier,bossScale:1.3+boss.tier*.04,name:`${boss.kind==='ravager'?'Ravager':'Abomination'} ${boss.tier}`,maxHp:boss.health,hp:boss.health,telegraphUntil:0,bossAttackReach:boss.reach,bossWindupMs:boss.windupMs});}
      this.bots.push(bot);changed=true;
    }
    if(changed){this.matchDirty=true;this.broadcast({t:'bots',bots:this.bots.map(publicBot),config:{blueBots:0,redBots:this.bots.length,difficulty:safeBotDifficulty(meta.botDifficulty)}});}
  }

  stepZombieWaves(meta,now){
    const match=meta.match,players=this.liveSockets().map(socket=>socket.deserializeAttachment());
    if(!players.length)return;
    if(!players.some(player=>player.hp>0)){this.finishMatch(meta,'red','overrun',now);return;}
    if(match.waveRemaining===0&&!match.nextWaveAt){match.wavesCleared=match.wave;match.nextWaveAt=now+ZOMBIE_WAVE_BREAK_MS;match.updatedAt=now;this.matchDirty=true;this.broadcastMatch(meta,now);}
    if(match.nextWaveAt){if(now>=match.nextWaveAt){this.beginZombieWave(meta,now);this.broadcastMatch(meta,now);}return;}
    this.fillZombieWave(meta,now);
  }

  stepMatch(now,meta){
    const match=meta.match,mode=matchMode(match),spec=gameModeSpec(mode);
    if(match.status===MATCH_STATUS.WAITING)return;
    if(match.status===MATCH_STATUS.WARMUP&&match.warmupEndsAt&&now>=match.warmupEndsAt){
      // The elapsed warmup interval belongs entirely to the frozen phase.
      this.lastSimAt=now;
      this.simAccumulatorMs=0;
      Object.assign(match,{status:MATCH_STATUS.ACTIVE,startedAt:now,endsAt:spec.timeLimitMs>0?now+match.timeLimitMs:0,warmupEndsAt:0,winner:'',winnerId:'',winnerName:'',reason:'',updatedAt:now});
      for(const socket of this.ctx.getWebSockets()){const p=socket.deserializeAttachment()||{};if(!p.clientId||p.replaced)continue;socket.serializeAttachment({...p,lastStateAt:now,lastVerticalAt:now,lastGroundedAt:now,movementClockAt:now,lastMovementClientAt:now,moveBudgetSec:MOVE_BUDGET_INITIAL_SEC,moveSpeed:0,verticalVelocity:0,serverGrounded:true,knockVelocityX:0,knockVelocityZ:0,traversal:null,ladder:null});}
      if(mode==='infection')this.beginInfectionRound(meta,now);else if(spec.cooperative)this.beginZombieWave(meta,now);
      this.matchDirty=true;this.broadcastMatch(meta,now);return;
    }
    if(match.status===MATCH_STATUS.ACTIVE&&mode==='infection'){this.stepInfection(meta,now);return;}
    if(match.status===MATCH_STATUS.ACTIVE&&spec.cooperative){this.stepZombieWaves(meta,now);return;}
    if(match.status===MATCH_STATUS.ACTIVE&&spec.scoreType!=='none'&&match.endsAt&&now>=match.endsAt){
      if(spec.scoreType==='team'){
        const winner=match.blueScore===match.redScore?'draw':match.blueScore>match.redScore?'blue':'red';this.finishMatch(meta,winner,'time',now);
      }else{
        const leaders=this.individualLeaders(),top=leaders[0],second=leaders[1];
        if(!top||second&&top.kills===second.kills)this.finishMatch(meta,'draw','time',now);else this.finishMatch(meta,{winnerId:top.id,winnerName:top.name},'time',now);
      }
      return;
    }
    if(match.status===MATCH_STATUS.ENDED&&match.restartAt&&now>=match.restartAt)this.returnMatchToLobby(meta,now);
  }

  recordMatchKill(attackerId,victimId,now=Date.now()){
    const meta=this.metaCache;if(!meta)return{finalKill:false};const match=meta.match,mode=matchMode(match),spec=gameModeSpec(mode);
    if(mode==='infection'||!matchAllowsCombat(match)||spec.scoreType==='none'||spec.cooperative||!attackerId||attackerId===victimId)return{finalKill:false};
    const attacker=this.findCombatant(attackerId),victim=this.findCombatant(victimId);
    if(!attacker?.id||!victim?.id||combatantsAreFriendly(mode,attacker.id,attacker.team,victim.id,victim.team))return{finalKill:false};
    match.updatedAt=now;meta.match=match;this.matchDirty=true;
    if(spec.scoreType==='team'){
      if(attacker.team==='red')match.redScore+=1;else match.blueScore+=1;
      const reached=attacker.team==='red'?match.redScore>=match.scoreLimit:match.blueScore>=match.scoreLimit;
      if(reached)return{finalKill:true,winner:attacker.team,reason:'score'};
      this.broadcastMatch(meta,now);return{finalKill:false};
    }
    if(attacker.kills>=match.scoreLimit)return{finalKill:true,winner:{winnerId:attacker.id,winnerName:attacker.name},reason:'score'};
    this.broadcastMatch(meta,now);return{finalKill:false};
  }

  async loadJoinTickets(now = Date.now()) {
    const raw = (await this.ctx.storage.get("joinTickets")) || {};
    const tickets = raw && typeof raw === "object" ? raw : {};
    for (const [ticket, entry] of Object.entries(tickets)) {
      if (!entry || finiteNumber(entry.expiresAt, 0) <= now) delete tickets[ticket];
    }
    const entries = Object.entries(tickets).sort((a, b) => finiteNumber(a[1]?.issuedAt, 0) - finiteNumber(b[1]?.issuedAt, 0));
    while (entries.length >= JOIN_TICKET_MAX) {
      const [ticket] = entries.shift();
      delete tickets[ticket];
    }
    return tickets;
  }

  allowJoinTicketRequest(clientId, now = Date.now()) {
    const id = safeClientId(clientId);
    let state = this.joinTicketRate;
    if (!state || now - finiteNumber(state.windowAt, 0) >= JOIN_TICKET_RATE_WINDOW_MS || now < finiteNumber(state.windowAt, 0)) {
      state = { windowAt:now, total:0, clients:new Map() };
      this.joinTicketRate = state;
    }
    const clientCount = state.clients.get(id) || 0;
    if (state.total >= JOIN_TICKET_RATE_MAX_TOTAL || clientCount >= JOIN_TICKET_RATE_MAX_PER_CLIENT) return false;
    state.total += 1;
    state.clients.set(id, clientCount + 1);
    return true;
  }

  async issueJoinTicket(meta, body, now = Date.now()) {
    const protocol = Math.floor(finiteNumber(body?.protocol, 0));
    if (protocol !== PROTOCOL_VERSION) return { status: 409, data: { error: "Client update required.", protocol: PROTOCOL_VERSION, game: GAME_VERSION, build: BUILD_ID } };
    const clientId = safeClientId(body?.client);
    const clientAuth = safeClientAuth(body?.auth);
    const name = safeName(body?.name);
    const team = normalizeTeam(body?.team);
    const baseLoadout=normalizeLoadout({primaryWeapon:body?.primaryWeapon,secondaryWeapon:body?.secondaryWeapon,primaryAttachments:body?.primaryAttachments,secondaryAttachments:body?.secondaryAttachments,tactical:body?.tactical,lethal:body?.lethal});
    const {primaryWeapon,secondaryWeapon,primaryAttachments,secondaryAttachments,tactical,lethal}=baseLoadout;
    const loadoutClasses=normalizeLoadoutClasses(body?.loadoutClasses,baseLoadout),activeClassId=normalizeLoadoutClassId(body?.activeClassId),activeClass=normalizeLoadout(loadoutClassById(loadoutClasses,activeClassId,baseLoadout),baseLoadout),killstreakSelection=normalizeKillstreakSelection(body?.killstreakSelection);
    if (!clientId) return { status: 400, data: { error: "Missing client ID." } };
    if (clientAuth.length < 32) return { status: 401, data: { error: "Missing client credential." } };
    if (!this.allowJoinTicketRequest(clientId, now)) return { status: 429, data: { error: "Too many join attempts. Try again shortly." } };
    const clientAuthHash = await sha256Hex(clientAuth);
    const expected = meta.clientAuthHashes[clientId] || "";
    if (expected && expected !== clientAuthHash) return { status: 403, data: { error: "Client credential rejected." } };
    const tickets = await this.loadJoinTickets(now);
    const ticket = makeJoinTicket();
    tickets[ticket] = { clientId, clientAuthHash, name, team, ...activeClass, loadoutClasses, activeClassId, killstreakSelection, issuedAt: now, expiresAt: now + JOIN_TICKET_TTL_MS };
    await this.ctx.storage.put("joinTickets", tickets);
    return { status: 201, data: { ticket, expiresInMs: JOIN_TICKET_TTL_MS } };
  }

  async consumeJoinTicket(value, now = Date.now()) {
    const ticket = safeJoinTicket(value);
    if (!ticket) return null;
    const raw = (await this.ctx.storage.get("joinTickets")) || {};
    const tickets = raw && typeof raw === "object" ? raw : {};
    const entry = tickets[ticket];
    delete tickets[ticket];
    for (const [key, candidate] of Object.entries(tickets)) {
      if (!candidate || finiteNumber(candidate.expiresAt, 0) <= now) delete tickets[key];
    }
    await this.ctx.storage.put("joinTickets", tickets);
    if (!entry || finiteNumber(entry.expiresAt, 0) <= now) return null;
    return entry;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if(url.pathname==='/discovery' && request.method==='GET'){
      const meta=this.metaCache || await this.ctx.storage.get('meta');
      if(!meta)return new Response('missing room',{status:404});
      if(Number(meta.protocol)!==PROTOCOL_VERSION)return new Response('incompatible protocol',{status:409});
      if(finiteNumber(meta.expiresAt,0)<=Date.now())return new Response('expired room',{status:410});
      const actors=[], seen=new Set();
      for(const socket of this.ctx.getWebSockets()){
        if(socket.readyState!==1)continue;
        const actor=socket.deserializeAttachment()||{}, id=actor.clientId;
        if(!id || actor.replaced || seen.has(id) || !/^[a-f0-9]{64}$/.test(String(meta.clientAuthHashes?.[id]||'')))continue;
        seen.add(id);actors.push(actor);
      }
      if(!actors.length)return new Response('empty room',{status:404});
      const room=this.directorySnapshot(meta,actors.length,'',actors);
      return new Response(JSON.stringify({room}),{headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store'}});
    }


    if (url.pathname === "/create" && request.method === "POST") {
      const existing = await this.getMeta();
      if (existing) return json(request, this.env, { error: "Match already exists." }, 409);

      let body = {};
      try { body = await request.json(); } catch {}
      const code = normalizeRoomCode(body.code);
      const ownerClientId = safeClientId(body.ownerClientId);
      const ownerAuthHash = String(body.ownerAuthHash || '').toLowerCase().replace(/[^a-f0-9]/g, '').slice(0, 64);
      if (!code || !ownerClientId || ownerAuthHash.length !== 64) return json(request, this.env, { error: "Invalid match owner credentials." }, 400);
      const blueBots = 0;
      const redBots = 0;
      const botDifficulty = 'normal';
      const mode = normalizeGameMode();
      const now = Date.now();
      const match = defaultMatchState(now, {mode,...gameModeSpec(mode)});
      const meta = {
        code,
        protocol: PROTOCOL_VERSION,
        ownerClientId,
        adminClientIds: [ownerClientId],
        clientAuthHashes: { [ownerClientId]: ownerAuthHash },
        blueBots,
        redBots,
        botDifficulty,
        mapId: DEFAULT_MAP_ID,
        settings: normalizeWorldSettings(),
        match,
        createdAt: now,
        expiresAt: now + ROOM_MAX_LIFETIME_MS,
      };
      await this.putMeta(meta);
      this.world=worldBundle(meta.mapId);
      this.bots = makeBots(this.world,blueBots, redBots, mode);
      await this.ctx.storage.put("bots", this.bots);
      await this.scheduleRoomAlarm(meta.expiresAt);
      await this.updateDirectory(0, meta);
      return json(request, this.env, { ok: true }, 201);
    }

    if (url.pathname === "/ticket" && request.method === "POST") {
      const meta = await this.getMeta();
      if (!meta) return json(request, this.env, { error: "Match not found." }, 404);
      if (Math.floor(finiteNumber(meta.protocol, 0)) !== PROTOCOL_VERSION) return json(request, this.env, { error: "Match protocol mismatch. Create a new match.", protocol: PROTOCOL_VERSION, game: GAME_VERSION, build: BUILD_ID }, 409);
      let body = {};
      try { body = await request.json(); } catch {}
      const result = await this.issueJoinTicket(meta, body);
      return json(request, this.env, result.data, result.status);
    }

    let meta = await this.getMeta();
    if (!meta) return json(request, this.env, { error: "Match not found." }, 404);
    if (Math.floor(finiteNumber(meta.protocol, 0)) !== PROTOCOL_VERSION) return json(request, this.env, { error: "Match protocol mismatch. Create a new match.", protocol: PROTOCOL_VERSION, game: GAME_VERSION, build: BUILD_ID }, 409);
    const fetchNow = Date.now();
    if (fetchNow >= finiteNumber(meta.expiresAt, 0)) return json(request, this.env, { error: "Match expired." }, 410);
    if (finiteNumber(meta.expiresAt, 0) <= fetchNow + 60_000) {
      meta.expiresAt = fetchNow + ROOM_MAX_LIFETIME_MS;
      await this.putMeta(meta);
    }
    await this.ensureSimulation(meta);

    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return json(request, this.env, { error: "WebSocket required." }, 426);
    }

    const protocol = Math.floor(finiteNumber(url.searchParams.get("protocol"), 0));
    if (protocol !== PROTOCOL_VERSION) return json(request, this.env, { error: "Client update required.", protocol: PROTOCOL_VERSION, game: GAME_VERSION, build: BUILD_ID }, 409);

    const join = await this.consumeJoinTicket(url.searchParams.get("ticket"));
    if (!join) return json(request, this.env, { error: "Join ticket is missing, expired, or already used." }, 401);
    const clientId = safeClientId(join.clientId);
    const clientAuthHash = String(join.clientAuthHash || "");
    const name = safeName(join.name);
    const requestedTeam = normalizeTeam(join.team);
    const requestedBase=normalizeLoadout({primaryWeapon:join.primaryWeapon,secondaryWeapon:join.secondaryWeapon,primaryAttachments:join.primaryAttachments,secondaryAttachments:join.secondaryAttachments,tactical:join.tactical,lethal:join.lethal});
    const {primaryWeapon:requestedPrimary,secondaryWeapon:requestedSecondary,primaryAttachments:requestedPrimaryAttachments,secondaryAttachments:requestedSecondaryAttachments,tactical:requestedTactical,lethal:requestedLethal}=requestedBase;
    const requestedClasses=normalizeLoadoutClasses(join.loadoutClasses,requestedBase),requestedClassId=normalizeLoadoutClassId(join.activeClassId),requestedKillstreakSelection=normalizeKillstreakSelection(join.killstreakSelection);
    const authHashes = meta.clientAuthHashes;
    const expectedAuthHash = authHashes[clientId] || '';
    if (expectedAuthHash && expectedAuthHash !== clientAuthHash) return json(request, this.env, { error: "Client credential rejected." }, 403);

    const sockets = this.ctx.getWebSockets();
    const members = sockets.map((socket) => ({ socket, attachment: socket.deserializeAttachment() || {} }));
    const duplicate = members.find(({ socket,attachment }) =>
      attachment.clientId === clientId && !attachment.replaced && !this.departures.has(socket));
    let preserved = duplicate?.attachment || null;
    let resume = duplicate ? 'live' : 'fresh';

    if (duplicate) {
      duplicate.socket.serializeAttachment({ ...duplicate.attachment, replaced: true });
      try { duplicate.socket.close(4001, "Reconnected"); } catch {}
    } else {
      const saved = await this.ctx.storage.get(`reconnect:${clientId}`);
      if (saved?.attachment?.clientId===clientId && saved.expiresAt > Date.now()) {
        preserved = saved.attachment;
        resume = saved.source==='error'?'error':'saved';
      } else if(saved)resume='expired';
    }

    const liveMembers = members.filter(({ attachment }) => attachment.clientId !== clientId && !attachment.replaced);
    if (liveMembers.length >= MAX_PLAYERS) {
      return json(request, this.env, { error: "Match is full." }, 409);
    }
    if (!expectedAuthHash) {
      if (Object.keys(authHashes).length >= MAX_CLIENT_IDENTITIES) return json(request, this.env, { error: "Match identity capacity reached. Create a new match." }, 429);
      authHashes[clientId] = clientAuthHash;
      meta.clientAuthHashes = authHashes;
      await this.putMeta(meta);
    }

    // Preferences survive new matches; combat snapshots never cross a session.
    const savedPreferences=preserved;
    if(preserved&&(!meta.match.sessionId||preserved.matchSessionId!==meta.match.sessionId)){
      preserved=null;resume='new-session';
    }
    const preservedLoadout=savedPreferences?normalizeLoadout(savedPreferences,requestedBase):requestedBase;
    const mode=matchMode(meta.match),joinTeam=gameModeSpec(mode).cooperative?'blue':normalizeTeam(preserved?.team||requestedTeam);
    const requestedTeamCount = liveMembers.filter(({attachment:a}) => normalizeTeam(a.team) === joinTeam).length;
    const spawnActors=[...liveMembers.map(({attachment})=>attachment),...(this.bots||[])];
    const preservePosition=!!preserved&&(matchPreservesReconnectPosition(meta.match)||meta.match.status===MATCH_STATUS.WARMUP);
    const spawn = preservePosition?preserved:(matchAllowsLobbyEdits(meta.match)?spawnForMode(this.world,mode,joinTeam,!gameModeSpec(mode).teamBased?liveMembers.length:requestedTeamCount):this.selectSpawn(mode,joinTeam,spawnActors,liveMembers.length,clientId,fetchNow));
    if(!spawn)return json(request,this.env,{error:"No clear spawn available. Try again shortly."},409);
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const attachment = {
      clientId,
      matchSessionId:meta.match.sessionId||'',
      name: safeName(savedPreferences?.name ?? name),
      nameRevision: 0,
      team: joinTeam,
      connectedAt: Date.now(),
      replaced: false,
      x: clamp(finiteNumber(spawn.x, 0), -this.world.geometry.ARENA_LIMIT, this.world.geometry.ARENA_LIMIT),
      y: finiteNumber(spawn.y, this.world.geometry.terrainHeight(spawn.x || 0, spawn.z || 0)),
      z: clamp(finiteNumber(spawn.z, 0), -this.world.geometry.ARENA_LIMIT, this.world.geometry.ARENA_LIMIT),
      yaw: finiteNumber(spawn.yaw, 0),
      pitch: clamp(finiteNumber(spawn.pitch, 0), -1.4, 1.4),
      hp: clamp(Math.floor(finiteNumber(spawn.hp, 100)), 0, 100),
      wastedUntil: finiteNumber(spawn.wastedUntil, 0),
      spawnProtectedUntil: Math.max(0,finiteNumber(spawn.spawnProtectedUntil,0)),
      velocityX:0,velocityZ:0,
      fireReadyAt: normalizeFireReady(spawn.fireReadyAt),
      fireHeat:preserved?.fireHeat&&typeof preserved.fireHeat==='object'?{...preserved.fireHeat}:{},
      fireHeatAt:preserved?.fireHeatAt&&typeof preserved.fireHeatAt==='object'?{...preserved.fireHeatAt}:{},
      sprintFireReadyAt:Math.max(0,finiteNumber(preserved?.sprintFireReadyAt,0)),
      regenAt: finiteNumber(spawn.regenAt, 0),
      loadoutClasses: normalizeLoadoutClasses(savedPreferences?.loadoutClasses||requestedClasses,preservedLoadout),
      activeClassId: normalizeLoadoutClassId(savedPreferences?.activeClassId||requestedClassId),
      pendingClassId: preserved?.pendingClassId ? normalizeLoadoutClassId(preserved.pendingClassId) : '',
      primaryWeapon: preservedLoadout.primaryWeapon,
      secondaryWeapon: preservedLoadout.secondaryWeapon,
      primaryAttachments: preservedLoadout.primaryAttachments,
      secondaryAttachments: preservedLoadout.secondaryAttachments,
      tactical: preservedLoadout.tactical,
      lethal: preservedLoadout.lethal,
      pendingLoadout: preserved?.pendingLoadout ? normalizeLoadout(preserved.pendingLoadout,{primaryWeapon:preserved.primaryWeapon,secondaryWeapon:preserved.secondaryWeapon,primaryAttachments:preserved.primaryAttachments,secondaryAttachments:preserved.secondaryAttachments,tactical:preserved.tactical,lethal:preserved.lethal}) : null,
      weapon: preserved && playerCanEquip(preservedLoadout,preserved.weapon)
        ? safeWeapon(preserved.weapon)
        : preservedLoadout.primaryWeapon,
      ammo: normalizeAmmo(spawn.ammo),
      equipment: preserved ? normalizeEquipment(spawn.equipment) : freshEquipment(requestedTactical,requestedLethal),
      reloadAt: finiteNumber(spawn.reloadAt, 0),
      reloadWeapon: safeWeapon(spawn.reloadWeapon || spawn.weapon),
      weaponReadyAt: Math.max(0, finiteNumber(spawn.weaponReadyAt, 0)),
      equipmentReadyAt: Math.max(0, finiteNumber(spawn.equipmentReadyAt, 0)),
      combatAction:'ready',combatActionKind:'',combatReadyAt:0,
      kills: Math.max(0, Math.floor(finiteNumber(spawn.kills, 0))),
      deaths: Math.max(0, Math.floor(finiteNumber(spawn.deaths, 0))),
      killstreakSelection: normalizeKillstreakSelection(preserved?.killstreakSelection || requestedKillstreakSelection),
      killstreakKills: Math.max(0, Math.floor(finiteNumber(preserved?.killstreakKills, spawn.killstreakKills || 0))),
      killstreakAvailable: normalizeKillstreakList(preserved?.killstreakAvailable || spawn.killstreakAvailable).filter(id=>normalizeKillstreakSelection(preserved?.killstreakSelection || requestedKillstreakSelection).includes(id)),
      killstreakEarned: normalizeKillstreakList(preserved?.killstreakEarned || spawn.killstreakEarned,{unique:true}).filter(id=>normalizeKillstreakSelection(preserved?.killstreakSelection || requestedKillstreakSelection).includes(id)),
      abductedUntil:0,abductedBy:'',
      godMode: preserved ? !!preserved.godMode : false,
      pendingTeam: preserved?.pendingTeam ? normalizeTeam(preserved.pendingTeam) : '',
      admin: isRoomAdmin(meta, clientId),
      ads: false,
      crouched: !!preserved?.crouched,
      sprinting: false,
      sliding: false,
      slideUntil: 0,
      moveSpeed: 0,
      flashUntil: Math.max(0, finiteNumber(preserved?.flashUntil, 0)),
      flashPower: clamp(finiteNumber(preserved?.flashPower, 0), 0, 1),
      flashDurationMs: Math.max(0, finiteNumber(preserved?.flashDurationMs, 0)),
      verticalVelocity: finiteNumber(preserved?.verticalVelocity, 0),
      serverGrounded: preserved?.serverGrounded !== false,
      lastGroundedAt: preserved?.serverGrounded !== false ? Date.now() : Math.max(0,finiteNumber(preserved?.lastGroundedAt,0)),
      lastJumpSeq: Math.max(0, Math.floor(finiteNumber(preserved?.lastJumpSeq, 0))),
      traversal:null,lastTraverseSeq:Math.max(0,Math.floor(finiteNumber(preserved?.lastTraverseSeq,0))),ladder:null,lastLadderSeq:Math.max(0,Math.floor(finiteNumber(preserved?.lastLadderSeq,0))),
      lastVerticalAt: Date.now(),
      lastStateAt: Date.now(),
      movementClockAt: Date.now(),
      moveBudgetSec: MOVE_BUDGET_INITIAL_SEC,
      knockVelocityX: 0, knockVelocityZ: 0,
    };
    attachment.ammo=normalizeAmmo(spawn.ammo,attachment);
    if(mode==='infection'){
      Object.assign(attachment,infectionConnectionState(preserved,meta.match,Date.now(),attachment));
      attachment.team=attachment.infected?'red':'blue';attachment.pendingTeam='';
    }
    if(gameModeSpec(mode).cooperative){attachment.pendingTeam='';if(!preserved&&meta.match.status===MATCH_STATUS.ACTIVE){attachment.hp=0;attachment.wastedUntil=0;}}

    attachment.botDelta=url.searchParams.get('botDelta')==='1';
    this.botBaseline=null;
    server.serializeAttachment(attachment);
    this.ctx.acceptWebSocket(server);
    await this.ctx.storage.delete("emptySince");
    await this.ctx.storage.delete(`reconnect:${clientId}`);
    await this.scheduleRoomAlarm(meta.expiresAt);

    const currentPlayers = liveMembers.map(({ attachment: a }) => publicPlayer(a));
    sendJson(server,{
      t: "welcome",
      movementReceipts:true,movementSync:true,
      resume:matchAllowsLobbyEdits(meta.match)?'lobby':resume,
      lastResult:await this.loadLastResult(),
      self: {...publicPlayer(attachment),loadoutClasses:normalizeLoadoutClasses(attachment.loadoutClasses,attachment),activeClassId:normalizeLoadoutClassId(attachment.activeClassId),pendingClassId:attachment.pendingClassId?normalizeLoadoutClassId(attachment.pendingClassId):'',killstreak:killstreakState(attachment)},
      players: currentPlayers,
      bots: this.bots.map(publicBot),
      code: meta.code,
      maxPlayers: MAX_PLAYERS,
      botConfig: { blueBots: meta.blueBots || 0, redBots: meta.redBots || 0, difficulty: safeBotDifficulty(meta.botDifficulty) },
      isAdmin: isRoomAdmin(meta, clientId),
      ownerClientId: meta.ownerClientId,
      settings: meta.settings,
      mapId: normalizeMapId(meta.mapId),
      customMapDefinition: this.roomCustomMapPayload(meta),
      customMapName: meta.customMap?.name||undefined,
      match: publicMatchState(meta.match, Date.now()),
      custom: this.isCustomMatch(meta),
      serverTime: Date.now(),
      protocol: PROTOCOL_VERSION,
      gameVersion: GAME_VERSION,
      buildId: BUILD_ID,
    });

    sendJson(server,this.moonSupplySnapshot(meta));if(matchMode(meta.match)==='infection')sendJson(server,this.infection.field.snapshot(attachment.team));
    this.broadcast({ t: "join", player: publicPlayer(attachment) }, server);
    await this.updateDirectory(liveMembers.length + 1, meta);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(socket, message) {
    const receivedAt = Date.now();
    if (!this.allowSocketMessage(socket, '__all__', receivedAt)) return;
    if (typeof message !== "string") {
      socket.close(1003, "Text messages only");
      return;
    }
    const messageBytes=new TextEncoder().encode(message).byteLength;
    if(messageBytes>MAX_CUSTOM_MAP_MESSAGE_BYTES){socket.close(1009,"Message too large");return;}
    const payload = parseJson(message);
    if (!payload) return;
    if(messageBytes>MAX_MESSAGE_BYTES&&String(payload.t||'')!=='startMatch'){socket.close(1009,"Message too large");return;}
    const messageType = String(payload.t || '');
    if (!this.allowSocketMessage(socket, messageType, receivedAt)) {
      if(messageType==='name'){
        const player=socket.deserializeAttachment()||{};
        if(player.clientId&&!player.replaced){
          const rev=Math.min(Number.MAX_SAFE_INTEGER,Math.max(0,Math.floor(finiteNumber(payload.rev,0))));
          if(rev>finiteNumber(player.nameRevision,0)){player.nameRevision=rev;socket.serializeAttachment(player);}
          sendJson(socket,{t:'name',accepted:false,name:player.name,rev,reason:'rate_limit'});
        }
      }
      return;
    }
    const meta = await this.getMeta();
    if (!meta) return;
    if(Number(meta.protocol)!==PROTOCOL_VERSION){sendJson(socket,{t:'notice',tone:'error',text:'MATCH UPDATED · REOPEN BREACH AND CREATE A NEW MATCH'});socket.close(4009,'MATCH UPDATED · CREATE A NEW MATCH');return;}
    await this.ensureSimulation(meta);

    let me = socket.deserializeAttachment() || {};
    if (!me.clientId || me.replaced) return;
    const resultWrite=this.retryLastResultPersistence(receivedAt);if(resultWrite)void resultWrite.catch(()=>{});
    const now = receivedAt;
    if(!['ready','equipmentAim','recover'].includes(me.combatAction))me={...me,combatAction:'ready',combatActionKind:'',combatReadyAt:0};
    const settings = {...meta.settings,movement:modMovement(meta.settings)};

    me = this.advanceReloadForSocket(socket, me, now, settings);
    if(me.combatAction==='recover'&&now>=finiteNumber(me.combatReadyAt,0))me={...me,combatAction:'ready',combatActionKind:'',combatReadyAt:0};
    if(matchAllowsMovement(meta.match)){me=this.advanceTraversalState(me,now);me=this.advanceLadderState(me,now);}
    else if(me.traversal||me.ladder)me={...me,traversal:null,ladder:null,verticalVelocity:0,moveSpeed:0};
    socket.serializeAttachment(me);

    if(payload.t==='name'){
      const rev=Math.min(Number.MAX_SAFE_INTEGER,Math.max(0,Math.floor(finiteNumber(payload.rev,0))));
      if(me.nameRevision>0&&rev<=me.nameRevision){sendJson(socket,{t:'name',accepted:false,name:me.name,rev,reason:'stale'});return;}
      if(rev>0){me.nameRevision=rev;socket.serializeAttachment(me);}
      if(!matchAllowsLobbyEdits(meta.match)){sendJson(socket,{t:'name',accepted:false,name:me.name,rev,reason:'locked'});return;}
      if(typeof payload.name!=='string'){sendJson(socket,{t:'name',accepted:false,name:me.name,rev,reason:'invalid'});return;}
      // Identity is bound to this authenticated socket; payload target fields
      // are never consulted, and reconnects retain this authoritative value.
      me.name=safeName(payload.name);socket.serializeAttachment(me);
      sendJson(socket,{t:'name',accepted:true,name:me.name,rev});
      this.broadcast({t:'lobbyPlayer',player:publicPlayer(me)});return;
    }

    if(matchMode(meta.match)==='infection'){
      if(INFECTION_ROUND_INTENTS.includes(payload.t)&&payload.round!==meta.match.infectionRound){if(['fire','weapon','reload'].includes(payload.t))sendLoadout(socket,me,{action:payload.t,accepted:false,reason:'stale_round'});return;}
      if(payload.t==='infectionBuy'){
        const result=this.infection.purchase({actor:me,socket},String(payload.item||''),now,true,{round:payload.round,sequence:payload.sequence});
        sendJson(socket,{t:'infectionBuy',item:String(payload.item||''),...result,player:publicPlayer(me)});return;
      }
      if(payload.t==='infectionAction'){
        if(payload.round!==meta.match.infectionRound){sendJson(socket,{t:'infectionAction',round:payload.round,action:payload.action,accepted:false,reason:'stale_round',player:publicPlayer(me)});return;}
        const accepted=this.infection.action({actor:me,socket},String(payload.action||''),now);
        sendJson(socket,{t:'infectionAction',round:payload.round,action:payload.action,accepted,player:publicPlayer(socket.deserializeAttachment())});return;
      }
      if(payload.t==='infectionClaw'){if(payload.round!==meta.match.infectionRound)return;this.infection.action({actor:me,socket},'fire',now);return;}
      if(payload.t==='replaySkip')return;
      if(payload.t==='throw'||payload.t==='equipmentAction')return;
      if(['team','killstreak','killstreakLoadout'].includes(payload.t)||(payload.t==='loadout'&&!matchAllowsLobbyEdits(meta.match)))return;
      if(['fire','throw','equipmentAction','reload','weapon'].includes(payload.t)&&(me.infected||meta.match.infectionPhase!=='active'||now<(me.infectionReadyAt||0)||now<(me.frozenUntil||0)))return;
      if(['weapon','fire'].includes(payload.t)&&!me.infected&&(!playerCanEquip(me,payload.weapon)||(payload.weapon===me.primaryWeapon&&!me.primaryOwned)))return;
    }
    if(payload.t==='killstreakLoadout'){
      const rev=Math.max(0,Math.floor(finiteNumber(payload.rev,0))),supplied=Array.isArray(payload.selection)?payload.selection:[],raw=normalizeKillstreakSelection(supplied,{fill:false});
      if(!matchAllowsLobbyEdits(meta.match)){sendJson(socket,{t:'killstreakLoadout',accepted:false,reason:'locked',rev,selection:normalizeKillstreakSelection(me.killstreakSelection)});return;}
      if(supplied.length!==KILLSTREAK_SELECTION_COUNT||raw.length!==KILLSTREAK_SELECTION_COUNT){sendJson(socket,{t:'killstreakLoadout',accepted:false,reason:'invalid',rev,selection:normalizeKillstreakSelection(me.killstreakSelection)});return;}
      me.killstreakSelection=normalizeKillstreakSelection(raw);me.killstreakKills=0;me.killstreakAvailable=[];me.killstreakEarned=[];socket.serializeAttachment(me);
      sendJson(socket,{t:'killstreakLoadout',accepted:true,rev,selection:me.killstreakSelection});sendJson(socket,{t:'killstreakState',...killstreakState(me)});return;
    }

    if(payload.t==='replaySkip'){
      if(me.hp<=0&&matchMode(meta.match)!=='zombies'&&matchAllowsRespawn(meta.match)&&finiteNumber(me.wastedUntil,0)>now+REPLAY_SKIP_RESPAWN_MS){
        me.wastedUntil=now+REPLAY_SKIP_RESPAWN_MS;socket.serializeAttachment(me);sendJson(socket,{t:'replaySkip',accepted:true,respawnAt:me.wastedUntil});
      }else sendJson(socket,{t:'replaySkip',accepted:false,respawnAt:finiteNumber(me.wastedUntil,0)});
      return;
    }

    if(payload.t==='killstreak'){
      const kind=normalizeKillstreak(payload.kind);if(!kind){sendJson(socket,{t:'killstreakAck',accepted:false,reason:'invalid'});return;}
      if(!normalizeKillstreakSelection(me.killstreakSelection).includes(kind)){sendJson(socket,{t:'killstreakAck',accepted:false,kind,reason:'not_selected'});return;}
      if(!matchAllowsCombat(meta.match)||me.hp<=0||now<finiteNumber(me.wastedUntil,0)||now<finiteNumber(me.abductedUntil,0)){sendJson(socket,{t:'killstreakAck',accepted:false,kind,reason:'unavailable'});return;}
      const target={x:Number(payload.x),z:Number(payload.z)},accepted=this.activateKillstreak(socket,me,kind,now,target);sendJson(socket,{t:'killstreakAck',accepted,kind,reason:accepted?'':'not_ready'});if(accepted)await this.stepSimulation(now,meta);return;
    }

    if(payload.t==='ping' && Number.isSafeInteger(payload.positionProbe) && payload.positionProbe>0){
      // Recovery is read-only. Never submit a predicted destination to
      // validateHumanState after a gap in the stream.
      const {x,y,z,grounded,crouched,verticalVelocity,ladder,traversal}=publicPlayer(me);
      sendJson(socket,{t:'moveAck',probe:payload.positionProbe,session:meta.match.sessionId,
        pose:{x,y,z,grounded,crouched,verticalVelocity,ladder,traversal,alive:me.hp>0}});
      await this.stepSimulation(now,meta);
      return;
    }

    if (payload.t === "state") {
      if(now<finiteNumber(me.abductedUntil,0)){sendJson(socket,{t:'correction',seq:Math.max(0,Math.floor(finiteNumber(payload.seq,0))),x:me.x,y:me.y,z:me.z,vertical:false,verticalVelocity:0,grounded:true,crouched:false,reason:'abducted'});await this.stepSimulation(now,meta);return;}
      if (me.hp > 0) {
        if (!matchAllowsMovement(meta.match)) {
          const requestedX=clamp(finiteNumber(payload.x,me.x),-this.world.geometry.ARENA_LIMIT,this.world.geometry.ARENA_LIMIT),requestedY=finiteNumber(payload.y,me.y),requestedZ=clamp(finiteNumber(payload.z,me.z),-this.world.geometry.ARENA_LIMIT,this.world.geometry.ARENA_LIMIT);
          const corrected=Math.hypot(requestedX-me.x,requestedZ-me.z)>.01||Math.abs(requestedY-me.y)>.05||!!payload.crouched||!!payload.ads;
          const support=this.world.geometry.worldSupportHeight(me.x,me.z,me.y,false),incomingJumpSeq=Math.max(0,Math.floor(finiteNumber(payload.jumpSeq,me.lastJumpSeq||0)));
          me={...me,y:support,yaw:finiteNumber(payload.yaw,me.yaw),pitch:clamp(finiteNumber(payload.pitch,me.pitch),-1.4,1.4),ads:false,adsAmount:0,crouched:false,sprinting:false,sliding:false,slideUntil:0,moveSpeed:0,verticalVelocity:0,serverGrounded:true,lastGroundedAt:now,lastVerticalAt:now,lastStateAt:now,movementClockAt:now,lastMovementClientAt:now,moveBudgetSec:MOVE_BUDGET_INITIAL_SEC,lastJumpSeq:incomingJumpSeq,traversal:null,ladder:null,knockVelocityX:0,knockVelocityZ:0};
          socket.serializeAttachment(me);
          const stateSeq=Math.max(0,Math.floor(finiteNumber(payload.seq,0))),stateAt=Math.min(now,sanitizeCombatTimestamp(payload.at,now));
          this.broadcast({t:'state',id:me.clientId,at:stateAt,x:me.x,y:me.y,z:me.z,yaw:me.yaw,pitch:me.pitch,ads:false,adsAmount:0,crouched:false,sprinting:false,sliding:false,traversal:'',ladderId:'',ladderPhase:''},socket);
          if(corrected)sendJson(socket,{t:'correction',seq:stateSeq,x:me.x,y:me.y,z:me.z,vertical:false,verticalVelocity:0,grounded:true,crouched:false,reason:'movement_locked'});
        } else {
          const previousStateAt=finiteNumber(me.lastStateAt,now),serverStateGapMs=clamp(now-previousStateAt,0,10000);
          const next = this.validateHumanState(me, payload, now, settings),combatAt=Math.min(now,sanitizeCombatTimestamp(payload.at,now)),stateSeq=Math.max(0,Math.floor(finiteNumber(payload.seq,0)));
          me = {...next.player,lastCombatStateAt:combatAt,diagLastStateGapMs:serverStateGapMs,diagMaxStateGapMs:Math.max(finiteNumber(me.diagMaxStateGapMs,0),serverStateGapMs)};
          socket.serializeAttachment(me);
          this.recordCombatPose(me,combatAt);
          const state = { t: "state", id: me.clientId, at:combatAt, x: me.x, y: me.y, z: me.z, yaw: me.yaw, pitch: me.pitch, ads: !!me.ads, crouched: !!me.crouched, sprinting:!!me.sprinting, sliding:!!me.sliding, traversal:me.traversal?.mode||'', ladderId:me.ladder?.id||'', ladderPhase:me.ladder?.phase||'' };
          this.broadcast(state, socket);
          if (next.corrected) sendJson(socket,{
            t:"correction",seq:stateSeq,x:me.x,y:me.y,z:me.z,vertical:next.verticalCorrected,
            verticalVelocity:finiteNumber(me.verticalVelocity,0),grounded:me.serverGrounded!==false,crouched:!!me.crouched,reason:next.reason||'position',horizontalError:round3(next.horizontalError||0),verticalError:round3(next.verticalError||0),speedViolation:!!next.speedViolation,
          });
        }
      }
      // Queue any authoritative correction before acknowledging the update.
      if(Number.isSafeInteger(payload.probe)&&payload.probe>0)
        sendJson(socket,{t:'moveAck',probe:payload.probe});
      await this.stepSimulation(now, meta);
      return;
    }


    if (payload.t === "ladder") {
      const action=String(payload.action||''),seq=Math.max(0,Math.floor(finiteNumber(payload.seq,0))),previousSeq=Math.max(0,Math.floor(finiteNumber(me.lastLadderSeq,0)));
      const reject=(reason='invalid')=>sendJson(socket,{t:'ladder',id:me.clientId,seq,accepted:false,action,reason,x:me.x,y:me.y,z:me.z,ladder:publicLadderState(me.ladder)});
      if(!matchAllowsMovement(meta.match)||me.hp<=0||now<me.wastedUntil||me.traversal){reject('unavailable');return;}
      if(action==='attach'){
        if(seq<=previousSeq||me.ladder){reject('sequence');return;}
        let dirX=clamp(finiteNumber(payload.dirX,0),-1,1),dirZ=clamp(finiteNumber(payload.dirZ,0),-1,1),len=Math.hypot(dirX,dirZ);if(len<.35){reject('input');return;}dirX/=len;dirZ/=len;
        const faceX=-Math.sin(me.yaw),faceZ=-Math.cos(me.yaw),entry=findLadderEntry({ladders:this.world.geometry.LADDERS,x:me.x,y:me.y,z:me.z,dirX,dirZ,faceX,faceZ,radius:PLAYER_RADIUS,grounded:me.serverGrounded!==false});
        if(!entry||String(payload.ladderId||'')!==entry.ladderId){reject('entry');return;}
        const solidActors=this.solidActors(me.clientId,now);if(this.actorBlocksAt(entry.attachX,entry.attachZ,entry.attachY,me.x,me.z,solidActors,PLAYER_HEIGHT)){reject('actor_blocked');return;}
        const ladder={id:String(entry.ladderId),seq,phase:'climb',entry:entry.entry==='top'?'top':'bottom'};
        me={...me,x:entry.attachX,y:entry.attachY,z:entry.attachZ,ladder,lastLadderSeq:seq,traversal:null,verticalVelocity:0,serverGrounded:false,ads:false,adsAmount:0,crouched:false,sprinting:false,sliding:false,slideUntil:0,moveSpeed:0,movementClockAt:now,moveBudgetSec:LADDER_BUDGET_INITIAL_SEC,combatAction:'ready',combatActionKind:'',combatReadyAt:0};socket.serializeAttachment(me);
        const event={t:'ladder',id:me.clientId,seq,accepted:true,action:'attach',x:me.x,y:me.y,z:me.z,ladder:publicLadderState(ladder)};sendJson(socket,event);this.broadcast(event,socket);return;
      }
      if(action==='dismount'){
        if(!me.ladder||seq<=previousSeq){reject('sequence');return;}const ladder=ladderById(this.world.geometry.LADDERS,me.ladder.id);if(!ladder){me={...me,ladder:null};socket.serializeAttachment(me);reject('missing');return;}
        const end=payload.end==='top'?'top':'bottom',nearEnd=end==='top'?me.y>=ladder.topY-.30:me.y<=ladder.bottomY+.20;if(!nearEnd){reject('range');return;}
        const target=end==='top'?ladderTopExitPoint(ladder,PLAYER_RADIUS):ladderBottomExitPoint(ladder,PLAYER_RADIUS),solidActors=this.solidActors(me.clientId,now);
        if(this.world.worldCollision.worldBlockedAt(target.x,target.z,target.y,PLAYER_HEIGHT,PLAYER_RADIUS)||this.actorBlocksAt(target.x,target.z,target.y,me.x,me.z,solidActors,PLAYER_HEIGHT)){reject('blocked');return;}
        me={...me,x:target.x,y:target.y,z:target.z,ladder:null,lastLadderSeq:seq,verticalVelocity:0,serverGrounded:true,lastGroundedAt:now,lastVerticalAt:now,moveSpeed:0,movementClockAt:now,moveBudgetSec:MOVE_BUDGET_INITIAL_SEC};socket.serializeAttachment(me);
        const event={t:'ladder',id:me.clientId,seq,accepted:true,action:'dismount',end,x:me.x,y:me.y,z:me.z,ladder:null};sendJson(socket,event);this.broadcast(event,socket);return;
      }
      if(action==='detach'){
        if(!me.ladder||seq<=previousSeq){reject('sequence');return;}const ladder=ladderById(this.world.geometry.LADDERS,me.ladder.id);if(!ladder){reject('missing');return;}const cp=ladderClimbPoint(ladder,PLAYER_RADIUS),x=cp.x+Number(ladder.nx)*.24,z=cp.z+Number(ladder.nz)*.24,solidActors=this.solidActors(me.clientId,now);
        if(this.world.worldCollision.worldBlockedAt(x,z,me.y,PLAYER_HEIGHT,PLAYER_RADIUS)||this.actorBlocksAt(x,z,me.y,me.x,me.z,solidActors,PLAYER_HEIGHT)){reject('blocked');return;}
        me={...me,x,z,ladder:null,lastLadderSeq:seq,verticalVelocity:2.15,serverGrounded:false,lastVerticalAt:now,movementClockAt:now,moveBudgetSec:MOVE_BUDGET_INITIAL_SEC};socket.serializeAttachment(me);
        const event={t:'ladder',id:me.clientId,seq,accepted:true,action:'detach',x:me.x,y:me.y,z:me.z,verticalVelocity:me.verticalVelocity,ladder:null};sendJson(socket,event);this.broadcast(event,socket);return;
      }
      reject('action');return;
    }

    if (payload.t === "traverse") {
      const seq=Math.max(0,Math.floor(finiteNumber(payload.seq,0))),previousSeq=Math.max(0,Math.floor(finiteNumber(me.lastTraverseSeq,0)));
      if(seq<=previousSeq||me.traversal||me.ladder||!matchAllowsMovement(meta.match)||me.hp<=0||now<me.wastedUntil){sendJson(socket,{t:'traverse',id:me.clientId,seq,accepted:false,reason:'unavailable',x:me.x,y:me.y,z:me.z});return;}
      let dirX=clamp(finiteNumber(payload.dirX,0),-1,1),dirZ=clamp(finiteNumber(payload.dirZ,0),-1,1),dirLen=Math.hypot(dirX,dirZ);
      if(dirLen<.35){sendJson(socket,{t:'traverse',id:me.clientId,seq,accepted:false,reason:'input',x:me.x,y:me.y,z:me.z});return;}dirX/=dirLen;dirZ/=dirLen;
      const playerHeight=me.crouched?CROUCH_HEIGHT:PLAYER_HEIGHT,candidate=this.world.worldCollision.findTraversalCandidate({x:me.x,y:me.y,z:me.z,dirX,dirZ,height:playerHeight,radius:PLAYER_RADIUS,airborne:me.serverGrounded===false});
      const solidActors=this.solidActors(me.clientId,now);
      if(!candidate||this.actorBlocksAt(candidate.endX,candidate.endZ,candidate.endY,me.x,me.z,solidActors,playerHeight)){sendJson(socket,{t:'traverse',id:me.clientId,seq,accepted:false,reason:!candidate?'no_candidate':'actor_blocked',x:me.x,y:me.y,z:me.z});return;}
      const requestedAt=sanitizeCombatTimestamp(payload.at,now),stateAt=finiteNumber(me.lastCombatStateAt,requestedAt),traversalAt=clamp(requestedAt,stateAt-12,Math.min(now,stateAt+40)),plan=createTraversalPlan(candidate,me.x,me.y,me.z,traversalAt,seq);if(!plan){sendJson(socket,{t:'traverse',id:me.clientId,seq,accepted:false,reason:'plan',x:me.x,y:me.y,z:me.z});return;}
      me={...me,traversal:plan,lastTraverseSeq:seq,verticalVelocity:0,serverGrounded:false,ads:false,adsAmount:0,moveSpeed:0,combatAction:'ready',combatActionKind:'',combatReadyAt:0};socket.serializeAttachment(me);
      const event={t:'traverse',id:me.clientId,accepted:true,...plan};sendJson(socket,event);this.broadcast(event,socket);return;
    }

    if (payload.t === "simTick") { await this.stepSimulation(now, meta); return; }

    if (payload.t === "chat") {
      const text = safeChatText(payload.text);
      if (!text) return;
      const channel=payload.channel==='team'&&matchUsesTeams(meta.match)?'team':'all';
      const message={t:'chat',id:me.clientId,name:safeName(me.name),team:normalizeTeam(me.team),channel,text,at:now};
      if(channel==='team'){
        for(const target of this.liveSockets())if(normalizeTeam(target.deserializeAttachment()?.team)===message.team)sendJson(target,message);
      }else this.broadcast(message);
      return;
    }

    if(payload.t==='equipmentAction'){
      const action=String(payload.action||''),kind=safeEquipmentKind(payload.kind),unlimited=!!me.godMode;
      const validKind=kind===safeTactical(me.tactical)||kind===safeLethal(me.lethal);
      if(action==='begin'){
        if(!matchAllowsCombat(meta.match)||!validKind||me.hp<=0||now<me.wastedUntil||me.traversal||me.ladder||now<finiteNumber(me.equipmentReadyAt,0)||(!unlimited&&me.equipment[kind]<=0)||me.combatAction!=='ready'){
          const reason=!matchAllowsCombat(meta.match)?'match_inactive':!validKind?'loadout':me.hp<=0||now<me.wastedUntil?'dead':me.traversal||me.ladder?'traversing':now<finiteNumber(me.equipmentReadyAt,0)?'cooldown':(!unlimited&&me.equipment[kind]<=0)?'empty':'busy';
          sendJson(socket,{t:'equipmentAction',action:'begin',kind,accepted:false,reason});return;
        }
        if(me.reloadAt){me.reloadAt=0;me.reloadWeapon='';this.broadcast({t:'reload',id:me.clientId,weapon:me.weapon,reloadAt:0},socket);}
        me={...me,combatAction:'equipmentAim',combatActionKind:kind,combatReadyAt:0,ads:false,adsAmount:0,sprinting:false};socket.serializeAttachment(me);
        sendJson(socket,{t:'equipmentAction',action:'begin',kind,accepted:true});return;
      }
      if(action==='cancel'){
        if(me.combatAction==='equipmentAim'&&(!kind||kind===me.combatActionKind)){me={...me,combatAction:'ready',combatActionKind:'',combatReadyAt:0};socket.serializeAttachment(me);}
        sendJson(socket,{t:'equipmentAction',action:'cancel',kind,accepted:true});return;
      }
      sendJson(socket,{t:'equipmentAction',action,kind,accepted:false,reason:'action'});return;
    }

    if (payload.t === "fire") {
      if(!matchAllowsCombat(meta.match)){sendLoadout(socket,me,{action:'fire',accepted:false,reason:'match_inactive'});return;}
      const requestedWeapon=safeWeapon(payload.weapon||me.weapon);
      if(requestedWeapon!==me.weapon){sendLoadout(socket,me,{action:'fire',accepted:false,reason:'weapon_mismatch'});return;}
      const weapon=safeWeapon(me.weapon),attachments=attachmentsForPlayerWeapon(me,weapon),spec=effectiveWeaponRules(settings,me,weapon),resolvedSpec=spec.spec,unlimited=!!me.godMode,hand=weapon==='akimbo1887'?(payload.hand==='left'?'left':'right'):'';
      if(me.hp<=0||now<me.wastedUntil){sendLoadout(socket,me,{action:'fire',accepted:false,reason:'dead'});return;}
      if(me.traversal||me.ladder){sendLoadout(socket,me,{action:'fire',accepted:false,reason:'traversing'});return;}
      if(me.combatAction!=='ready'||now<finiteNumber(me.combatReadyAt,0)){sendLoadout(socket,me,{action:'fire',accepted:false,reason:'equipment',retryAfterMs:Math.max(0,Math.ceil(finiteNumber(me.combatReadyAt,0)-now))});return;}
      const interruptShotgunReload=!unlimited&&!!me.reloadAt&&weapon==='shotgun'&&me.ammo.shotgun>0;
      if(!unlimited&&me.reloadAt&&!interruptShotgunReload){sendLoadout(socket,me,{action:'fire',accepted:false,reason:'reloading'});return;}
      if(interruptShotgunReload){me.reloadAt=0;me.reloadWeapon='';this.broadcast({t:'reload',id:me.clientId,weapon:'shotgun',reloadAt:0},socket);}
      const switchReadyAt=finiteNumber(me.weaponReadyAt,0),fireKey=weapon==='akimbo1887'?(hand==='left'?'akimbo1887Left':'akimbo1887Right'):weapon,shotReadyAt=finiteNumber(me.fireReadyAt[fireKey],0),sprintReadyAt=finiteNumber(me.sprintFireReadyAt,0),readyAt=Math.max(switchReadyAt,shotReadyAt,sprintReadyAt);
      if(now<readyAt){const retryAfterMs=Math.max(1,Math.ceil(readyAt-now)),reason=sprintReadyAt>=switchReadyAt&&sprintReadyAt>=shotReadyAt?'sprint_out':switchReadyAt>=shotReadyAt?'weapon_switch':'cooldown';sendLoadout(socket,me,{action:'fire',accepted:false,reason,retryAfterMs});return;}
      if(!unlimited&&me.ammo[weapon]<=0){me.reloadAt=now+spec.reloadMs;me.reloadWeapon=weapon;socket.serializeAttachment(me);sendLoadout(socket,me,{action:'fire',accepted:false,reason:'empty'});this.broadcast({t:'reload',id:me.clientId,weapon,reloadAt:me.reloadAt},socket);return;}

      const requestedShotAt=sanitizeCombatTimestamp(payload.shotAt,now),stateAt=finiteNumber(me.lastCombatStateAt,requestedShotAt),shotAt=clamp(requestedShotAt,stateAt-12,Math.min(now,stateAt+40)),shooterPose=this.combatPoseAt(me,shotAt),reticle=safeShotAim(me,payload),flashPower=activeFlashPower(me,now),targetRewindMs=(weapon==='grenadeLauncher'||weapon==='rpg')?0:clamp(finiteNumber(payload.viewDelayMs,0),0,MAX_TARGET_REWIND_MS);let shotYaw=reticle.yaw,shotPitch=reticle.pitch;
      if(flashPower>.02){const flashSpread=.035+flashPower*.22;shotYaw+=(Math.random()-.5)*2*flashSpread;shotPitch=clamp(shotPitch+(Math.random()-.5)*1.5*flashSpread,-1.4,1.4);me.ads=false;}
      if(weapon==='akimbo1887')me.ads=false;
      const preShotHeat=decayedFireHeat(me,weapon,now),adsAmount=me.ads?clamp(finiteNumber(payload.adsAmount,1),0,1):0,airborne=me.serverGrounded===false;
      me.spawnProtectedUntil=0;
      me.fireReadyAt[fireKey]=now+spec.cooldownMs;if(!unlimited)me.ammo[weapon]-=1;storeFireHeat(me,weapon,now,preShotHeat);
      const autoReloadStarted=!unlimited&&me.ammo[weapon]===0;if(autoReloadStarted){me.reloadAt=now+spec.reloadMs;me.reloadWeapon=weapon;}
      socket.serializeAttachment(me);
      const spreadRadius=weaponSpreadRadians(weapon,me.moveSpeed,settings.movement.runSpeed,adsAmount,!!me.crouched,airborne,preShotHeat,!!me.sliding,attachments),pellets=Math.max(1,Math.floor(resolvedSpec.pellets||1)),shotgunPattern=weapon==='shotgun'||weapon==='semiShotgun'||weapon==='akimbo1887',patternRotation=Math.random()*Math.PI*2;
      const launcherPitchOffset=(Number(resolvedSpec.launchPitchDeg)||0)*Math.PI/180,basePitch=clamp(shotPitch+launcherPitchOffset,-1.4,1.4);
      for(let i=0;i<pellets;i++){
        const a=shotgunPattern?shotgunPelletAngles(shotYaw,basePitch,spreadRadius,i,pellets,patternRotation):spreadShotAngles(shotYaw,basePitch,spreadRadius),launch=shotLaunchPose(shooterPose,a.yaw,a.pitch,!!shooterPose.crouched,weapon,this.world.serverCollision.segmentFirstWorldHitT,resolvedSpec.projectileRadius),centerScale=i===0?Math.max(1,finiteNumber(resolvedSpec.centerPelletDamageScale,1)):1;
        this.spawnBullet({mod:settings.mod,ownerId:me.clientId,hand,ownerTeam:normalizeTeam(me.team),damage:spec.damage*centerScale,weapon,attachments,lifetimeMs:resolvedSpec.lifetimeMs,x:launch.x,y:launch.y,z:launch.z,vx:launch.dx*spec.speed,vy:launch.dy*spec.speed,vz:launch.dz*spec.speed,now,shotAt,targetRewindMs,consumeAmmo:i===0&&!unlimited,primaryShot:i===0});
      }
      if(matchMode(meta.match)==='infection'){this.infection.recordActivity({actor:me,socket},now);socket.serializeAttachment(me);}
      sendLoadout(socket,me,{action:'fire',accepted:true,unlimited});if(autoReloadStarted)this.broadcast({t:'reload',id:me.clientId,weapon,reloadAt:me.reloadAt},socket);await this.stepSimulation(now,meta);return;
    }

    if(payload.t==='throw'){
      if(!matchAllowsCombat(meta.match)){sendJson(socket,{t:'throwAck',id:safeClientId(payload.id).slice(0,24),accepted:false,reason:'match_inactive'});return;}
      const kind=safeEquipmentKind(payload.kind),unlimited=!!me.godMode;
      const requestedId=safeClientId(payload.id).slice(0,24),id=requestedId&&!this.throwables.has(requestedId)?requestedId:crypto.randomUUID().replace(/-/g,'').slice(0,16);
      if(kind!==safeTactical(me.tactical)&&kind!==safeLethal(me.lethal)){sendJson(socket,{t:'throwAck',id:requestedId||id,accepted:false,reason:'loadout'});return;}
      if(me.hp<=0||now<me.wastedUntil||me.traversal||me.ladder||now<finiteNumber(me.equipmentReadyAt,0)||(!unlimited&&me.equipment[kind]<=0)||me.combatAction!=='equipmentAim'||me.combatActionKind!==kind){if(me.combatAction==='equipmentAim'){me={...me,combatAction:'ready',combatActionKind:'',combatReadyAt:0};socket.serializeAttachment(me);}sendJson(socket,{t:'throwAck',id:requestedId||id,accepted:false,reason:'equipment_state'});return;}
      me.yaw=finiteNumber(payload.yaw,me.yaw);me.pitch=clamp(finiteNumber(payload.pitch,me.pitch),-1.25,1.15);
      const flashPower=activeFlashPower(me,now);let throwYaw=me.yaw,throwPitch=me.pitch;
      if(flashPower>.02){const flashSpread=.025+flashPower*.16;throwYaw+=(Math.random()-.5)*2*flashSpread;throwPitch=clamp(throwPitch+(Math.random()-.5)*1.4*flashSpread,-1.25,1.15);me.ads=false;}
      const throwVelocity=tacticalThrowVelocity(throwYaw,throwPitch,TACTICAL_THROW_SPEED,TACTICAL_THROW_LOFT);
      me.spawnProtectedUntil=0;me.equipmentReadyAt=now+Math.max(360,EQUIPMENT_WEAPON_RECOVER_MS);me.combatAction='recover';me.combatActionKind=kind;me.combatReadyAt=now+EQUIPMENT_WEAPON_RECOVER_MS;me.weaponReadyAt=Math.max(finiteNumber(me.weaponReadyAt,0),me.combatReadyAt);if(!unlimited)me.equipment[kind]-=1;socket.serializeAttachment(me);sendJson(socket,{t:'equipment',equipment:me.equipment,unlimited});sendJson(socket,{t:'throwAck',id,accepted:true,recoverMs:EQUIPMENT_WEAPON_RECOVER_MS});
      const g={id,kind,ownerId:me.clientId,ownerTeam:normalizeTeam(me.team),radius:equipmentCollisionRadius(kind),x:me.x+throwVelocity.fx*.82,y:me.y+(me.crouched?CROUCH_HEIGHT:PLAYER_HEIGHT)-.22,z:me.z+throwVelocity.fz*.82,vx:throwVelocity.vx,vy:throwVelocity.vy,vz:throwVelocity.vz,born:now,lastAt:now,fuseAt:now+(kind==='sticky'?1850:kind==='frag'?2300:kind==='smoke'?1300:1650),stuck:false,rolling:false,lastBroadcast:now};
      this.throwables.set(id,g);this.broadcast({t:'throwable',...g,at:now});await this.stepSimulation(now,meta);return;
    }

    if (payload.t === "reload") {
      const requestedWeapon=safeWeapon(payload.weapon||me.weapon);
      if(requestedWeapon!==me.weapon){sendLoadout(socket,me,{action:'reload',accepted:false,reason:'weapon_mismatch'});return;}
      const weapon=safeWeapon(me.weapon),spec=effectiveWeaponRules(settings,me,weapon),resolvedSpec=spec.spec;
      if(me.hp<=0||now<me.wastedUntil){sendLoadout(socket,me,{action:'reload',accepted:false,reason:'dead'});return;}
      if(me.traversal||me.ladder){sendLoadout(socket,me,{action:'reload',accepted:false,reason:'traversing'});return;}
      if(me.combatAction!=='ready'||now<finiteNumber(me.combatReadyAt,0)){sendLoadout(socket,me,{action:'reload',accepted:false,reason:'equipment'});return;}
      if(me.godMode){sendLoadout(socket,me,{action:'reload',accepted:true,reason:'unlimited',unlimited:true});return;}
      if(me.reloadAt){sendLoadout(socket,me,{action:'reload',accepted:true,reason:'already'});return;}
      if(me.ammo[weapon]>=resolvedSpec.mag){sendLoadout(socket,me,{action:'reload',accepted:false,reason:'full'});return;}
      me.reloadAt=now+spec.reloadMs;me.reloadWeapon=weapon;socket.serializeAttachment(me);sendLoadout(socket,me,{action:'reload',accepted:true});this.broadcast({t:'reload',id:me.clientId,weapon,reloadAt:me.reloadAt},socket);return;
    }

    if (payload.t === "weapon") {
      if(me.hp<=0||now<me.wastedUntil){sendLoadout(socket,me,{action:'weapon',accepted:false,reason:'dead'});return;}
      if(me.traversal||me.ladder){sendLoadout(socket,me,{action:'weapon',accepted:false,reason:'traversing'});return;}
      if(me.combatAction!=='ready'||now<finiteNumber(me.combatReadyAt,0)){sendLoadout(socket,me,{action:'weapon',accepted:false,reason:'equipment',retryAfterMs:Math.max(0,Math.ceil(finiteNumber(me.combatReadyAt,0)-now))});return;}
      const weapon=safeWeapon(payload.weapon);
      if(!playerCanEquip(me,weapon)){sendLoadout(socket,me,{action:'weapon',accepted:false,reason:'loadout'});return;}
      if(weapon!==me.weapon){me.weapon=weapon;me.reloadAt=0;me.reloadWeapon="";me.weaponReadyAt=now+WEAPON_SWITCH_LOCK_MS;socket.serializeAttachment(me);this.broadcast({t:'weapon',id:me.clientId,weapon},socket);}
      sendLoadout(socket,me,{action:'weapon',accepted:true,retryAfterMs:Math.max(0,Math.ceil(finiteNumber(me.weaponReadyAt,0)-now))});return;
    }

    if(payload.t==='loadout'){
      const rev=Math.max(0,Math.floor(finiteNumber(payload.rev,0))),base=normalizeLoadout(me),classes=normalizeLoadoutClasses(payload.loadoutClasses??me.loadoutClasses,base),classId=normalizeLoadoutClassId(payload.classId??me.activeClassId),classLoadout=loadoutClassById(classes,classId,base),next=normalizeLoadout(payload,classLoadout);
      const classIndex=classes.findIndex(item=>item.id===classId);if(classIndex>=0)classes[classIndex]={...classes[classIndex],...next,id:classId,name:normalizeLoadoutClassName(classes[classIndex].name,classIndex)};me.loadoutClasses=classes;
      if(payload.classesOnly===true){socket.serializeAttachment(me);sendLoadout(socket,me,{action:'loadout',accepted:true,pending:!!me.pendingLoadout,rev});return;}
      if(matchAllowsLobbyEdits(meta.match)||me.godMode){
        me.activeClassId=classId;me.pendingClassId='';me.primaryWeapon=next.primaryWeapon;me.secondaryWeapon=next.secondaryWeapon;me.primaryAttachments=next.primaryAttachments;me.secondaryAttachments=next.secondaryAttachments;me.tactical=next.tactical;me.lethal=next.lethal;me.pendingLoadout=null;me.weapon=next.primaryWeapon;me.ammo=freshAmmo(me);me.equipment=freshEquipment(next.tactical,next.lethal);me.reloadAt=0;me.reloadWeapon='';me.weaponReadyAt=0;me.combatAction='ready';me.combatActionKind='';me.combatReadyAt=0;
        if(me.godMode)refreshUnlimitedResources(me);socket.serializeAttachment(me);sendLoadout(socket,me,{action:'loadout',accepted:true,pending:false,rev});this.broadcast({t:'lobbyPlayer',player:publicPlayer(me),rev});return;
      }
      me.pendingClassId=classId;me.pendingLoadout=next;socket.serializeAttachment(me);sendLoadout(socket,me,{action:'loadout',accepted:true,pending:true,pendingLoadout:next,rev});return;
    }

    if(payload.t==='startMatch'){
      if(!isRoomAdmin(meta,me.clientId)){sendJson(socket,{t:'notice',tone:'error',text:'ADMIN REQUIRED'});return;}
      if(!matchAllowsLobbyEdits(meta.match)){sendJson(socket,{t:'notice',tone:'error',text:'MATCH ALREADY STARTED'});return;}
      const setup=payload.setup&&typeof payload.setup==='object'?payload.setup:null;
      if(!setup||!setup.rules||!setup.bots||!setup.minimap||!setup.settings){sendJson(socket,{t:'notice',tone:'error',text:'MATCH SETUP INCOMPLETE'});return;}
      const mode=normalizeGameMode(setup.mode),rules=normalizeMatchRules({mode,scoreLimit:setup.rules.scoreLimit,timeLimitMs:setup.rules.timeLimitMs,minimapRevealAll:!!setup.minimap.revealAll,minimapDirectional:!!setup.minimap.directional});
      const blueBots=clamp(Math.floor(finiteNumber(setup.bots.blueBots,0)),0,MAX_BOTS_PER_TEAM),redBots=clamp(Math.floor(finiteNumber(setup.bots.redBots,0)),0,MAX_BOTS_PER_TEAM);
      if(blueBots+redBots>MAX_MATCH_BOTS){sendJson(socket,{t:'notice',tone:'error',text:`Maximum ${MAX_MATCH_BOTS} bots per match.`});return;}
      if(mode==='infection'&&this.liveSockets().length+blueBots+redBots<2){sendJson(socket,{t:'notice',tone:'error',text:'INFECTION NEEDS TWO PARTICIPANTS · Add a bot or invite another player.'});return;}
      const nextMapId=mode==='moon'?'moon':normalizeMapId(setup.mapId);
      if(nextMapId==='custom-map'){
        try{const incoming=setup.customMapDefinition||this.customMapDefinition||await this.loadStoredCustomMap(meta)||FALLBACK_CUSTOM_MAP_DEFINITION;const validated=sanitizeUploadedMapDefinition(incoming);const nextWorld=worldBundle(nextMapId,validated);await this.storeCustomMap(validated,meta);this.world=nextWorld;}catch(error){sendJson(socket,{t:'notice',tone:'error',text:`CUSTOM MAP REJECTED · ${String(error?.message||'invalid map').slice(0,120)}`});return;}
      }else this.world=worldBundle(nextMapId);
      meta.mapId=nextMapId;
      meta.settings=normalizeWorldSettings({...setup.settings,mod:mode==='moon'?'moon':'normal'});meta.blueBots=gameModeSpec(mode).cooperative?0:blueBots;meta.redBots=gameModeSpec(mode).cooperative?0:redBots;meta.botDifficulty=safeBotDifficulty(setup.bots.difficulty);meta.match=defaultMatchState(now,rules);
      if(setup.loadout&&typeof setup.loadout==='object'){const base=normalizeLoadout(me),classes=normalizeLoadoutClasses(setup.loadoutClasses??me.loadoutClasses,base),classId=normalizeLoadoutClassId(setup.classId??me.activeClassId),next=normalizeLoadout(setup.loadout,loadoutClassById(classes,classId,base)),idx=classes.findIndex(item=>item.id===classId);if(idx>=0)classes[idx]={...classes[idx],...next};me.loadoutClasses=classes;me.pendingClassId=classId;me.pendingLoadout=next;}me.killstreakSelection=normalizeKillstreakSelection(setup.killstreakSelection??me.killstreakSelection);socket.serializeAttachment(me);
      const ready=this.prepareRound(meta,now);
      if(!ready&&mode!=='infection'){
        this.bots=makeBots(this.world,meta.blueBots,meta.redBots,mode);
        this.returnMatchToLobby(meta,now);
        this.broadcast({t:'notice',tone:'error',text:'No clear starting positions. Reduce the roster or choose another map.'});
      }else if(mode==='infection'&&(!ready||meta.match.infectionWaitReason==='safe_spawns')){
        this.returnMatchToLobby(meta,now);
        this.broadcast({t:'infectionStartBlocked',message:'This map cannot safely fit this Infection roster. Choose another map or reduce participants.'});
      }
      await this.putMeta(meta);if(matchMode(meta.match)!=='infection')await this.ctx.storage.put('bots',this.bots);await this.updateDirectory(this.liveSockets().length,meta);return;
    }

    if(payload.t==='returnLobby'){
      // Returning the room to its lobby is a match-wide action. Only an admin
      // may end everybody's current match; guests leave their own session from
      // the client instead of being able to interrupt the room for all players.
      if(!isRoomAdmin(meta,me.clientId)){sendJson(socket,{t:'notice',tone:'error',text:'ADMIN REQUIRED'});return;}
      if(matchAllowsLobbyEdits(meta.match)){sendJson(socket,{t:'notice',text:'ALREADY IN LOBBY'});return;}
      this.returnMatchToLobby(meta,now);await this.putMeta(meta);if(matchMode(meta.match)!=='infection')await this.ctx.storage.put('bots',this.bots);return;
    }

    if (payload.t === "god") {
      if (!isRoomAdmin(meta, me.clientId)) {
        sendJson(socket,{t:"notice",tone:"error",text:"ADMIN REQUIRED"});
        sendJson(socket,{t:"god",id:me.clientId,enabled:!!me.godMode});
        return;
      }
      if(me.godMode||payload.enabled)meta.match.cheatsUsed=true;
      me.godMode = !!payload.enabled;
      if(me.godMode)refreshUnlimitedResources(me);
      socket.serializeAttachment(me);await this.putMeta(meta);
      await this.updateDirectory(this.liveSockets().length,meta);
      this.broadcast({ t: "god", id: me.clientId, enabled: me.godMode, custom:this.isCustomMatch(meta) });
      if(me.godMode)sendJson(socket,{t:'equipment',equipment:me.equipment,unlimited:true});
      sendLoadout(socket,me,{action:'god',accepted:true,unlimited:!!me.godMode});
      return;
    }

    if(payload.t==='team'){
      const mode=matchMode(meta.match),spec=gameModeSpec(mode),nextTeam=normalizeTeam(payload.team),currentTeam=normalizeTeam(me.team);
      if(spec.cooperative){sendJson(socket,{t:'notice',text:'ALL SURVIVORS PLAY TOGETHER'});return;}
      if(!spec.teamBased){me.pendingTeam='';socket.serializeAttachment(me);sendLoadout(socket,me,{action:'team',accepted:false,reason:'free_for_all',pendingTeam:''});sendJson(socket,{t:'notice',text:'TEAMS DISABLED IN FFA'});return;}
      if(matchAllowsLobbyEdits(meta.match)){
        if(nextTeam!==currentTeam){const sameTeam=this.liveSockets(socket).filter(s=>normalizeTeam((s.deserializeAttachment()||{}).team)===nextTeam).length;const moved=spawnedPlayerState(me,spawnForTeam(this.world,nextTeam,sameTeam),nextTeam,now,{resetStats:false});moved.kills=me.kills;moved.deaths=me.deaths;me=moved;socket.serializeAttachment(me);}
        me.pendingTeam='';socket.serializeAttachment(me);sendLoadout(socket,me,{action:'team',accepted:true,pendingTeam:''});this.broadcast({t:'lobbyPlayer',player:publicPlayer(me)});await this.updateDirectory(this.liveSockets().length,meta);return;
      }
      // God Mode is an explicit live-edit state: team changes take effect in place
      // instead of killing/respawning or waiting for the next life.
      if(me.godMode){
        me.team=nextTeam;me.pendingTeam='';socket.serializeAttachment(me);
        sendLoadout(socket,me,{action:'team',accepted:true,pendingTeam:''});
        this.broadcast({t:'lobbyPlayer',player:publicPlayer(me)});
        await this.updateDirectory(this.liveSockets().length,meta);return;
      }
      if(nextTeam===currentTeam){me.pendingTeam='';socket.serializeAttachment(me);sendLoadout(socket,me,{action:'team',accepted:true,pendingTeam:''});sendJson(socket,{t:'teamQueued',id:me.clientId,team:currentTeam,pendingTeam:''});return;}
      me.pendingTeam=nextTeam;socket.serializeAttachment(me);sendLoadout(socket,me,{action:'team',accepted:true,pendingTeam:nextTeam});sendJson(socket,{t:'teamQueued',id:me.clientId,team:currentTeam,pendingTeam:nextTeam});return;
    }

    if (payload.t === "adminPlayer") {
      if (!isRoomAdmin(meta, me.clientId)) {
        sendJson(socket,{t:"notice",tone:"error",text:"ADMIN REQUIRED"});
        return;
      }
      const targetId = safeClientId(payload.targetId);
      const targetSocket = this.ctx.getWebSockets().find((s) => {
        const p = s.deserializeAttachment() || {};
        return p.clientId === targetId && !p.replaced;
      });
      if (!targetSocket) {
        sendJson(socket,{t:"notice",tone:"error",text:"PLAYER DISCONNECTED"});
        return;
      }
      let target = targetSocket.deserializeAttachment() || {};
      const action = String(payload.action || "");
      if (action === "god") {
        if(target.godMode||payload.enabled)meta.match.cheatsUsed=true;
        target.godMode = !!payload.enabled;
        if (target.godMode) refreshUnlimitedResources(target);
        targetSocket.serializeAttachment(target);await this.putMeta(meta);
        await this.updateDirectory(this.liveSockets().length, meta);
        this.broadcast({ t: "god", id: target.clientId, enabled: target.godMode, custom:this.isCustomMatch(meta) });
        if (target.godMode) {
          sendJson(targetSocket,{t:"equipment",equipment:target.equipment,unlimited:true});
        }
        sendLoadout(targetSocket, target, { action: "god", accepted: true, unlimited: !!target.godMode });
        return;
      }
      if (action === "admin") {
        const enabled = !!payload.enabled;
        if (targetId === me.clientId) {
          sendJson(socket,{t:"notice",tone:"error",text:"CANNOT CHANGE OWN ROLE"});
          return;
        }
        if (targetId === meta.ownerClientId && !enabled) {
          sendJson(socket,{t:"notice",tone:"error",text:"HOST ROLE LOCKED"});
          return;
        }
        const admins = new Set(meta.adminClientIds);
        if (enabled) admins.add(targetId); else admins.delete(targetId);
        admins.add(meta.ownerClientId);
        meta.adminClientIds = [...admins];
        await this.putMeta(meta);
        target.admin = isRoomAdmin(meta, targetId);
        const godDisabled=!target.admin&&target.godMode;
        if (godDisabled) target.godMode = false;
        targetSocket.serializeAttachment(target);await this.putMeta(meta);
        await this.updateDirectory(this.liveSockets().length, meta);
        if(godDisabled){this.broadcast({ t: "god", id: targetId, enabled: false, custom:this.isCustomMatch(meta) });sendLoadout(targetSocket, target, { action: "god", accepted: true, unlimited: false });}
        this.broadcast({ t: "adminRole", id: targetId, enabled: target.admin, owner: targetId === meta.ownerClientId });
        return;
      }
      return;
    }

    if (payload.t === "adminSettings") {
      if (!isRoomAdmin(meta, me.clientId)) {
        sendJson(socket,{t:"settings",accepted:false,reason:"HOST ACCESS REQUIRED",rev:payload.rev||0,by:me.clientId,settings:normalizeWorldSettings(meta.settings),custom:this.isCustomMatch(meta)});
        return;
      }
      const section = payload.section === 'advanced' ? 'advanced' : 'gameplay';
      const patch = payload.patch && typeof payload.patch === 'object' ? payload.patch : payload.settings && typeof payload.settings === 'object' ? payload.settings : {};
      const current = normalizeWorldSettings(meta.settings);
      const merged = section === 'advanced'
        ? { ...current, weapons:Object.fromEntries(WEAPON_ORDER.map(name=>[name,{...current.weapons[name],...(patch.weapons?.[name]||{})}])) }
        : { ...current, movement:{...current.movement,...(patch.movement||{})}, combat:{...current.combat,...(patch.combat||{})} };
      const nextSettings = normalizeWorldSettings({...merged,mod:matchMode(meta.match)==='moon'?'moon':'normal'});
      if(!matchAllowsLobbyEdits(meta.match)&&JSON.stringify(current)!==JSON.stringify(nextSettings))meta.match.cheatsUsed=true;
      meta.settings = nextSettings;
      await this.putMeta(meta);
      this.broadcast({ t: "settings", settings: nextSettings, accepted:true, rev:payload.rev||0, section, by: me.clientId, custom:this.isCustomMatch(meta) });
      await this.updateDirectory(this.liveSockets().length, meta);
      return;
    }

    if (payload.t === "adminBots") {
      if(matchMode(meta.match)==='infection'){sendJson(socket,{t:"notice",text:"SET INFECTION PLAYERS IN THE LOBBY"});return;}
      if(gameModeSpec(matchMode(meta.match)).cooperative){sendJson(socket,{t:"notice",text:"ZOMBIE WAVES MANAGE THE HORDE"});return;}
      if (matchAllowsLobbyEdits(meta.match)) return;
      if (!isRoomAdmin(meta, me.clientId)) {
        sendJson(socket,{t:"notice",tone:"error",text:"ADMIN REQUIRED"});
        return;
      }
      const blueBots = clamp(Math.floor(finiteNumber(payload.blueBots, meta.blueBots || 0)), 0, MAX_BOTS_PER_TEAM);
      const redBots = clamp(Math.floor(finiteNumber(payload.redBots, meta.redBots || 0)), 0, MAX_BOTS_PER_TEAM);
      if (blueBots + redBots > MAX_MATCH_BOTS) {
        sendJson(socket,{t:"notice",tone:"error",text:`Maximum ${MAX_MATCH_BOTS} bots per match.`});
        return;
      }
      meta.blueBots = blueBots;
      meta.redBots = redBots;
      meta.botDifficulty = safeBotDifficulty(payload.difficulty);
      await this.putMeta(meta);
      this.bots = reconcileBots(this.world,this.bots, blueBots, redBots, matchMode(meta.match));
      const activeBotIds = new Set(this.bots.map((bot) => bot.id));
      for (const [id, bullet] of [...this.bullets.entries()]) {
        if (String(bullet.ownerId || "").startsWith("bot-") && !activeBotIds.has(bullet.ownerId)) this.endBullet(id, "bot-removed");
      }
      await this.ctx.storage.put("bots", this.bots);
      const config = { blueBots, redBots, difficulty: meta.botDifficulty };
      this.broadcast({ t: "bots", config, bots: this.bots.map(publicBot) });
      const players = this.ctx.getWebSockets().filter((s) => { const p = s.deserializeAttachment() || {}; return p.clientId && !p.replaced; }).length;
      await this.updateDirectory(players, meta);
      return;
    }

    if (payload.t === "ping") {
      const diag=payload.diag===1?{stateAgeMs:Math.max(0,now-finiteNumber(me.lastStateAt,now)),lastStateGapMs:Math.max(0,finiteNumber(me.diagLastStateGapMs,0)),maxStateGapMs:Math.max(0,finiteNumber(me.diagMaxStateGapMs,0)),moveBudgetMs:Math.round(Math.max(0,finiteNumber(me.moveBudgetSec,0))*1000)}:undefined;
      sendJson(socket,{t:"pong",at:now,movementSync:true,clientAt:finiteNumber(payload.clientAt,0),net:diag});
      if(diag){me={...me,diagMaxStateGapMs:finiteNumber(me.diagLastStateGapMs,0)};socket.serializeAttachment(me);}
      await this.refreshDirectoryHeartbeat(meta,now);
      await this.stepSimulation(now, meta);
    }
  }

  solidActors(excludeId, now=Date.now()) {
    const out=[];
    for(const socket of this.ctx.getWebSockets()){
      const p=socket.deserializeAttachment()||{};
      if(!p.clientId||p.replaced||p.clientId===excludeId||p.hp<=0||now<(p.wastedUntil||0))continue;
      out.push(p);
    }
    for(const bot of this.bots||[]){
      if(!bot?.id||bot.id===excludeId||bot.hp<=0||now<(bot.wastedUntil||0))continue;
      out.push(bot);
    }
    return out;
  }

  actorBlocksAt(x,z,y,fromX,fromZ,actors,playerHeight=PLAYER_HEIGHT,playerRadius=PLAYER_RADIUS) {
    for(const actor of actors||[]){
      const ax=finiteNumber(actor.x,0),ay=finiteNumber(actor.y,this.world.geometry.terrainHeight(ax,finiteNumber(actor.z,0))),az=finiteNumber(actor.z,0),dimensions=actorDimensions(actor,{height:PLAYER_HEIGHT,radius:PLAYER_RADIUS,crouchHeight:CROUCH_HEIGHT}),actorHeight=dimensions.height;
      if(y+playerHeight-.08<=ay||y>=ay+actorHeight-.08)continue;
      const minDist=playerRadius+dimensions.radius+.02,newDist=Math.hypot(x-ax,z-az),oldDist=Math.hypot(fromX-ax,fromZ-az);
      if(newDist<minDist&&(oldDist>=minDist||newDist<oldDist-.002))return true;
    }
    return false;
  }

  advanceTraversalState(me, now) {
    if(!me?.traversal)return me;
    const pose=traversalPose(me.traversal,now);if(!pose){return {...me,traversal:null};}
    const next={...me,x:pose.x,y:pose.y,z:pose.z,verticalVelocity:0,serverGrounded:false,moveSpeed:0,lastVerticalAt:now};
    if(pose.done){const finished=me.traversal;next.x=finished.endX;next.y=finished.endY;next.z=finished.endZ;next.traversal=null;next.serverGrounded=finished.endGrounded!==false;next.verticalVelocity=next.serverGrounded?0:(Number.isFinite(Number(finished.exitVelocityY))?Number(finished.exitVelocityY):-1.15);if(next.serverGrounded)next.lastGroundedAt=now;next.movementClockAt=now;next.moveBudgetSec=LADDER_BUDGET_INITIAL_SEC;}
    return next;
  }

  advanceLadderState(me, now) {
    if(!me?.ladder)return me;
    const ladder=ladderById(this.world.geometry.LADDERS,me.ladder.id);if(!ladder)return {...me,ladder:null};
    const cp=ladderClimbPoint(ladder,PLAYER_RADIUS);
    return {...me,x:cp.x,z:cp.z,y:clamp(finiteNumber(me.y,ladder.bottomY),ladder.bottomY,ladder.topY-.10),verticalVelocity:0,serverGrounded:false,moveSpeed:0,lastVerticalAt:now};
  }

  validateHumanState(me, payload, now, settings) {
    settings={...settings,movement:roleMovement(settings.movement,matchMode(this.metaCache?.match),me,now)};
    const desiredX = clamp(finiteNumber(payload.x, me.x), -this.world.geometry.ARENA_LIMIT, this.world.geometry.ARENA_LIMIT);
    const desiredZ = clamp(finiteNumber(payload.z, me.z), -this.world.geometry.ARENA_LIMIT, this.world.geometry.ARENA_LIMIT);
    // Preserve server-time authority, but also honor the monotonic sample clock
    // of already-sequenced movement snapshots. WebSocket can queue several
    // legitimate 33 ms samples during a network stall and deliver them in a
    // burst. Using arrival time alone makes that burst look like a speed hack.
    // The client clock cannot mint extra long-term movement time: it starts at
    // the server clock, may never move backward, and is capped at the current
    // server time plus the same small lead allowed for combat timestamps.
    const previousMovementClock=finiteNumber(me.movementClockAt,finiteNumber(me.lastStateAt,now));
    const elapsed=clamp((now-previousMovementClock)/1000,0,MAX_STATE_ELAPSED_SEC),movementClockAt=Math.max(previousMovementClock,now);
    const previousClientClock=finiteNumber(me.lastMovementClientAt,previousMovementClock);
    const requestedClientClock=finiteNumber(payload.at,now);
    // Bound the sample timeline to one catch-up window. Ordered samples can
    // advance it even at identical arrival times. No packet can rewind it.
    const earliest=now-MAX_STATE_ELAPSED_SEC*1000;
    const movementClientAt=Math.max(previousClientClock,clamp(requestedClientClock,earliest,now+MAX_CLIENT_COMBAT_CLOCK_LEAD_MS));
    const clientElapsed=clamp((movementClientAt-previousClientClock)/1000,0,MAX_STATE_ELAPSED_SEC);
    // Credit each interval once, including a queued burst after a stall.
    const budgetElapsed=clientElapsed;
    const previousVerticalAt=finiteNumber(me.lastVerticalAt,now);
    const verticalAt=Math.max(previousVerticalAt,movementClientAt);
    if(me.traversal){
      const desiredY=finiteNumber(payload.y,me.y),error=Math.hypot(desiredX-me.x,desiredY-me.y,desiredZ-me.z);
      return {corrected:error>.18,verticalCorrected:false,reason:error>.18?'traversal_divergence':'',horizontalError:error,verticalError:0,speedViolation:false,player:{...me,lastStateAt:now,movementClockAt,lastMovementClientAt:movementClientAt,yaw:finiteNumber(payload.yaw,me.yaw),pitch:clamp(finiteNumber(payload.pitch,me.pitch),-1.4,1.4),ads:false,adsAmount:0,moveSpeed:0}};
    }
    if(me.ladder){
      const ladder=ladderById(this.world.geometry.LADDERS,me.ladder.id);
      if(!ladder)return {corrected:true,verticalCorrected:true,reason:'ladder_missing',horizontalError:0,verticalError:0,speedViolation:false,player:{...me,ladder:null,lastStateAt:now,movementClockAt,lastMovementClientAt:movementClientAt}};
      const desiredY=finiteNumber(payload.y,me.y),cp=ladderClimbPoint(ladder,PLAYER_RADIUS);
      const ladderMove=clamp(finiteNumber(payload.ladderMove,0),-1,1),reportedDeltaY=desiredY-me.y,reportedDistance=Math.abs(reportedDeltaY);
      // Ladder movement uses the same monotonic server-time token budget as
      // horizontal movement. The client reports the position it actually
      // simulated at this packet's sample time; the server accepts only the
      // portion reachable at LADDER_CLIMB_SPEED. This keeps local prediction
      // aligned under latency/turns without ever trusting client timestamps to
      // mint climb time or allowing a forged y-position to increase speed.
      let moveBudgetSec=clamp(finiteNumber(me.moveBudgetSec,LADDER_BUDGET_INITIAL_SEC)+budgetElapsed,0,MOVE_BUDGET_MAX_SEC);
      if(Math.abs(ladderMove)<.05&&reportedDistance<.005)moveBudgetSec=Math.min(moveBudgetSec,LADDER_BUDGET_INITIAL_SEC);
      const maxDistance=LADDER_CLIMB_SPEED*moveBudgetSec,acceptedDistance=Math.min(maxDistance,reportedDistance),acceptedDelta=reportedDistance>1e-7?Math.sign(reportedDeltaY)*acceptedDistance:0;
      if(LADDER_CLIMB_SPEED>1e-6)moveBudgetSec=Math.max(0,moveBudgetSec-acceptedDistance/LADDER_CLIMB_SPEED);
      const nextY=clamp(me.y+acceptedDelta,ladder.bottomY,ladder.topY-.10),speedViolation=reportedDistance>maxDistance+.06,horizontalError=Math.hypot(desiredX-cp.x,desiredZ-cp.z);
      return {corrected:speedViolation||horizontalError>.10,verticalCorrected:speedViolation,reason:speedViolation?'ladder_speed':horizontalError>.10?'ladder_horizontal':'',horizontalError,verticalError:Math.abs(nextY-desiredY),speedViolation,player:{...me,x:cp.x,y:nextY,z:cp.z,lastStateAt:now,lastVerticalAt:now,movementClockAt,lastMovementClientAt:movementClientAt,yaw:finiteNumber(payload.yaw,me.yaw),pitch:clamp(finiteNumber(payload.pitch,me.pitch),-1.4,1.4),ads:false,adsAmount:0,crouched:false,moveSpeed:Math.abs(ladderMove)*LADDER_CLIMB_SPEED,verticalVelocity:0,serverGrounded:false,moveBudgetSec}};
    }
    const flashPower = activeFlashPower(me, now);
    const ads = flashPower > 0.12 || me.combatAction!=='ready' ? false : !!payload.ads;
    const adsAmount = ads ? clamp(finiteNumber(payload.adsAmount, 1), 0, 1) : 0;
    let crouched = !!payload.crouched;
    if (!crouched && me.crouched && this.world.worldCollision.worldHeightExpansionBlockedAt(me.x, me.z, me.y, CROUCH_HEIGHT, PLAYER_HEIGHT, PLAYER_RADIUS)) crouched = true;

    let inputX = clamp(finiteNumber(payload.moveX, 0), -1, 1);
    let inputZ = clamp(finiteNumber(payload.moveZ, 0), -1, 1);
    const rawInputLength = Math.hypot(inputX, inputZ);
    if (rawInputLength > 1) { inputX /= rawInputLength; inputZ /= rawInputLength; }
    const inputMagnitude = Math.min(1, rawInputLength);
    const nextYaw = finiteNumber(payload.yaw, me.yaw);

    const requestedSprint=me.combatAction==='ready'&&!!payload.sprinting&&!ads&&!crouched&&me.serverGrounded!==false&&inputMagnitude>=SPRINT_MIN_INPUT&&inputZ<=-SPRINT_MIN_FORWARD;
    const requestedSlide=!!payload.sliding&&crouched&&me.serverGrounded!==false;
    const canStartSlide=requestedSlide&&!me.sliding&&inputMagnitude>=SPRINT_MIN_INPUT&&inputZ<=-SPRINT_MIN_FORWARD&&(!!me.sprinting||finiteNumber(me.moveSpeed,0)>=settings.movement.runSpeed*.72);
    let slideUntil=Math.max(0,finiteNumber(me.slideUntil,0));if(canStartSlide)slideUntil=now+SLIDE_SERVER_GRACE_MS;
    const sliding=requestedSlide&&(!!me.sliding||canStartSlide)&&now<=slideUntil;
    const sprinting=!sliding&&requestedSprint;
    if(!sliding)slideUntil=0;
    let sprintFireReadyAt=Math.max(0,finiteNumber(me.sprintFireReadyAt,0));if(me.sprinting&&!sprinting&&!sliding){const sprintOutMs=Math.max(0,finiteNumber(resolveWeaponSpec(safeWeapon(me.weapon),attachmentsForPlayerWeapon(me,me.weapon))?.sprintOutMs,0));sprintFireReadyAt=Math.max(sprintFireReadyAt,now+sprintOutMs);}

    const playerHeight = crouched ? CROUCH_HEIGHT : PLAYER_HEIGHT;
    const movementWeaponSpec=resolveWeaponSpec(safeWeapon(me.weapon),attachmentsForPlayerWeapon(me,me.weapon)),adsMoveSpeedScale=clamp(finiteNumber(movementWeaponSpec.adsMoveSpeedScale,1),.5,1),adsWalkSpeed=settings.movement.walkSpeed*adsMoveSpeedScale,adsMoveAmount=adsAmount*adsAmount*(3-2*adsAmount);
    const baseSpeed = settings.movement.runSpeed + (adsWalkSpeed-settings.movement.runSpeed)*adsMoveAmount;
    const currentAllowedSpeed = sliding ? settings.movement.runSpeed*SLIDE_START_SPEED_MULTIPLIER : baseSpeed * (sprinting?SPRINT_SPEED_MULTIPLIER:1) * (crouched ? CROUCH_SPEED_MULTIPLIER : 1);
    const previousAdsAmount = me.ads ? clamp(finiteNumber(me.adsAmount,1),0,1) : 0,previousAdsMoveAmount=previousAdsAmount*previousAdsAmount*(3-2*previousAdsAmount);
    const previousBaseSpeed = settings.movement.runSpeed + (adsWalkSpeed-settings.movement.runSpeed)*previousAdsMoveAmount;
    const previousAllowedSpeed = me.sliding ? settings.movement.runSpeed*SLIDE_START_SPEED_MULTIPLIER : previousBaseSpeed * (me.sprinting?SPRINT_SPEED_MULTIPLIER:1) * (me.crouched ? CROUCH_SPEED_MULTIPLIER : 1);
    // A packet that changes stance/movement mode also contains movement from
    // the previous state. Validate that interval against the faster legitimate
    // state so sprint/slide transitions do not cause correction snaps.
    const allowedSpeed = Math.max(currentAllowedSpeed, previousAllowedSpeed);

    const knock = advanceKnockback(finiteNumber(me.knockVelocityX, 0), finiteNumber(me.knockVelocityZ, 0), elapsed);
    const knockDx = knock.dx;
    const knockDz = knock.dz;
    let knockVelocityX = knock.xVelocity;
    let knockVelocityZ = knock.zVelocity;

    // Client position is never allowed to increase the server movement budget.
    // It is only used to avoid applying a newly pressed input across time that
    // was actually spent idle, and to respect shorter predicted movement when
    // the local collision controller stopped against geometry.
    const reportedUserDx = desiredX - me.x - knockDx;
    const reportedUserDz = desiredZ - me.z - knockDz;
    const reportedUserDistance = Math.hypot(reportedUserDx, reportedUserDz);
    // A bounded server-time token budget absorbs normal WebSocket arrival jitter
    // without trusting client timestamps. Unused credit is capped, so long-term
    // movement speed remains server-authoritative and idle time cannot accumulate
    // an unlimited burst.
    let moveBudgetSec = clamp(finiteNumber(me.moveBudgetSec, MOVE_BUDGET_INITIAL_SEC) + budgetElapsed, 0, MOVE_BUDGET_MAX_SEC);
    if(inputMagnitude<.05&&reportedUserDistance<.005)moveBudgetSec=Math.min(moveBudgetSec,MOVE_BUDGET_INITIAL_SEC);
    // Validate the displacement the client actually simulated, not the final
    // input sample in this packet. A release/turn packet can legitimately have
    // movement since the previous packet even though moveX/moveZ now changed or
    // reached zero. Reconstructing the whole interval from only that final input
    // was the main source of stop/turn rubber-banding. Speed, arena, world and
    // actor collision remain server-authoritative.
    const movementRate = allowedSpeed;
    const maxUserDistance = movementRate * moveBudgetSec;
    const userDistance = Math.min(maxUserDistance, reportedUserDistance);
    if (movementRate > 1e-6) moveBudgetSec = Math.max(0, moveBudgetSec - userDistance / movementRate);
    const reportedNorm = reportedUserDistance > 1e-6 ? reportedUserDistance : 1;
    const moveDx = reportedUserDistance > 1e-6 ? reportedUserDx / reportedNorm * userDistance : 0;
    const moveDz = reportedUserDistance > 1e-6 ? reportedUserDz / reportedNorm * userDistance : 0;

    const dx = moveDx + knockDx;
    const dz = moveDz + knockDz;
    const speedViolation = reportedUserDistance > maxUserDistance + 0.08;

    const {worldFootingHeight,recoverBoxOverlap}=this.world.worldCollision;
    const startSupport = worldFootingHeight(me.x,me.z,me.y,me.y,crouched);
    const currentVerticalVelocity = finiteNumber(me.verticalVelocity, 0);
    let serverGrounded = me.serverGrounded !== false && Math.abs(me.y - startSupport) <= 0.28;
    if (!serverGrounded && currentVerticalVelocity <= 0 && Math.abs(me.y - startSupport) <= 0.08) serverGrounded = true;
    let lastGroundedAt=Math.max(0,finiteNumber(me.lastGroundedAt,serverGrounded?verticalAt:0));if(serverGrounded)lastGroundedAt=verticalAt;
    const solidActors = this.solidActors(me.clientId, now);
    const horizontal = sweepHorizontalMovement({
      x:me.x,y:me.y,z:me.z,dx,dz,grounded:serverGrounded,arenaLimit:this.world.geometry.ARENA_LIMIT,followDrop:GROUND_FOLLOW_DROP,
      supportHeight:(x,z,y)=>worldFootingHeight(x,z,y,y,crouched),
      stepUpHeight:(x,z,y,maxStep)=>this.world.geometry.worldStepUpHeight(x,z,y,maxStep,PLAYER_RADIUS),maxStepHeight:MAX_STEP_HEIGHT,
      blockedAt:(x,z,y,fromX,fromZ,fromY)=>this.world.worldCollision.worldMoveBlockedAt(x,z,y,fromX,fromZ,playerHeight,PLAYER_RADIUS,fromY)||this.actorBlocksAt(x,z,y,fromX,fromZ,solidActors,playerHeight),
    });
    let x=horizontal.x,z=horizontal.z,walkY=horizontal.y,followsSupport=horizontal.grounded;

    const rawRequestedY = finiteNumber(payload.y, me.y);
    const incomingJumpSeq = Math.max(0, Math.floor(finiteNumber(payload.jumpSeq, 0)));
    const previousJumpSeq = Math.max(0, Math.floor(finiteNumber(me.lastJumpSeq, 0)));
    const coyoteEligible=!followsSupport&&currentVerticalVelocity<=0&&lastGroundedAt>0&&verticalAt-lastGroundedAt<=SERVER_COYOTE_TIME_MS;
    const jumpRequested = incomingJumpSeq > previousJumpSeq && ((serverGrounded && followsSupport)||coyoteEligible);
    const gravity = settings.movement.gravity;
    const jumpSpeed = Math.sqrt(2 * gravity * settings.movement.jumpHeight);
    let y = walkY;
    let verticalVelocity = followsSupport ? 0 : currentVerticalVelocity;
    let ceilingHit = false;

    if (jumpRequested) {
      y = walkY;
      verticalVelocity = jumpSpeed;
      lastGroundedAt = 0;
      serverGrounded = false;
      followsSupport = false;
    } else if (serverGrounded && followsSupport) {
      y = walkY;
      verticalVelocity = 0;
      serverGrounded = true;lastGroundedAt=verticalAt;
    } else {
      serverGrounded = false;
      let verticalRemaining=clamp((verticalAt-previousVerticalAt)/1000,0,SERVER_VERTICAL_MAX_CATCHUP_SEC);
      while(verticalRemaining>1e-6&&!serverGrounded){
        const previousY=y,step=Math.min(1/60,verticalRemaining),verticalStep=advanceVerticalMotion(y,verticalVelocity,gravity,step),ceiling=this.world.geometry.resolveCeilingCollision(y,verticalStep.y,x,z,playerHeight);
        y=ceiling.y;ceilingHit=ceilingHit||ceiling.hit;verticalVelocity=ceiling.hit&&verticalStep.velocity>0?0:verticalStep.velocity;verticalRemaining-=step;
        const support=worldFootingHeight(x,z,y,previousY);if(y<=support+.025&&verticalVelocity<=0){y=support;verticalVelocity=0;serverGrounded=true;lastGroundedAt=verticalAt;break;}
      }
      // A buffered press sends takeoff on the landing frame. Confirm the
      // landing through server physics before accepting that new sequence.
      if(serverGrounded&&incomingJumpSeq>previousJumpSeq&&payload.grounded===false){
        verticalVelocity=jumpSpeed;
        lastGroundedAt=0;
        serverGrounded=false;
      }else if(!serverGrounded){
        const ground=worldFootingHeight(x,z,y),clientGrounded=payload.grounded===true,closeEnoughToLand=clientGrounded&&verticalVelocity<=0&&rawRequestedY<=ground+.14&&y-ground<=GROUND_FOLLOW_DROP;
        if(closeEnoughToLand){y=ground;verticalVelocity=0;serverGrounded=true;lastGroundedAt=verticalAt;}
      }
    }

    const exit=serverGrounded&&recoverBoxOverlap(x,y,z,playerHeight);
    if(exit&&!this.actorBlocksAt(exit.x,exit.z,exit.y,x,z,solidActors,playerHeight)){
      x=exit.x;y=exit.y;z=exit.z;
    }
    const verticalError = Math.abs(y - rawRequestedY);
    const verticalCorrected = ceilingHit || verticalError > 0.28;
    const horizontalError = Math.hypot(x - desiredX, z - desiredZ);
    // Do not emit a correction merely because an internal sweep touched a wall.
    // If the client independently stopped at the same surface there is nothing
    // to reconcile. Only real position divergence is sent back.
    const corrected = verticalCorrected || horizontalError > 0.10 || (speedViolation && horizontalError > 0.10);
    const actualTravel = Math.hypot(x - me.x, z - me.z);
    const sampleElapsed=clientElapsed;

    return {
      corrected,
      verticalCorrected,
      reason:verticalCorrected?(ceilingHit?'ceiling':'vertical'):horizontalError>.10?(speedViolation?'speed_horizontal':'horizontal'):'',
      horizontalError,
      verticalError,
      speedViolation,
      player: {
        ...me,
        x,
        y,
        z,
        ads,
        adsAmount,
        crouched,
        sprinting,
        sliding,
        slideUntil,
        sprintFireReadyAt,
        moveSpeed: sampleElapsed > 1e-4 ? actualTravel / sampleElapsed : 0,
        velocityX: sampleElapsed > 1e-4 ? (x-me.x)/sampleElapsed : 0,
        velocityZ: sampleElapsed > 1e-4 ? (z-me.z)/sampleElapsed : 0,
        moveBudgetSec,
        serverGrounded,
        lastGroundedAt,
        verticalVelocity,
        knockVelocityX,
        knockVelocityZ,
        lastVerticalAt: verticalAt,
        lastJumpSeq: Math.max(previousJumpSeq, incomingJumpSeq),
        lastStateAt: now,
        movementClockAt,
        lastMovementClientAt: movementClientAt,
        yaw: nextYaw,
        pitch: clamp(finiteNumber(payload.pitch, me.pitch), -1.4, 1.4),
      },
    };
  }

  advanceReloadState(me, now, settings) {
    if (!me?.reloadAt || now < me.reloadAt) return '';
    const weapon=safeWeapon(me.reloadWeapon||me.weapon);
    if (weapon === 'shotgun') {
      const rules=effectiveWeaponRules(settings,me,'shotgun'),mag=rules.spec.mag;me.ammo.shotgun=Math.min(mag,me.ammo.shotgun+1);
      const continues=me.ammo.shotgun<mag;
      me.reloadAt=continues?now+rules.reloadMs:0;
      me.reloadWeapon=continues?'shotgun':'';
      return 'reloadShell';
    }
    me.ammo[weapon]=resolveWeaponSpec(weapon,attachmentsForPlayerWeapon(me,weapon)).mag;me.reloadAt=0;me.reloadWeapon='';
    return 'reloadComplete';
  }

  advanceReloadForSocket(socket, me, now, settings) {
    const action=this.advanceReloadState(me,now,settings);
    if(!action)return me;
    socket.serializeAttachment(me);sendLoadout(socket,me,{action,accepted:true});
    if(action==='reloadShell')this.broadcast({t:'reloadShell',id:me.clientId,weapon:'shotgun',reloadAt:me.reloadAt||0},socket);
    return me;
  }

  advanceHumanReloads(now, settings) {
    for (const socket of this.ctx.getWebSockets()) {
      let player = socket.deserializeAttachment() || {};
      if (!player.clientId || player.replaced || player.godMode) continue;
      this.advanceReloadForSocket(socket, player, now, settings);
    }
  }

  spawnBullet({ mod='normal', ownerId, ownerTeam, damage, weapon, attachments={}, hand='', infectionSource=false, lifetimeMs, x, y, z, vx, vy, vz, now, shotAt=now, targetRewindMs=0, consumeAmmo=true, primaryShot=consumeAmmo }) {
    const id = crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    const safe = safeWeapon(weapon),bornAt=Math.min(now,sanitizeCombatTimestamp(shotAt,now));
    const normalizedAttachments=normalizeWeaponAttachments(safe,attachments),weaponSpec=resolveWeaponSpec(safe,normalizedAttachments),bullet = {
      id, ownerId, ownerTeam: normalizeTeam(ownerTeam), infectionSource:!!infectionSource, damage, weapon: safe, attachments:normalizedAttachments, suppressed:normalizedAttachments.muzzle==='suppressor', hand:hand==='left'?'left':hand==='right'?'right':'',
      penetrationEnergy:1,targetRewindMs:clamp(finiteNumber(targetRewindMs,0),0,MAX_TARGET_REWIND_MS),
      gravity:modGravity(Math.max(0,finiteNumber(weaponSpec.projectileGravity,0)),{mod}),projectileRadius:Math.max(0,finiteNumber(weaponSpec.projectileRadius,0)),explosionRadius:Math.max(0,finiteNumber(weaponSpec.explosionRadius,0)),explosionDamage:Math.max(0,finiteNumber(weaponSpec.explosionDamage,0)),
      // Preserve the launch origin across travel, penetration and shooter movement.
      launchSource:Object.freeze({x,y,z}),hitTargets: new Set(),traveledDistance: 0,
      lifetimeMs: lifetimeMs || weaponSpec.lifetimeMs, x, y, z, vx, vy, vz, born: bornAt, lastAt: bornAt, lastBroadcast: now,
      rpgBaseSpeed:safe==='rpg'?Math.max(1,Math.hypot(vx,vy,vz)):0,rpgBaseYaw:safe==='rpg'?Math.atan2(-vx,-vz):0,rpgBasePitch:safe==='rpg'?Math.asin(clamp(vy/Math.max(1,Math.hypot(vx,vy,vz)),-1,1)):0,rpgWanderPhase:safe==='rpg'?Math.random()*Math.PI*2:0,
    };
    this.bullets.set(id, bullet);
    if(primaryShot&&!bullet.suppressed)this.noteGunfire({x,y,z,team:bullet.ownerTeam,id:ownerId,weapon:safe},now);
    this.broadcast({ t: "shot", id, ownerId, ownerTeam: bullet.ownerTeam, damage, weapon: safe, hand:bullet.hand, suppressed:bullet.suppressed, lifetimeMs: bullet.lifetimeMs, gravity:bullet.gravity, x, y, z, vx, vy, vz, consumeAmmo, primaryShot:!!primaryShot, at: bornAt });
  }

  async stepSimulation(now, meta) {
    // Gameplay time is advanced from the server clock only. Bots use a fixed
    // 30 Hz accumulator so idle clients no longer slow the match, while a
    // bounded catch-up window prevents a long-suspended room from creating a
    // large CPU spike on the first packet back.
    const settings = {...meta.settings,movement:modMovement(meta.settings)};
    this.stepMatch(now, meta);
    this.stepMoonSupply(meta,now);
    const match = meta.match;
    if (matchAllowsRespawn(match)) this.respawnExpiredHumans(now);
    if (this.matchDirty) { await this.putMeta(meta); if(gameModeSpec(matchMode(meta.match)).cooperative)await this.ctx.storage.put("bots",this.bots); this.matchDirty = false; }

    if (!this.lastSimAt) { this.lastSimAt = now; this.simAccumulatorMs = 0; return; }
    const simDeltaMs = Math.max(0, now - this.lastSimAt);
    if (simDeltaMs < SIM_MIN_STEP_MS) return;
    this.lastSimAt = now;
    this.simAccumulatorMs = Math.min(SIM_MAX_CATCHUP_MS, finiteNumber(this.simAccumulatorMs, 0) + simDeltaMs);

    const fixedSeconds = SIM_FIXED_STEP_MS / 1000;
    let simAt = now - this.simAccumulatorMs;
    let fixedSteps = 0;
    const maxFixedSteps = Math.ceil(SIM_MAX_CATCHUP_MS / SIM_FIXED_STEP_MS);
    // Cache eligibility only during synchronous work. Player state remains live.
    this.inSimulationBatch=true;
    try{
      while (this.simAccumulatorMs + 1e-6 >= SIM_FIXED_STEP_MS && fixedSteps < maxFixedSteps) {
        simAt += SIM_FIXED_STEP_MS;
        if (matchAllowsMovement(match)) this.stepBots(simAt, fixedSeconds, settings, meta);
        this.simAccumulatorMs -= SIM_FIXED_STEP_MS;
        fixedSteps += 1;
      }
  
      this.advanceHumanReloads(now, settings);
      if (matchAllowsCombat(match)) {
        this.stepThrowables(now, settings);
        this.stepBullets(now, settings);
        this.stepKillstreaks(now, settings);
        this.stepRegeneration(now, settings);
      }
    }finally{
      this.inSimulationBatch=false;
      this.recipientCache=null;
    }
    if (this.matchDirty) {
      await this.putMeta(meta); if(gameModeSpec(matchMode(meta.match)).cooperative)await this.ctx.storage.put("bots",this.bots); this.matchDirty = false;
      void this.updateDirectory(this.liveSockets().length, meta).catch(()=>{});
    }

    if (now - this.lastBotBroadcastAt >= 50) {
      this.lastBotBroadcastAt = now;
      if(this.bots.length)this.broadcastBots(now);
      else this.botBaseline=null;
    }
    if (now - this.lastPersistAt >= BOT_PERSIST_INTERVAL_MS) {
      this.lastPersistAt = now;
      try { await this.ctx.storage.put("bots", this.bots); } catch {}
    }
    if (now >= meta.expiresAt - 60_000) {
      meta.expiresAt = now + ROOM_MAX_LIFETIME_MS;
      await this.putMeta(meta);
      void this.updateDirectory(this.liveSockets().length, meta).catch(()=>{});
    }
  }

  respawnExpiredHumans(now) {
    if(gameModeSpec(matchMode(this.metaCache?.match)).cooperative||matchMode(this.metaCache?.match)==='infection')return;
    for (const socket of this.ctx.getWebSockets()) {
      const player = socket.deserializeAttachment() || {};
      if (!player.clientId || player.replaced || player.hp > 0) continue;
      if (!player.wastedUntil || now < player.wastedUntil) continue;

      const team = player.pendingTeam ? normalizeTeam(player.pendingTeam) : normalizeTeam(player.team),mode=matchMode(this.metaCache?.match);
      const actors=[...this.ctx.getWebSockets().map(s=>s.deserializeAttachment()||{}),...(this.bots||[])];
      const spawn=this.selectSpawn(mode,team,actors,Math.floor(Math.random()*this.world.spawns.spawnPointCount(mode,team)),player.clientId,now);
      if(!spawn)continue;
      const respawned=spawnedPlayerState(player,spawn,team,now);
      socket.serializeAttachment(respawned);
      this.combatHistory.delete(respawned.clientId);
      this.recordCombatPose(respawned,now);
      this.broadcast({ t: "respawn", player: publicPlayer(respawned) });
    }
  }

  stepRegeneration(now, settings) {
    if(matchMode(this.metaCache?.match)==='infection')return;
    if (settings.combat.regenPerSecond <= 0) return;
    for (const socket of this.ctx.getWebSockets()) {
      const player = socket.deserializeAttachment() || {};
      if (!player.clientId || player.replaced || player.hp <= 0 || player.hp >= (player.infected?player.maxHp||220:100) || now < (player.wastedUntil || 0)) continue;
      if (!player.regenAt) player.regenAt = now + settings.combat.regenDelayMs;
      if (now < player.regenAt) continue;
      const ticks = 1 + Math.floor((now - player.regenAt) / HEALTH_REGEN_TICK_MS);
      player.hp = Math.min(player.infected?player.maxHp||220:100, player.hp + ticks * settings.combat.regenPerSecond * (HEALTH_REGEN_TICK_MS / 1000));
      player.regenAt += ticks * HEALTH_REGEN_TICK_MS;
      socket.serializeAttachment(player);
      this.broadcast({ t: "health", id: player.clientId, hp: player.hp });
    }

    for (const bot of this.bots) {
      if (bot.zombie || bot.hp <= 0 || bot.hp >= (bot.infected?bot.maxHp||220:100) || now < (bot.wastedUntil || 0)) continue;
      if (!bot.regenAt) bot.regenAt = now + settings.combat.regenDelayMs;
      if (now < bot.regenAt) continue;
      const ticks = 1 + Math.floor((now - bot.regenAt) / HEALTH_REGEN_TICK_MS);
      bot.hp = Math.min(bot.infected?bot.maxHp||220:100, bot.hp + ticks * settings.combat.regenPerSecond * (HEALTH_REGEN_TICK_MS / 1000));
      bot.regenAt += ticks * HEALTH_REGEN_TICK_MS;
      this.broadcast({ t: "health", id: bot.id, hp: bot.hp });
    }
  }

  advanceBotVertical(bot,dt,settings){
    if(!bot.infectionAirborne&&!bot.botAirborne)return;
    const g=this.world.geometry,height=g.PLAYER_HEIGHT*actorScale(bot),radius=g.PLAYER_RADIUS*actorScale(bot);
    let remaining=Math.min(.15,Math.max(0,dt));
    while(remaining>1e-7){const step=Math.min(1/60,remaining),next=advanceVerticalMotion(bot.y,bot.verticalVelocity||0,settings.movement.gravity,step),ceiling=g.resolveCeilingCollision(bot.y,next.y,bot.x,bot.z,height),floor=g.worldSupportHeight(bot.x,bot.z,bot.y,false,radius);bot.y=ceiling.y;bot.verticalVelocity=ceiling.hit?0:next.velocity;remaining-=step;
      if(bot.y<=floor&&bot.verticalVelocity<=0){bot.y=floor;bot.verticalVelocity=0;bot.infectionAirborne=false;bot.botAirborne=false;bot.serverGrounded=true;break;}
    }
  }

  stepBots(now, dt, settings, meta) {
    const humans = this.ctx.getWebSockets()
      .map((socket) => ({ kind: "human", socket, target: socket.deserializeAttachment() || {} }))
      .filter(({ target }) => target.clientId && !target.replaced && target.hp > 0 && now >= (target.wastedUntil || 0));
    const difficulty=safeBotDifficulty(meta?.botDifficulty),profile=BOT_DIFFICULTIES[difficulty],mode=matchMode(meta.match),flowNodes=Array.isArray(this.world.geometry.COMBAT_FLOW_NODES)?this.world.geometry.COMBAT_FLOW_NODES:[];
    const eyeY=(actor)=>finiteNumber(actor?.y,this.world.geometry.terrainHeight(actor?.x||0,actor?.z||0))+(actor?.crouched?CROUCH_HEIGHT*.67:1.05);
    const startReload=(bot,weapon,weaponSettings)=>{if(bot.reloadAt)return;bot.reloadAt=now+weaponSettings.reloadMs;bot.reloadWeapon=weapon;bot.ads=false;bot.sprinting=false;};

    for (let i = 0; i < this.bots.length; i += 1) {
      const bot = this.bots[i];
      bot.velocityX=0;bot.velocityZ=0;bot.moveSpeed=0;bot.sprinting=false;
      if (bot.hp <= 0) {
        bot.telegraphUntil=0;if(bot.boss){bot.weakpointUntil=0;bot.bossPhase='chase';bot.bossPhaseEndsAt=0;}
        if(bot.zombie||mode==='infection')continue;
        if (now >= bot.wastedUntil) {
          const actors=[...humans.map(({target})=>target),...this.bots],spawn=this.selectSpawn(mode,bot.team,actors,i+Math.floor(Math.random()*this.world.spawns.spawnPointCount(mode,bot.team)),bot.id,now),primary=safeBotWeapon(bot.primaryWeapon||bot.weapon),tactical=safeTactical(bot.tactical),lethal=safeLethal(bot.lethal);
          if(!spawn)continue;
          // A route is local to one life and its starting position.
          Object.assign(bot,spawn,{routePath:[],routeCheckAt:0,moveFacingYaw:spawn.yaw,actorDetour:null,botAirborne:false,hp:100,wastedUntil:0,regenAt:0,velocityX:0,velocityZ:0,moveSpeed:0,sprinting:false,ads:false,weapon:primary,primaryWeapon:primary,ammo:freshAmmo(),equipment:freshEquipment(tactical,lethal),tactical,lethal,reloadAt:0,reloadWeapon:'',flashUntil:0,flashSpin:0,traversal:null,ladder:null,targetId:'',targetLockUntil:0,reactionReadyAt:0,aimYaw:finiteNumber(spawn.yaw,0),aimPitch:0,aimNoiseYaw:0,aimNoisePitch:0,aimNoiseUntil:0,burstShotsLeft:0,burstPauseUntil:0,fireHeat:0,fireHeatAt:0,combatRecoverUntil:0,nextEquipmentAt:now+botEquipmentDelay(profile),navX:spawn.x,navZ:spawn.z,navUntil:0,navNodeIndex:-1,lastMovedAt:now,lastSeenTargetId:'',lastSeenAt:0,lastKnownX:spawn.x,lastKnownZ:spawn.z,patrolX:spawn.x,patrolZ:spawn.z,patrolUntil:0,patrolNodeIndex:-1,previousPatrolNode:-1});
          this.combatHistory.delete(bot.id);
          this.broadcast({t:'respawn',player:publicBot(bot)});
        }
        continue;
      }
      if(!finiteNumber(bot.nextEquipmentAt,0))bot.nextEquipmentAt=now+botEquipmentDelay(profile);
      if(!Number.isFinite(Number(bot.aimYaw)))bot.aimYaw=finiteNumber(bot.yaw,0);
      if(!Number.isFinite(Number(bot.aimPitch)))bot.aimPitch=0;

      if(mode==='infection'&&now<(bot.frozenUntil||0))continue;
      if(mode==='infection')this.infection.botAir(bot,now,dt,settings);
      this.advanceBotVertical(bot,dt,settings);
      if(bot.traversal){
        bot.ads=false;bot.sprinting=false;
        const pose=traversalPose(bot.traversal,now);
        if(pose){bot.x=pose.x;bot.y=pose.y;bot.z=pose.z;if(pose.done){bot.x=bot.traversal.endX;bot.y=bot.traversal.endY;bot.z=bot.traversal.endZ;bot.traversal=null;bot.lastMovedAt=now;}else continue;}
        else bot.traversal=null;
      }

      if(bot.ladder){
        bot.ads=false;bot.sprinting=false;
        const ladder=ladderById(this.world.geometry.LADDERS,bot.ladder.id);
        if(!ladder)bot.ladder=null;
        else{
          const cp=ladderClimbPoint(ladder,.34),dir=Number(bot.ladder.climbDir)||1;bot.x=cp.x;bot.z=cp.z;bot.y=ladderClimbStep(ladder,bot.y,dir,dt);bot.moveSpeed=LADDER_CLIMB_SPEED;
          if(dir>0&&bot.y>=ladder.topY-.105){const target=ladderTopExitPoint(ladder,.34),seq=++bot.ladderSeq;bot.x=target.x;bot.y=target.y;bot.z=target.z;bot.ladder=null;bot.moveSpeed=0;bot.lastMovedAt=now;this.broadcast({t:'ladder',id:bot.id,seq,accepted:true,action:'dismount',end:'top',x:bot.x,y:bot.y,z:bot.z,ladder:null});}
          else if(dir<0&&bot.y<=ladder.bottomY+.005){const target=ladderBottomExitPoint(ladder,.34),seq=++bot.ladderSeq;bot.x=target.x;bot.y=target.y;bot.z=target.z;bot.ladder=null;bot.moveSpeed=0;bot.lastMovedAt=now;this.broadcast({t:'ladder',id:bot.id,seq,accepted:true,action:'dismount',end:'bottom',x:bot.x,y:bot.y,z:bot.z,ladder:null});}
          if(bot.ladder)continue;
        }
      }

      const closeInfectionThreat=mode==='infection'&&!bot.infected&&now-(bot.lastSeenAt||0)<2000&&Math.hypot(bot.x-bot.lastKnownX,bot.z-bot.lastKnownZ)<12;
      const botWeapon=mode==='infection'?safeWeapon(bot.primaryOwned&&!(['sniper','battleRifle'].includes(bot.primaryWeapon)&&closeInfectionThreat)?bot.primaryWeapon:'pistol'):safeBotWeapon(bot.primaryWeapon||bot.weapon);if(mode!=='infection')bot.primaryWeapon=botWeapon;bot.weapon=botWeapon;
      const weaponSettings=effectiveWeaponRules(settings,bot,botWeapon),resolvedWeapon=weaponSettings.spec;
      if(bot.reloadAt&&now>=bot.reloadAt){if(botWeapon==='shotgun'){bot.ammo.shotgun=Math.min(resolvedWeapon.mag,(bot.ammo.shotgun||0)+1);if(bot.ammo.shotgun<resolvedWeapon.mag){bot.reloadAt=now+weaponSettings.reloadMs;bot.reloadWeapon='shotgun';}else{bot.reloadAt=0;bot.reloadWeapon='';}}else{bot.ammo[botWeapon]=resolvedWeapon.mag;bot.reloadAt=0;bot.reloadWeapon='';}}
      if(now<finiteNumber(bot.flashUntil,0)){
        bot.ads=false;bot.yaw=normalizeAngle(bot.yaw+dt*(bot.flashSpin||2.2));bot.aimYaw=bot.yaw;
        const step=settings.movement.walkSpeed*.22*dt,dx=Math.sin(bot.yaw)*step,dz=Math.cos(bot.yaw)*step;
        if(!this.world.worldCollision.worldBlockedAt(bot.x+dx,bot.z+dz,bot.y,PLAYER_HEIGHT,.34)){bot.x+=dx;bot.z+=dz;bot.y=this.world.geometry.worldSupportHeight(bot.x,bot.z,bot.y);bot.lastMovedAt=now;}
        continue;
      }

      // Reuse the tick's player snapshot in modes where health cannot
      // change until the simulation processes projectiles after this pass.
      const solidActors=bot.zombie||mode==='infection'?this.solidActors(bot.id,now):[
        ...humans.map(h=>h.target),
        ...this.bots.filter(b=>b!==bot&&b.hp>0&&now>=(b.wastedUntil||0))
      ];
      let navigationDrop=false;
      const tryTraverse=(ax,az)=>{
        if(bot.boss)return false;
        const len=Math.hypot(ax,az);if(len<.2||bot.traversal||bot.ladder)return false;
        const dirX=ax/len,dirZ=az/len,ladderEntry=findLadderEntry({ladders:this.world.geometry.LADDERS,x:bot.x,y:bot.y,z:bot.z,dirX,dirZ,radius:.34,grounded:true});
        if(ladderEntry&&!this.actorBlocksAt(ladderEntry.attachX,ladderEntry.attachZ,ladderEntry.attachY,bot.x,bot.z,solidActors,PLAYER_HEIGHT)){
          const seq=++bot.ladderSeq;bot.x=ladderEntry.attachX;bot.y=ladderEntry.attachY;bot.z=ladderEntry.attachZ;bot.ladder={id:String(ladderEntry.ladderId),seq,phase:'climb',entry:ladderEntry.entry==='top'?'top':'bottom',climbDir:ladderEntry.entry==='top'?-1:1};bot.ads=false;bot.sprinting=false;this.broadcast({t:'ladder',id:bot.id,seq,accepted:true,action:'attach',x:bot.x,y:bot.y,z:bot.z,ladder:publicLadderState(bot.ladder)});return true;
        }
        const candidate=this.world.worldCollision.findTraversalCandidate({x:bot.x,y:bot.y,z:bot.z,dirX,dirZ,height:PLAYER_HEIGHT,radius:PLAYER_RADIUS,airborne:false});
        if(!candidate||candidate.endGrounded===false||this.actorBlocksAt(candidate.endX,candidate.endZ,candidate.endY,bot.x,bot.z,solidActors,PLAYER_HEIGHT))return false;
        const plan=createTraversalPlan(candidate,bot.x,bot.y,bot.z,now,++bot.traverseSeq);if(!plan)return false;
        bot.traversal=plan;bot.ads=false;bot.sprinting=false;this.broadcast({t:'traverse',id:bot.id,accepted:true,...plan});return true;
      };
      const tryMove=(ax,az,step)=>{
        const fromX=bot.x,fromZ=bot.z,bodyScale=actorScale(bot),bodyRadius=bot.boss?PLAYER_RADIUS*bodyScale:.34,strictCharge=bot.boss&&bot.bossKind==='ravager'&&bot.bossPhase==='attack';let chargeBlocked=false;
        const out=sweepHorizontalMovement({x:bot.x,y:bot.y,z:bot.z,dx:ax*step,dz:az*step,grounded:!bot.infectionAirborne&&!bot.botAirborne,arenaLimit:this.world.geometry.ARENA_LIMIT,followDrop:GROUND_FOLLOW_DROP,supportHeight:(x,z,y)=>this.world.geometry.worldSupportHeight(x,z,y,false,bodyRadius),stepUpHeight:(x,z,y,maxStep)=>this.world.geometry.worldStepUpHeight(x,z,y,maxStep,bodyRadius),maxStepHeight:MAX_STEP_HEIGHT,blockedAt:(x,z,y,fx,fz,fromY)=>{if(strictCharge&&chargeBlocked)return true;const blocked=this.world.worldCollision.worldMoveBlockedAt(x,z,y,fx,fz,PLAYER_HEIGHT*bodyScale,bodyRadius,fromY)||this.actorBlocksAt(x,z,y,fx,fz,solidActors,PLAYER_HEIGHT*bodyScale,PLAYER_RADIUS*bodyScale);if(strictCharge&&blocked)chargeBlocked=true;return blocked;}});
        if(strictCharge)bot.bossChargeBlocked=chargeBlocked;
        if(!out.grounded&&!bot.infectionAirborne&&!bot.botAirborne){if(!navigationDrop){bot.velocityX=0;bot.velocityZ=0;bot.moveSpeed=0;return false;}bot.botAirborne=true;bot.verticalVelocity=0;bot.serverGrounded=false;}
        const moved=Math.hypot(out.x-fromX,out.z-fromZ)>.005;bot.x=out.x;bot.y=out.y;bot.z=out.z;
        if(dt>1e-6){bot.velocityX=(out.x-fromX)/dt;bot.velocityZ=(out.z-fromZ)/dt;bot.moveSpeed=Math.hypot(bot.velocityX,bot.velocityZ);}else{bot.velocityX=0;bot.velocityZ=0;bot.moveSpeed=0;}
        if(moved)bot.lastMovedAt=now;return moved;
      };
      const chooseRouteNode=(goalX,goalZ)=>{
        let best=null;
        for(let nodeIndex=0;nodeIndex<flowNodes.length;nodeIndex++){
          if(nodeIndex===bot.navNodeIndex)continue;
          const node=flowNodes[nodeIndex],px=finiteNumber(node?.x,0),pz=finiteNumber(node?.z,0),py=this.world.geometry.worldSupportHeight(px,pz,bot.y),fromDist=Math.hypot(px-bot.x,pz-bot.z),goalDist=Math.hypot(goalX-px,goalZ-pz);
          if(fromDist<3||fromDist>58||this.world.worldCollision.worldBlockedAt(px,pz,py,PLAYER_HEIGHT*actorScale(bot),bot.boss?PLAYER_RADIUS*actorScale(bot):.34))continue;
          if(!this.world.serverCollision.actorHasLineOfSight({x:bot.x,y:bot.y,z:bot.z},{x:px,y:py,z:pz}))continue;
          const directGoal=Math.hypot(goalX-bot.x,goalZ-bot.z),progress=Math.max(-8,directGoal-goalDist),score=fromDist*.34+goalDist-progress*1.25+Math.random()*2.5;
          if(!best||score<best.score)best={score,nodeIndex,x:px,z:pz};
        }
        return best;
      };
      const moveToward=(goalX,goalZ,speed,stopDistance=.65,goalY=null)=>{
        const navigator=this.navigator;
        const goal=navigator.approach(bot,{x:goalX,z:goalZ,y:goalY??this.world.geometry.worldSupportHeight(goalX,goalZ,bot.y)});navigationDrop=!!goal.drop;if(navigationDrop){stopDistance=.05;bot.routePath=[];}goalX=goal.x;goalZ=goal.z;goalY=goal.y;if(goal.ladderDirX!=null){stopDistance=.1;if(Math.hypot(goalX-bot.x,goalZ-bot.z)<1.4&&tryTraverse(goal.ladderDirX,goal.ladderDirZ))return true;}
        if(Math.hypot(goalX-bot.x,goalZ-bot.z)<=stopDistance)return true;
        if(mode==='infection'&&infectionAbilityActive(bot,now)){const dx=goalX-bot.x,dz=goalZ-bot.z,d=Math.hypot(dx,dz);return d>.01&&tryMove(dx/d,dz/d,Math.min(d,speed*dt));}
        if(!navigationDrop){const detour=actorDetour(bot,{x:goalX,y:goalY,z:goalZ,stopDistance},solidActors,this.world);if(detour){bot.routePath=[];const dx=detour.x-bot.x,dz=detour.z-bot.z,d=Math.hypot(dx,dz);bot.moveFacingYaw=Math.atan2(-dx,-dz);if(d>.05)return tryMove(dx/d,dz/d,Math.min(d,speed*dt));}}
        if(bot.routePath?.length&&Math.hypot(goalX-(bot.routeGoalX||0),goalZ-(bot.routeGoalZ||0))>7)bot.routePath=[];
        if(bot.routePath?.length){while(bot.routePath.length&&Math.hypot(bot.routePath[0].x-bot.x,bot.routePath[0].z-bot.z)<.65)bot.routePath.shift();if(bot.routePath.length){const p=bot.routePath[0],dx=p.x-bot.x,dz=p.z-bot.z,d=Math.hypot(dx,dz)||1;if(tryMove(dx/d,dz/d,Math.min(d,speed*dt)))return true;}}
        if(now>=(bot.routeCheckAt||0)){
          bot.routeCheckAt=now+800;const target={x:goalX,y:goalY,z:goalZ};
          if(!this.botNavigator.clear(bot,target)){bot.routePath=this.botNavigator.route(bot,target,solidActors);bot.routeGoalX=goalX;bot.routeGoalZ=goalZ;if(bot.routePath.length){const p=bot.routePath.find(p=>Math.hypot(p.x-bot.x,p.z-bot.z)>.65);if(p){const dx=p.x-bot.x,dz=p.z-bot.z,d=Math.hypot(dx,dz)||1;if(tryMove(dx/d,dz/d,Math.min(d,speed*dt))||tryTraverse(dx/d,dz/d))return true;}}}
        }
        let targetX=goalX,targetZ=goalZ,usingNav=false;
        if(now<finiteNumber(bot.navUntil,0)&&Math.hypot(bot.navX-bot.x,bot.navZ-bot.z)>.9){targetX=bot.navX;targetZ=bot.navZ;usingNav=true;}else if(bot.navUntil){bot.navUntil=0;bot.navNodeIndex=-1;}
        let dx=targetX-bot.x,dz=targetZ-bot.z,d=Math.hypot(dx,dz);if(d<=stopDistance)return true;
        const effectiveSpeed=bot.ads?speed*Math.max(.5,Math.min(1.25,finiteNumber(resolvedWeapon.adsMoveSpeedScale,1))):speed,ux=dx/d,uz=dz/d,step=Math.min(Math.max(0,d-stopDistance),effectiveSpeed*dt);bot.moveFacingYaw=Math.atan2(-dx,-dz);bot.sprinting=effectiveSpeed>settings.movement.walkSpeed*1.08&&!bot.ads;
        if(tryMove(ux,uz,step)||tryTraverse(ux,uz))return true;
        const side=bot.strafeDir||1,sx=-uz*side,sz=ux*side;if(tryMove(sx,sz,step*.76))return true;if(tryMove(-sx,-sz,step*.76)){bot.strafeDir=-side;return true;}
        if(usingNav){bot.navUntil=0;bot.navNodeIndex=-1;}
        const route=chooseRouteNode(goalX,goalZ);if(route){bot.navX=route.x;bot.navZ=route.z;bot.navUntil=now+2300;bot.navNodeIndex=route.nodeIndex;dx=route.x-bot.x;dz=route.z-bot.z;d=Math.hypot(dx,dz);if(d>.2){const rx=dx/d,rz=dz/d;bot.moveFacingYaw=Math.atan2(-dx,-dz);if(tryMove(rx,rz,Math.min(d,effectiveSpeed*dt))||tryTraverse(rx,rz))return true;}}
        return false;
      };

      if(mode==='infection'){
        const knock=advanceKnockback(bot.knockVelocityX||0,bot.knockVelocityZ||0,dt),d=Math.hypot(knock.dx,knock.dz);
        if(d>.001)tryMove(knock.dx/d,knock.dz/d,d);bot.knockVelocityX=knock.xVelocity;bot.knockVelocityZ=knock.zVelocity;
        if(now<(bot.frozenUntil||0))continue;
        if(meta.match.infectionPhase==='buy'){const goal=this.infection.botHold(bot,now);moveToward(goal.x,goal.z,settings.movement.runSpeed*.8,2);continue;}
      }
      if(bot.zombie){
        bot.ads=false;bot.reloadAt=0;bot.reloadWeapon='';
        const targetEntry=humans.filter(({target})=>target.hp>0).sort((a,b)=>Math.hypot(a.target.x-bot.x,a.target.z-bot.z)-Math.hypot(b.target.x-bot.x,b.target.z-bot.z))[0];
        if(!targetEntry){bot.telegraphUntil=0;if(bot.boss){bot.bossPhase='chase';bot.weakpointUntil=0;bot.bossPhaseEndsAt=0;}continue;}
        // Refresh attachment: an earlier zombie may already have hit this player.
        const target=targetEntry.socket.deserializeAttachment()||{};if(target.hp<=0)continue;
        if(bot.boss){this.stepBossAttack(bot,humans,now,dt,settings,meta,moveToward,tryMove);continue;}
        const rules=zombieWaveSpec(meta.match.wave),dx=target.x-bot.x,dz=target.z-bot.z,d=Math.hypot(dx,dz);
        bot.yaw=Math.atan2(-dx,-dz);bot.aimYaw=bot.yaw;bot.aimPitch=0;
        const visible=this.world.serverCollision.actorHasLineOfSight(bot,target);
        if(visible)bot.navUntil=0;
        if(d>rules.reach*.75||!visible||Math.abs(target.y-bot.y)>1.25)moveToward(target.x,target.z,rules.speed,.65);
        if(d<=rules.reach&&Math.abs(target.y-bot.y)<=1.25&&visible&&now>=finiteNumber(bot.nextMeleeAt,0)){
          bot.nextMeleeAt=now+rules.attackMs;bot.attackAt=now;
          this.damageHuman(targetEntry.socket,target,bot.id,rules.damage,'zombie',{x:dx/(d||1)*1.4,z:dz/(d||1)*1.4,y:0},now,'',settings,{distance:d,source:{x:bot.x,y:bot.y+1,z:bot.z}});
        }
        continue;
      }
      const targetCandidates=[];
      const consider=(kind,target,socket=null)=>{
        if(!target||target.hp<=0||combatantsAreFriendly(mode,bot.id,bot.team,target.id||target.clientId,target.team)||target.id===bot.id||target.clientId===bot.id)return;
        const tx=finiteNumber(target.x,0),tz=finiteNumber(target.z,0),dx=tx-bot.x,dz=tz-bot.z,d2=dx*dx+dz*dz,id=String(target.clientId||target.id||'');targetCandidates.push({kind,target,socket,id,dx,dz,d2,botX:bot.x,botZ:bot.z,visible:mode!=='infection'||(d2<85*85&&(-Math.sin(bot.yaw)*dx-Math.cos(bot.yaw)*dz)/Math.max(.01,Math.sqrt(d2))>-.25)});
      };
      for(const h of humans)consider('human',h.target,h.socket);
      for(const other of this.bots){if(other===bot||other.hp<=0||now<(other.wastedUntil||0))continue;consider('bot',other,null);}
      const nearest=chooseVisibleBotTarget(targetCandidates,bot.targetId,bot.targetLockUntil,now,item=>this.actorLineOfSight(bot,item.target,now));
      if(mode==='infection'&&!bot.infected){
        const entry={actor:bot,socket:null};
        if(nearest&&nearest.d2<18*18&&nearest.d2>3*3){bot.aimYaw=Math.atan2(-nearest.dx,-nearest.dz);bot.aimPitch=.05;this.infection.action(entry,'frost',now);}
      }
      if(mode==='infection'&&!nearest){
        if(bot.infected){const goal=this.infection.botSearch(bot,now),movement=roleMovement(settings.movement,mode,bot,now);moveToward(goal.x,goal.z,movement.runSpeed*profile.moveRun,1.4,goal.y);bot.yaw=botApproachAngle(bot.yaw,bot.moveFacingYaw??Math.atan2(-(goal.x-bot.x),-(goal.z-bot.z)),2.5*dt);this.infection.claw({actor:bot,socket:null},now);}
        else{const goal=this.infection.botHold(bot,now);moveToward(goal.x,goal.z,settings.movement.walkSpeed*.8,2);if((bot.ammo[botWeapon]||0)<resolvedWeapon.mag*.6&&!bot.reloadAt&&this.infection.botCover(bot,now))startReload(bot,botWeapon,weaponSettings);if(bot.infectionGear?.barricade)this.infection.field.build({actor:bot,socket:null},now);bot.yaw=normalizeAngle(bot.yaw+dt*.5);}
        continue;
      }


      if(!nearest){
        bot.ads=false;
        const memoryActive=bot.lastSeenAt&&now-bot.lastSeenAt<=BOT_TARGET_MEMORY_MS;
        if(!memoryActive){bot.targetId='';bot.reactionReadyAt=0;bot.burstShotsLeft=0;if(!bot.infected&&(bot.ammo[botWeapon]||0)<resolvedWeapon.mag*.42&&!bot.reloadAt)startReload(bot,botWeapon,weaponSettings);}
        const patrolSpeed=settings.movement.walkSpeed*.68*profile.moveWalk;
        if(memoryActive)bot.patrolUntil=0;
        const remaining=Math.hypot(bot.patrolX-bot.x,bot.patrolZ-bot.z);
        if(remaining<bot.patrolBest-.5){bot.patrolBest=remaining;bot.patrolProgressAt=now;}
        const stalled=now-bot.patrolProgressAt>=BOT_PATROL_STALL_MS;
        if(!memoryActive&&(now>=finiteNumber(bot.patrolUntil,0)||remaining<1.2||stalled)){
          let picked=false,bestNode=null;
          // Spread idle teammates over different destinations. A bot with a
          // target or an expired patrol no longer reserves its previous node.
          const taken=new Set();
          if(matchUsesTeams(mode))for(const peer of this.bots){
            if(peer!==bot&&peer.team===bot.team&&peer.hp>0&&!peer.targetId&&
               peer.patrolUntil>now&&peer.patrolNodeIndex>=0)taken.add(peer.patrolNodeIndex);
          }
          for(let nodeIndex=0;nodeIndex<flowNodes.length;nodeIndex++){
            if(nodeIndex===bot.patrolNodeIndex||taken.has(nodeIndex))continue;
            const node=flowNodes[nodeIndex],px=node.x,pz=node.z,py=this.world.geometry.worldSupportHeight(px,pz,bot.y),distance=Math.hypot(px-bot.x,pz-bot.z);
            if(distance<11||distance>62||this.world.worldCollision.worldBlockedAt(px,pz,py,PLAYER_HEIGHT*actorScale(bot),bot.boss?PLAYER_RADIUS*actorScale(bot):.34))continue;
            if(!this.world.serverCollision.actorHasLineOfSight(bot,{x:px,y:py,z:pz}))continue;
            // Vary the next leg and discourage immediate A-B-A loops.
            const score=Math.abs(distance-34)+Math.random()*24+(nodeIndex===bot.previousPatrolNode?30:0);if(!bestNode||score<bestNode.score)bestNode={score,nodeIndex,px,pz};
          }
          bot.previousPatrolNode=bot.patrolNodeIndex;
          if(bestNode){bot.patrolX=bestNode.px;bot.patrolZ=bestNode.pz;bot.patrolNodeIndex=bestNode.nodeIndex;picked=true;}
          for(let attempt=0;attempt<8&&!picked;attempt++){
            const angle=Math.random()*Math.PI*2,distance=12+Math.random()*26,px=clamp(bot.x+Math.cos(angle)*distance,-this.world.geometry.ARENA_LIMIT+2,this.world.geometry.ARENA_LIMIT-2),pz=clamp(bot.z+Math.sin(angle)*distance,-this.world.geometry.ARENA_LIMIT+2,this.world.geometry.ARENA_LIMIT-2),py=this.world.geometry.worldSupportHeight(px,pz,bot.y);
            if(!this.world.worldCollision.worldBlockedAt(px,pz,py,PLAYER_HEIGHT*actorScale(bot),bot.boss?PLAYER_RADIUS*actorScale(bot):.34)){bot.patrolX=px;bot.patrolZ=pz;bot.patrolNodeIndex=-1;picked=true;}
          }
          if(!picked)bot.patrolNodeIndex=-1;
          // Allow enough time to walk the leg and detour. A blocked route
          // still expires promptly even if the destination is far away.
          bot.patrolBest=Math.hypot(bot.patrolX-bot.x,bot.patrolZ-bot.z);
          bot.patrolProgressAt=now;
          bot.patrolUntil=now+Math.min(BOT_PATROL_MAX_MS,1500+1250*bot.patrolBest/Math.max(.1,patrolSpeed));
        }
        const goalX=memoryActive?finiteNumber(bot.lastKnownX,bot.x):finiteNumber(bot.patrolX,bot.x),goalZ=memoryActive?finiteNumber(bot.lastKnownZ,bot.z):finiteNumber(bot.patrolZ,bot.z),distance=Math.hypot(goalX-bot.x,goalZ-bot.z),speed=memoryActive?settings.movement.runSpeed*.72*profile.moveWalk:patrolSpeed;
        if(distance>.65)moveToward(goalX,goalZ,speed,.65);else if(memoryActive){bot.lastSeenAt=0;bot.lastSeenTargetId='';bot.targetId='';}
        // Route and detour steps can turn without changing the final goal.
        if(bot.moveSpeed>.1)bot.moveFacingYaw=Math.atan2(-bot.velocityX,-bot.velocityZ);
        const desiredBody=Number.isFinite(Number(bot.moveFacingYaw))?bot.moveFacingYaw:bot.yaw;bot.yaw=botApproachAngle(bot.yaw,desiredBody,Math.PI*2.2*dt);bot.aimYaw=botApproachAngle(bot.aimYaw,bot.yaw,Math.PI*1.8*dt);bot.aimPitch=botApproachValue(bot.aimPitch,0,1.7*dt);
        continue;
      }

      const target=nearest.target,d=Math.sqrt(nearest.d2)||.001,role=botWeaponRole(botWeapon,profile),ux=nearest.dx/d,uz=nearest.dz/d;
      trackBotTarget(bot,target,now,profile);if(mode==='infection'){bot.lastKnownY=target.y;if(now>=(bot.nextTeamPingAt||0)){bot.nextTeamPingAt=now+9000;this.infection.field.ping({actor:bot,socket:null},now,target);}}
      if(mode==='infection'&&bot.infected){this.infection.botAct(bot,target,now,moveToward,settings,profile,dt);continue;}

      if(mode==='infection'&&d<10){moveToward(bot.x-ux*6,bot.z-uz*6,settings.movement.walkSpeed*profile.moveWalk,.5);}
      else if(d>role.preferred*1.12&&mode!=='infection'){const speed=d>16?settings.movement.runSpeed*profile.moveRun:settings.movement.walkSpeed*profile.moveWalk;moveToward(target.x,target.z,speed,role.preferred);}
      else if(role.retreatBelow&&d<role.retreatBelow){moveToward(bot.x-ux*6,bot.z-uz*6,settings.movement.walkSpeed*profile.moveWalk,.5);}
      else if(profile.strafe>0&&d<=role.engage){
        if(!bot.strafeUntil||now>=bot.strafeUntil){bot.strafeDir=Math.random()<.5?-1:1;bot.strafeUntil=now+650+Math.random()*850;}
        const sx=-uz*(bot.strafeDir||1),sz=ux*(bot.strafeDir||1),step=settings.movement.walkSpeed*profile.strafe*dt;bot.moveFacingYaw=Math.atan2(-nearest.dx,-nearest.dz);
        if(!tryMove(sx,sz,step)){bot.strafeDir=-(bot.strafeDir||1);tryMove(-sx,-sz,step);}
      }

      const wantsAds=now>=finiteNumber(bot.reactionReadyAt,0)&&d>=role.adsMin&&d<=role.engage&&!bot.sprinting&&!bot.reloadAt;bot.ads=!!wantsAds;
      const aimError=aimBotAtTarget(bot,target,now,dt,profile,PLAYER_HEIGHT,eyeY(target)-target.y);
      const bodyTarget=mode==='infection'||bot.ads?bot.aimYaw:(Number.isFinite(Number(bot.moveFacingYaw))?bot.moveFacingYaw:bot.aimYaw);bot.yaw=botApproachAngle(bot.yaw,bodyTarget,Math.PI*2.8*dt);

      const liveAllies=!gameModeSpec(mode).teamBased?[]:[...humans.map(({target})=>target),...this.bots].filter(actor=>actor&&actor!==bot&&actor.hp>0&&normalizeTeam(actor.team)===normalizeTeam(bot.team));
      if(!bot.traversal&&!bot.ladder&&now>=finiteNumber(bot.nextEquipmentAt,0)&&now>=finiteNumber(bot.reactionReadyAt,0)&&!bot.reloadAt&&now>=finiteNumber(bot.combatRecoverUntil,0)){
        let kind='';if((bot.equipment?.[bot.lethal]||0)>0&&d>=9&&d<=23)kind=bot.lethal;else if((bot.equipment?.[bot.tactical]||0)>0&&d>=8&&d<=20)kind=bot.tactical;
        if(kind){
          const explosive=kind==='frag'||kind==='sticky',dangerRadius=explosive?8:5,targetX=kind==='smoke'&&bot.hp<55?(bot.x+target.x)*.5:finiteNumber(target.x,bot.x),targetZ=kind==='smoke'&&bot.hp<55?(bot.z+target.z)*.5:finiteNumber(target.z,bot.z),friendlyNear=liveAllies.some(actor=>Math.hypot(finiteNumber(actor.x)-targetX,finiteNumber(actor.z)-targetZ)<dangerRadius);
          if(!friendlyNear){const throwYaw=Math.atan2(-(targetX-bot.x),-(targetZ-bot.z)),throwPitch=clamp((d-12)*.006,-.02,.08),throwVelocity=tacticalThrowVelocity(throwYaw,throwPitch,TACTICAL_THROW_SPEED,TACTICAL_THROW_LOFT),id=`b${String(bot.id).replace(/[^a-z0-9]/gi,'').slice(-8)}${Math.floor(now%1e8).toString(36)}`.slice(0,24),g={id,kind,ownerId:bot.id,ownerTeam:normalizeTeam(bot.team),radius:equipmentCollisionRadius(kind),x:bot.x+throwVelocity.fx*.82,y:bot.y+PLAYER_HEIGHT-.22,z:bot.z+throwVelocity.fz*.82,vx:throwVelocity.vx,vy:throwVelocity.vy,vz:throwVelocity.vz,born:now,lastAt:now,fuseAt:now+(kind==='sticky'?1850:kind==='frag'?2300:kind==='smoke'?1300:1650),stuck:false,rolling:false,lastBroadcast:now};this.throwables.set(id,g);bot.equipment[kind]=Math.max(0,(bot.equipment[kind]||0)-1);bot.spawnProtectedUntil=0;bot.combatRecoverUntil=now+EQUIPMENT_WEAPON_RECOVER_MS;bot.nextEquipmentAt=now+botEquipmentDelay(profile);bot.ads=false;this.broadcast({t:'throwable',...g,at:now});}
          else bot.nextEquipmentAt=now+1200;
        }else bot.nextEquipmentAt=now+1000;
      }

      const tolerance=botAimToleranceRadians(profile,bot.ads),automatic=!!resolvedWeapon.automatic;
      const reloadAllowsFire=!bot.reloadAt||(botWeapon==='shotgun'&&(bot.ammo.shotgun||0)>0);
      if((mode!=='infection'||now>=(bot.infectionReadyAt||0))&&!bot.traversal&&!bot.ladder&&d<=role.engage&&reloadAllowsFire&&now>=finiteNumber(bot.reactionReadyAt,0)&&now>=finiteNumber(bot.combatRecoverUntil,0)&&aimError<=tolerance&&(!['sniper','battleRifle'].includes(botWeapon)||bot.ads)&&now>=finiteNumber(bot.nextShotAt,0)&&now>=finiteNumber(bot.burstPauseUntil,0)){
        if((bot.ammo[botWeapon]||0)<=0){startReload(bot,botWeapon,weaponSettings);continue;}if(botWeapon==='shotgun'&&bot.reloadAt){bot.reloadAt=0;bot.reloadWeapon='';}
        if(automatic&&finiteNumber(bot.burstShotsLeft,0)<=0)bot.burstShotsLeft=botBurstSize(profile,d,botWeapon);
        bot.spawnProtectedUntil=0;bot.nextShotAt=now+Math.max(70,weaponSettings.cooldownMs*Math.max(1,profile.fireScale)+(automatic?0:Math.random()*55));bot.ammo[botWeapon]-=1;if(bot.ammo[botWeapon]===0)startReload(bot,botWeapon,weaponSettings);
        const elapsedHeat=Math.max(0,now-finiteNumber(bot.fireHeatAt,now)),preShotHeat=weaponHeatAfterDelay(botWeapon,bot.fireHeat,elapsedHeat);bot.fireHeatAt=now;bot.fireHeat=weaponHeatAfterShot(botWeapon,preShotHeat);
        const adsAmount=bot.ads?1:0,weaponSpread=weaponSpreadRadians(botWeapon,bot.moveSpeed,settings.movement.runSpeed,adsAmount,false,false,preShotHeat,false,{}),skillSpread=botAimNoiseRadians(profile,bot.ads)*.18,pellets=Math.max(1,Math.floor(resolvedWeapon.pellets||1)),shotgunPattern=botWeapon==='shotgun'||botWeapon==='semiShotgun',baseYaw=normalizeAngle(bot.aimYaw+(Math.random()-.5)*skillSpread),basePitch=clamp(bot.aimPitch+(Math.random()-.5)*skillSpread*.65,-1.2,1.2),patternRotation=Math.random()*Math.PI*2;
        for(let pellet=0;pellet<pellets;pellet++){
          let shotYaw=baseYaw,shotPitch=basePitch;if(shotgunPattern){const a=shotgunPelletAngles(baseYaw,basePitch,weaponSpread,pellet,pellets,patternRotation);shotYaw=a.yaw;shotPitch=a.pitch;}else if(weaponSpread>0){const a=spreadShotAngles(baseYaw,basePitch,weaponSpread);shotYaw=a.yaw;shotPitch=a.pitch;}
          const launch=shotLaunchPose(bot,shotYaw,shotPitch,false,botWeapon,this.world.serverCollision.segmentFirstWorldHitT,resolvedWeapon.projectileRadius),centerScale=pellet===0?Math.max(1,finiteNumber(resolvedWeapon.centerPelletDamageScale,1)):1;
          this.spawnBullet({mod:settings.mod,ownerId:bot.id,ownerTeam:normalizeTeam(bot.team),damage:weaponSettings.damage*centerScale,weapon:botWeapon,lifetimeMs:resolvedWeapon.lifetimeMs,x:launch.x,y:launch.y,z:launch.z,vx:launch.dx*weaponSettings.speed,vy:launch.dy*weaponSettings.speed,vz:launch.dz*weaponSettings.speed,now,consumeAmmo:pellet===0});
        }
        bot.aimPitch=clamp(bot.aimPitch+finiteNumber(resolvedWeapon.recoilPitch,0)*(.55+Math.random()*.32),-1.2,1.2);bot.aimYaw=normalizeAngle(bot.aimYaw+(Math.random()-.5)*finiteNumber(resolvedWeapon.recoilYaw,0)*1.25);
        if(automatic){bot.burstShotsLeft=Math.max(0,Math.floor(finiteNumber(bot.burstShotsLeft,1))-1);if(bot.burstShotsLeft<=0)bot.burstPauseUntil=now+botBurstPause(profile);}
      }
    }
    for(const bot of this.bots||[])this.recordCombatPose(bot,now);
  }


  smokeBlocksSegment(a,b,now){
    for(const cloud of this.smokeClouds.values()){
      if(now>=cloud.expiresAt)continue;
      const grow=clamp((now-finiteNumber(cloud.bornAt,now))/SMOKE_GROW_MS,0,1),visibleScale=SMOKE_START_SCALE+(1-SMOKE_START_SCALE)*grow,effectiveRadius=cloud.radius*visibleScale*SMOKE_LOS_RADIUS_SCALE;
      const ax=finiteNumber(a.x,0),ay=finiteNumber(a.y,0)+1.05,az=finiteNumber(a.z,0),bx=finiteNumber(b.x,0),by=finiteNumber(b.y,0)+1.05,bz=finiteNumber(b.z,0),vx=bx-ax,vy=by-ay,vz=bz-az,wx=cloud.x-ax,wy=cloud.y-ay,wz=cloud.z-az,len2=vx*vx+vy*vy+vz*vz||1,t=clamp((wx*vx+wy*vy+wz*vz)/len2,0,1),dx=ax+vx*t-cloud.x,dy=ay+vy*t-cloud.y,dz=az+vz*t-cloud.z;if(Math.hypot(dx,dy,dz)<=effectiveRadius)return true;
    }return false;
  }
  actorLineOfSight(a,b,now){return this.world.serverCollision.actorHasLineOfSight(a,b)&&!this.smokeBlocksSegment(a,b,now);}

  stepThrowables(now,settings){
    for(const [id,cloud] of this.smokeClouds)if(now>=cloud.expiresAt)this.smokeClouds.delete(id);
    for(const [id,g] of this.throwables){
      if(g.stuckTo){const a=this.findActorState(g.stuckTo);if(a){g.x=a.x;g.y=a.y+1.0;g.z=a.z;}else g.stuckTo='';}
      if(!g.stuck){
        // Tactical physics stay intentionally lightweight: the server owns the
        // path, collision and fuse, while flashbangs retain believable carry,
        // bounce and ground roll. Stickies remain sticky on first contact.
        const integrationStart=g.lastAt,integrationEnd=Math.min(now,g.fuseAt),elapsed=Math.max(0,(integrationEnd-integrationStart)/1000);g.lastAt=integrationEnd;const steps=Math.max(1,Math.ceil(elapsed/.012)),st=elapsed/steps;
        for(let i=0;i<steps&&!g.stuck;i++){
          const stepAt=integrationStart+(i+1)*st*1000,px=g.x,py=g.y,pz=g.z;
          if(g.kind!=='sticky'&&g.rolling){
            const nx=px+g.vx*st,nz=pz+g.vz*st,ny=this.world.geometry.terrainHeight(nx,nz)+Math.max(.08,g.radius||.10);
            const actorHit=this.findThrowableActorHit(g,px,py,pz,nx,ny,nz,stepAt),worldT=this.world.serverCollision.segmentFirstWorldHitT(px,py,pz,nx,ny,nz,g.radius);
            if(actorHit&&(worldT==null||actorHit.t<worldT-.0001)){this.resolveThrowableActorHit(g,actorHit,px,py,pz,nx,ny,nz,stepAt);continue;}
            const hitObj=this.world.serverCollision.segmentHitsObstacle(px,py,pz,nx,ny,nz,g.radius);
            if(hitObj){
              const hitX=this.world.serverCollision.segmentHitsObstacle(px,py,pz,nx,py,pz,g.radius),hitZ=this.world.serverCollision.segmentHitsObstacle(px,py,pz,px,py,nz,g.radius),ambiguous=!hitX&&!hitZ;
              if(hitX||ambiguous)g.vx=-g.vx*.34;
              if(hitZ||ambiguous)g.vz=-g.vz*.34;
              g.vx*=.82;g.vz*=.82;
              this.broadcast({t:'throwableImpact',id:g.id,kind:g.kind,x:g.x,y:g.y,z:g.z,vx:g.vx,vy:0,vz:g.vz,stuck:false,rolling:true,at:now});
            }else{g.x=nx;g.y=ny;g.z=nz;}
            const groundFriction=Math.exp(-4.15*st);g.vx*=groundFriction;g.vz*=groundFriction;g.vy=0;
            if(Math.hypot(g.vx,g.vz)<.18){g.vx=g.vz=0;g.rolling=false;g.stuck=true;}
            continue;
          }

          g.vy-=modGravity(TACTICAL_GRAVITY,settings)*st;
          const nx=px+g.vx*st,ny=py+g.vy*st,nz=pz+g.vz*st;
          const actorHit=this.findThrowableActorHit(g,px,py,pz,nx,ny,nz,stepAt),worldT=this.world.serverCollision.segmentFirstWorldHitT(px,py,pz,nx,ny,nz,g.radius);
          if(actorHit&&(worldT==null||actorHit.t<worldT-.0001)){this.resolveThrowableActorHit(g,actorHit,px,py,pz,nx,ny,nz,stepAt);continue;}
          g.x=nx;g.y=ny;g.z=nz;
          const groundY=this.world.geometry.terrainHeight(nx,nz)+Math.max(.08,g.radius||.10),hitGround=ny<=groundY,hitObj=!hitGround&&this.world.serverCollision.segmentHitsObstacle(px,py,pz,nx,ny,nz,g.radius);
          if(!hitGround&&!hitObj)continue;

          if(g.kind==='sticky'){
            g.x=px;g.y=Math.max(py,this.world.geometry.terrainHeight(px,pz)+Math.max(.08,g.radius||.10));g.z=pz;g.vx=g.vy=g.vz=0;g.stuck=true;g.rolling=false;
          }else if(hitGround){
            // Preserve horizontal direction on a ground contact. High-energy
            // impacts bounce; low-energy impacts transition naturally to roll.
            const impact=Math.abs(g.vy),horizontal=Math.hypot(g.vx,g.vz);
            g.x=nx;g.y=this.world.geometry.terrainHeight(nx,nz)+Math.max(.08,g.radius||.10);g.z=nz;g.vx*=.76;g.vz*=.76;
            if(impact>2.15){g.vy=impact*.29;g.rolling=false;}
            else{g.vy=0;g.rolling=horizontal>.24;if(!g.rolling){g.vx=g.vz=0;g.stuck=true;}}
          }else{
            // Reflect only the component that met a wall/solid rather than
            // reversing the entire throw direction on every contact.
            g.x=px;g.y=py;g.z=pz;
            const hitX=this.world.serverCollision.segmentHitsObstacle(px,py,pz,nx,ny,pz,g.radius),hitZ=this.world.serverCollision.segmentHitsObstacle(px,py,pz,px,ny,nz,g.radius),ambiguous=!hitX&&!hitZ;
            if(hitX||ambiguous)g.vx=-g.vx*.38;
            if(hitZ||ambiguous)g.vz=-g.vz*.38;
            g.vy*=.58;
            if(Math.abs(g.vy)<.55&&Math.hypot(g.vx,g.vz)<.35){g.vx=g.vy=g.vz=0;g.stuck=true;g.rolling=false;}
          }
          this.broadcast({t:'throwableImpact',id:g.id,kind:g.kind,x:g.x,y:g.y,z:g.z,vx:g.vx,vy:g.vy,vz:g.vz,stuck:g.stuck,rolling:!!g.rolling,at:now});
        }
      }
      if(now-g.lastBroadcast>=THROWABLE_BROADCAST_MS){g.lastBroadcast=now;this.broadcast({t:'throwableState',id:g.id,x:g.x,y:g.y,z:g.z,vx:g.vx,vy:g.vy,vz:g.vz,stuck:g.stuck,rolling:!!g.rolling,at:now});}
      if(now>=g.fuseAt){if(g.kind==='flash')this.detonateFlash(g,now);else if(g.kind==='smoke')this.detonateSmoke(g,now);else this.explodeThrowable(g,now,settings);this.throwables.delete(id);this.broadcast({t:'throwableEnd',id:g.id});}
    }
  }
  findActorState(id){for(const socket of this.ctx.getWebSockets()){const p=socket.deserializeAttachment()||{};if(p.clientId===id&&!p.replaced)return p;}return this.bots.find(b=>b.id===id)||null;}
  findThrowableActorHit(g,x1,y1,z1,x2,y2,z2,at){
    let best=null;
    const consider=(actor,id,team)=>{
      if(!id||actor?.hp<=0)return;
      // Ignore the thrower only while the equipment is leaving the hand/body.
      // It may collide with the owner normally if it bounces back later.
      if(id===g.ownerId&&at-g.born<260)return;
      if(id===g.lastActorHitId&&at-g.lastActorHitAt<85)return;
      const hit=this.world.serverCollision.projectileSegmentHitZone(actor,x1,y1,z1,x2,y2,z2,g.radius);
      if(hit&&(best==null||hit.t<best.t))best={actor,id,team,t:hit.t};
    };
    for(const socket of this.ctx.getWebSockets()){const p=socket.deserializeAttachment()||{};if(!p.clientId||p.replaced)continue;consider(p,p.clientId,p.team);}
    for(const b of this.bots)consider(b,b.id,b.team);
    return best;
  }
  resolveThrowableActorHit(g,hit,x1,y1,z1,x2,y2,z2,at){
    const t=clamp(finiteNumber(hit?.t,0),0,1),cx=x1+(x2-x1)*t,cy=y1+(y2-y1)*t,cz=z1+(z2-z1)*t;
    const friendly=combatantsAreFriendly(matchMode(this.metaCache?.match),g.ownerId,g.ownerTeam,hit.id,hit.team);
    if(g.kind==='sticky'&&hit.id!==g.ownerId&&!friendly){
      g.stuck=true;g.stuckTo=hit.id;g.x=hit.actor.x;g.y=hit.actor.y+1.0;g.z=hit.actor.z;g.vx=g.vy=g.vz=0;g.rolling=false;
    }else{
      const centerY=finiteNumber(hit.actor?.y,0)+(hit.actor?.crouched?CROUCH_HEIGHT*.52:PLAYER_HEIGHT*.52);
      let nx=cx-finiteNumber(hit.actor?.x,0),ny=cy-centerY,nz=cz-finiteNumber(hit.actor?.z,0),nl=Math.hypot(nx,ny,nz);
      if(nl<.001){const vl=Math.hypot(g.vx,g.vy,g.vz)||1;nx=-g.vx/vl;ny=-g.vy/vl;nz=-g.vz/vl;nl=1;}else{nx/=nl;ny/=nl;nz/=nl;}
      const dot=g.vx*nx+g.vy*ny+g.vz*nz,restitution=.34;
      if(dot<0){g.vx-=(1+restitution)*dot*nx;g.vy-=(1+restitution)*dot*ny;g.vz-=(1+restitution)*dot*nz;}
      g.vx*=.76;g.vy*=.76;g.vz*=.76;g.x=cx+nx*.07;g.y=cy+ny*.07;g.z=cz+nz*.07;g.rolling=false;
    }
    g.lastActorHitId=hit.id;g.lastActorHitAt=at;
    this.broadcast({t:'throwableImpact',id:g.id,kind:g.kind,x:g.x,y:g.y,z:g.z,vx:g.vx,vy:g.vy,vz:g.vz,stuck:g.stuck,rolling:!!g.rolling,at});
  }
  detonateFlash(g,now){
    const radius=FLASH_RADIUS;this.broadcast({t:'flashDetonate',id:g.id,x:g.x,y:g.y,z:g.z,radius,at:now});
    for(const socket of this.ctx.getWebSockets()){
      const p=socket.deserializeAttachment()||{};if(!p.clientId||p.replaced||p.hp<=0)continue;
      const ex=p.x,ey=p.y+PLAYER_HEIGHT*.75,ez=p.z,dx=g.x-ex,dy=g.y-ey,dz=g.z-ez,dist=Math.hypot(dx,dy,dz);if(dist>radius)continue;
      if(!this.world.serverCollision.blastHasLineOfSight(g.x,g.y,g.z,ex,ey,ez))continue;
      const cp=Math.cos(p.pitch||0),fx=-Math.sin(p.yaw||0)*cp,fy=Math.sin(p.pitch||0),fz=-Math.cos(p.yaw||0)*cp,n=dist||1,dot=(fx*dx+fy*dy+fz*dz)/n,front=.12+.88*Math.max(0,(dot+1)/2),power=clamp((1-dist/radius)*front,0,1);if(power<.035)continue;
      const durationMs=Math.round(650+power*2850),existingPower=activeFlashPower(p,now);
      if(power>=existingPower){p.flashPower=power;p.flashDurationMs=durationMs;p.flashUntil=now+durationMs;}
      else p.flashUntil=Math.max(finiteNumber(p.flashUntil,0),now+durationMs);
      p.ads=false;socket.serializeAttachment(p);
      sendJson(socket,{t:'flashEffect',power,durationMs});
    }
    for(const b of this.bots){if(b.hp<=0)continue;const dx=b.x-g.x,dy=b.y+1.05-g.y,dz=b.z-g.z,dist=Math.hypot(dx,dy,dz);if(dist>radius||!this.world.serverCollision.blastHasLineOfSight(g.x,g.y,g.z,b.x,b.y+1.05,b.z))continue;const power=clamp(1-dist/radius,0,1);if(power<.05)continue;b.flashUntil=Math.max(finiteNumber(b.flashUntil,0),now+550+power*2600);b.flashSpin=(Math.random()<.5?-1:1)*(1.5+Math.random()*2.5);}
  }
  detonateSmoke(g,now){
    const cloud={id:g.id,x:g.x,y:g.y+.65,z:g.z,radius:SMOKE_RADIUS,bornAt:now,expiresAt:now+SMOKE_DURATION_MS};this.smokeClouds.set(g.id,cloud);this.broadcast({t:'smokeDetonate',...cloud});
  }
  blastDamage(maxDamage,distance,radius,edgeScale=.18,innerScale=.30){
    const max=Math.max(1,finiteNumber(maxDamage,1)),r=Math.max(.1,finiteNumber(radius,.1)),d=Math.max(0,finiteNumber(distance,0));
    if(d>=r)return Math.max(1,Math.round(max*Math.max(.05,edgeScale)));
    const inner=r*Math.max(0,Math.min(.8,innerScale));if(d<=inner)return Math.round(max);
    const t=clamp((d-inner)/Math.max(.001,r-inner),0,1),scale=1-(1-Math.max(.05,edgeScale))*t;
    return Math.max(1,Math.round(max*scale));
  }

  explodeThrowable(g,now,settings){
    const frag=g.kind==='frag',radius=frag?FRAG_RADIUS:STICKY_RADIUS,maxDamage=frag?FRAG_MAX_DAMAGE:STICKY_MAX_DAMAGE,weapon=frag?'frag':'sticky';
    for(const socket of this.ctx.getWebSockets()){
      const p=socket.deserializeAttachment()||{};if(!p.clientId||p.replaced||p.hp<=0)continue;const self=p.clientId===g.ownerId;if(!self&&combatantsAreFriendly(matchMode(this.metaCache?.match),g.ownerId,g.ownerTeam,p.clientId,p.team))continue;
      const dx=p.x-g.x,dz=p.z-g.z,d=Math.hypot(dx,p.y+1-g.y,dz);if(d>radius||!this.world.serverCollision.blastHasLineOfSight(g.x,g.y,g.z,p.x,p.y+1,p.z))continue;
      let damage=this.blastDamage(maxDamage,d,radius,frag?.20:.18,frag?.30:.32);if(self)damage=Math.round(damage*(frag?.68:.72));const n=Math.hypot(dx,dz)||1,force=.28+.72*Math.sqrt(clamp(damage/maxDamage,0,1));this.damageHuman(socket,p,g.ownerId,damage,weapon,{x:dx/n*5.4*force,z:dz/n*5.4*force,y:1.1+2.4*force},now,g.id,settings,{distance:d,blast:true,source:{x:g.x,y:g.y,z:g.z},sourceTeam:g.ownerTeam,infectionSource:false});
    }
    for(const b of this.bots){if(b.hp<=0||b.id===g.ownerId||combatantsAreFriendly(matchMode(this.metaCache?.match),g.ownerId,g.ownerTeam,b.id,b.team))continue;const dx=b.x-g.x,dz=b.z-g.z,d=Math.hypot(dx,b.y+1-g.y,dz);if(d>radius||!this.world.serverCollision.blastHasLineOfSight(g.x,g.y,g.z,b.x,b.y+1,b.z))continue;const damage=this.blastDamage(maxDamage,d,radius,frag?.20:.18,frag?.30:.32),n=Math.hypot(dx,dz)||1,force=.28+.72*Math.sqrt(clamp(damage/maxDamage,0,1));this.damageBot(b,g.ownerId,damage,weapon,{x:dx/n*5.4*force,z:dz/n*5.4*force,y:1.1+2.4*force},now,g.id,settings,{distance:d,blast:true,source:{x:g.x,y:g.y,z:g.z},sourceTeam:g.ownerTeam,infectionSource:false});}
    this.noteExplosion({x:g.x,z:g.z,team:g.ownerTeam,id:g.id,kind:weapon},now);
    this.broadcast({t:'explosion',id:g.id,x:g.x,y:g.y,z:g.z,kind:weapon,radius,at:now});
  }


  explodeProjectile(bullet,now,settings){
    const radius=Math.max(.1,finiteNumber(bullet.explosionRadius,0)),maxDamage=Math.max(1,finiteNumber(bullet.explosionDamage,0));if(radius<=.1)return;
    const apply=(target,socket=null,isBot=false)=>{if(!target||target.hp<=0)return;const targetId=target.clientId||target.id,self=targetId===bullet.ownerId;if(!self&&combatantsAreFriendly(matchMode(this.metaCache?.match),bullet.ownerId,bullet.ownerTeam,targetId,target.team))return;const tx=target.x,ty=target.y+1,tz=target.z,dx=tx-bullet.x,dy=ty-bullet.y,dz=tz-bullet.z,d=Math.hypot(dx,dy,dz);if(d>radius||!this.world.serverCollision.blastHasLineOfSight(bullet.x,bullet.y,bullet.z,tx,ty,tz))return;let damage=this.blastDamage(maxDamage,d,radius,bullet.weapon==='rpg'?.22:.20,bullet.weapon==='rpg'?.34:.30);if(self)damage=Math.round(damage*.65);const horizontal=Math.hypot(dx,dz)||1,force=.28+.72*Math.sqrt(clamp(damage/maxDamage,0,1)),knockback={x:dx/horizontal*6.2*force,z:dz/horizontal*6.2*force,y:1.15+2.65*force};if(isBot)this.damageBot(target,bullet.ownerId,damage,bullet.weapon,knockback,now,bullet.id,settings,{distance:d,blast:true,source:{x:bullet.x,y:bullet.y,z:bullet.z},sourceTeam:bullet.ownerTeam,infectionSource:bullet.infectionSource});else this.damageHuman(socket,target,bullet.ownerId,damage,bullet.weapon,knockback,now,bullet.id,settings,{distance:d,blast:true,source:{x:bullet.x,y:bullet.y,z:bullet.z},sourceTeam:bullet.ownerTeam,infectionSource:bullet.infectionSource});};
    for(const socket of this.ctx.getWebSockets()){const p=socket.deserializeAttachment()||{};if(!p.clientId||p.replaced)continue;apply(p,socket,false);}for(const bot of this.bots)apply(bot,null,true);
    this.noteExplosion({x:bullet.x,z:bullet.z,team:bullet.ownerTeam,id:bullet.id,kind:bullet.weapon},now);
    this.broadcast({t:'explosion',id:bullet.id,x:bullet.x,y:bullet.y,z:bullet.z,kind:bullet.weapon,radius,at:now});
  }

  applyRpgWander(bullet,at){
    if(bullet?.weapon!=='rpg'||!(bullet.rpgBaseSpeed>0))return;
    const age=Math.max(0,(at-bullet.born)/1000),ramp=clamp((age-.08)/.32,0,1),phase=finiteNumber(bullet.rpgWanderPhase,0);
    // Very small motor/fin wander, intentionally below the weapon's accuracy
    // cone. The rocket visibly hunts a little in flight without turning into
    // random bloom or disconnecting the reticle from the shot.
    const yawOffset=ramp*(Math.sin(age*5.7+phase)*.0062+Math.sin(age*2.4+phase*1.61)*.0023),pitchOffset=ramp*(Math.sin(age*4.4+phase*.73)*.0027);
    const yaw=finiteNumber(bullet.rpgBaseYaw,0)+yawOffset,pitch=clamp(finiteNumber(bullet.rpgBasePitch,0)+pitchOffset,-1.35,1.35),cp=Math.cos(pitch),speed=bullet.rpgBaseSpeed;
    bullet.vx=-Math.sin(yaw)*cp*speed;bullet.vy=Math.sin(pitch)*speed;bullet.vz=-Math.cos(yaw)*cp*speed;
  }

  stepBullets(now, settings) {
    const humans = this.ctx.getWebSockets().map((socket) => ({ socket, player: socket.deserializeAttachment() || {} }));
    for (const [id, bullet] of this.bullets) {
      const lifeEnd = bullet.born + bullet.lifetimeMs;
      const targetAt = Math.min(now, lifeEnd);
      if (targetAt <= bullet.lastAt) {
        if (now >= lifeEnd) this.endBullet(id, "expired");
        continue;
      }

      let remaining = Math.max(0, (targetAt - bullet.lastAt) / 1000);
      bullet.lastAt = targetAt;
      let ended = false;
      const speed = Math.max(1, Math.hypot(bullet.vx, bullet.vy, bullet.vz));
      const maxStepSeconds = BULLET_MAX_SEGMENT_DISTANCE / speed;

      while (remaining > 1e-8 && !ended) {
        const step = Math.min(maxStepSeconds, remaining);
        remaining -= step;
        const segmentAt=targetAt-remaining*1000;this.applyRpgWander(bullet,segmentAt);
        const gravity=Math.max(0,finiteNumber(bullet.gravity,0));
        const segmentEndX = bullet.x + bullet.vx * step;
        const segmentEndY = bullet.y + bullet.vy * step - .5*gravity*step*step;
        const segmentEndZ = bullet.z + bullet.vz * step;

        // Swept collision means the server no longer needs the legacy 24 cm
        // projectile substeps. Within each coarse travel segment, resolve the
        // nearest player/world hit and let a sniper continue from that exact
        // impact point when it still has penetration power.
        let segmentDone = false;
        while (!segmentDone && !ended) {
          const previousX = bullet.x, previousY = bullet.y, previousZ = bullet.z;
          const segmentDistance = Math.hypot(segmentEndX-previousX,segmentEndY-previousY,segmentEndZ-previousZ);
          if (segmentDistance <= 1e-7) { segmentDone = true; break; }

          if (Math.abs(previousX) > this.world.geometry.ARENA_LIMIT + 2 || Math.abs(previousZ) > this.world.geometry.ARENA_LIMIT + 2) {
            this.endBullet(id, "world"); ended = true; break;
          }

          const worldT = this.world.serverCollision.segmentFirstWorldHitT(previousX,previousY,previousZ,segmentEndX,segmentEndY,segmentEndZ,bullet.projectileRadius);
          let nearest = null;
          const consider = (kind, target, socket = null) => {
            const collisionTarget={...this.combatPoseAt(target,segmentAt-finiteNumber(bullet.targetRewindMs,0)),weakpointActive:bossWeakpointActive(target,segmentAt)},hit=this.world.serverCollision.projectileSegmentHitZone(collisionTarget,previousX,previousY,previousZ,segmentEndX,segmentEndY,segmentEndZ,bullet.projectileRadius);
            if (!hit || bullet.hitTargets.has(target.clientId || target.id)) return;
            if (!nearest || hit.t < nearest.hit.t) nearest = { kind, target, socket, hit };
          };
          for (const h of humans) {
            const target = h.player;
            if (!target.clientId || target.replaced || target.clientId === bullet.ownerId || target.hp <= 0 || now < (target.wastedUntil || 0) || combatantsAreFriendly(matchMode(this.metaCache?.match),bullet.ownerId,bullet.ownerTeam,target.clientId,target.team) || bullet.hitTargets.has(target.clientId)) continue;
            consider('human', target, h.socket);
          }
          for (const bot of this.bots) {
            if (bot.id === bullet.ownerId || bot.hp <= 0 || now < bot.wastedUntil || combatantsAreFriendly(matchMode(this.metaCache?.match),bullet.ownerId,bullet.ownerTeam,bot.id,bot.team) || bullet.hitTargets.has(bot.id)) continue;
            consider('bot', bot);
          }

          const targetFirst = nearest && (worldT == null || nearest.hit.t < worldT - 1e-6);
          if (!targetFirst) {
            if (worldT != null) {
              bullet.x=previousX+(segmentEndX-previousX)*worldT;bullet.y=previousY+(segmentEndY-previousY)*worldT;bullet.z=previousZ+(segmentEndZ-previousZ)*worldT;bullet.traveledDistance+=segmentDistance*worldT;
              if(bullet.explosionRadius>0)this.explodeProjectile(bullet,now,settings);
              else this.broadcast({t:'bulletImpact',id:bullet.id,ownerId:bullet.ownerId,weapon:bullet.weapon,kind:'world',x:bullet.x,y:bullet.y,z:bullet.z});
              this.endBullet(id, "world"); ended = true; break;
            }
            bullet.x=segmentEndX;bullet.y=segmentEndY;bullet.z=segmentEndZ;bullet.traveledDistance+=segmentDistance;
            segmentDone = true;
            break;
          }

          const impactT=nearest.hit.t;
          bullet.x=previousX+(segmentEndX-previousX)*impactT;bullet.y=previousY+(segmentEndY-previousY)*impactT;bullet.z=previousZ+(segmentEndZ-previousZ)*impactT;
          bullet.traveledDistance+=segmentDistance*impactT;
          const target=nearest.target,targetId=target.clientId||target.id;
          if(bullet.explosionRadius>0){
            // Launchers retain a small direct-impact component, then resolve the
            // authoritative splash at the exact contact point. This keeps the
            // admin Damage control meaningful without turning splash into a
            // client-side special case.
            const horizontal=Math.hypot(bullet.vx,bullet.vz)||1,directDamage=Math.max(0,finiteNumber(bullet.damage,0));
            if(directDamage>0){const knockback={x:bullet.vx/horizontal*2.2,z:bullet.vz/horizontal*2.2,y:1.4};if(nearest.kind==='human')this.damageHuman(nearest.socket,target,bullet.ownerId,directDamage,bullet.weapon,knockback,now,bullet.id,settings,{distance:bullet.traveledDistance,directImpact:true,source:bullet.launchSource,sourceTeam:bullet.ownerTeam,infectionSource:bullet.infectionSource});else this.damageBot(target,bullet.ownerId,directDamage,bullet.weapon,knockback,now,bullet.id,settings,{distance:bullet.traveledDistance,directImpact:true,source:bullet.launchSource,sourceTeam:bullet.ownerTeam,infectionSource:bullet.infectionSource});}
            this.explodeProjectile(bullet,now,settings);this.endBullet(id,'hit');ended=true;break;
          }
          bullet.hitTargets.add(targetId);
          const horizontal = Math.hypot(bullet.vx, bullet.vz) || 1,energy=clamp(finiteNumber(bullet.penetrationEnergy,1),0,1),hitZone=String(nearest.hit.zone||'upper');
          const weakpoint=hitZone==='weakpoint',zoneScale=weaponZoneDamageScale(bullet.weapon,weakpoint?'upper':hitZone)*(weakpoint?BOSS_WEAKPOINT.damageScale:1),baseDamage=Math.max(0,finiteNumber(bullet.damage,0))*energy*zoneScale,headshot=hitZone === 'head',hitDamage=weaponDamageAtDistance(bullet.weapon,baseDamage,bullet.traveledDistance,headshot,bullet.attachments);
          const knockback={x:bullet.vx/horizontal*2.4*energy,z:bullet.vz/horizontal*2.4*energy,y:(headshot?1.45:1.1)*Math.max(.35,energy)};
          const shieldBefore=target.shieldHp||0;
          const damageApplied=nearest.kind==='human'?this.damageHuman(nearest.socket,target,bullet.ownerId,hitDamage,bullet.weapon,knockback,now,bullet.id,settings,{headshot,weakpoint,hitZone,distance:bullet.traveledDistance,penetrationEnergy:energy,source:bullet.launchSource,sourceTeam:bullet.ownerTeam,infectionSource:bullet.infectionSource}):this.damageBot(target,bullet.ownerId,hitDamage,bullet.weapon,knockback,now,bullet.id,settings,{headshot,weakpoint,hitZone,distance:bullet.traveledDistance,penetrationEnergy:energy,source:bullet.launchSource,sourceTeam:bullet.ownerTeam,infectionSource:bullet.infectionSource});
          if(damageApplied)this.broadcast({t:'bulletImpact',id:bullet.id,ownerId:bullet.ownerId,targetId,weapon:bullet.weapon,kind:'player',headshot,x:bullet.x,y:bullet.y,z:bullet.z});

          if((target.shieldHp||0)<shieldBefore){this.endBullet(id,'shield');ended=true;break;}

          // Every firearm uses the same player-penetration model. Energy loss is
          // determined by the weapon, never by the victim's remaining HP. World
          // geometry still hard-stops projectiles; material penetration is a
          // separate feature and intentionally remains disabled here.
          const retention=clamp(finiteNumber(resolveWeaponSpec(bullet.weapon,bullet.attachments)?.playerPenetrationRetention,0),0,1);
          bullet.penetrationEnergy=energy*retention;
          if(retention<=0||bullet.penetrationEnergy<MIN_PLAYER_PENETRATION_ENERGY){this.endBullet(id,'spent');ended=true;break;}

          // Advance a couple of millimeters beyond the actor surface before
          // looking for the next target/world hit in this same coarse segment.
          const epsilonT=Math.min(1,impactT+Math.min(.002/segmentDistance,.01));
          const epsilonDistance=segmentDistance*(epsilonT-impactT);
          bullet.x=previousX+(segmentEndX-previousX)*epsilonT;bullet.y=previousY+(segmentEndY-previousY)*epsilonT;bullet.z=previousZ+(segmentEndZ-previousZ)*epsilonT;
          bullet.traveledDistance+=epsilonDistance;
          if(epsilonT>=1)segmentDone=true;
        }
        if(!ended&&gravity>0)bullet.vy-=gravity*step;
      }

      if(!ended&&bullet.explosionRadius>0&&now-bullet.lastBroadcast>=EXPLOSIVE_PROJECTILE_BROADCAST_MS){
        bullet.lastBroadcast=now;this.broadcast({t:'projectileState',id:bullet.id,weapon:bullet.weapon,x:bullet.x,y:bullet.y,z:bullet.z,vx:bullet.vx,vy:bullet.vy,vz:bullet.vz,gravity:bullet.gravity,at:now});
      }
      if (!ended && now >= lifeEnd) this.endBullet(id, "expired");
    }
  }

  mutableCombatant(id){
    for(const socket of this.ctx.getWebSockets()){const actor=socket.deserializeAttachment()||{};if(actor.clientId===id&&!actor.replaced)return{actor,socket,isBot:false};}
    const actor=this.bots.find(bot=>bot.id===id);return actor?{actor,socket:null,isBot:true}:null;
  }

  killstreakEnemies(ownerId,ownerTeam,now=Date.now()){
    const mode=matchMode(this.metaCache?.match),out=[];
    for(const socket of this.ctx.getWebSockets()){
      const actor=socket.deserializeAttachment()||{},id=actor.clientId;if(!id||actor.replaced||id===ownerId||actor.hp<=0||now<finiteNumber(actor.wastedUntil,0)||now<finiteNumber(actor.spawnProtectedUntil,0)||actor.godMode||combatantsAreFriendly(mode,ownerId,ownerTeam,id,actor.team))continue;
      out.push({actor,socket,isBot:false,id});
    }
    for(const actor of this.bots){const id=actor.id;if(!id||id===ownerId||actor.hp<=0||now<finiteNumber(actor.wastedUntil,0)||now<finiteNumber(actor.spawnProtectedUntil,0)||combatantsAreFriendly(mode,ownerId,ownerTeam,id,actor.team))continue;out.push({actor,socket:null,isBot:true,id});}
    return out;
  }

  sendKillstreakState(socket,player,extra={}){sendJson(socket,{t:'killstreakState',...killstreakState(player),...extra});}

  activateKillstreak(socket,player,kind,now,target={}){
    const id=normalizeKillstreak(kind),spec=KILLSTREAK_SPECS[id];if(!spec)return false;
    if((id==='earthquake'||id==='solarnuke')&&this.killstreakEffects.some(effect=>effect.kind===id&&now<effect.endsAt))return false;
    const available=normalizeKillstreakList(player.killstreakAvailable),index=available.indexOf(id);if(index<0)return false;
    const mapLimit=Math.max(8,finiteNumber(this.world.geometry.MINIMAP_LIMIT,this.world.geometry.ARENA_LIMIT||this.world.geometry.ARENA_LIMIT));
    let x=0,z=0;
    if(spec.targeted){x=clamp(finiteNumber(target.x,NaN),-mapLimit,mapLimit);z=clamp(finiteNumber(target.z,NaN),-mapLimit,mapLimit);if(!Number.isFinite(x)||!Number.isFinite(z))return false;}
    available.splice(index,1);player.killstreakAvailable=available;socket.serializeAttachment(player);this.sendKillstreakState(socket,player,{used:id});
    const effectId=crypto.randomUUID().replace(/-/g,'').slice(0,12),base={id:effectId,kind:id,ownerId:player.clientId,ownerTeam:normalizeTeam(player.team),startedAt:now};
    if(id==='ufo')this.killstreakEffects.push({...base,endsAt:now+7600,nextAt:now+650,maxVictims:3,victims:[],abductions:[]});
    else if(id==='lightning')this.killstreakEffects.push({...base,endsAt:now+5200,nextAt:now+320,strikes:0,maxStrikes:7});
    else if(id==='asteroids'){
      const impacts=[];for(let i=0;i<8;i++){const angle=Math.random()*Math.PI*2,radius=Math.sqrt(Math.random())*11,ix=clamp(x+Math.cos(angle)*radius,-mapLimit,mapLimit),iz=clamp(z+Math.sin(angle)*radius,-mapLimit,mapLimit),warnAt=now+480+i*430;impacts.push({x:ix,z:iz,warnAt,impactAt:warnAt+720,warned:false,done:false});}
      this.killstreakEffects.push({...base,x,z,endsAt:now+5600,impacts});
    }else if(id==='earthquake'){
      const seed=Math.floor(Math.random()*0x7fffffff);this.killstreakEffects.push({...base,endsAt:now+15000,nextAt:now+140,pulses:0,seed});
    }else if(id==='solarnuke'){
      this.killstreakEffects.push({...base,endsAt:now+15500,blastAt:now+9000,blasted:false});
    }
    const activeEffect=this.killstreakEffects[this.killstreakEffects.length-1];
    this.broadcast({t:'killstreakFx',phase:'start',kind:id,id:effectId,ownerId:player.clientId,ownerTeam:normalizeTeam(player.team),x,z,radius:Math.max(0,finiteNumber(activeEffect.radius,finiteNumber(spec.targetRadius,0))),startedAt:now,endsAt:activeEffect.endsAt,blastAt:finiteNumber(activeEffect.blastAt,0),seed:Math.floor(finiteNumber(activeEffect.seed,0))});
    return true;
  }

  killstreakStructures(){
    const buildings=(this.world.geometry.BUILDINGS||[]).map(item=>({...item,streakStructure:'building'}));
    const boxes=(this.world.geometry.STATIC_BOXES||[]).filter(item=>finiteNumber(item.h,0)>=2.35&&String(item.kind||'')!=='boundary').map(item=>({...item,streakStructure:'structure'}));
    return [...buildings,...boxes];
  }

  applyKillstreakArea(ownerId,ownerTeam,x,y,z,radius,maxDamage,weapon,now,settings,{lineOfSight=true}={}){
    for(const entry of this.killstreakEnemies(ownerId,ownerTeam,now)){
      const actor=entry.actor,tx=finiteNumber(actor.x,0),ty=finiteNumber(actor.y,0)+1,tz=finiteNumber(actor.z,0),dx=tx-x,dy=ty-y,dz=tz-z,d=Math.hypot(dx,dy,dz);if(d>radius)continue;
      if(lineOfSight&&!this.world.serverCollision.blastHasLineOfSight(x,y,z,tx,ty,tz))continue;
      const damage=this.blastDamage(maxDamage,d,radius,.18,.28),horizontal=Math.hypot(dx,dz)||1,force=.36+.72*Math.sqrt(clamp(damage/maxDamage,0,1)),knockback={x:dx/horizontal*7.2*force,z:dz/horizontal*7.2*force,y:2.0+3.6*force};
      if(entry.isBot)this.damageBot(actor,ownerId,damage,weapon,knockback,now,'',settings,{distance:d,blast:true,source:{x,y,z}});else this.damageHuman(entry.socket,actor,ownerId,damage,weapon,knockback,now,'',settings,{distance:d,blast:true,source:{x,y,z}});
    }
  }

  stepUfoKillstreak(effect,now,settings){
    if(now>=effect.nextAt&&effect.victims.length<effect.maxVictims){
      const candidates=this.killstreakEnemies(effect.ownerId,effect.ownerTeam,now).filter(entry=>actorIsOutdoors(this.world,entry.actor)&&now>=finiteNumber(entry.actor.abductedUntil,0)&&!effect.victims.includes(entry.id));
      if(candidates.length){const entry=candidates[Math.floor(Math.random()*candidates.length)],actor=entry.actor,killAt=now+3200;actor.abductedUntil=killAt;actor.abductedBy=effect.ownerId;if(entry.socket){entry.socket.serializeAttachment(actor);sendJson(entry.socket,{t:'killstreakControl',kind:'ufo',until:killAt});}
        effect.victims.push(entry.id);effect.abductions.push({targetId:entry.id,killAt,done:false});this.broadcast({t:'killstreakFx',phase:'ufoAbduct',kind:'ufo',id:effect.id,ownerId:effect.ownerId,targetId:entry.id,x:actor.x,y:actor.y,z:actor.z,startAt:now,killAt});
      }
      effect.nextAt=now+520;
    }
    for(const abduction of effect.abductions){if(abduction.done||now<abduction.killAt)continue;abduction.done=true;const entry=this.mutableCombatant(abduction.targetId);if(!entry||entry.actor.hp<=0)continue;entry.actor.abductedUntil=0;entry.actor.abductedBy='';if(entry.isBot)this.damageBot(entry.actor,effect.ownerId,999,'ufo',{x:0,z:0,y:8.5},now,'',settings,{distance:0,source:null});else this.damageHuman(entry.socket,entry.actor,effect.ownerId,999,'ufo',{x:0,z:0,y:8.5},now,'',settings,{distance:0,source:null});}
  }

  stepLightningKillstreak(effect,now,settings){
    if(effect.strikes>=effect.maxStrikes||now<effect.nextAt)return;
    const structures=this.killstreakStructures();if(!structures.length){effect.strikes=effect.maxStrikes;return;}
    const enemies=this.killstreakEnemies(effect.ownerId,effect.ownerTeam,now);let structure=null,target=null;
    if(enemies.length){const scored=enemies.map(entry=>{let best=null,bestD=Infinity;for(const item of structures){const d=rectDistance2D(entry.actor.x,entry.actor.z,item);if(d<bestD){bestD=d;best=item;}}return{entry,structure:best,d:bestD};}).sort((a,b)=>a.d-b.d);const near=scored.filter(row=>row.d<=7.5);const pick=(near.length?near:scored).slice(0,Math.min(4,(near.length?near:scored).length));if(pick.length){const row=pick[Math.floor(Math.random()*pick.length)];structure=row.structure;target=row.entry.actor;}}
    if(!structure)structure=structures[Math.floor(Math.random()*structures.length)];
    const halfW=Math.max(.2,finiteNumber(structure.w,1)/2),halfD=Math.max(.2,finiteNumber(structure.d,1)/2),x=target?clamp(finiteNumber(target.x,structure.x),structure.x-halfW,structure.x+halfW):structure.x+(Math.random()-.5)*halfW*1.5,z=target?clamp(finiteNumber(target.z,structure.z),structure.z-halfD,structure.z+halfD):structure.z+(Math.random()-.5)*halfD*1.5,y=structureRoofY(this.world,structure)+.12,radius=6.6;
    this.broadcast({t:'killstreakFx',phase:'lightningStrike',kind:'lightning',id:effect.id,ownerId:effect.ownerId,x,y,z,radius,at:now,structureX:structure.x,structureZ:structure.z,structureW:structure.w,structureD:structure.d,structureRoofY:y,structureKind:structure.streakStructure||'structure'});
    for(const entry of this.killstreakEnemies(effect.ownerId,effect.ownerTeam,now)){
      const actor=entry.actor,boltD=Math.hypot(finiteNumber(actor.x,0)-x,finiteNumber(actor.z,0)-z),structureD=rectDistance2D(actor.x,actor.z,structure),d=Math.min(boltD,structureD);if(d>radius)continue;
      const damage=this.blastDamage(150,d,radius,.24,.36),dx=finiteNumber(actor.x,0)-x,dz=finiteNumber(actor.z,0)-z,horizontal=Math.hypot(dx,dz)||1,force=.34+.68*Math.sqrt(clamp(damage/150,0,1)),knockback={x:dx/horizontal*5.8*force,z:dz/horizontal*5.8*force,y:2.4+3.2*force};
      if(entry.isBot)this.damageBot(actor,effect.ownerId,damage,'lightning',knockback,now,'',settings,{distance:d,blast:true,source:{x,y,z}});else this.damageHuman(entry.socket,actor,effect.ownerId,damage,'lightning',knockback,now,'',settings,{distance:d,blast:true,source:{x,y,z}});
    }
    this.noteExplosion({x,z,team:effect.ownerTeam,id:effect.id,kind:'lightning'},now);effect.strikes++;effect.nextAt=now+650+Math.floor(Math.random()*190);
  }

  stepAsteroidKillstreak(effect,now,settings){
    for(const impact of effect.impacts){if(!impact.warned&&now>=impact.warnAt){impact.warned=true;const y=this.world.geometry.worldSupportHeight(impact.x,impact.z,1000,false,.05);this.broadcast({t:'killstreakFx',phase:'asteroidIncoming',kind:'asteroids',id:effect.id,ownerId:effect.ownerId,x:impact.x,y,z:impact.z,impactAt:impact.impactAt,radius:8.2});}
      if(impact.done||now<impact.impactAt)continue;impact.done=true;const y=this.world.geometry.worldSupportHeight(impact.x,impact.z,1000,false,.05)+.15,radius=8.2;this.applyKillstreakArea(effect.ownerId,effect.ownerTeam,impact.x,y,impact.z,radius,155,'asteroids',now,settings,{lineOfSight:true});this.noteExplosion({x:impact.x,z:impact.z,team:effect.ownerTeam,id:effect.id,kind:'asteroids'},now);this.broadcast({t:'killstreakFx',phase:'asteroidImpact',kind:'asteroids',id:effect.id,ownerId:effect.ownerId,x:impact.x,y,z:impact.z,radius,at:now});}
  }

  stepEarthquakeKillstreak(effect,now){
    if(now<effect.nextAt)return;
    const phase=1.02+.24*Math.sin(effect.pulses*1.73+(effect.seed%97)*.11),angle=(effect.seed%6283)/1000+effect.pulses*1.91,strength=Math.max(.82,phase),pushMagnitude=1.72,pushX=Math.cos(angle)*pushMagnitude*strength,pushZ=Math.sin(angle)*pushMagnitude*strength;
    for(const entry of this.killstreakEnemies(effect.ownerId,effect.ownerTeam,now)){
      const actor=entry.actor;
      actor.knockVelocityX=clamp(finiteNumber(actor.knockVelocityX,0)+pushX,-7.5,7.5);actor.knockVelocityZ=clamp(finiteNumber(actor.knockVelocityZ,0)+pushZ,-7.5,7.5);
      if(entry.socket){entry.socket.serializeAttachment(actor);sendJson(entry.socket,{t:'killstreakControl',kind:'earthquake',until:Math.min(effect.endsAt,now+760),seed:effect.seed,pushX,pushZ,strength});}
    }
    effect.pulses++;effect.nextAt=now+390;
  }

  stepSolarNukeKillstreak(effect,now,settings){
    if(effect.blasted||now<effect.blastAt)return;effect.blasted=true;
    for(const entry of this.killstreakEnemies(effect.ownerId,effect.ownerTeam,now)){
      const actor=entry.actor,dx=finiteNumber(actor.x,0),dz=finiteNumber(actor.z,0),horizontal=Math.hypot(dx,dz)||1,knockback={x:dx/horizontal*7.5,z:dz/horizontal*7.5,y:7.8};
      if(entry.isBot)this.damageBot(actor,effect.ownerId,999,'solarnuke',knockback,now,'',settings,{distance:0,blast:true,source:null});else this.damageHuman(entry.socket,actor,effect.ownerId,999,'solarnuke',knockback,now,'',settings,{distance:0,blast:true,source:null});
    }
    this.broadcast({t:'killstreakFx',phase:'solarBlast',kind:'solarnuke',id:effect.id,ownerId:effect.ownerId,ownerTeam:effect.ownerTeam,at:now});
  }

  stepKillstreaks(now,settings){
    for(let i=this.killstreakEffects.length-1;i>=0;i--){
      const effect=this.killstreakEffects[i];
      if(effect.kind==='ufo')this.stepUfoKillstreak(effect,now,settings);else if(effect.kind==='lightning')this.stepLightningKillstreak(effect,now,settings);else if(effect.kind==='asteroids')this.stepAsteroidKillstreak(effect,now,settings);else if(effect.kind==='earthquake')this.stepEarthquakeKillstreak(effect,now);else if(effect.kind==='solarnuke')this.stepSolarNukeKillstreak(effect,now,settings);
      const complete=effect.kind==='ufo'?(now>=effect.endsAt&&effect.abductions.every(item=>item.done)):effect.kind==='lightning'?(effect.strikes>=effect.maxStrikes||now>=effect.endsAt):effect.kind==='asteroids'?(effect.impacts.every(item=>item.done)||now>=effect.endsAt+1000):now>=effect.endsAt;
      if(complete){this.broadcast({t:'killstreakFx',phase:'end',kind:effect.kind,id:effect.id,ownerId:effect.ownerId,at:now});this.killstreakEffects.splice(i,1);}
    }
  }

  awardKill(attackerId, victimId, now) {
    if (!attackerId || attackerId === victimId) return {multiKill:0,finalKill:false};
    const updateChain = (p) => {
      const last = finiteNumber(p.lastKillAt, 0);
      p.multiKillCount = last > 0 && now - last <= MULTI_KILL_WINDOW_MS ? Math.max(1, Math.floor(finiteNumber(p.multiKillCount, 1))) + 1 : 1;
      p.lastKillAt = now;
      return p.multiKillCount;
    };
    for (const socket of this.ctx.getWebSockets()) {
      const p = socket.deserializeAttachment() || {};
      if (p.clientId !== attackerId || p.replaced) continue;
      p.kills = Math.max(0, Math.floor(finiteNumber(p.kills, 0))) + 1;
      const infection=matchMode(this.metaCache?.match)==='infection';
      let newlyEarned=[];
      if(!infection){
      p.killstreakKills=Math.max(0,Math.floor(finiteNumber(p.killstreakKills,0)))+1;
      p.killstreakAvailable=normalizeKillstreakList(p.killstreakAvailable);p.killstreakEarned=normalizeKillstreakList(p.killstreakEarned,{unique:true});
      const selected=normalizeKillstreakSelection(p.killstreakSelection);p.killstreakAvailable=p.killstreakAvailable.filter(id=>selected.includes(id));p.killstreakEarned=p.killstreakEarned.filter(id=>selected.includes(id));newlyEarned=[];for(const kind of selected){const spec=KILLSTREAK_SPECS[kind];if(p.killstreakKills<spec.kills||p.killstreakEarned.includes(kind))continue;p.killstreakEarned.push(kind);p.killstreakAvailable.push(kind);newlyEarned.push(kind);}
      p.killstreakAvailable=normalizeKillstreakList(p.killstreakAvailable);p.killstreakEarned=normalizeKillstreakList(p.killstreakEarned,{unique:true});
      }else{p.killstreakKills=0;p.killstreakAvailable=[];p.killstreakEarned=[];}
      const multiKill = updateChain(p);
      socket.serializeAttachment(p);
      if(!infection)sendJson(socket,{t:'killstreakState',...killstreakState(p),justEarned:newlyEarned});
      if(matchMode(this.metaCache?.match)==='infection')sendJson(socket,{t:'infectionState',player:publicPlayer(p)});
      const matchResult=this.recordMatchKill(attackerId, victimId, now);
      return {multiKill,...matchResult};
    }
    const bot = this.bots.find((b) => b.id === attackerId);
    if (bot) {
      bot.kills = Math.max(0, Math.floor(finiteNumber(bot.kills, 0))) + 1;
      const multiKill = updateChain(bot);
      const matchResult=this.recordMatchKill(attackerId, victimId, now);
      return {multiKill,...matchResult};
    }
    return {multiKill:0,finalKill:false};
  }

  damageHuman(socket, target, attackerId, damage, weapon, knockback, now, bulletId = "", settings = DEFAULT_WORLD_SETTINGS, hitMeta = {}) {
    if(matchMode(this.metaCache?.match)==='infection')return this.infection.damage({actor:target,socket},attackerId,damage,weapon,knockback,now,bulletId,hitMeta);
    const match=this.metaCache?.match;
    if(!matchAllowsCombat(match)||(match.endsAt&&now>=match.endsAt)||target.hp<=0)return false;
    const attacker=this.findActorState(attackerId),sourceTeam=hitMeta.sourceTeam||attacker?.team;
    if(sourceTeam&&combatantsAreFriendly(matchMode(match),attackerId,sourceTeam,target.clientId,target.team))return false;
    damage=Math.max(0,Number(damage)||0);if(!damage)return false;
    if(attackerId!==target.clientId&&now<finiteNumber(target.spawnProtectedUntil,0))return false;
    if (target.godMode) return false;
    target.hp = Math.max(0, target.hp - damage);
    target.knockVelocityX = clamp(finiteNumber(target.knockVelocityX, 0) + finiteNumber(knockback.x, 0), -12, 12);
    target.knockVelocityZ = clamp(finiteNumber(target.knockVelocityZ, 0) + finiteNumber(knockback.z, 0), -12, 12);
    if (finiteNumber(knockback.y, 0) > 0) {
      target.verticalVelocity = Math.max(finiteNumber(target.verticalVelocity, 0), finiteNumber(knockback.y, 0));
      target.serverGrounded = false;
      target.lastVerticalAt = now;
    }
    target.regenAt = now + settings.combat.regenDelayMs;
    const wasted = target.hp <= 0;
    let killAward = {multiKill:0,finalKill:false};
    if (wasted) {
      this.noteDeath(target,now);
      target.traversal = null;
      target.ladder = null;
      target.spawnProtectedUntil=0;
      target.ads=false;target.adsAmount=0;target.crouched=false;target.sprinting=false;target.sliding=false;target.slideUntil=0;target.moveSpeed=0;
      target.reloadAt=0;target.reloadWeapon='';target.weaponReadyAt=0;target.equipmentReadyAt=0;target.combatAction='ready';target.combatActionKind='';target.combatReadyAt=0;target.sprintFireReadyAt=0;
      const cooperative=gameModeSpec(matchMode(this.metaCache?.match)).cooperative,hasKiller=!!attackerId&&attackerId!==target.clientId;
      target.wastedUntil = cooperative?0:now+Math.max(settings.combat.respawnMs,hasKiller?REPLAY_RESPAWN_TIMEOUT_MS:0);
      target.deaths = Math.max(0, Math.floor(finiteNumber(target.deaths, 0))) + 1;
      target.multiKillCount = 0;
      target.lastKillAt = 0;
      target.killstreakKills=0;target.killstreakEarned=[];target.abductedUntil=0;target.abductedBy='';
      // Publish the victim's authoritative death count before awardKill builds
      // the kill event snapshot. This keeps the scoreboard/KD state in sync
      // during the death screen instead of correcting only after respawn.
      socket.serializeAttachment(target);sendJson(socket,{t:'killstreakState',...killstreakState(target)});
      killAward = this.awardKill(attackerId, target.clientId, now);
    }
    const headshot = !!hitMeta.headshot;
    const distance = Math.max(0, finiteNumber(hitMeta.distance, 0));
    socket.serializeAttachment(target);
    this.broadcast({
      t: "hit", attacker: attackerId, target: target.clientId, hp: target.hp, damage, weapon, bulletId, headshot, weakpoint:!!hitMeta.weakpoint, distance, source:damageSource(target,this.findActorState(attackerId),knockback,hitMeta), blast:!!hitMeta.blast, directImpact:!!hitMeta.directImpact,
      wasted, respawnAt: target.wastedUntil || 0,
      knockback: wasted ? { x: knockback.x * 1.35, z: knockback.z * 1.35, y: Math.max(3.8, knockback.y) } : knockback,
    });
    if (wasted) {
      this.broadcast(this.killEvent(attackerId, target.clientId, weapon, now, { headshot, distance, multiKill:killAward.multiKill, finalKill:killAward.finalKill }));
      if(killAward.finalKill)this.finishMatch(this.metaCache,killAward.winner,killAward.reason||'score',now);
    }
    return true;
  }

  damageBot(bot, attackerId, damage, weapon, knockback, now, bulletId = "", settings = DEFAULT_WORLD_SETTINGS, hitMeta = {}) {
    if(matchMode(this.metaCache?.match)==='infection')return this.infection.damage({actor:bot,socket:null},attackerId,damage,weapon,knockback,now,bulletId,hitMeta);
    const match=this.metaCache?.match;
    if(!matchAllowsCombat(match)||(match.endsAt&&now>=match.endsAt)||bot.hp<=0)return false;
    const attacker=this.findActorState(attackerId),sourceTeam=hitMeta.sourceTeam||attacker?.team;
    if(sourceTeam&&combatantsAreFriendly(matchMode(match),attackerId,sourceTeam,bot.id,bot.team))return false;
    damage=Math.max(0,Number(damage)||0);if(!damage)return false;
    if(attackerId!==bot.id&&now<finiteNumber(bot.spawnProtectedUntil,0))return false;
    bot.hp = Math.max(0, bot.hp - damage);
    bot.regenAt = now + settings.combat.regenDelayMs;
    const wasted = bot.hp <= 0;
    let killAward = {multiKill:0,finalKill:false};
    if (wasted) {
      this.noteDeath(bot,now);
      bot.traversal = null;
      bot.ladder = null;
      bot.spawnProtectedUntil=0;
      bot.reloadAt=0;bot.reloadWeapon='';bot.moveSpeed=0;bot.velocityX=0;bot.velocityZ=0;
      bot.wastedUntil = bot.zombie?now+900:now+settings.combat.respawnMs;
      bot.deaths = Math.max(0, Math.floor(finiteNumber(bot.deaths, 0))) + 1;
      bot.multiKillCount = 0;
      bot.lastKillAt = 0;
      bot.killstreakKills=0;bot.killstreakEarned=[];bot.abductedUntil=0;bot.abductedBy='';
      killAward = this.awardKill(attackerId, bot.id, now);
      if(bot.zombie&&this.metaCache?.match?.status===MATCH_STATUS.ACTIVE){
        const match=this.metaCache.match;match.waveRemaining=Math.max(0,match.waveRemaining-1);match.blueScore+=1;match.updatedAt=now;this.matchDirty=true;this.broadcastMatch(this.metaCache,now);
      }
    }
    const headshot = !!hitMeta.headshot;
    const distance = Math.max(0, finiteNumber(hitMeta.distance, 0));
    this.broadcast({
      t: "hit", attacker: attackerId, target: bot.id, hp: bot.hp,
    ...infectionPublicState(bot),cash:infectionCash(bot.cash),armor:bot.armor||0,primaryOwned:bot.primaryOwned!==false,medkits:bot.medkits||0, damage, weapon, bulletId, headshot, weakpoint:!!hitMeta.weakpoint, distance, source:damageSource(bot,this.findActorState(attackerId),knockback,hitMeta),blast:!!hitMeta.blast,directImpact:!!hitMeta.directImpact,
      wasted, respawnAt: bot.wastedUntil || 0, knockback,
    });
    if (wasted) {
      this.broadcast(this.killEvent(attackerId, bot.id, weapon, now, { headshot, distance, multiKill:killAward.multiKill, finalKill:killAward.finalKill }));
      if(killAward.finalKill)this.finishMatch(this.metaCache,killAward.winner,killAward.reason||'score',now);
    }
    return true;
  }

  findCombatant(id) {
    for (const socket of this.ctx.getWebSockets()) {
      const p = socket.deserializeAttachment() || {};
      if (!p.clientId || p.replaced) continue;
      if (p.clientId === id) return {
        id, name: p.name || "Player", team: normalizeTeam(p.team), bot: false, godMode:!!p.godMode,
        kills: Math.max(0, Math.floor(finiteNumber(p.kills, 0))),
        deaths: Math.max(0, Math.floor(finiteNumber(p.deaths, 0))),
      };
    }
    const bot = this.bots.find((b) => b.id === id);
    if (bot) return {
      id, name: bot.name || "Bot", team: normalizeTeam(bot.team), bot: true, godMode:false,
      kills: Math.max(0, Math.floor(finiteNumber(bot.kills, 0))),
      deaths: Math.max(0, Math.floor(finiteNumber(bot.deaths, 0))),
    };
    return { id, name: "Player", team: "blue", bot: false, kills: 0, deaths: 0 };
  }

  killEvent(attackerId, victimId, weapon, now, meta = {}) {
    const attacker = this.findCombatant(attackerId);
    const victim = this.findCombatant(victimId);
    return {
      t: "kill", at: now, weapon: (["claw","napalm","infectionBomb","zombie","sticky","frag","ufo","lightning","asteroids","solarnuke"].includes(weapon)) ? weapon : safeWeapon(weapon), attacker, victim,
      headshot: !!meta.headshot, distance: Math.max(0, finiteNumber(meta.distance, 0)),
      multiKill: Math.max(0, Math.floor(finiteNumber(meta.multiKill, 0))), finalKill:!!meta.finalKill,
    };
  }

  endBullet(id, reason) {
    if (!this.bullets.has(id)) return;
    this.bullets.delete(id);
    this.broadcast({ t: "bulletEnd", id, reason });
  }

  // Either event may arrive alone. Save the authoritative snapshot exactly
  // once, before closing an errored socket. Late events cannot evict its heir.
  finishSocket(socket,source){
    const pending=this.departures.get(socket);
    if(pending)return pending;
    const task=this.detachSocket(socket,source);
    this.departures.set(socket,task);
    return task;
  }

  webSocketClose(socket){return this.finishSocket(socket,'close');}

  async detachSocket(socket,source) {
    const attachment = socket.deserializeAttachment() || {};
    if(attachment.replaced||!attachment.clientId)return;
    const hasReplacement=()=>this.liveSockets(socket).some(other=>
      other.deserializeAttachment()?.clientId===attachment.clientId);
    if(hasReplacement())return;
    // An error callback can run while the old socket still appears in the room.
    if(source==='error'){
      try{socket.serializeAttachment({...attachment,replaced:true});}catch{}
    }
    await this.ctx.storage.put(`reconnect:${attachment.clientId}`, {
      attachment,source,expiresAt:Date.now()+RECONNECT_GRACE_MS,
    });
    const meta = await this.getMeta();
    if(hasReplacement())return;
    this.broadcast({t:'leave',id:attachment.clientId},socket);
    const live = this.liveSockets(socket);
    if (!meta) {
      try { await this.ctx.storage.deleteAlarm(); } catch {}
      return;
    }

    if (live.length === 0) {
      const now = Date.now();
      await this.ctx.storage.put("emptySince", now);
      const expiresAt = finiteNumber(meta.expiresAt, 0);
      const cleanupAt = Math.min(expiresAt > 0 ? expiresAt : now, now + EMPTY_ROOM_GRACE_MS);
      await this.updateDirectory(0, meta, attachment.replaced ? "" : (attachment.clientId || ""));
      if (cleanupAt <= now + ALARM_MIN_FUTURE_MS) {
        await this.cleanupRoom(meta);
        return;
      }
      await this.scheduleRoomAlarm(cleanupAt);
      return;
    }

    await this.ctx.storage.delete("emptySince");
    let expiresAt = finiteNumber(meta.expiresAt, 0);
    const now = Date.now();
    if (expiresAt <= now + ALARM_MIN_FUTURE_MS) {
      meta.expiresAt = now + ROOM_MAX_LIFETIME_MS;
      expiresAt = meta.expiresAt;
      await this.putMeta(meta);
    }
    await this.scheduleRoomAlarm(expiresAt);
    await this.updateDirectory(live.length, meta, attachment.replaced ? "" : (attachment.clientId || ""));
    if(!attachment.replaced&&attachment.godMode)this.broadcastMatch(meta,now);
  }

  async webSocketError(socket) {
    const departure=this.finishSocket(socket,'error');
    try { socket.close(1011, "WebSocket error"); } catch {}
    await departure;
  }

  async alarm() {
    // Fail-safe alarm handler: never leave a past-due alarm scheduled and never
    // throw an exception that can turn a bad state into rapid automatic retries.
    try {
      const meta = await this.getMeta();
      if (!meta) {
        await this.ctx.storage.deleteAlarm();
        return;
      }

      const now = Date.now();
      const live = this.liveSockets();
      const expiresAt = finiteNumber(meta.expiresAt, 0);

      if (live.length === 0) {
        let emptySince = finiteNumber(await this.ctx.storage.get("emptySince"), 0);
        if (emptySince <= 0 || emptySince > now) {
          emptySince = now;
          await this.ctx.storage.put("emptySince", emptySince);
        }

        const cleanupAt = Math.min(expiresAt > 0 ? expiresAt : now, emptySince + EMPTY_ROOM_GRACE_MS);
        if (cleanupAt <= now + ALARM_MIN_FUTURE_MS) {
          await this.cleanupRoom(meta);
          return;
        }

        // Empty rooms get exactly one future cleanup alarm. No active-room TTL
        // alarm is allowed to overwrite it with an expired timestamp.
        await this.scheduleRoomAlarm(cleanupAt);
        return;
      }

      // A live room may extend its TTL, but the newly scheduled timestamp must
      // always be safely in the future.
      if (expiresAt <= now + ALARM_MIN_FUTURE_MS) {
        meta.expiresAt = now + ROOM_MAX_LIFETIME_MS;
        await this.putMeta(meta);
        await this.updateDirectory(live.length, meta);
      }
      await this.scheduleRoomAlarm(meta.expiresAt);
    } catch (error) {
      console.error("GameRoom alarm failed; disabling alarm to prevent retry loops", error);
      try { await this.ctx.storage.deleteAlarm(); } catch {}
      // Do not rethrow. A future room request/connection will schedule the next
      // legitimate alarm, while a broken stale room remains dormant.
    }
  }

  broadcastBots(at){
    const bots=this.bots.map(publicBot),prev=this.botBaseline;
    const seq=this.botSeq=(this.botSeq||0)+1;
    let full=!prev||at-this.botFullAt>=1000||prev.length!==bots.length;
    const patches=[];
    // Store immutable comparisons for nested fields that the simulation edits in place.
    this.botBaseline=bots.map((bot,i)=>{
      const old=prev?.[i],row={},patch={id:bot.id};
      if(old?.id!==bot.id)full=true;
      for(const key in bot){
        const value=bot[key];
        row[key]=value&&typeof value==='object'?JSON.stringify(value):value;
        if(!full&&row[key]!==old[key]){
          if(value===undefined)full=true;
          else patch[key]=value;
        }
      }
      patches.push(patch);
      return row;
    });
    if(full)this.botFullAt=at;
    let snapshot,delta;
    for(const socket of this.broadcastRecipients()){
      const compact=!full&&socket.compact;
      const message=compact?(delta??=JSON.stringify({t:'botDelta',at,seq,bots:patches})):
        (snapshot??=JSON.stringify({t:'botState',at,seq,bots}));
      try{socket.ws.send(message);}catch{this.botBaseline=null;}
    }
  }

  broadcastRecipients(){
    if(this.recipientCache)return this.recipientCache;
    const recipients=[];
    for(const ws of this.ctx.getWebSockets()){
      const actor=ws.deserializeAttachment();
      if(actor?.clientId&&!actor.replaced)recipients.push({ws,compact:actor.botDelta===true});
    }
    if(this.inSimulationBatch)this.recipientCache=recipients;
    return recipients;
  }

  broadcast(payload, exceptSocket = null) {
    const message = JSON.stringify(payload);
    for(const {ws} of this.broadcastRecipients()){
      if(ws===exceptSocket)continue;
      try{ws.send(message);}catch{}
    }
  }

  directorySnapshot(meta, players, excludeClientId='', suppliedActors=null) {
    const actors=suppliedActors||this.ctx.getWebSockets().map(socket=>socket.deserializeAttachment()||{}).filter(actor=>actor.clientId && !actor.replaced && actor.clientId!==excludeClientId);
    const blueBots=Array.isArray(this.bots)?this.bots.filter(bot=>normalizeTeam(bot.team)==='blue').length:Math.max(0,Math.floor(finiteNumber(meta.blueBots,0)));
    const redBots=Array.isArray(this.bots)?this.bots.filter(bot=>normalizeTeam(bot.team)==='red').length:Math.max(0,Math.floor(finiteNumber(meta.redBots,0)));
    const match=meta.match||{};
    return {
      code:meta.code,protocol:meta.protocol,players,blueBots,redBots,botDifficulty:safeBotDifficulty(meta.botDifficulty),
      mapId:normalizeMapId(meta.mapId),mapName:normalizeMapId(meta.mapId)==='custom-map'?(meta.customMap?.name||'CUSTOM MAP'):'',
      mode:matchMode(match),blue:actors.filter(actor=>normalizeTeam(actor.team)==='blue').length+blueBots,red:actors.filter(actor=>normalizeTeam(actor.team)==='red').length+redBots,
      custom:!!match.cheatsUsed || !worldSettingsAreDefault(meta.settings) || !matchRulesAreDefault(match) || actors.some(actor=>actor.godMode),
      matchStatus:match.status||'waiting',blueScore:match.blueScore,redScore:match.redScore,scoreLimit:match.scoreLimit,createdAt:meta.createdAt,expiresAt:meta.expiresAt,
    };
  }

  async refreshDirectoryHeartbeat(meta, now=Date.now()) {
    if(this.directoryUpdatePromise)return this.directoryUpdatePromise;
    if(this.directoryLastSucceeded && now-this.lastDirectoryHeartbeatAt<DIRECTORY_HEARTBEAT_MS)return true;
    if(!this.directoryLastSucceeded && this.lastDirectoryAttemptAt && now-this.lastDirectoryAttemptAt<DIRECTORY_RETRY_MS)return false;
    return this.updateDirectory(this.liveSockets().length,meta);
  }

  queueDirectoryUpdate(job) {
    const key=JSON.stringify(job);
    if(this.directoryUpdatePromise && this.activeDirectoryJobKey===key && !this.pendingDirectoryUpdate)return this.directoryUpdatePromise;
    this.pendingDirectoryUpdate=job;
    if(this.directoryUpdatePromise)return this.directoryUpdatePromise;
    const operation=(async()=>{
      let succeeded=false;
      while(this.pendingDirectoryUpdate){
        const next=this.pendingDirectoryUpdate;this.pendingDirectoryUpdate=null;
        this.activeDirectoryJobKey=JSON.stringify(next);
        this.lastDirectoryAttemptAt=Date.now();
        try{
          const directory=await directoryStub(this.env);
          const response=await fetchDirectoryDeadline(directory,`https://directory.internal/${next.remove?'remove':'upsert'}`,{
            method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(next.remove?{code:next.code}:next.room),
          });
          succeeded=response.ok;
        }catch{succeeded=false;}
        this.directoryLastSucceeded=succeeded;
        if(succeeded)this.lastDirectoryHeartbeatAt=Date.now();
      }
      return succeeded;
    })();
    this.directoryUpdatePromise=operation;
    return operation.finally(()=>{if(this.directoryUpdatePromise===operation)this.directoryUpdatePromise=null;});
  }

  async updateDirectory(players, meta, excludeClientId = '') {
    if(players<=0)return this.removeDirectory(meta.code);
    return this.queueDirectoryUpdate({room:this.directorySnapshot(meta,players,excludeClientId)});
  }

  async removeDirectory(code) {
    return this.queueDirectoryUpdate({remove:true,code});
  }
}
