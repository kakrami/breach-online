import { actorDimensions } from './actor-rules.js';
import { ladderBottomExitPoint, ladderTopExitPoint } from './movement-model.js';
import { navigationData } from './navigation-data.js';

// Keep x-major neighbor order. A* uses it to break ties between equal paths.
export const directions = [
  [-1, -1],
  [-1, 0],
  [-1, 1],
  [0, -1],
  [0, 1],
  [1, -1],
  [1, 0],
  [1, 1],
];
export function createNavigationGrid(world, encoded = navigationData[world.id]) {
  const g = world.geometry,
    c = world.worldCollision,
    step = 1.5,
    radius = g.PLAYER_RADIUS || 0.34,
    height = g.PLAYER_HEIGHT || 1.8,
    extent = Math.ceil((g.ARENA_LIMIT - 1) / step) - 1,
    width = 2 * extent + 1,
    cells = width * width,
    nodes = new Array(cells),
    edges = new Array(cells);
  // One byte of directed edges per cell, then two bits per cell for support.
  // Uploaded maps compute the same cells on demand from their own geometry.
  const data = encoded ? atob(encoded) : null;
  if (data && data.length !== cells + Math.ceil(cells / 4))
    throw Error('Invalid navigation grid for ' + world.id);
  function node(ix, iz) {
    if (Math.abs(ix) > extent || Math.abs(iz) > extent) return null;
    const k = (ix + extent) * width + iz + extent;
    if (nodes[k] !== undefined) return nodes[k];
    // 0 = blocked, 1 = terrain, 2 = support above terrain. Calculate the
    // exact height from the same world without quantizing any coordinates.
    const support = data ? (data.charCodeAt(cells + (k >> 2)) >> (2 * (k & 3))) & 3 : 2;
    if (!support) return null;
    const x = ix * step,
      z = iz * step,
      ground = g.terrainHeight(x, z),
      y = support === 1 ? ground : g.worldSupportHeight(x, z, ground + 0.5, false, radius);
    const valid = data !== null || (y - ground < 0.65 && !c.worldBlockedAt(x, z, y, height, radius));
    return (nodes[k] = valid
      ? { x, y, z, ix, iz, key: k, search: 0, closed: 0, cost: Infinity, via: null }
      : null);
  }
  function clear(a, b) {
    const d = Math.hypot(b.x - a.x, b.z - a.z),
      count = Math.max(1, Math.ceil(d / 0.6));
    let px = a.x,
      py = a.y,
      pz = a.z;
    for (let i = 1; i <= count; i++) {
      const x = a.x + ((b.x - a.x) * i) / count,
        z = a.z + ((b.z - a.z) * i) / count,
        y = g.worldSupportHeight(x, z, py + 0.5, false, radius);
      if (Math.abs(y - py) > 0.65 || c.worldMoveBlockedAt(x, z, y, px, pz, height, radius, py)) return false;
      px = x;
      py = y;
      pz = z;
    }
    return Math.abs(py - b.y) < 0.8;
  }
  function neighbors(n) {
    if (edges[n.key]) return edges[n.key];
    const out = [],
      mask = data ? data.charCodeAt(n.key) : 255;
    for (let i = 0; i < directions.length; i++) {
      if (!(mask & (1 << i))) continue;
      const b = node(n.ix + directions[i][0], n.iz + directions[i][1]);
      if (b && (data || clear(n, b))) out.push(b);
    }
    return (edges[n.key] = out);
  }
  return { node, neighbors, clear, step, radius, height, extent, width, cells };
}

