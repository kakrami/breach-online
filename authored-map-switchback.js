// An original desert aqueduct district. Blue starts north; Red starts south.
// West: long promenade. Center: staggered spillway. East: narrow service alleys.
const walls = [
  [-61, -27, 3, 55, 5], [-61, 27, 3, 55, 5],
  [61, -27, 3, 55, 5], [61, 27, 3, 55, 5],
  [-30, -54, 62, 3, 5], [30, -54, 62, 3, 5],
  [-30, 54, 62, 3, 5], [30, 54, 62, 3, 5],
  [-29, -17, 14, 25, 4.4], [-29, 17, 14, 25, 4.4],
  [23, -18, 14, 27, 4.8], [23, 18, 14, 27, 4.8],
  [-1, -8, 16, 3, 3.2], [3, 9, 16, 3, 3.2],
  [48, -12, 23, 4, 3.8], [40, 10, 17, 4, 3.8],
  [0, -37, 30, 3, 4], [0, 37, 30, 3, 4],
  [-51, -32, 12, 3, 3.1], [-51, 32, 12, 3, 3.1],
];
const cover = [
  [-48, -10, 4, 3, 1.8, 'crate'], [-42, 12, 5, 2, 1.8, 'crate'],
  [-49, 23, 3, 3, 1.4, 'crate'], [-43, -24, 3, 3, 1.4, 'crate'],
  [-19, -20, 3, 3, 1.6, 'crate'], [10, 23, 3, 3, 1.6, 'crate'],
  [0, 0, 3, 3, 1.6, 'crate'], [35, -24, 3, 3, 1.5, 'crate'],
  [51, 25, 3, 3, 1.5, 'crate'], [45, -36, 4, 3, 1.5, 'crate'],
  [42, 37, 4, 3, 1.5, 'crate'], [-22, -46, 4, 3, 1.5, 'crate'],
  [22, 46, 4, 3, 1.5, 'crate'],
];
const boxes = (entries, label) =>
  entries.map(([x, z, w, d, h, kind = 'boundary'], i) => ({
    x, z, w, d, h, kind, id: 'switchback-' + label + '-' + (i + 1),
  }));
const blue = [[-13,-47],[-7,-47],[0,-47],[7,-47],[13,-47],[-12,-42],[-7,-42],[7,-42],[12,-42],[0,-43]];
const red = blue.map(([x,z]) => [-x,-z]);
export const SWITCHBACK_MAP = {
  schema: 'breach-authored-map',
  schemaVersion: 3,
  meta: { id: 'switchback', name: 'SWITCHBACK' },
  theme: 'rig',
  terrain: { preset: 'flat' },
  environment: { sunElevation: 53, sunAzimuth: 132, ambient: 0.76, fogAmount: 0.07 },
  arenaLimit: 64,
  minimapLimit: 63,
  roads: [
    { x: -49, z: 0, w: 101, d: 11, rot: 90, kind: 'dirt' },
    { x: 0, z: -34, w: 111, d: 5, kind: 'alley' },
    { x: 0, z: 34, w: 111, d: 5, kind: 'alley' },
    { x: 0, z: 0, w: 104, d: 5, kind: 'alley' },
  ],
  staticBoxes: [...boxes(walls, 'masonry'), ...boxes(cover, 'cover')],
  buildings: [
    { id: 'switchback-north-station', x: 49, z: -44, w: 12, d: 10, floorH: 3.05, levels: 2, style: 'stone' },
    { id: 'switchback-south-station', x: -49, z: 44, w: 12, d: 10, floorH: 3.05, levels: 2, style: 'stone' },
  ],
  combatFlowNodes: [[-46,-34],[-46,0],[-46,34],[-13,-29],[-14,1],[14,1],[14,29],[35,-30],[32,-2],[52,-1],[52,20],[35,30]].map(([x,z]) => ({x,z})),
  spawnSets: {
    blue, red,
    ffa: [...blue, ...red, [-46,-34],[-41,-3],[-46,34],[-12,-29],[12,29],[33,-30],[52,1],[36,32]],
  },
};
