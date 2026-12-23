import * as HighlandsGeometry from '../world-geometry.js';
import * as DepotGeometry from '../world-geometry-depot.js';
import * as YardGeometry from '../world-geometry-yard.js';
import * as RigGeometry from '../world-geometry-rig.js';
import * as MoonGeometry from '../world-geometry-moon.js';
import * as MoonSpawns from '../spawn-director-moon.js';
import * as MoonWorldCollision from '../world-collision-moon.js';
import * as MoonServerCollision from '../server-collision-moon.js';
import { APP_VERSION, DEFAULT_MAP_ID, normalizeMapId } from '../game-config.js';
import * as HighlandsSpawns from '../spawn-director.js';
import * as DepotSpawns from '../spawn-director-depot.js';
import * as YardSpawns from '../spawn-director-yard.js';
import * as RigSpawns from '../spawn-director-rig.js';
import * as HighlandsServerCollision from '../server-collision.js';
import * as DepotServerCollision from '../server-collision-depot.js';
import * as YardServerCollision from '../server-collision-yard.js';
import * as RigServerCollision from '../server-collision-rig.js';
import * as HighlandsWorldCollision from '../world-collision.js';
import * as DepotWorldCollision from '../world-collision-depot.js';
import * as YardWorldCollision from '../world-collision-yard.js';
import * as RigWorldCollision from '../world-collision-rig.js';
import { CUSTOM_MAP_DEFINITION } from '../authored-map-custom.js';
import { createAuthoredWorldGeometry } from '../authored-world-geometry.js';
import { createAuthoredWorldCollision } from '../authored-world-collision.js';
import { createAuthoredServerCollision } from '../authored-server-collision.js';
import { createAuthoredSpawnDirector } from '../authored-spawn-director.js';
import { sanitizeUploadedMapDefinition } from '../uploaded-map.js';
import { SWITCHBACK_MAP } from '../authored-map-switchback.js';
import { FOUNDRY_MAP } from '../authored-map-foundry.js';
const foundryGeometry = createAuthoredWorldGeometry(FOUNDRY_MAP);
const switchbackGeometry = createAuthoredWorldGeometry(SWITCHBACK_MAP);
export const GAME_VERSION = APP_VERSION;
export const FALLBACK_CUSTOM_MAP_DEFINITION = sanitizeUploadedMapDefinition(CUSTOM_MAP_DEFINITION);
export function compileCustomWorld(definitionInput) {
  const definition = sanitizeUploadedMapDefinition(definitionRaw(definitionInput));
  const geometry = createAuthoredWorldGeometry(definition);
  return Object.freeze({
    id: 'custom-map',
    geometry,
    spawns: createAuthoredSpawnDirector(definition),
    worldCollision: createAuthoredWorldCollision(geometry),
    serverCollision: createAuthoredServerCollision(geometry),
    definition,
  });
}
export function definitionRaw(value) {
  return value && typeof value === 'object' ? value : FALLBACK_CUSTOM_MAP_DEFINITION;
}
export const FallbackCustomWorld = compileCustomWorld(FALLBACK_CUSTOM_MAP_DEFINITION);
export const WORLD_BUNDLES = Object.freeze({
  highlands: Object.freeze({
    id: 'highlands',
    geometry: HighlandsGeometry,
    spawns: HighlandsSpawns,
    worldCollision: HighlandsWorldCollision,
    serverCollision: HighlandsServerCollision,
  }),
  depot: Object.freeze({
    id: 'depot',
    geometry: DepotGeometry,
    spawns: DepotSpawns,
    worldCollision: DepotWorldCollision,
    serverCollision: DepotServerCollision,
  }),
  yard: Object.freeze({
    id: 'yard',
    geometry: YardGeometry,
    spawns: YardSpawns,
    worldCollision: YardWorldCollision,
    serverCollision: YardServerCollision,
  }),
  rig: Object.freeze({
    id: 'rig',
    geometry: RigGeometry,
    spawns: RigSpawns,
    worldCollision: RigWorldCollision,
    serverCollision: RigServerCollision,
  }),
  moon: Object.freeze({
    id: 'moon',
    geometry: MoonGeometry,
    spawns: MoonSpawns,
    worldCollision: MoonWorldCollision,
    serverCollision: MoonServerCollision,
  }),
  foundry: Object.freeze({ id:'foundry', geometry:foundryGeometry, spawns:createAuthoredSpawnDirector(FOUNDRY_MAP), worldCollision:createAuthoredWorldCollision(foundryGeometry), serverCollision:createAuthoredServerCollision(foundryGeometry) }),
  switchback: Object.freeze({
    id: 'switchback',
    geometry: switchbackGeometry,
    spawns: createAuthoredSpawnDirector(SWITCHBACK_MAP),
    worldCollision: createAuthoredWorldCollision(switchbackGeometry),
    serverCollision: createAuthoredServerCollision(switchbackGeometry),
  }),
  'custom-map': FallbackCustomWorld,
});
export function worldBundle(value, customDefinition = null) {
  const id = normalizeMapId(value);
  if (id === 'custom-map' && customDefinition) return compileCustomWorld(customDefinition);
  return WORLD_BUNDLES[id] || WORLD_BUNDLES[DEFAULT_MAP_ID];
}
