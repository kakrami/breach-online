import { bossSpec, bossKindForWave } from '../moon-boss-rules.js';
import { MAX_ACTIVE_ZOMBIES, zombieWaveSpec, ZOMBIE_WAVE_BREAK_MS } from '../game-config.js';
import { safeBotDifficulty } from '../bot-ai.js';
import { publicPlayer, publicBot } from '../core/snapshots.js';
import { freshAmmo } from '../core/inventory.js';
import { makeBot, spawnedPlayerState } from '../core/roster.js';
export class OutbreakService {
  constructor(room) {
    this.room = room;
  }
  infectionActors() {
    return [
      ...this.room.liveSockets().map((socket) => ({
        actor: socket.deserializeAttachment(),
        socket,
      })),
      ...this.room.bots.map((actor) => ({
        actor,
        socket: null,
      })),
    ];
  }
  publishInfectionActor(entry, event = 'infectionRole') {
    if (entry.socket) entry.socket.serializeAttachment(entry.actor);
    this.room.replication.broadcast({
      t: event,
      player: entry.socket ? publicPlayer(entry.actor) : publicBot(entry.actor),
    });
  }
  infectActor(entry, now, first = false) {
    return this.room.infection.convert(entry, now, first);
  }
  beginInfectionRound(meta, now) {
    return this.room.infection.begin(meta, now);
  }
  stepInfection(meta, now) {
    return this.room.infection.step(meta, now);
  }
  infectionClaw(entry, now) {
    return this.room.infection.claw(entry, now);
  }
  refillInfectionAmmo(actor, weapon = '') {
    const full = freshAmmo(actor);
    actor.ammo = weapon
      ? {
          ...actor.ammo,
          [weapon]: full[weapon],
        }
      : full;
  }
  makeInfectionBot(now) {
    const bot = makeBot(this.room.world, 'red', this.room.bots.length, 'infection');
    bot.id = `infected-backfill-${now}`;
    bot.name = 'Infected reinforcement';
    bot.infectionBackfill = true;
    this.room.bots.push(bot);
    return bot;
  }
  beginZombieWave(meta, now) {
    this.room.combatHistory.clear();
    const match = meta.match,
      sockets = this.room.liveSockets(),
      rules = zombieWaveSpec(match.wave + 1, sockets.length);
    Object.assign(match, {
      wave: match.wave + 1,
      waveTotal: rules.count,
      waveRemaining: rules.count,
      waveSpawned: 0,
      nextWaveAt: 0,
      updatedAt: now,
    });
    this.room.bots = [];
    this.room.bullets.clear();
    this.room.throwables.clear();
    this.room.smokeClouds.clear();
    this.room.killstreakEffects.length = 0;
    const assigned = [];
    for (const socket of sockets) {
      const player = socket.deserializeAttachment(),
        spawn = this.room.spawns.selectSpawn(
          'zombies',
          'blue',
          assigned,
          assigned.length,
          player.clientId,
          now,
        );
      if (!spawn) {
        this.room.rounds.returnMatchToLobby(meta, now);
        return;
      }
      const reset = spawnedPlayerState(player, spawn, 'blue', now);
      socket.serializeAttachment(reset);
      assigned.push(reset);
      this.room.replication.broadcast({
        t: 'respawn',
        at: now,
        player: publicPlayer(reset),
      });
    }
    this.fillZombieWave(meta, now);
    this.room.matchDirty = true;
  }
  fillZombieWave(meta, now) {
    const match = meta.match,
      oldLength = this.room.bots.length;
    this.room.bots = this.room.bots.filter((bot) => bot.hp > 0 || now < bot.wastedUntil);
    let changed = this.room.bots.length !== oldLength;
    const humans = this.room.liveSockets().map((socket) => socket.deserializeAttachment()),
      rules = zombieWaveSpec(match.wave, humans.length);
    while (this.room.bots.length < MAX_ACTIVE_ZOMBIES && match.waveSpawned < match.waveTotal) {
      const index = match.waveSpawned,
        id = `bot-zombie-${match.wave}-${index + 1}`,
        spawn = this.room.spawns.selectSpawn('ffa', 'red', [...humans, ...this.room.bots], index, id, now);
      if (!spawn) break;
      match.waveSpawned++;
      const bot = makeBot(this.room.world, 'red', index, 'zombies', index, spawn);
      Object.assign(bot, {
        id,
        name: `Zombie ${index + 1}`,
        zombie: true,
        maxHp: rules.health,
        hp: rules.health,
        nextMeleeAt: now + 700,
        attackAt: 0,
        equipment: {
          flash: 0,
          smoke: 0,
          sticky: 0,
          frag: 0,
        },
      });
      if (match.wave % 5 === 0 && index === 0) {
        const boss = bossSpec(bossKindForWave(match.wave), match.wave, humans.length);
        Object.assign(bot, {
          bossKind: boss.kind,
          bossPhase: 'chase',
          bossPhaseStartedAt: now,
          bossPhaseEndsAt: 0,
          bossAttackYaw: 0,
          bossAttackWidth: boss.width,
          bossAttackDistance: 0,
          weakpointUntil: 0,
          boss: true,
          bossTier: boss.tier,
          bossScale: 1.3 + boss.tier * 0.04,
          name: `${boss.kind === 'ravager' ? 'Ravager' : 'Abomination'} ${boss.tier}`,
          maxHp: boss.health,
          hp: boss.health,
          telegraphUntil: 0,
          bossAttackReach: boss.reach,
          bossWindupMs: boss.windupMs,
        });
      }
      this.room.bots.push(bot);
      changed = true;
    }
    if (changed) {
      this.room.matchDirty = true;
      this.room.replication.broadcast({
        t: 'bots',
        bots: this.room.bots.map(publicBot),
        config: {
          blueBots: 0,
          redBots: this.room.bots.length,
          difficulty: safeBotDifficulty(meta.botDifficulty),
        },
      });
    }
  }
  stepZombieWaves(meta, now) {
    const match = meta.match,
      players = this.room.liveSockets().map((socket) => socket.deserializeAttachment());
    if (!players.length) return;
    if (!players.some((player) => player.hp > 0)) {
      this.room.rounds.finishMatch(meta, 'red', 'overrun', now);
      return;
    }
    if (match.waveRemaining === 0 && !match.nextWaveAt) {
      match.wavesCleared = match.wave;
      match.nextWaveAt = now + ZOMBIE_WAVE_BREAK_MS;
      match.updatedAt = now;
      this.room.matchDirty = true;
      this.room.rounds.broadcastMatch(meta, now);
    }
    if (match.nextWaveAt) {
      if (now >= match.nextWaveAt) {
        this.beginZombieWave(meta, now);
        this.room.rounds.broadcastMatch(meta, now);
      }
      return;
    }
    this.fillZombieWave(meta, now);
  }
}
