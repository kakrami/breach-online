import { finiteNumber, clamp, normalizeAngle } from '../core/math.js';
import {
  COMBAT_HISTORY_WINDOW_MS,
  COMBAT_HISTORY_MAX_SAMPLES,
  COMBAT_HISTORY_EXTRAPOLATION_MS,
} from '../core/limits.js';
export class HistoryService {
  constructor(room) {
    this.room = room;
  }
  recordCombatPose(actor, at = Date.now()) {
    const id = actor?.clientId || actor?.id;
    if (!id) return;
    const sample = {
      at: finiteNumber(at, Date.now()),
      x: finiteNumber(actor.x, 0),
      y: finiteNumber(actor.y, 0),
      z: finiteNumber(actor.z, 0),
      yaw: finiteNumber(actor.yaw, 0),
      crouched: !!actor.crouched,
    };
    let history = this.room.combatHistory.get(id);
    if (!history) {
      history = [];
      this.room.combatHistory.set(id, history);
    }
    const last = history[history.length - 1];
    if (last && sample.at < last.at - 2) return;
    if (last && Math.abs(sample.at - last.at) < 1) history[history.length - 1] = sample;
    else history.push(sample);
    const cutoff = sample.at - COMBAT_HISTORY_WINDOW_MS;
    while (history.length > 2 && history[0].at < cutoff) history.shift();
    if (history.length > COMBAT_HISTORY_MAX_SAMPLES)
      history.splice(0, history.length - COMBAT_HISTORY_MAX_SAMPLES);
  }
  combatPoseAt(actor, at) {
    const id = actor?.clientId || actor?.id,
      history = id ? this.room.combatHistory.get(id) : null;
    if (!history?.length) return actor;
    const targetAt = finiteNumber(at, history[history.length - 1].at);
    if (targetAt <= history[0].at)
      return {
        ...actor,
        ...history[0],
      };
    const last = history[history.length - 1];
    if (targetAt >= last.at) {
      if (history.length < 2)
        return {
          ...actor,
          ...last,
        };
      const prev = history[history.length - 2],
        sampleDt = Math.max(0.008, (last.at - prev.at) / 1000),
        extraMs = Math.min(COMBAT_HISTORY_EXTRAPOLATION_MS, Math.max(0, targetAt - last.at)),
        extra = extraMs / 1000;
      let vx = (last.x - prev.x) / sampleDt,
        vz = (last.z - prev.z) / sampleDt,
        vy = (last.y - prev.y) / sampleDt,
        planar = Math.hypot(vx, vz);
      if (planar > 16) {
        const scale = 16 / planar;
        vx *= scale;
        vz *= scale;
      }
      vy = clamp(vy, -13, 9);
      const yawRate = clamp(normalizeAngle(last.yaw - prev.yaw) / sampleDt, -7, 7);
      return {
        ...actor,
        ...last,
        at: last.at + extraMs,
        x: last.x + vx * extra,
        y: last.y + vy * extra,
        z: last.z + vz * extra,
        yaw: last.yaw + yawRate * extra,
      };
    }
    for (let i = 1; i < history.length; i++) {
      const b = history[i];
      if (targetAt > b.at) continue;
      const a = history[i - 1],
        span = Math.max(1, b.at - a.at),
        t = clamp((targetAt - a.at) / span, 0, 1),
        yawDelta = normalizeAngle(b.yaw - a.yaw);
      return {
        ...actor,
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        z: a.z + (b.z - a.z) * t,
        yaw: a.yaw + yawDelta * t,
        crouched: t < 0.5 ? a.crouched : b.crouched,
      };
    }
    return actor;
  }
}
