import { publicBot } from '../core/snapshots.js';
export class ReplicationService {
  constructor(room) {
    this.room = room;
  }
  broadcastBots(at) {
    const bots = this.room.bots.map(publicBot),
      prev = this.room.botBaseline;
    const seq = (this.room.botSeq = (this.room.botSeq || 0) + 1);
    let full = !prev || at - this.room.botFullAt >= 1000 || prev.length !== bots.length;
    const patches = [];
    // Store immutable comparisons for nested fields that the simulation edits in place.
    this.room.botBaseline = bots.map((bot, i) => {
      const old = prev?.[i],
        row = {},
        patch = {
          id: bot.id,
        };
      if (old?.id !== bot.id) full = true;
      for (const key in bot) {
        const value = bot[key];
        row[key] = value && typeof value === 'object' ? JSON.stringify(value) : value;
        if (!full && row[key] !== old[key]) {
          if (value === undefined) full = true;
          else patch[key] = value;
        }
      }
      patches.push(patch);
      return row;
    });
    if (full) this.room.botFullAt = at;
    let snapshot, delta;
    for (const socket of this.broadcastRecipients()) {
      const compact = !full && socket.compact;
      const message = compact
        ? (delta ??= JSON.stringify({
            t: 'botDelta',
            at,
            seq,
            bots: patches,
          }))
        : (snapshot ??= JSON.stringify({
            t: 'botState',
            at,
            seq,
            bots,
          }));
      try {
        socket.ws.send(message);
      } catch {
        this.room.botBaseline = null;
      }
    }
  }
  broadcastRecipients(except=null) {
    if (this.room.recipientCache) return this.room.recipientCache;
    const recipients = [];
    for (const ws of this.room.ctx.getWebSockets()) {
      if(ws===except&&!this.room.inSimulationBatch)continue;
      const actor = ws.deserializeAttachment();
      if (actor?.clientId && !actor.replaced)
        recipients.push({
          ws,
          compact: actor.botDelta === true,
        });
    }
    if (this.room.inSimulationBatch) this.room.recipientCache = recipients;
    return recipients;
  }
  broadcast(payload, exceptSocket = null) {
    const message = JSON.stringify(payload);
    for (const { ws } of this.broadcastRecipients(exceptSocket)) {
      if (ws === exceptSocket) continue;
      try {
        ws.send(message);
      } catch {}
    }
  }
}
