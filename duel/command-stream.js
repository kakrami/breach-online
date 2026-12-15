import { coast, HZ, INPUT_GRACE, MAX_PENDING, move, validInput } from '../duel/motion.js';

// One stream per life and connection. Only commands consume sequence numbers.
// An airborne player can finish a jump even when the input window is full.
export class CommandStream {
  queue = [];
  elapsed = 0;
  credit = 0;
  silence = 0;

  receive(player, commands) {
    if (!Array.isArray(commands) || !commands.length || this.queue.length + commands.length > MAX_PENDING)
      return false;
    let seq = player.ack + this.queue.length;
    let idle = this.queue.at(-1)?.idle ?? player.idle;
    for (const cmd of commands) {
      if (!validInput(cmd) || cmd.seq !== ++seq) return false;
      // A gap is a cumulative count of gravity-only ticks. Bound the work
      // independently of the room's elapsed-time and per-tick limits.
      const next = cmd.idle ?? 0;
      if (next < idle || next > player.idle + 2 * HZ) return false;
      idle = next;
    }
    this.queue.push(...commands);
    return true;
  }

  advance(p) {
    this.credit = Math.min(INPUT_GRACE, this.credit + 1);
    this.elapsed++;
    // Gravity-only ticks also spend room time. They never earn extra moves.
    const budget = Math.min(4, this.elapsed - p.ack - p.idle);
    if (!this.queue.length) {
      if (++this.silence > INPUT_GRACE && !p.pose.grounded) {
        // The room must keep falling while the order of delayed inputs is
        // unknown. Keep just the last confirmed pose, never a position from the client.
        p.fall = { origin: p.fall?.origin ?? p.pose, ticks: (p.fall?.ticks ?? 0) + 1 };
        p.pose = coast(p.pose);
      }
      return null;
    }
    this.silence = 0;
    let pose = p.fall?.origin ?? p.pose;
    let pulse = null,
      steps = 0;
    for (; steps < budget && this.queue.length; steps++) {
      if (this.queue[0].idle > p.idle) {
        pose = coast(pose);
        p.idle++;
        continue;
      }
      if (!this.credit) break;
      this.credit--;
      const cmd = this.queue.shift();
      pose = move(pose, cmd);
      p.ack = cmd.seq;
      // Keep the direction at the event even if another command turns in this batch.
      if (cmd.pulse && !pulse) pulse = { id: p.id, pose, view: cmd.view };
    }
    // Late steps replace provisional time, in order. Only the unfilled
    // remainder still needs gravity. No earlier game events are replayed.
    const remaining = (p.fall?.ticks ?? 0) - steps;
    p.fall = remaining > 0 && !pose.grounded ? { origin: pose, ticks: remaining } : undefined;
    p.pose = coast(pose, remaining);
    return pulse;
  }
}
