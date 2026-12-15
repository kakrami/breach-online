import { HZ } from '../duel/motion.js';
export const SNAPSHOT_TICKS = 3;
export const SNAPSHOT_MS = (1000 * SNAPSHOT_TICKS) / HZ;
export const MAX_VIEW_AGE = HZ / 4;

// Every pose is immutable. An interpolated pose exists only for a read, never
// in the simulation. Do not draw an intermediate position across life changes.
export function blend(a, b, t) {
  if (!a || a.stream !== b.stream || !a.hp || !b.hp || t >= 1) return b.pose;
  return mixPose(a.pose, b.pose, t);
}
export function mixPose(p, q, t) {
  if (t <= 0) return p;
  if (t >= 1) return q;
  const angle = q.yaw - p.yaw;
  const r = {
    ...q,
    grounded: p.grounded && q.grounded,
    yaw: p.yaw + t * Math.atan2(Math.sin(angle), Math.cos(angle)),
  };
  for (const k of ['x', 'y', 'z', 'pitch']) r[k] = p[k] + t * (q[k] - p[k]);
  return r;
}

// A small ring of the poses the room publishes. Clients reference the frame
// they actually rendered. Never accept a target position from an input packet.
export class Timeline {
  samples = new Map();
  record(frame, players) {
    if (frame % SNAPSHOT_TICKS) return;
    this.samples.set(
      frame,
      players.map(({ pose, stream, hp, protected: shield }) => ({ pose, stream, hp, shield })),
    );
    this.samples.delete(frame - HZ - SNAPSHOT_TICKS);
  }
  resolve(id, view, now, current) {
    if (!current.hp || current.protected) return null;
    if (view == null) return current.pose; // Server-controlled bot
    if (
      view.stream !== current.stream ||
      !Number.isFinite(view.frame) ||
      view.frame < 0 ||
      view.frame > now
    )
      return null;
    // Beyond the history window, use the current pose without compensation.
    if (now - view.frame > MAX_VIEW_AGE) return current.pose;
    return this.at(id, view.frame, current.stream, true);
  }
  at(id, frame, stream, checkShield = false) {
    const left = Math.floor(frame / SNAPSHOT_TICKS) * SNAPSHOT_TICKS;
    const a = this.samples.get(left)?.[id];
    if (!a || a.stream !== stream || !a.hp || (checkShield && a.shield)) return null;
    if (left === frame) return a.pose;
    const b = this.samples.get(left + SNAPSHOT_TICKS)?.[id];
    if (!b || b.stream !== stream || !b.hp || (checkShield && b.shield)) return null;
    return blend(a, b, (frame - left) / SNAPSHOT_TICKS);
  }
  // Use the actual scoring pair as the last frame, including a turn within
  // a single batch. Only the lead-in comes from the periodic snapshots.
  replay(now, players, { id, pose, view, target }) {
    const victim = 1 - id;
    const lag = view && now - view.frame <= MAX_VIEW_AGE ? now - view.frame : 0;
    const samples = [{ frame: now, from: pose, to: target }];
    let frame = Math.floor((now - 1) / SNAPSHOT_TICKS) * SNAPSHOT_TICKS;
    for (; frame >= now - (HZ - MAX_VIEW_AGE); frame -= SNAPSHOT_TICKS) {
      const from = this.at(id, frame, players[id].stream);
      const to = this.at(victim, frame - lag, players[victim].stream);
      if (!from || !to) break;
      samples.push({ frame, from, to });
    }
    return { frame: now, stream: players[victim].stream, samples: samples.reverse() };
  }
}
