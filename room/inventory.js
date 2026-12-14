import { resolveWeaponSpec } from '../game-config.js';
import { safeWeapon, effectiveWeaponRules, attachmentsForPlayerWeapon } from '../core/inventory.js';
import { sendLoadout } from '../core/snapshots.js';
export class InventoryService {
  constructor(room) {
    this.room = room;
  }
  advanceReloadState(me, now, settings) {
    if (!me?.reloadAt || now < me.reloadAt) return '';
    const weapon = safeWeapon(me.reloadWeapon || me.weapon);
    if (weapon === 'shotgun') {
      const rules = effectiveWeaponRules(settings, me, 'shotgun'),
        mag = rules.spec.mag;
      me.ammo.shotgun = Math.min(mag, me.ammo.shotgun + 1);
      const continues = me.ammo.shotgun < mag;
      me.reloadAt = continues ? now + rules.reloadMs : 0;
      me.reloadWeapon = continues ? 'shotgun' : '';
      return 'reloadShell';
    }
    me.ammo[weapon] = resolveWeaponSpec(weapon, attachmentsForPlayerWeapon(me, weapon)).mag;
    me.reloadAt = 0;
    me.reloadWeapon = '';
    return 'reloadComplete';
  }
  advanceReloadForSocket(socket, me, now, settings) {
    const action = this.advanceReloadState(me, now, settings);
    if (!action) return me;
    socket.serializeAttachment(me);
    sendLoadout(socket, me, {
      action,
      accepted: true,
    });
    if (action === 'reloadShell')
      this.room.replication.broadcast(
        {
          t: 'reloadShell',
          id: me.clientId,
          weapon: 'shotgun',
          reloadAt: me.reloadAt || 0,
        },
        socket,
      );
    return me;
  }
  advanceHumanReloads(now, settings) {
    for (const socket of this.room.ctx.getWebSockets()) {
      let player = socket.deserializeAttachment() || {};
      if (!player.clientId || player.replaced || player.godMode) continue;
      this.advanceReloadForSocket(socket, player, now, settings);
    }
  }
}
