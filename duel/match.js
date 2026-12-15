import { Timeline } from '../duel/timeline.js';
import { PracticeBot, visible } from '../duel/bot.js';
import { tracePulse } from '../duel/arena.js';
import { CommandStream } from '../duel/command-stream.js';
import { move, HZ, spawn } from '../duel/motion.js';

export const PULSE_TICKS = 12;
export const DURATION = 90 * HZ,
  GOAL = 5;
function player(id, stream) {
  return {
    id,
    stream,
    pose: spawn(id),
    ack: 0,
    idle: 0,
    score: 0,
    hp: 3,
    protected: 0,
    revive: 0,
    cooldown: 0,
    flash: 0,
  };
}
// The room owns the authoritative state. Clients supply controls only.
export class Match {
  constructor({ practice = false, duration = DURATION, seed = 0 } = {}) {
    this.practice = practice;
    this.seed = seed;
    this.duration = duration;
    this.frame = 0;
    this.round = 0;
    this.nextStream = 1;
    this.connected = [false, practice];
    this.ready = [false, practice];
    this.restart();
  }
  restart() {
    this.round++;
    if (this.practice) this.bot = new PracticeBot(this.seed + this.round);
    this.timeline = new Timeline();
    this.replays = [null, null];
    this.remaining = this.duration;
    // Round totals survive respawn and reconnection. Only the results need them.
    this.stats = [0, 1].map(() => ({ pulses: 0, hits: 0 }));
    this.count = 2 * HZ;
    this.phase = 'waiting';
    this.winner = null;
    this.players = [0, 1].map((id) => player(id, this.nextStream++));
    this.inputs = [new CommandStream(), new CommandStream()];
  }
  resetStream(id) {
    this.replays[id] = null;
    const player = this.players[id];
    player.stream = this.nextStream++;
    player.ack = player.idle = 0;
    player.fall = undefined;
    player.event = undefined;
    player.flash = 0;
    this.inputs[id] = new CommandStream();
  }
  connect(id) {
    this.connected[id] = true;
    this.resetStream(id);
  }
  disconnect(id) {
    this.connected[id] = false;
    // Discarding accepted inputs requires a new sequence for the peer too.
    // A quick rejoin may occur between two snapshots of an active round.
    this.timeline = new Timeline();
    this.replays = [null, null];
    this.resetStream(1 - id);
    this.inputs[id] = null;
    if (this.phase !== 'ended') this.phase = 'waiting';
  }
  receive(id, msg) {
    if (!this.connected[id] || !msg || msg.round !== this.round) return false;
    if (msg.type === 'again' && this.phase === 'ended') {
      this.ready[id] = true;
      if (this.ready.every(Boolean)) {
        this.restart();
        this.ready = [false, this.practice];
      }
      return true;
    }
    const p = this.players[id];
    if (this.phase !== 'active' || !p.hp || msg.type !== 'input' || msg.stream !== p.stream) return false;
    return this.inputs[id].receive(p, msg.commands);
  }
  end(winner = null) {
    this.phase = 'ended';
    this.winner = winner;
  }
  tick() {
    this.frame++;
    if (this.phase === 'ended' || !this.connected.every(Boolean)) return;
    this.advance();
    this.timeline.record(this.frame, this.players);
  }
  advance() {
    if (this.count > 0) {
      this.phase = 'countdown';
      this.count--;
      return;
    }
    this.phase = 'active';
    const shots = [];
    for (const p of this.players) {
      const i = p.id;
      if (!p.hp) {
        if (--p.revive === 0) {
          this.replays[i] = null;
          this.players[i] = { ...player(i, this.nextStream++), score: p.score, protected: HZ };
          this.inputs[i] = new CommandStream();
        }
        continue;
      }
      if (p.protected) p.protected--;
      if (p.flash) p.flash--;
      if (p.event && this.frame - p.event.frame >= PULSE_TICKS) p.event = undefined;
      if (p.cooldown) p.cooldown--;
      let pulse = null;
      if (this.practice && i === 1) {
        const cmd = this.bot.input(p, this.players[0], this.duration - this.remaining);
        p.pose = move(p.pose, cmd);
        if (cmd.pulse && visible(p.pose, this.players[0].pose)) pulse = { id: i, pose: p.pose };
      } else pulse = this.inputs[i].advance(p);
      if (pulse && !p.cooldown) {
        p.protected = 0;
        p.cooldown = PULSE_TICKS;
        p.flash = 5;
        this.stats[i].pulses++;
        shots.push(pulse);
      }
    }
    // Resolve both players after movement so swapping the slot order gives no advantage.
    const tags = [];
    for (const shot of shots) {
      const { id, pose, view } = shot;
      const other = 1 - id;
      const peer = this.players[other];
      const target = this.timeline.resolve(other, view, this.frame, peer);
      const shield = peer.hp && peer.protected;
      const contact = tracePulse(pose, target ?? (shield ? peer.pose : null));
      if (contact.kind === 'tag') {
        if (!target) contact.kind = 'shield';
        else {
          if (peer.hp === 1) contact.kind = 'point';
          tags.push({ ...shot, target });
        }
      }
      this.players[id].event = { frame: this.frame, ...contact };
    }
    for (const tag of tags) {
      const i = tag.id;
      this.stats[i].hits++;
      const target = this.players[1 - i];
      if (--target.hp === 0) {
        this.replays[target.id] = this.timeline.replay(this.frame, this.players, tag);
        target.revive = HZ * 2;
        this.inputs[target.id] = null;
        this.players[i].score++;
      }
    }
    const [a, b] = this.players.map((p) => p.score);
    if (--this.remaining <= 0 || Math.max(a, b) >= GOAL) this.end(a === b ? null : a > b ? 0 : 1);
  }
  snapshot() {
    return {
      frame: this.frame,
      phase: this.phase,
      round: this.round,
      remaining: this.remaining,
      count: this.count,
      winner: this.winner,
      ...(this.phase === 'ended' && {
        results: { elapsed: this.duration - this.remaining, stats: this.stats.map((row) => ({ ...row })) },
      }),
      connected: [...this.connected],
      ready: [...this.ready],
      players: this.players.map((p) => ({ ...p })),
    };
  }
}
