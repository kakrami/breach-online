import { lineOfSight, LIMIT } from '../duel/arena.js';
import { distance, nextStop, walkable } from '../duel/navigation.js';
import { HZ, neutral } from '../duel/motion.js';

const turn = (Math.PI * 2) / HZ;
const angle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = (value, max) => Math.max(-max, Math.min(max, value));
const facing = (a, b) => Math.atan2(a.x - b.x, a.z - b.z);

export function visible(a, b) {
  return (
    Math.abs(angle(facing(a, b) - a.yaw)) <= 1.22 &&
    Math.abs(Math.atan2(b.y - a.y, distance(a, b)) - a.pitch) <= 0.95 &&
    lineOfSight(a, b)
  );
}

// Search the arena independently of the hidden player's location.
const edge = LIMIT - 2;
const tour = [
  [0, 0],
  [edge, 3],
  [edge, edge],
  [0, edge],
  [-edge, edge],
  [-edge, 0],
  [-edge, -edge],
  [0, -edge],
  [edge, -edge],
];
export class PracticeBot {
  constructor(seed) {
    this.seed = seed * 349;
    this.mirror = seed % 2 ? 1 : -1;
  }
  random() {
    this.seed = (Math.imul(1664525, this.seed) + 1013904223) >>> 0;
    return this.seed / 4294967296;
  }
  reset(bot, foe, tick) {
    this.self = bot.stream;
    this.other = foe.stream;
    this.last = null;
    this.focus = null;
    this.stop = null;
    this.visibleSince = null;
    this.nextPulse = tick + (tick === 0 ? 90 : 26);
    this.nextPlan = this.nextStride = tick;
    this.side = this.strafe = 0;
    this.regroup = null;
    this.health = bot.hp;
    this.reactAt = Infinity;
    this.index = 0;
  }
  search(a, tick) {
    if (this.last && (tick - this.seenAt > 2 * HZ || distance(a, this.last) < 0.6)) this.last = null;
    if (this.last) return this.last;
    const point = () => ({ x: this.mirror * tour[this.index][0], z: tour[this.index][1] });
    if (distance(a, point()) < 0.65) this.index = (this.index + 1) % tour.length;
    return point();
  }
  input(bot, foe, tick) {
    const a = bot.pose;
    if (this.self !== bot.stream || this.other !== foe.stream) this.reset(bot, foe, tick);
    // Move off the previous line of play between points. The choice
    // uses only the bot's position and seed, never the other spawn.
    if (!foe.hp) {
      if (!this.regroup) {
        const side = Math.abs(a.x) > 1 ? -Math.sign(a.x) : this.mirror;
        this.regroup = { x: side * 2.5, z: -3.5 };
        this.nextPlan = tick;
      }
      if (tick >= this.nextPlan) {
        this.stop = nextStop(a, this.regroup);
        this.nextPlan = tick + 6;
      }
      const target = this.stop ?? this.regroup;
      const direction = angle(facing(a, target) - a.yaw);
      const speed = Math.min(0.72, distance(a, target) * 1.7);
      return {
        ...neutral,
        yaw: a.yaw,
        pitch: a.pitch * 0.96,
        x: -Math.sin(direction) * speed,
        z: Math.cos(direction) * speed,
      };
    }
    // React to a confirmed tag after a short delay. Do not use the
    // attacker's coordinates or anticipate their input.
    if (bot.hp < this.health) this.reactAt = Math.min(this.reactAt, tick + 10);
    this.health = bot.hp;
    const seen = visible(a, foe.pose);
    if (seen) {
      if (this.visibleSince === null) {
        this.visibleSince = tick;
        this.nextPulse = Math.max(this.nextPulse, tick + 18);
        this.nextPlan = tick;
      }
      // Sample in discrete intervals. React to the previous observation
      // so rapid movement can outrun the bot's tracking.
      if ((tick - this.visibleSince) % 6 === 0) {
        this.focus = this.last ?? foe.pose;
        this.last = foe.pose;
      }
      this.seenAt = tick;
    } else if (this.visibleSince !== null) {
      this.reactAt = Infinity;
      this.visibleSince = null;
      this.focus = null;
      this.nextPlan = tick;
    }
    const goal = seen ? this.last : this.search(a, tick);
    const direct = seen && walkable(a, goal);
    if (!direct && (tick >= this.nextPlan || !this.stop || distance(a, this.stop) < 0.2)) {
      this.stop = nextStop(a, goal);
      this.nextPlan = tick + 6;
    }
    const aim = seen ? this.focus : (this.stop ?? goal);
    let heading = facing(a, aim);
    // Look into the arena while moving along its boundary. Keep search
    // direction independent of anything beyond the last visible sample.
    if (!seen && !this.last && Math.max(Math.abs(a.x), Math.abs(a.z)) > LIMIT * 0.7) {
      heading += clamp(angle(facing(a, { x: 0, z: 0 }) - heading), 0.82);
    }
    const delta = angle(heading - a.yaw);
    const yaw = angle(a.yaw + clamp(delta, turn));
    const targetPitch = seen ? Math.atan2(aim.y - a.y - 0.28, Math.max(0.25, distance(a, aim))) : 0;
    const pitch = clamp(a.pitch + clamp(targetPitch - a.pitch, turn * 0.65), 1.35);
    let x = 0,
      z = 0,
      sprint = false;
    if (direct) {
      if (tick >= this.reactAt && this.side) {
        this.side = -Math.sign(this.side) * 0.88;
        this.reactAt = Infinity;
        this.nextStride = tick + 26;
      } else if (tick >= this.nextStride) {
        this.nextStride = tick + 32 + Math.floor(this.random() * 45);
        this.side = (this.random() < 0.5 ? -1 : 1) * (0.35 + 0.45 * this.random());
      }
      // A direction change passes through neutral in a few simulation steps.
      this.strafe += clamp(this.side - this.strafe, 0.09);
      x = this.strafe;
      z = clamp((distance(a, goal) - 9) / 5, 0.82);
      const room = (side) =>
        walkable(a, {
          x: a.x + side * Math.cos(yaw) - z * Math.sin(yaw),
          z: a.z - side * Math.sin(yaw) - z * Math.cos(yaw),
        });
      // If backing up would cross the boundary, slide along it instead.
      if (!room(x) && !room(-x) && z < 0) z = 0;
      if (!room(x) && room(-x)) {
        this.side = -Math.sign(x) * Math.abs(this.side);
        this.strafe = x = 0;
      }
      if (!room(x)) {
        x = 0;
        if (!room(0)) z = 0;
      }
    } else if (this.stop) {
      const bearing = angle(facing(a, this.stop) - yaw);
      const speed = seen ? 0.82 : 1;
      sprint = !seen;
      x = -Math.sin(bearing) * speed;
      z = Math.cos(bearing) * speed;
    }
    const pulse =
      seen &&
      !foe.protected &&
      !bot.cooldown &&
      tick >= this.nextPulse &&
      Math.abs(delta) < 0.075 &&
      Math.abs(targetPitch - pitch) < 0.055;
    if (pulse) this.nextPulse = tick + 36 + Math.floor(this.random() * 20);
    return { ...neutral, x, z, yaw, pitch, sprint, pulse };
  }
}
