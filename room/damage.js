import { damageSource } from '../combat-feedback.js';
import { infectionCash, infectionPublicState } from '../infection-rules.js';
import {
  KILLSTREAK_SPECS, NULLIFIER, UFO,
  normalizeKillstreakSelection,
  DEFAULT_WORLD_SETTINGS,
  gameModeSpec,
  MELEE_ORDER,
} from '../game-config.js';
import { normalizeTeam } from '../team-model.js';
import { MATCH_STATUS, matchAllowsCombat } from '../gameplay-phase.js';
import { finiteNumber, clamp } from '../core/math.js';
import { MULTI_KILL_WINDOW_MS } from '../core/limits.js';
import { matchMode, normalizeKillstreakList, killstreakState, combatantsAreFriendly } from '../core/rules.js';
import { sendJson } from '../core/http.js';
import { publicPlayer } from '../core/snapshots.js';
import { safeWeapon } from '../core/inventory.js';
export class DamageService {
  constructor(room) {
    this.room = room;
  }
  activeCraft(f,event,now){
    return f.health>0&&now<f.endsAt&&
      (f.kind==='nullifier'?now>=f.startedAt+NULLIFIER.arrival:f.kind==='ufo'&&f.abductions.some(a=>this.hovering(a,now)))&&
      event.ownerId!==f.ownerId&&!combatantsAreFriendly(matchMode(this.room.metaCache.match),event.ownerId,event.ownerTeam,f.ownerId,f.ownerTeam);
  }
  hovering(a,now){
    return !a.done&&now>=a.startAt+(a.killAt-a.startAt)*UFO.approach&&now<a.killAt;
  }
  // Arrival flybys are cinematic. Only the saucers holding live beams belong to the shared pool.
  craftParts(f,now){
    if(f.kind==='nullifier')return [f];
    return f.abductions.filter(a=>this.hovering(a,now)).map(a=>({x:a.x,y:a.y+UFO.lift,z:a.z}));
  }
  damageCraft(f,event,amount,now,direct=false){
    if(!this.activeCraft(f,event,now))return;
    const loss=f.kind==='nullifier'&&direct&&event.weapon==='rpg'?f.health:Math.max(0,Math.round(finiteNumber(amount,0)));
    if(!loss)return;
    f.health=Math.max(0,f.health-loss);
    if(!f.health){f.destroyed=true;f.endsAt=now;}
    const phase=f.destroyed?'destroyed':'damage';
    if(f.kind==='ufo'){
      if(f.destroyed)this.room.rewards.stepUfoKillstreak(f,now);
      this.room.replication.broadcast({t:'killstreakFx',kind:f.kind,id:f.id,phase,health:f.health,ownerId:f.ownerId,ownerTeam:f.ownerTeam,at:now});
    }else{
      if(f.destroyed)f.cloud=null;
      this.room.replication.broadcast({...this.room.rewards.shadowPacket(f,phase),at:now});
    }
  }
  splashCraft(event,radius,maxDamage,now){
    for(const f of this.room.killstreakEffects||[]){
      if(!this.activeCraft(f,event,now))continue;
      let loss=0;
      for(const p of this.craftParts(f,now)){
        const distance=Math.hypot(event.x-p.x,event.y-p.y,event.z-p.z);
        if(distance<=radius&&this.room.world.serverCollision.blastHasLineOfSight(event.x,event.y,event.z,p.x,p.y,p.z))
          loss=Math.max(loss,this.room.effects.blastDamage(maxDamage,distance,radius));
      }
      if(loss)this.damageCraft(f,event,loss,now);
    }
  }
  awardKill(attackerId, victimId, now, weapon = '') {
    if (!attackerId || attackerId === victimId)
      return {
        multiKill: 0,
        finalKill: false,
      };
    const updateChain = (p) => {
      const last = finiteNumber(p.lastKillAt, 0);
      p.multiKillCount =
        last > 0 && now - last <= MULTI_KILL_WINDOW_MS
          ? Math.max(1, Math.floor(finiteNumber(p.multiKillCount, 1))) + 1
          : 1;
      p.lastKillAt = now;
      return p.multiKillCount;
    };
    for (const socket of this.room.ctx.getWebSockets()) {
      const p = socket.deserializeAttachment() || {};
      if (p.clientId !== attackerId || p.replaced) continue;
      p.kills = Math.max(0, Math.floor(finiteNumber(p.kills, 0))) + 1;
      const infection = matchMode(this.room.metaCache?.match) === 'infection';
      let newlyEarned = [];
      if (!infection && !KILLSTREAK_SPECS[weapon]) {
        p.killstreakKills = Math.max(0, Math.floor(finiteNumber(p.killstreakKills, 0))) + 1;
        p.killstreakAvailable = normalizeKillstreakList(p.killstreakAvailable, { unique: true });
        p.killstreakEarned = normalizeKillstreakList(p.killstreakEarned, {
          unique: true,
        });
        const selected = normalizeKillstreakSelection(p.killstreakSelection);
        // Begin another cycle on the next qualifying event. Unused grants never stack.
        if(this.room.metaCache?.match?.loopStreaks && selected.every(id=>p.killstreakEarned.includes(id))){
          p.killstreakEarned=[];
          p.killstreakKills=1;
        }
        p.killstreakAvailable = p.killstreakAvailable.filter((id) => selected.includes(id));
        p.killstreakEarned = p.killstreakEarned.filter((id) => selected.includes(id));
        newlyEarned = [];
        for (const kind of selected) {
          const spec = KILLSTREAK_SPECS[kind];
          if (p.killstreakKills < spec.kills || p.killstreakEarned.includes(kind)) continue;
          p.killstreakEarned.push(kind);
          if (!p.killstreakAvailable.includes(kind)) {
            p.killstreakAvailable.push(kind);
            newlyEarned.push(kind);
          }
        }
        p.killstreakAvailable = normalizeKillstreakList(p.killstreakAvailable, { unique: true });
        p.killstreakEarned = normalizeKillstreakList(p.killstreakEarned, {
          unique: true,
        });
      } else if (infection) {
        p.killstreakKills = 0;
        p.killstreakBonus = '';
        p.killstreakAvailable = [];
        p.killstreakEarned = [];
      }
      const multiKill = updateChain(p);
      socket.serializeAttachment(p);
      if (!infection)
        sendJson(socket, {
          t: 'killstreakState',
          ...killstreakState(p),
          justEarned: newlyEarned,
        });
      if (matchMode(this.room.metaCache?.match) === 'infection')
        sendJson(socket, {
          t: 'infectionState',
          player: publicPlayer(p),
        });
      const matchResult = this.room.rounds.recordMatchKill(attackerId, victimId, now);
      return {
        multiKill,
        ...matchResult,
      };
    }
    const bot = this.room.bots.find((b) => b.id === attackerId);
    if (bot) {
      bot.kills = Math.max(0, Math.floor(finiteNumber(bot.kills, 0))) + 1;
      const multiKill = updateChain(bot);
      const matchResult = this.room.rounds.recordMatchKill(attackerId, victimId, now);
      return {
        multiKill,
        ...matchResult,
      };
    }
    return {
      multiKill: 0,
      finalKill: false,
    };
  }
  damageHuman(
    socket,
    target,
    attackerId,
    damage,
    weapon,
    knockback,
    now,
    bulletId = '',
    settings = DEFAULT_WORLD_SETTINGS,
    hitMeta = {},
  ) {
    if (matchMode(this.room.metaCache?.match) === 'infection')
      return this.room.infection.damage(
        {
          actor: target,
          socket,
        },
        attackerId,
        damage,
        weapon,
        knockback,
        now,
        bulletId,
        hitMeta,
      );
    const match = this.room.metaCache?.match;
    if (!matchAllowsCombat(match) || (match.endsAt && now >= match.endsAt) || target.hp <= 0) return false;
    const attacker = this.room.effects.findActorState(attackerId),
      sourceTeam = hitMeta.sourceTeam || attacker?.team;
    if (
      sourceTeam &&
      combatantsAreFriendly(matchMode(match), attackerId, sourceTeam, target.clientId, target.team)
    )
      return false;
    damage = Math.max(0, Number(damage) || 0);
    if (!damage) return false;
    if (attackerId !== target.clientId && now < finiteNumber(target.spawnProtectedUntil, 0)) return false;
    if (target.godMode) return false;
    target.hp = Math.max(0, target.hp - damage);
    target.knockVelocityX = clamp(
      finiteNumber(target.knockVelocityX, 0) + finiteNumber(knockback.x, 0),
      -12,
      12,
    );
    target.knockVelocityZ = clamp(
      finiteNumber(target.knockVelocityZ, 0) + finiteNumber(knockback.z, 0),
      -12,
      12,
    );
    if (finiteNumber(knockback.y, 0) > 0) {
      target.verticalVelocity = Math.max(
        finiteNumber(target.verticalVelocity, 0),
        finiteNumber(knockback.y, 0),
      );
      target.serverGrounded = false;
      target.lastVerticalAt = now;
    }
    target.regenAt = now + settings.combat.regenDelayMs;
    const wasted = target.hp <= 0;
    if(wasted)this.room.rewards?.clearVeil?.(target.clientId,now,attackerId);
    let killAward = {
      multiKill: 0,
      finalKill: false,
    };
    if (wasted) {
      this.room.spawns.noteDeath(target, now);
      target.traversal = null;
      target.ladder = null;
      target.spawnProtectedUntil = 0;
      target.ads = false;
      target.adsAmount = 0;
      target.crouched = false;
      target.sprinting = false;
      target.sliding = false;
      target.slideUntil = 0;
      target.moveSpeed = 0;
      target.reloadAt = 0;
      target.reloadWeapon = '';
      target.weaponReadyAt = 0;
      target.equipmentReadyAt = 0;
      target.equipmentDisruptedUntil = 0;
      target.combatAction = 'ready';
      target.combatActionKind = '';
      target.combatReadyAt = 0;
      target.sprintFireReadyAt = 0;
      const cooperative = gameModeSpec(matchMode(this.room.metaCache?.match)).cooperative,
        hasKiller = !!attackerId && attackerId !== target.clientId;
      target.replayDeathAt = !cooperative && hasKiller ? now : 0;
      target.wastedUntil = cooperative ? 0 : now + settings.combat.respawnMs;
      target.deaths = Math.max(0, Math.floor(finiteNumber(target.deaths, 0))) + 1;
      target.multiKillCount = 0;
      target.lastKillAt = 0;
      target.killstreakKills = 0;
      target.killstreakEarned = [];
      if(this.room.metaCache?.match?.keepStreaks===false){
        target.killstreakAvailable=[];
        target.killstreakBonus='';
      }
      target.abductedUntil = 0;
      target.abductedBy = '';
      target.ufoDeath = weapon === 'ufo';
      // Publish the victim's authoritative death count before awardKill builds
      // the kill event snapshot. This keeps the scoreboard/KD state in sync
      // during the death screen instead of correcting only after respawn.
      socket.serializeAttachment(target);
      sendJson(socket, {
        t: 'killstreakState',
        ...killstreakState(target),
      });
      killAward = this.awardKill(attackerId, target.clientId, now, weapon);
    }
    const headshot = !!hitMeta.headshot;
    const distance = Math.max(0, finiteNumber(hitMeta.distance, 0));
    socket.serializeAttachment(target);
    this.room.replication.broadcast({
      t: 'hit',
      attacker: attackerId,
      target: target.clientId,
      hp: target.hp,
      damage,
      weapon,
      bulletId,
      headshot,
      weakpoint: !!hitMeta.weakpoint,
      distance,
      source: damageSource(target, this.room.effects.findActorState(attackerId), knockback, hitMeta),
      blast: !!hitMeta.blast,
      directImpact: !!hitMeta.directImpact,
      wasted,
      respawnAt: target.wastedUntil || 0,
      replayDeathAt: target.replayDeathAt || 0,
      // Ordered after the last motion checkpoint and before any later input.
      impulse: wasted
        ? undefined
        : {
            kx: target.knockVelocityX,
            kz: target.knockVelocityZ,
            vy: target.verticalVelocity ?? 0,
            grounded: target.serverGrounded !== false,
          },
      knockback: wasted && weapon!=='soccerBall'
        ? {
            x: knockback.x * 1.35,
            z: knockback.z * 1.35,
            y: weapon === 'ufo' ? 0 : Math.max(3.8, knockback.y),
          }
        : knockback,
    });
    if (wasted) {
      this.room.replication.broadcast(
        this.killEvent(attackerId, target.clientId, weapon, now, {
          headshot,
          distance,
          shotAt: this.room.bullets?.get(bulletId)?.born,
          cinematic: weapon==='soccerBall'?{kind:weapon,points:this.room.bullets?.get(bulletId)?.replayPoints}:hitMeta.cinematic,
          multiKill: killAward.multiKill,
          finalKill: killAward.finalKill,
        }),
      );
      if (killAward.finalKill)
        this.room.rounds.finishMatch(this.room.metaCache, killAward.winner, killAward.reason || 'score', now);
    }
    return true;
  }
  damageBot(
    bot,
    attackerId,
    damage,
    weapon,
    knockback,
    now,
    bulletId = '',
    settings = DEFAULT_WORLD_SETTINGS,
    hitMeta = {},
  ) {
    if (matchMode(this.room.metaCache?.match) === 'infection')
      return this.room.infection.damage(
        {
          actor: bot,
          socket: null,
        },
        attackerId,
        damage,
        weapon,
        knockback,
        now,
        bulletId,
        hitMeta,
      );
    const match = this.room.metaCache?.match;
    if (!matchAllowsCombat(match) || (match.endsAt && now >= match.endsAt) || bot.hp <= 0) return false;
    const attacker = this.room.effects.findActorState(attackerId),
      sourceTeam = hitMeta.sourceTeam || attacker?.team;
    if (sourceTeam && combatantsAreFriendly(matchMode(match), attackerId, sourceTeam, bot.id, bot.team))
      return false;
    damage = Math.max(0, Number(damage) || 0);
    if (!damage) return false;
    if (attackerId !== bot.id && now < finiteNumber(bot.spawnProtectedUntil, 0)) return false;
    bot.hp = Math.max(0, bot.hp - damage);
    bot.regenAt = now + settings.combat.regenDelayMs;
    const wasted = bot.hp <= 0;
    if(wasted)this.room.rewards?.clearVeil?.(bot.id,now,attackerId);
    let killAward = {
      multiKill: 0,
      finalKill: false,
    };
    if (wasted) {
      this.room.spawns.noteDeath(bot, now);
      bot.traversal = null;
      bot.ladder = null;
      bot.spawnProtectedUntil = 0;
      bot.reloadAt = 0;
      bot.reloadWeapon = '';
      bot.moveSpeed = 0;
      bot.velocityX = 0;
      bot.velocityZ = 0;
      bot.wastedUntil = bot.zombie ? now + 900 : now + settings.combat.respawnMs;
      bot.deaths = Math.max(0, Math.floor(finiteNumber(bot.deaths, 0))) + 1;
      bot.multiKillCount = 0;
      bot.lastKillAt = 0;
      bot.killstreakKills = 0;
      bot.killstreakEarned = [];
      bot.abductedUntil = 0;
      bot.abductedBy = '';
      bot.ufoDeath = weapon === 'ufo';
      killAward = this.awardKill(attackerId, bot.id, now, weapon);
      if (bot.zombie && this.room.metaCache?.match?.status === MATCH_STATUS.ACTIVE) {
        const match = this.room.metaCache.match;
        match.waveRemaining = Math.max(0, match.waveRemaining - 1);
        match.blueScore += 1;
        match.updatedAt = now;
        this.room.matchDirty = true;
        this.room.rounds.broadcastMatch(this.room.metaCache, now);
      }
    }
    const headshot = !!hitMeta.headshot;
    const distance = Math.max(0, finiteNumber(hitMeta.distance, 0));
    this.room.replication.broadcast({
      t: 'hit',
      attacker: attackerId,
      target: bot.id,
      hp: bot.hp,
      ...infectionPublicState(bot),
      cash: infectionCash(bot.cash),
      armor: bot.armor || 0,
      primaryOwned: bot.primaryOwned !== false,
      medkits: bot.medkits || 0,
      damage,
      weapon,
      bulletId,
      headshot,
      weakpoint: !!hitMeta.weakpoint,
      distance,
      source: damageSource(bot, this.room.effects.findActorState(attackerId), knockback, hitMeta),
      blast: !!hitMeta.blast,
      directImpact: !!hitMeta.directImpact,
      wasted,
      respawnAt: bot.wastedUntil || 0,
      knockback,
    });
    if (wasted) {
      this.room.replication.broadcast(
        this.killEvent(attackerId, bot.id, weapon, now, {
          headshot,
          distance,
          shotAt: this.room.bullets?.get(bulletId)?.born,
          cinematic: weapon==='soccerBall'?{kind:weapon,points:this.room.bullets?.get(bulletId)?.replayPoints}:hitMeta.cinematic,
          multiKill: killAward.multiKill,
          finalKill: killAward.finalKill,
        }),
      );
      if (killAward.finalKill)
        this.room.rounds.finishMatch(this.room.metaCache, killAward.winner, killAward.reason || 'score', now);
    }
    return true;
  }
  findCombatant(id) {
    for (const socket of this.room.ctx.getWebSockets()) {
      const p = socket.deserializeAttachment() || {};
      if (!p.clientId || p.replaced) continue;
      if (p.clientId === id)
        return {
          id,
          name: p.name || 'Player',
          team: normalizeTeam(p.team),
          bot: false,
          godMode: !!p.godMode,
          kills: Math.max(0, Math.floor(finiteNumber(p.kills, 0))),
          deaths: Math.max(0, Math.floor(finiteNumber(p.deaths, 0))),
        };
    }
    const bot = this.room.bots.find((b) => b.id === id);
    if (bot)
      return {
        id,
        name: bot.name || 'Bot',
        team: normalizeTeam(bot.team),
        bot: true,
        godMode: false,
        kills: Math.max(0, Math.floor(finiteNumber(bot.kills, 0))),
        deaths: Math.max(0, Math.floor(finiteNumber(bot.deaths, 0))),
      };
    return {
      id,
      name: 'Player',
      team: 'blue',
      bot: false,
      kills: 0,
      deaths: 0,
    };
  }
  killEvent(attackerId, victimId, weapon, now, meta = {}) {
    const attacker = this.findCombatant(attackerId);
    const victim = this.findCombatant(victimId);
    return {
      t: 'kill',
      shotAt: meta.shotAt,
      ...(meta.cinematic?{cinematic:meta.cinematic}:{}),
      at: now,
      weapon: [
        'claw',
        'napalm',
        'infectionBomb',
        'zombie',
        'sticky',
        'frag',
        'ufo',
        'lightning',
        'asteroids',
        'solarnuke',
        'devourer',
        'vehicle',
        ...MELEE_ORDER,
      ].includes(weapon)
        ? weapon
        : safeWeapon(weapon),
      attacker,
      victim,
      headshot: !!meta.headshot,
      distance: Math.max(0, finiteNumber(meta.distance, 0)),
      multiKill: Math.max(0, Math.floor(finiteNumber(meta.multiKill, 0))),
      finalKill: !!meta.finalKill,
    };
  }
}