export function createBotNavigator(world) {
  const g = world.geometry,
    c = world.worldCollision;
  const { node, neighbors, clear, step, radius, height, cells, extent, width } = createNavigationGrid(world);
  const nearBody = new Uint8Array(cells);
  const ladderConnections = new Map(),
    dropConnections = new Map(),
    routeMemo = new Map();
  // Route calls are synchronous. A search number invalidates the previous
  // costs and parents without allocating a Map and Set for every bot.
  let search = 0;
  const diagonal = Math.hypot(step, step);
  let routeMemoPoints = 0;
  const routeStats = { hits: 0, misses: 0 };
  function closest(p, allowed = () => true, segment = () => true) {
    const ix = Math.round(p.x / step),
      iz = Math.round(p.z / step),
      candidates = [];
    for (let x = -2; x <= 2; x++)
      for (let z = -2; z <= 2; z++) {
        const n = node(ix + x, iz + z);
        if (n && allowed(n)) candidates.push(n);
      }
    return candidates
      .sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))
      .find((n) => clear(p, n) && segment(p, n));
  }
  function route(from, to, actors = []) {
    // Limit dynamic collision checks to actors near this edge. Keep the
    // original sample spacing and vertical overlap test for those actors.
    const bodies = actors
      .filter((p) => p.hp > 0)
      .map((p) => {
        const body = actorDimensions(p, { height, radius, crouchHeight: g.CROUCH_HEIGHT || 1.15 });
        return { x: p.x, y: p.y, z: p.z, top: p.y + body.height - 0.08, reach: radius + body.radius + 0.08 };
      });
    // For a one-cell edge, only a body within one step plus its reach
    // of the start can overlap the segment. Keep the original narrow tests
    // for those cells and for both off-grid endpoints.
    nearBody.fill(0);
    for (const p of bodies) {
      const padding = p.reach + step;
      const x0 = Math.max(0, extent + Math.floor((p.x - padding) / step)),
        x1 = Math.min(width - 1, extent + Math.ceil((p.x + padding) / step)),
        z0 = Math.max(0, extent + Math.floor((p.z - padding) / step)),
        z1 = Math.min(width - 1, extent + Math.ceil((p.z + padding) / step));
      if (z0 <= z1) for (let x = x0; x <= x1; x++) nearBody.fill(1, x * width + z0, x * width + z1 + 1);
    }
    const intersects = (p, x, y, z) =>
      y + height - 0.08 > p.y && y < p.top && Math.hypot(x - p.x, z - p.z) < p.reach;
    const allowed = (n) => {
      for (const p of bodies)
        if (Math.abs(n.x - p.x) <= p.reach && Math.abs(n.z - p.z) <= p.reach && intersects(p, n.x, n.y, n.z))
          return false;
      return true;
    };
    const segment = (a, b) => {
      if (!bodies.length) return true;
      const minX = Math.min(a.x, b.x),
        maxX = Math.max(a.x, b.x),
        minZ = Math.min(a.z, b.z),
        maxZ = Math.max(a.z, b.z);
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 0.3));
      for (const p of bodies) {
        if (p.x < minX - p.reach || p.x > maxX + p.reach || p.z < minZ - p.reach || p.z > maxZ + p.reach)
          continue;
        for (let i = 1; i <= steps; i++)
          if (
            intersects(
              p,
              a.x + ((b.x - a.x) * i) / steps,
              a.y + ((b.y - a.y) * i) / steps,
              a.z + ((b.z - a.z) * i) / steps,
            )
          )
            return false;
      }
      return true;
    };
    const target = {
        x: to.x,
        z: to.z,
        y: g.worldSupportHeight(to.x, to.z, g.terrainHeight(to.x, to.z) + 0.5, false, radius),
      },
      start = closest(from, allowed, segment),
      end = closest(target, allowed);
    if (!start || !end) return [];
    // Static graph routes are immutable for this navigator's compiled world.
    // Reuse lattice paths, not actor coordinates or dynamic-body decisions.
    const memoKey = actors.length ? null : start.key + '>' + end.key;
    const finish = (path) => {
      const copy = path.map((p) => ({ ...p }));
      if (copy.length && clear(end, target) && segment(end, target)) copy.push(target);
      return copy;
    };
    if (memoKey && routeMemo.has(memoKey)) {
      const saved = routeMemo.get(memoKey);
      routeMemo.delete(memoKey);
      routeMemo.set(memoKey, saved);
      routeStats.hits++;
      return finish(saved);
    }
    routeStats.misses++;
    const remember = (path) => {
      if (memoKey) {
        routeMemo.set(memoKey, path);
        routeMemoPoints += path.length;
        while (routeMemo.size > 1024 || routeMemoPoints > 32768) {
          const oldest = routeMemo.keys().next().value;
          routeMemoPoints -= routeMemo.get(oldest).length;
          routeMemo.delete(oldest);
        }
      }
      return finish(path);
    };
    const id = ++search;
    start.cost = 0;
    start.search = id;
    start.via = null;
    const open = [],
      heur = (n) => Math.hypot(n.x - end.x, n.z - end.z);
    const push = (n, f) => {
      let i = open.length;
      open.push(null);
      while (i) {
        const p = (i - 1) >> 1;
        if (open[p].f <= f) break;
        open[i] = open[p];
        i = p;
      }
      open[i] = { n, f };
    };
    const pop = () => {
      const first = open[0],
        last = open.pop();
      if (open.length) {
        let i = 0;
        while (i * 2 + 1 < open.length) {
          let ch = i * 2 + 1;
          if (ch + 1 < open.length && open[ch + 1].f < open[ch].f) ch++;
          if (open[ch].f >= last.f) break;
          open[i] = open[ch];
          i = ch;
        }
        open[i] = last;
      }
      return first.n;
    };
    push(start, heur(start));
    let found = null,
      expanded = 0;
    while (open.length && expanded < 9000) {
      const n = pop();
      if (n.closed === id) continue;
      n.closed = id;
      expanded++;
      if (n.key === end.key) {
        found = n;
        break;
      }
      for (const b of neighbors(n)) {
        const d = n.cost + (b.ix !== n.ix && b.iz !== n.iz ? diagonal : step);
        if ((b.search !== id || d < b.cost) && (!nearBody[n.key] || (allowed(b) && segment(n, b)))) {
          b.search = id;
          b.cost = d;
          b.via = n;
          push(b, d + heur(b) * 1.05);
        }
      }
    }
    if (!found) return remember([]);
    const path = [];
    for (let n = found; n; n = n.via) path.push({ x: n.x, y: n.y, z: n.z });
    return remember(path.reverse());
  }
  // A directed drop is physical movement, not a teleport. Scan supported roof
  // approaches and validate the entire falling capsule plus the landing route.
  function dropExit(from, to) {
    if (from.y - g.terrainHeight(from.x, from.z) <= 0.65) return null;
    const cacheKey = `${Math.round(from.x)},${Math.round(from.y * 4)},${Math.round(from.z)}`;
    let options = dropConnections.get(cacheKey);
    if (!options) {
      options = [];
      for (let direction = 0; direction < 16; direction++) {
        const angle = (direction * Math.PI) / 8;
        let px = from.x,
          pz = from.z,
          py = from.y;
        for (let n = 1; n <= 40; n++) {
          const x = from.x + Math.sin(angle) * n * 0.6,
            z = from.z + Math.cos(angle) * n * 0.6;
          if (Math.abs(x) >= g.ARENA_LIMIT - 1 || Math.abs(z) >= g.ARENA_LIMIT - 1) break;
          const support = g.worldSupportHeight(x, z, py + 0.45, false, radius);
          if (support - py > 0.65 || c.worldMoveBlockedAt(x, z, py, px, pz, height, radius, py)) break;
          const drop = py - support;
          if (drop > 0.65) {
            if (drop > 6) break;
            let valid = true;
            for (let y = py; y > support + 0.02; y -= 0.25)
              if (c.worldBlockedAt(x, z, y, height, radius)) {
                valid = false;
                break;
              }
            if (valid && !c.worldBlockedAt(x, z, support, height, radius))
              options.push({ x, y: py, z, drop: true, landing: { x, y: support, z } });
            break;
          }
          px = x;
          pz = z;
          py = support;
        }
      }
      if (dropConnections.size > 512) dropConnections.clear();
      dropConnections.set(cacheKey, options);
    }
    return (
      options
        .slice()
        .sort(
          (a, b) =>
            Math.hypot(a.x - from.x, a.z - from.z) +
            Math.hypot(to.x - a.x, to.z - a.z) -
            Math.hypot(b.x - from.x, b.z - from.z) -
            Math.hypot(to.x - b.x, to.z - b.z),
        )
        .find((p) => clear(p.landing, to) || route(p.landing, to).length) || null
    );
  }
  // Height alone cannot identify a connected floor: terrain can slope between
  // ladder base and target. Validate actual walking routes at both ladder ends.
  function walkReachable(from, to) {
    if (clear(from, to)) return true;
    const path = route(from, to),
      end = path.at(-1);
    return !!end && Math.hypot(end.x - to.x, end.z - to.z) < 4 && Math.abs(end.y - to.y) < 0.8;
  }
  function ladderApproach(from, to) {
    let best = null;
    for (const ladder of g.LADDERS || [])
      for (const up of [true, false]) {
        const bottom = ladderBottomExitPoint(ladder, radius),
          top = ladderTopExitPoint(ladder, radius),
          entry = up ? bottom : top,
          exit = up ? top : bottom;
        if (!walkReachable(from, entry)) continue;
        const k = `${ladder.id}:${up}:${Math.round(to.x / 3)},${Math.round(to.y)},${Math.round(to.z / 3)}`;
        if (!ladderConnections.has(k)) {
          if (ladderConnections.size >= 2048) ladderConnections.delete(ladderConnections.keys().next().value);
          ladderConnections.set(k, walkReachable(exit, to));
        }
        if (!ladderConnections.get(k)) continue;
        const score =
          Math.hypot(entry.x - from.x, entry.z - from.z) +
          Math.abs(top.y - bottom.y) +
          Math.hypot(exit.x - to.x, exit.z - to.z);
        if (!best || score < best.score)
          best = {
            ...entry,
            score,
            ladderDirX: up ? -ladder.nx : ladder.nx,
            ladderDirZ: up ? -ladder.nz : ladder.nz,
          };
      }
    return best;
  }
  function approach(from, to) {
    if (
      (Math.abs(from.y - g.terrainHeight(from.x, from.z)) < 0.7 &&
        Math.abs(to.y - g.terrainHeight(to.x, to.z)) < 0.7) ||
      clear(from, to)
    )
      return to;
    return ladderApproach(from, to) || dropExit(from, to) || to;
  }
  function reachable(from, to) {
    return walkReachable(from, to) || !!ladderApproach(from, to) || !!dropExit(from, to);
  }
  return {
    route,
    clear,
    approach,
    reachable,
    dropExit,
    cacheStats: () => ({ ...routeStats, entries: routeMemo.size, points: routeMemoPoints }),
  };
}
