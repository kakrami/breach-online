import { TACTICAL_PULSES, PULSE_REPAIR_HP, PULSE_DISRUPT_MS } from '../tactical-pulses.js';
import { combatantsAreFriendly, matchMode } from '../core/rules.js';
import { freshAmmo } from '../core/inventory.js';
import { sendLoadout } from '../core/snapshots.js';
import { sendJson } from '../core/http.js';

export function detonateTacticalPulse(room, g, now) {
  const spec = TACTICAL_PULSES[g.kind];
  if (!spec) return false;
  const mode = matchMode(room.metaCache?.match);
  room.replication.broadcast({ t: 'tacticalPulse', kind: g.kind, id: g.id, x: g.x, y: g.y, z: g.z, radius: spec.radius, at: now });
  const apply = (actor, id, socket) => {
    if (!id || actor.replaced || actor.hp <= 0 || now < (actor.wastedUntil || 0) || now < (actor.abductedUntil || 0) || actor.zombie || actor.infected) return;
    const friendly = id === g.ownerId || combatantsAreFriendly(mode, g.ownerId, g.ownerTeam, id, actor.team);
    if (friendly === (g.kind === 'disrupt')) return;
    const {x, y, z} = actor;
    if (Math.hypot(g.x - x, g.y - (y + 1), g.z - z) > spec.radius ||
        !room.world.serverCollision.blastHasLineOfSight(g.x,g.y,g.z,x,y+1,z)) return;
    let amount = 0;
    if (g.kind === 'repair') {
      amount = Math.min(PULSE_REPAIR_HP, Math.max(0, (actor.maxHp || 100) - actor.hp));
      actor.hp += amount;
    } else if (g.kind === 'cleanse') {
      const veiled=room.rewards?.veil?.(id,now);
      if(veiled)room.rewards.clearVeil(id,now);
      amount = Number(!!veiled||(actor.flashUntil || 0) > now || (actor.equipmentDisruptedUntil || 0) > now);
      actor.flashUntil = actor.flashPower = actor.flashDurationMs = 0;
      actor.equipmentDisruptedUntil = 0;
    } else if (g.kind === 'supply') {
      const weapon = actor.weapon, full = freshAmmo(actor)[weapon];
      if (!Number.isFinite(full) || !actor.ammo || !Number.isFinite(actor.ammo[weapon])) return;
      amount = Math.min(Math.ceil(full / 2), Math.max(0, full - actor.ammo[weapon]));
      actor.ammo[weapon] += amount;
    } else if (g.kind === 'disrupt') {
      actor.equipmentDisruptedUntil = Math.max(now + PULSE_DISRUPT_MS, actor.equipmentDisruptedUntil || 0);
      if (actor.combatAction === 'equipmentAim') {
        actor.combatAction = 'ready';
        actor.combatActionKind = '';
        actor.combatReadyAt = 0;
      }
      amount = PULSE_DISRUPT_MS;
    }
    if (!amount) return;
    if (socket) {
      socket.serializeAttachment(actor);
      if (g.kind === 'supply') sendLoadout(socket, actor, { action: 'supplyPulse' });
      sendJson(socket, { t: 'tacticalPulseEffect', kind: g.kind, amount, until: actor.equipmentDisruptedUntil || 0 });
    }
    if (g.kind === 'repair') room.replication.broadcast({ t: 'health', id, hp: actor.hp });
  };
  for (const socket of room.ctx.getWebSockets()) {
    const actor = socket.deserializeAttachment() || {};
    apply(actor, actor.clientId, socket);
  }
  for (const actor of room.bots) apply(actor, actor.id, null);
  return true;
}
