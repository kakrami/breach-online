import { soccerStyle,soccerTarget,soccerDirection } from '../soccer-rules.js';
import { PLAYER_HEIGHT } from '../world-geometry.js';
import {
  weaponFamily,
  normalizeMelee,
  MELEE_SPECS,
  REPLAY_SKIP_RESPAWN_MS,
  gameModeSpec,
  nextFireDeadline,
  KILLSTREAK_SELECTION_COUNT,
  normalizeKillstreak,
  normalizeKillstreakSelection,
  weaponSpreadRadians,
  CROUCH_HEIGHT,
  normalizeLoadoutClassId,
  normalizeLoadoutClassName,
  normalizeLoadoutClasses,
  loadoutClassById,
  EQUIPMENT_WEAPON_RECOVER_MS,
  TACTICAL_THROW_SPEED,
  TACTICAL_THROW_LOFT,
  equipmentCollisionRadius,
} from '../game-config.js';
import { normalizeTeam } from '../team-model.js';
import { matchAllowsLobbyEdits, matchAllowsCombat, matchAllowsRespawn } from '../gameplay-phase.js';
import { tacticalThrowVelocity } from '../movement-model.js';
import {
  finiteNumber,
  sanitizeCombatTimestamp,
  clamp,
  safeShotAim,
  activeFlashPower,
  decayedFireHeat,
  storeFireHeat,
  shotgunPelletAngles,
  spreadShotAngles,
  shotLaunchPose,
} from '../core/math.js';
import { sendJson } from '../core/http.js';
import { killstreakState, matchMode, combatantsAreFriendly } from '../core/rules.js';
import {
  safeEquipmentKind,
  safeTactical,
  safeLethal,
  safeWeapon,
  attachmentsForPlayerWeapon,
  effectiveWeaponRules,
  playerCanEquip,
  normalizeLoadout,
  freshAmmo,
  freshEquipment,
  refreshUnlimitedResources,
} from '../core/inventory.js';
import { sendLoadout, publicPlayer } from '../core/snapshots.js';
import { MAX_TARGET_REWIND_MS, WEAPON_SWITCH_LOCK_MS } from '../core/limits.js';
import { safeClientId } from '../core/identity.js';
export class PlayerCommandsService {
  constructor(room) {
    this.room = room;
  }
  onKillstreakLoadout({ socket, payload, me, meta }) {
    const rev = Math.max(0, Math.floor(finiteNumber(payload.rev, 0))),
      supplied = Array.isArray(payload.selection) ? payload.selection : [],
      raw = normalizeKillstreakSelection(supplied, {
        fill: false,
      });
    if (!matchAllowsLobbyEdits(meta.match)) {
      sendJson(socket, {
        t: 'killstreakLoadout',
        accepted: false,
        reason: 'locked',
        rev,
        selection: normalizeKillstreakSelection(me.killstreakSelection),
      });
      return;
    }
    if (supplied.length !== KILLSTREAK_SELECTION_COUNT || raw.length !== KILLSTREAK_SELECTION_COUNT) {
      sendJson(socket, {
        t: 'killstreakLoadout',
        accepted: false,
        reason: 'invalid',
        rev,
        selection: normalizeKillstreakSelection(me.killstreakSelection),
      });
      return;
    }
    me.killstreakSelection = normalizeKillstreakSelection(raw);
    me.killstreakKills = 0;
    me.killstreakBonus = '';
    me.killstreakAvailable = [];
    me.killstreakEarned = [];
    socket.serializeAttachment(me);
    sendJson(socket, {
      t: 'killstreakLoadout',
      accepted: true,
      rev,
      selection: me.killstreakSelection,
    });
    sendJson(socket, {
      t: 'killstreakState',
      ...killstreakState(me),
    });
    return;
  }
  onReplaySkip({ socket, payload, me, meta, now }) {
    // Releases exactly the death associated with the completed/skipped replay.
    // A duplicate or delayed packet cannot release a subsequent death.
    const deathAt = Number(payload?.deathAt), session = String(payload?.session || '');
    const accepted = me.hp <= 0 && !gameModeSpec(matchMode(meta.match)).cooperative &&
      matchAllowsRespawn(meta.match) && session === meta.match.sessionId &&
      deathAt > 0 && deathAt === me.replayDeathAt;
    if (accepted) {
      me.replayDeathAt = 0;
      me.wastedUntil = now + REPLAY_SKIP_RESPAWN_MS;
      socket.serializeAttachment(me);
    }
    sendJson(socket, {t:'replaySkip',accepted,deathAt,session,respawnAt:finiteNumber(me.wastedUntil,0),replayDeathAt:me.replayDeathAt||0});
  }
  async onKillstreak({ socket, payload, me, meta, now }) {
    const kind = normalizeKillstreak(payload.kind);
    if (!kind) {
      sendJson(socket, {
        t: 'killstreakAck',
        accepted: false,
        reason: 'invalid',
      });
      return;
    }
    if (!normalizeKillstreakSelection(me.killstreakSelection).includes(kind) && me.killstreakBonus !== kind) {
      sendJson(socket, {
        t: 'killstreakAck',
        accepted: false,
        kind,
        reason: 'not_selected',
      });
      return;
    }
    if (
      !matchAllowsCombat(meta.match) ||
      me.hp <= 0 ||
      now < finiteNumber(me.wastedUntil, 0) ||
      now < finiteNumber(me.abductedUntil, 0)
    ) {
      sendJson(socket, {
        t: 'killstreakAck',
        accepted: false,
        kind,
        reason: 'unavailable',
      });
      return;
    }
    const target = {
        x: Number(payload.x),
        z: Number(payload.z),
      },
      accepted = this.room.rewards.activateKillstreak(socket, me, kind, now, target);
    sendJson(socket, {
      t: 'killstreakAck',
      accepted,
      kind,
      reason: accepted ? '' : 'not_ready',
    });
    if (accepted) await this.room.simulation.stepSimulation(now, meta);
    return;
  }
  onEquipmentAction({ socket, payload, me, meta, now }) {
    const action = String(payload.action || ''),
      kind = safeEquipmentKind(payload.kind),
      unlimited = !!me.godMode;
    const validKind = kind === safeTactical(me.tactical) || kind === safeLethal(me.lethal);
    if (action === 'begin') {
      if (
        !matchAllowsCombat(meta.match) ||
        !validKind ||
        me.hp <= 0 ||
        now < me.wastedUntil ||
        me.traversal ||
        me.ladder ||
        now < Math.max(finiteNumber(me.equipmentReadyAt, 0), finiteNumber(me.equipmentDisruptedUntil, 0)) ||
        (!unlimited && finiteNumber(me.equipment?.[kind], 0) <= 0) ||
        me.combatAction !== 'ready'
      ) {
        const reason = !matchAllowsCombat(meta.match)
          ? 'match_inactive'
          : !validKind
            ? 'loadout'
            : me.hp <= 0 || now < me.wastedUntil
              ? 'dead'
              : me.traversal || me.ladder
                ? 'traversing'
                : now < Math.max(finiteNumber(me.equipmentReadyAt, 0), finiteNumber(me.equipmentDisruptedUntil, 0))
                  ? 'cooldown'
                  : !unlimited && finiteNumber(me.equipment?.[kind], 0) <= 0
                    ? 'empty'
                    : 'busy';
        sendJson(socket, {
          t: 'equipmentAction',
          action: 'begin',
          kind,
          accepted: false,
          reason,
        });
        return;
      }
      if (me.reloadAt) {
        me.reloadAt = 0;
        me.reloadWeapon = '';
        this.room.replication.broadcast(
          {
            t: 'reload',
            id: me.clientId,
            weapon: me.weapon,
            reloadAt: 0,
          },
          socket,
        );
      }
      me = {
        ...me,
        combatAction: 'equipmentAim',
        combatActionKind: kind,
        combatReadyAt: 0,
        ads: false,
        adsAmount: 0,
        sprinting: false,
      };
      socket.serializeAttachment(me);
      sendJson(socket, {
        t: 'equipmentAction',
        action: 'begin',
        kind,
        accepted: true,
      });
      return;
    }
    if (action === 'cancel') {
      if (me.combatAction === 'equipmentAim' && (!kind || kind === me.combatActionKind)) {
        me = {
          ...me,
          combatAction: 'ready',
          combatActionKind: '',
          combatReadyAt: 0,
        };
        socket.serializeAttachment(me);
      }
      sendJson(socket, {
        t: 'equipmentAction',
        action: 'cancel',
        kind,
        accepted: true,
      });
      return;
    }
    sendJson(socket, {
      t: 'equipmentAction',
      action,
      kind,
      accepted: false,
      reason: 'action',
    });
    return;
  }
  async onMelee({socket, payload, me, meta, now, settings}) {
    const kind = normalizeMelee(me.melee), spec = MELEE_SPECS[kind];
    const readyAt = Math.max(finiteNumber(me.meleeReadyAt,0),finiteNumber(me.combatReadyAt,0));
    const reject = reason => sendJson(socket,{t:'meleeAck',accepted:false,reason,readyAt});
    if (!matchAllowsCombat(meta.match) || (meta.match.endsAt && now >= meta.match.endsAt))
      return reject('match_inactive');
    if (me.hp <= 0 || now < (me.wastedUntil || 0) || now < (me.abductedUntil || 0))
      return reject('unavailable');
    if (matchMode(meta.match)==='infection' && (payload.round !== meta.match.infectionRound || me.infected || me.infectionPending ||
        meta.match.infectionPhase!=='active' || now < (me.infectionReadyAt||0) || now < (me.frozenUntil||0)))
      return reject('infection_unavailable');
    if (me.traversal || me.ladder || me.combatAction==='equipmentAim' || now < readyAt)
      return reject('cooldown');
    me.meleeReadyAt = now + spec.cooldownMs;
    me.spawnProtectedUntil = 0;
    me.combatAction = 'recover';
    me.combatActionKind = '';
    me.combatReadyAt = me.meleeReadyAt;
    me.ads = false;
    me.adsAmount = 0;
    socket.serializeAttachment(me);

    const forwardX = -Math.sin(me.yaw||0), forwardZ = -Math.cos(me.yaw||0);
    const mode=matchMode(meta.match), candidates=[];
    const consider=(actor,targetSocket=null)=>{
      const id=actor?.clientId || actor?.id;
      if(!id || id===me.clientId || actor.replaced || actor.hp<=0 ||
          now<(actor.wastedUntil||0) || now<(actor.spawnProtectedUntil||0) || actor.godMode ||
          combatantsAreFriendly(mode,me.clientId,me.team,id,actor.team))return;
      const dx=actor.x-me.x,dz=actor.z-me.z,d=Math.hypot(dx,dz);
      if(d>spec.reach || Math.abs(actor.y-me.y)>1.25 ||
          (d>.05 && (dx*forwardX+dz*forwardZ)/d<spec.cone) ||
          !this.room.world.serverCollision.actorHasLineOfSight(me,actor))return;
      candidates.push({actor,targetSocket,id,d,dx,dz});
    };
    for(const peer of this.room.ctx.getWebSockets()) if(peer!==socket) consider(peer.deserializeAttachment(),peer);
    for(const bot of this.room.bots) consider(bot);
    candidates.sort((a,b)=>a.d-b.d);
    const victim = candidates[0];
    let hit=false;
    if(victim){
      const norm=Math.max(.05,victim.d), knockback={x:victim.d>.05?victim.dx/norm*spec.push:forwardX*spec.push,
        y:spec.lift,z:victim.d>.05?victim.dz/norm*spec.push:forwardZ*spec.push};
      const hitMeta={source:{x:me.x,y:me.y+1,z:me.z},sourceTeam:me.team,distance:victim.d};
      const {actor,targetSocket}=victim;
      const damage=Math.max(spec.damage,Number(actor.hp)||0);
      hit=targetSocket
        ? this.room.damage.damageHuman(targetSocket,actor,me.clientId,damage,kind,knockback,now,'',settings,hitMeta)
        : this.room.damage.damageBot(actor,me.clientId,damage,kind,knockback,now,'',settings,hitMeta);

    }
    this.room.replication.broadcast({t:'meleeAttack',id:me.clientId,kind,at:now,recoveryUntil:me.meleeReadyAt,hit:!!hit,target:hit?victim.id:''});
    sendJson(socket,{t:'meleeAck',accepted:true,kind,readyAt:me.meleeReadyAt,hit:!!hit});
  }
  async onFire({ socket, payload, me, meta, now, settings }) {
    const shotSeq = Number.isSafeInteger(payload.shotSeq) && payload.shotSeq > 0 ? payload.shotSeq : undefined;
    const ack = (result) => sendLoadout(socket, me, { action: 'fire', shotSeq, ...result });
    if (!matchAllowsCombat(meta.match)) {
      ack({
        accepted: false,
        reason: 'match_inactive',
      });
      return;
    }
    const requestedWeapon = safeWeapon(payload.weapon || me.weapon);
    if (requestedWeapon !== me.weapon) {
      ack({
        accepted: false,
        reason: 'weapon_mismatch',
      });
      return;
    }
    const weapon = safeWeapon(me.weapon),
      attachments = attachmentsForPlayerWeapon(me, weapon),
      spec = effectiveWeaponRules(settings, me, weapon),
      resolvedSpec = spec.spec,
      unlimited = !!me.godMode,
      hand = weapon === 'akimbo1887' ? (payload.hand === 'left' ? 'left' : 'right') : '';
    if (now < finiteNumber(me.abductedUntil, 0)) {
      ack({ accepted: false, reason: 'abducted' });
      return;
    }
    if (me.hp <= 0 || now < me.wastedUntil) {
      ack({
        accepted: false,
        reason: 'dead',
      });
      return;
    }
    if (me.traversal || me.ladder) {
      ack({
        accepted: false,
        reason: 'traversing',
      });
      return;
    }
    if (me.combatAction !== 'ready' || now < finiteNumber(me.combatReadyAt, 0)) {
      ack({
        accepted: false,
        reason: 'equipment',
        retryAfterMs: Math.max(0, Math.ceil(finiteNumber(me.combatReadyAt, 0) - now)),
      });
      return;
    }
    const interruptShotgunReload = !unlimited && !!me.reloadAt && weaponFamily(weapon) === 'shotgun' && me.ammo[weapon] > 0;
    if (!unlimited && me.reloadAt && !interruptShotgunReload) {
      ack({
        accepted: false,
        reason: 'reloading',
      });
      return;
    }
    if (interruptShotgunReload) {
      me.reloadAt = 0;
      me.reloadWeapon = '';
      this.room.replication.broadcast(
        {
          t: 'reload',
          id: me.clientId,
          weapon: 'shotgun',
          reloadAt: 0,
        },
        socket,
      );
    }
    const switchReadyAt = finiteNumber(me.weaponReadyAt, 0),
      fireKey = weapon === 'akimbo1887' ? (hand === 'left' ? 'akimbo1887Left' : 'akimbo1887Right') : weapon,
      due = finiteNumber(me.fireReadyAt[fireKey], 0),
      repeating = resolvedSpec.automatic && payload.repeating === true,
      // Arrival jitter can compress two adjacent packets. Any early time is
      // charged to the next round. Only server time sets the firing budget.
      jitter = repeating ? Math.min(16, spec.cooldownMs * 0.2) : 0,
      shotReadyAt = due - jitter,
      sprintReadyAt = finiteNumber(me.sprintFireReadyAt, 0),
      readyAt = Math.max(switchReadyAt, shotReadyAt, sprintReadyAt);
    if (now < readyAt) {
      const retryAfterMs = Math.max(1, Math.ceil(readyAt - now)),
        reason =
          sprintReadyAt >= switchReadyAt && sprintReadyAt >= shotReadyAt
            ? 'sprint_out'
            : switchReadyAt >= shotReadyAt
              ? 'weapon_switch'
              : 'cooldown';
      ack({
        accepted: false,
        reason,
        retryAfterMs,
      });
      return;
    }
    if (!unlimited && me.ammo[weapon] <= 0) {
      me.reloadAt = now + spec.reloadMs;
      me.reloadWeapon = weapon;
      socket.serializeAttachment(me);
      ack({
        accepted: false,
        reason: 'empty',
      });
      this.room.replication.broadcast(
        {
          t: 'reload',
          id: me.clientId,
          weapon,
          reloadAt: me.reloadAt,
        },
        socket,
      );
      return;
    }
    const requestedShotAt = sanitizeCombatTimestamp(payload.shotAt, now),
      stateAt = finiteNumber(me.lastCombatStateAt, requestedShotAt),
      shotAt = clamp(requestedShotAt, stateAt - 12, Math.min(now, stateAt + 40)),
      shooterPose = this.room.history.combatPoseAt(me, shotAt),
      reticle = safeShotAim(me, payload),
      flashPower = activeFlashPower(me, now),
      targetRewindMs =
        weapon === 'grenadeLauncher' || weapon === 'rpg'
          ? 0
          : clamp(finiteNumber(payload.viewDelayMs, 0), 0, MAX_TARGET_REWIND_MS);
    let shotYaw = reticle.yaw,
      shotPitch = reticle.pitch;
    if (flashPower > 0.02) {
      const flashSpread = 0.035 + flashPower * 0.22;
      shotYaw += (Math.random() - 0.5) * 2 * flashSpread;
      shotPitch = clamp(shotPitch + (Math.random() - 0.5) * 1.5 * flashSpread, -1.4, 1.4);
      me.ads = false;
    }
    if (weapon === 'akimbo1887') me.ads = false;
    const preShotHeat = decayedFireHeat(me, weapon, now),
      adsAmount = me.ads ? clamp(finiteNumber(payload.adsAmount, 1), 0, 1) : 0,
      airborne = me.serverGrounded === false;
    me.spawnProtectedUntil = 0;
    me.fireReadyAt[fireKey] = nextFireDeadline(now, due, spec.cooldownMs, repeating);
    if (!unlimited) me.ammo[weapon] -= 1;
    storeFireHeat(me, weapon, now, preShotHeat);
    const autoReloadStarted = !unlimited && me.ammo[weapon] === 0;
    if (autoReloadStarted) {
      me.reloadAt = now + spec.reloadMs;
      me.reloadWeapon = weapon;
    }
    socket.serializeAttachment(me);
    const spreadRadius = weaponSpreadRadians(
        weapon,
        me.moveSpeed,
        settings.movement.runSpeed,
        adsAmount,
        !!me.crouched,
        airborne,
        preShotHeat,
        !!me.sliding,
        attachments,
      ),
      pellets = Math.max(1, Math.floor(resolvedSpec.pellets || 1)),
      shotgunPattern = weaponFamily(weapon) === 'shotgun' || weaponFamily(weapon) === 'semiShotgun' || weapon === 'akimbo1887',
      patternRotation = Math.random() * Math.PI * 2;
    const launcherPitchOffset = ((Number(resolvedSpec.launchPitchDeg) || 0) * Math.PI) / 180,
      basePitch = clamp(shotPitch + launcherPitchOffset, -1.4, 1.4);
    for (let i = 0; i < pellets; i++) {
      const a = shotgunPattern
          ? shotgunPelletAngles(shotYaw, basePitch, spreadRadius, i, pellets, patternRotation)
          : spreadShotAngles(shotYaw, basePitch, spreadRadius),
        launch = shotLaunchPose(
          shooterPose,
          a.yaw,
          a.pitch,
          !!shooterPose.crouched,
          weapon,
          this.room.world.serverCollision.segmentFirstWorldHitT,
          resolvedSpec.projectileRadius,
        ),
        centerScale = i === 0 ? Math.max(1, finiteNumber(resolvedSpec.centerPelletDamageScale, 1)) : 1;
      const soccer=weapon==='soccerBall'?soccerStyle(attachments):null;
      const target=soccer?soccerTarget([launch.x,launch.y,launch.z],[launch.dx,launch.dy,launch.dz],
        [...this.room.ctx.getWebSockets().map(peer=>peer.deserializeAttachment()),...this.room.bots].filter(p=>p&&!(p.clientId===me.clientId||p.id===me.clientId)&&!p.godMode&&now>=(p.spawnProtectedUntil||0)&&!combatantsAreFriendly(matchMode(meta.match),me.clientId,me.team,p.clientId||p.id,p.team)),
        this.room.world.serverCollision,soccer):null;
      const motion=target?soccerDirection([launch.x,launch.y,launch.z],target.path,spec.speed):null;
      this.room.projectiles.spawnBullet({
        mod: settings.mod,
        ownerId: me.clientId,
        hand,
        ownerTeam: normalizeTeam(me.team),
        damage: spec.damage * centerScale,
        weapon,
        attachments,
        lifetimeMs: resolvedSpec.lifetimeMs,
        x: launch.x,
        y: launch.y,
        z: launch.z,
        vx: motion?.velocity[0] ?? launch.dx * spec.speed,
        vy: motion?.velocity[1] ?? launch.dy * spec.speed,
        vz: motion?.velocity[2] ?? launch.dz * spec.speed,
        soccerPath: target?.path, soccerTargetId:target?.actor.clientId||target?.actor.id,
        now,
        shotAt,
        targetRewindMs,
        consumeAmmo: i === 0 && !unlimited,
        primaryShot: i === 0,
        // Replay the validated trigger view, not the projectile's random spread.
        playerView: i === 0 ? {
          x: shooterPose.x, y: shooterPose.y, z: shooterPose.z,
          yaw: reticle.yaw, pitch: reticle.pitch, ads: me.ads, aimBlend: adsAmount,
          crouched: !!shooterPose.crouched, sliding: !!me.sliding,
          ammoCount: me.ammo[weapon], hp: me.hp,
        } : undefined,
      });
    }
    if (matchMode(meta.match) === 'infection') {
      this.room.infection.recordActivity(
        {
          actor: me,
          socket,
        },
        now,
      );
      socket.serializeAttachment(me);
    }
    ack({
      accepted: true,
      unlimited,
    });
    if (autoReloadStarted)
      this.room.replication.broadcast(
        {
          t: 'reload',
          id: me.clientId,
          weapon,
          reloadAt: me.reloadAt,
        },
        socket,
      );
    await this.room.simulation.stepSimulation(now, meta);
    return;
  }
  async onThrow({ socket, payload, me, meta, now }) {
    if (!matchAllowsCombat(meta.match)) {
      sendJson(socket, {
        t: 'throwAck',
        id: safeClientId(payload.id).slice(0, 24),
        accepted: false,
        reason: 'match_inactive',
      });
      return;
    }
    const kind = safeEquipmentKind(payload.kind),
      unlimited = !!me.godMode;
    const requestedId = safeClientId(payload.id).slice(0, 24),
      id =
        requestedId && !this.room.throwables.has(requestedId)
          ? requestedId
          : crypto.randomUUID().replace(/-/g, '').slice(0, 16);
    if (kind !== safeTactical(me.tactical) && kind !== safeLethal(me.lethal)) {
      sendJson(socket, {
        t: 'throwAck',
        id: requestedId || id,
        accepted: false,
        reason: 'loadout',
      });
      return;
    }
    if (
      me.hp <= 0 ||
      now < me.wastedUntil ||
      now < finiteNumber(me.abductedUntil, 0) ||
      me.traversal ||
      me.ladder ||
      now < Math.max(finiteNumber(me.equipmentReadyAt, 0), finiteNumber(me.equipmentDisruptedUntil, 0)) ||
      (!unlimited && finiteNumber(me.equipment?.[kind], 0) <= 0) ||
      me.combatAction !== 'equipmentAim' ||
      me.combatActionKind !== kind
    ) {
      if (me.combatAction === 'equipmentAim') {
        me = {
          ...me,
          combatAction: 'ready',
          combatActionKind: '',
          combatReadyAt: 0,
        };
        socket.serializeAttachment(me);
      }
      sendJson(socket, {
        t: 'throwAck',
        id: requestedId || id,
        accepted: false,
        reason: 'equipment_state',
      });
      return;
    }
    me.yaw = finiteNumber(payload.yaw, me.yaw);
    me.pitch = clamp(finiteNumber(payload.pitch, me.pitch), -1.25, 1.15);
    const flashPower = activeFlashPower(me, now);
    let throwYaw = me.yaw,
      throwPitch = me.pitch;
    if (flashPower > 0.02) {
      const flashSpread = 0.025 + flashPower * 0.16;
      throwYaw += (Math.random() - 0.5) * 2 * flashSpread;
      throwPitch = clamp(throwPitch + (Math.random() - 0.5) * 1.4 * flashSpread, -1.25, 1.15);
      me.ads = false;
    }
    const throwVelocity = tacticalThrowVelocity(
      throwYaw,
      throwPitch,
      TACTICAL_THROW_SPEED,
      TACTICAL_THROW_LOFT,
    );
    me.spawnProtectedUntil = 0;
    me.equipmentReadyAt = now + Math.max(360, EQUIPMENT_WEAPON_RECOVER_MS);
    me.combatAction = 'recover';
    me.combatActionKind = kind;
    me.combatReadyAt = now + EQUIPMENT_WEAPON_RECOVER_MS;
    me.weaponReadyAt = Math.max(finiteNumber(me.weaponReadyAt, 0), me.combatReadyAt);
    if (!unlimited) me.equipment[kind] -= 1;
    socket.serializeAttachment(me);
    sendJson(socket, {
      t: 'equipment',
      equipment: me.equipment,
      unlimited,
    });
    sendJson(socket, {
      t: 'throwAck',
      id,
      accepted: true,
      recoverMs: EQUIPMENT_WEAPON_RECOVER_MS,
    });
    const g = {
      id,
      kind,
      ownerId: me.clientId,
      ownerTeam: normalizeTeam(me.team),
      radius: equipmentCollisionRadius(kind),
      x: me.x + throwVelocity.fx * 0.82,
      y: me.y + (me.crouched ? CROUCH_HEIGHT : PLAYER_HEIGHT) - 0.22,
      z: me.z + throwVelocity.fz * 0.82,
      vx: throwVelocity.vx,
      vy: throwVelocity.vy,
      vz: throwVelocity.vz,
      born: now,
      lastAt: now,
      fuseAt: now + (kind === 'sticky' ? 1850 : kind === 'frag' ? 2300 : kind === 'smoke' ? 1300 : 1650),
      stuck: false,
      rolling: false,
      lastBroadcast: now,
    };
    this.room.throwables.set(id, g);
    this.room.replication.broadcast({
      t: 'throwable',
      ...g,
      at: now,
    });
    await this.room.simulation.stepSimulation(now, meta);
    return;
  }
  onReload({ socket, payload, me, now, settings }) {
    const requestedWeapon = safeWeapon(payload.weapon || me.weapon);
    if (requestedWeapon !== me.weapon) {
      sendLoadout(socket, me, {
        action: 'reload',
        accepted: false,
        reason: 'weapon_mismatch',
      });
      return;
    }
    const weapon = safeWeapon(me.weapon),
      spec = effectiveWeaponRules(settings, me, weapon),
      resolvedSpec = spec.spec;
    if (me.hp <= 0 || now < me.wastedUntil) {
      sendLoadout(socket, me, {
        action: 'reload',
        accepted: false,
        reason: 'dead',
      });
      return;
    }
    if (me.traversal || me.ladder) {
      sendLoadout(socket, me, {
        action: 'reload',
        accepted: false,
        reason: 'traversing',
      });
      return;
    }
    if (me.combatAction !== 'ready' || now < finiteNumber(me.combatReadyAt, 0)) {
      sendLoadout(socket, me, {
        action: 'reload',
        accepted: false,
        reason: 'equipment',
      });
      return;
    }
    if (me.godMode) {
      sendLoadout(socket, me, {
        action: 'reload',
        accepted: true,
        reason: 'unlimited',
        unlimited: true,
      });
      return;
    }
    if (me.reloadAt) {
      sendLoadout(socket, me, {
        action: 'reload',
        accepted: true,
        reason: 'already',
      });
      return;
    }
    if (me.ammo[weapon] >= resolvedSpec.mag) {
      sendLoadout(socket, me, {
        action: 'reload',
        accepted: false,
        reason: 'full',
      });
      return;
    }
    me.reloadAt = now + spec.reloadMs;
    me.reloadWeapon = weapon;
    socket.serializeAttachment(me);
    sendLoadout(socket, me, {
      action: 'reload',
      accepted: true,
    });
    this.room.replication.broadcast(
      {
        t: 'reload',
        id: me.clientId,
        weapon,
        reloadAt: me.reloadAt,
      },
      socket,
    );
    return;
  }
  onWeapon({ socket, payload, me, now }) {
    if (me.hp <= 0 || now < me.wastedUntil) {
      sendLoadout(socket, me, {
        action: 'weapon',
        accepted: false,
        reason: 'dead',
      });
      return;
    }
    if (me.traversal || me.ladder) {
      sendLoadout(socket, me, {
        action: 'weapon',
        accepted: false,
        reason: 'traversing',
      });
      return;
    }
    if (me.combatAction !== 'ready' || now < finiteNumber(me.combatReadyAt, 0)) {
      sendLoadout(socket, me, {
        action: 'weapon',
        accepted: false,
        reason: 'equipment',
        retryAfterMs: Math.max(0, Math.ceil(finiteNumber(me.combatReadyAt, 0) - now)),
      });
      return;
    }
    const weapon = safeWeapon(payload.weapon);
    if (!playerCanEquip(me, weapon)) {
      sendLoadout(socket, me, {
        action: 'weapon',
        accepted: false,
        reason: 'loadout',
      });
      return;
    }
    if (weapon !== me.weapon) {
      me.weapon = weapon;
      me.reloadAt = 0;
      me.reloadWeapon = '';
      me.weaponReadyAt = now + WEAPON_SWITCH_LOCK_MS;
      socket.serializeAttachment(me);
      this.room.replication.broadcast(
        {
          t: 'weapon',
          id: me.clientId,
          weapon,
        },
        socket,
      );
    }
    sendLoadout(socket, me, {
      action: 'weapon',
      accepted: true,
      retryAfterMs: Math.max(0, Math.ceil(finiteNumber(me.weaponReadyAt, 0) - now)),
    });
    return;
  }
  onLoadout({ socket, payload, me, meta }) {
    const rev = Math.max(0, Math.floor(finiteNumber(payload.rev, 0))),
      base = normalizeLoadout(me),
      classes = normalizeLoadoutClasses(payload.loadoutClasses ?? me.loadoutClasses, base),
      classId = normalizeLoadoutClassId(payload.classId ?? me.activeClassId),
      classLoadout = loadoutClassById(classes, classId, base),
      next = normalizeLoadout(payload, classLoadout);
    const classIndex = classes.findIndex((item) => item.id === classId);
    if (classIndex >= 0)
      classes[classIndex] = {
        ...classes[classIndex],
        ...next,
        id: classId,
        name: normalizeLoadoutClassName(classes[classIndex].name, classIndex),
      };
    me.loadoutClasses = classes;
    if (payload.classesOnly === true) {
      socket.serializeAttachment(me);
      sendLoadout(socket, me, {
        action: 'loadout',
        accepted: true,
        pending: !!me.pendingLoadout,
        rev,
      });
      return;
    }
    if ((matchAllowsLobbyEdits(meta.match) || (meta.match.status === 'warmup' && Date.now() < meta.match.warmupEndsAt)) || me.godMode) {
      me.activeClassId = classId;
      me.pendingClassId = '';
      me.primaryWeapon = next.primaryWeapon;
      me.secondaryWeapon = next.secondaryWeapon;
      me.primaryAttachments = next.primaryAttachments;
      me.secondaryAttachments = next.secondaryAttachments;
      me.tactical = next.tactical;
      me.lethal = next.lethal;
      me.melee = next.melee;
      me.pendingLoadout = null;
      me.weapon = next.primaryWeapon;
      me.ammo = freshAmmo(me);
      me.equipment = freshEquipment(next.tactical, next.lethal);
      me.reloadAt = 0;
      me.reloadWeapon = '';
      me.weaponReadyAt = 0;
      me.combatAction = 'ready';
      me.combatActionKind = '';
      me.combatReadyAt = 0;
      if (me.godMode) refreshUnlimitedResources(me);
      socket.serializeAttachment(me);
      sendLoadout(socket, me, {
        action: 'loadout',
        accepted: true,
        pending: false,
        rev,
      });
      this.room.replication.broadcast({
        t: 'lobbyPlayer',
        player: publicPlayer(me),
        rev,
      });
      return;
    }
    me.pendingClassId = classId;
    me.pendingLoadout = next;
    socket.serializeAttachment(me);
    sendLoadout(socket, me, {
      action: 'loadout',
      accepted: true,
      pending: true,
      pendingLoadout: next,
      rev,
    });
    return;
  }
}
