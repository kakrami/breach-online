import { SNAPSHOT_TICKS } from './duel/timeline.js';
import { Match } from './duel/match.js';
import { fixedClock, HZ } from './duel/motion.js';
export const roomPath = /^\/duel\/([A-Z0-9]{5})$/;
export class Room {
  constructor(done) {
    this.done = done;
    this.seats = [null, null];
    this.match = new Match();
  }
  attach(socket) {
    let id = -1;
    const reject = (message) => socket.close(4000, message);
    const hello = setTimeout(() => reject('Join timed out'), 6000);
    socket.addEventListener('message', (e) => {
      if (typeof e.data !== 'string' || e.data.length > 5000) return reject('Invalid message');
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return reject('Invalid message');
      }
      if (id >= 0) {
        if (this.seats[id]?.socket !== socket) return;
        if (msg?.type === 'leave') {
          this.finish('Opponent left');
          return;
        }
        this.match.receive(id, msg);
        return;
      }
      clearTimeout(hello);
      if (
        msg?.type !== 'join' ||
        !['host', 'guest', 'resume'].includes(msg.mode) ||
        typeof msg.key !== 'string' ||
        !/^[a-f0-9]{32}$/.test(msg.key)
      )
        return reject('Invalid join');
      let index = msg.mode === 'host' ? 0 : 1;
      if (msg.mode === 'resume') {
        index = this.seats.findIndex((seat) => seat?.key === msg.key);
        if (index < 0) return reject('Room expired');
      } else {
        if (index === 1 && !this.seats[0]) return reject('Room not found');
        // The initial reply may be lost after reserving a seat. A retry
        // still uses host/guest until the client receives its first joined.
        const seat = this.seats[index];
        if ((seat && seat.key !== msg.key) || this.seats[1 - index]?.key === msg.key)
          return reject('Room full');
      }
      id = index;
      const previous = this.seats[id]?.socket;
      this.seats[id] = { socket, key: msg.key };
      if (previous) previous.close(4001, 'Session replaced');
      this.match.connect(id);
      socket.send(JSON.stringify({ type: 'joined', id }));
      if (!this.timer) {
        const step = fixedClock(() => this.tick());
        this.timer = setInterval(() => step(Date.now()), 1000 / HZ);
      }
    });
    socket.addEventListener('close', () => {
      clearTimeout(hello);
      if (this.seats[id]?.socket !== socket) return;
      this.seats[id].socket = null;
      this.seats[id].expires = Date.now() + 12000;
      this.match.disconnect(id);
    });
    socket.addEventListener('error', () => {
      try {
        socket.close(4002, 'Connection lost');
      } catch {}
    });
  }
  finish(reason) {
    clearInterval(this.timer);
    this.timer = null;
    const seats = this.seats;
    this.seats = [null, null];
    this.match = new Match();
    for (const s of seats) s?.socket?.close(4000, reason);
    this.done();
  }
  tick() {
    const now = Date.now();
    if (this.seats.some((s) => s && !s.socket && s.expires < now) || this.match.frame >= HZ * 1800) {
      this.finish('Room closed');
      return;
    }
    this.match.tick();
    if (this.match.frame % SNAPSHOT_TICKS) return;
    const state = this.match.snapshot();
    const data = JSON.stringify(state);
    for (const [id, seat] of this.seats.entries()) {
      const s = seat?.socket;
      if (s?.readyState === 1 && !(s.bufferedAmount > 65536)) {
        try {
          // Send the clip once, to its viewer, on the next writable snapshot.
          const replay = this.match.replays[id];
          if (replay && seat.sentReplay !== replay.frame) {
            s.send(JSON.stringify({ ...state, replay }));
            seat.sentReplay = replay.frame;
          } else s.send(data);
        } catch {
          s.close(4002, 'Connection lost');
        }
      }
    }
  }
}
