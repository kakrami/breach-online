import { MAX_PLAYERS, DEFAULT_MATCH_RULES, gameModeSpec, normalizeGameMode } from './game-config.js';
import { normalizeMatchStatus } from './gameplay-phase.js';

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const finiteNumber = (value, fallback = 0) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};

export const DEFAULT_TEAM_LIMIT=12;
export function roomRules(value={}) {
  return {
    teamLimit:clamp(Math.floor(finiteNumber(value.teamLimit,DEFAULT_TEAM_LIMIT)),2,16),
    loopStreaks:value.loopStreaks===true,
    keepStreaks:value.keepStreaks!==false,
  };
}
export function limitedTeams(mode){
  const spec=gameModeSpec(mode);
  return spec.teamBased&&!spec.cooperative&&mode!=='infection';
}
// A team limit includes AI. The separate human connection ceiling still applies.
export function humanSeats(rules,blueBots=0,redBots=0){
  if(!limitedTeams(rules.mode))return MAX_PLAYERS;
  return clamp(2*roomRules(rules).teamLimit-blueBots-redBots,0,MAX_PLAYERS);
}
export function normalizeMatchRules(value) {
  const v = value && typeof value === 'object' ? value : {};
  const mode = normalizeGameMode(v.mode ?? DEFAULT_MATCH_RULES.mode),
    spec = gameModeSpec(mode);
  const minimapDirectional = !!v.minimapDirectional,
    minimapRevealAll = minimapDirectional || !!v.minimapRevealAll;
  if (spec.scoreType === 'survival')
    return {
      ...roomRules(v),mode,
      scoreLimit: 0,
      timeLimitMs: spec.timeLimitMs,
      minimapRevealAll: false,
      minimapDirectional: false,
    };
  if (spec.scoreType === 'none' || spec.scoreType === 'waves')
    return { ...roomRules(v),mode, scoreLimit: 0, timeLimitMs: 0, minimapRevealAll, minimapDirectional };
  return {
    ...roomRules(v),mode,
    scoreLimit: clamp(Math.floor(finiteNumber(v.scoreLimit, spec.scoreLimit)), 5, 100),
    timeLimitMs: clamp(
      Math.round(finiteNumber(v.timeLimitMs, spec.timeLimitMs)),
      2 * 60 * 1000,
      30 * 60 * 1000,
    ),
    minimapRevealAll,
    minimapDirectional,
  };
}

export function defaultMatchState(now = Date.now(), rules = DEFAULT_MATCH_RULES) {
  const normalized = normalizeMatchRules(rules);
  return {
    status: 'waiting',
    sessionId: '',
    cheatsUsed: false,
    round: 1,
    mode: normalized.mode,
    blueScore: 0,
    redScore: 0,
    infectionPhase: '',
    infectionPhaseEndsAt: 0,
    infectionRound: 0,
    infectionWinner: '',
    infectionActiveStartedAt: 0,
    infectionRoundResult: null,
    infectionWaitReason: '',
    wave: 0,
    waveTotal: 0,
    waveRemaining: 0,
    waveSpawned: 0,
    wavesCleared: 0,
    nextWaveAt: 0,
    ...roomRules(normalized),
    scoreLimit: normalized.scoreLimit,
    timeLimitMs: normalized.timeLimitMs,
    minimapRevealAll: normalized.minimapRevealAll,
    minimapDirectional: normalized.minimapDirectional,
    warmupEndsAt: 0,
    startedAt: 0,
    endsAt: 0,
    endedAt: 0,
    restartAt: 0,
    winner: '',
    winnerId: '',
    winnerName: '',
    reason: '',
    updatedAt: now,
  };
}

export function normalizeMatchState(value, now = Date.now(), rules = DEFAULT_MATCH_RULES) {
  const v = value && typeof value === 'object' ? value : {},
    mode = normalizeGameMode(v.mode ?? rules?.mode),
    def = defaultMatchState(now, { ...rules, mode });
  const normalizedRules = normalizeMatchRules({ ...def, ...v, mode });
  const status = normalizeMatchStatus(v.status ?? def.status);
  const winner = ['blue', 'red', 'draw'].includes(String(v.winner)) ? String(v.winner) : '';
  return {
    status,
    sessionId: String(v.sessionId || '').slice(0, 64),
    cheatsUsed: !!v.cheatsUsed,
    round: Math.max(1, Math.floor(finiteNumber(v.round, def.round))),
    mode,
    infectionPhase: ['waiting', 'buy', 'active', 'roundEnd'].includes(v.infectionPhase) ? v.infectionPhase : '',
    infectionPhaseEndsAt: Math.max(0, finiteNumber(v.infectionPhaseEndsAt, 0)),
    infectionRound: Math.max(0, Math.floor(finiteNumber(v.infectionRound, 0))),
    infectionWinner: ['blue', 'red', 'draw'].includes(v.infectionWinner) ? v.infectionWinner : '',
    infectionActiveStartedAt: Math.max(0, finiteNumber(v.infectionActiveStartedAt, 0)),
    infectionRoundResult:
      v.infectionRoundResult && typeof v.infectionRoundResult === 'object'
        ? {
            round: clamp(Math.floor(finiteNumber(v.infectionRoundResult.round, 0)), 0, 5),
            winner: ['blue', 'red', 'draw'].includes(v.infectionRoundResult.winner)
              ? v.infectionRoundResult.winner
              : '',
            reason: String(v.infectionRoundResult.reason || '').slice(0, 24),
            endedAt: Math.max(0, finiteNumber(v.infectionRoundResult.endedAt, 0)),
          }
        : null,
    infectionWaitReason: ['players', 'safe_spawns'].includes(v.infectionWaitReason)
      ? v.infectionWaitReason
      : '',
    wave: Math.max(0, Math.floor(finiteNumber(v.wave, 0))),
    waveTotal: clamp(Math.floor(finiteNumber(v.waveTotal, 0)), 0, 80),
    waveRemaining: clamp(Math.floor(finiteNumber(v.waveRemaining, 0)), 0, 80),
    waveSpawned: clamp(Math.floor(finiteNumber(v.waveSpawned, 0)), 0, 80),
    wavesCleared: Math.max(0, Math.floor(finiteNumber(v.wavesCleared, 0))),
    nextWaveAt: Math.max(0, finiteNumber(v.nextWaveAt, 0)),
    blueScore: Math.max(0, Math.floor(finiteNumber(v.blueScore, 0))),
    redScore: Math.max(0, Math.floor(finiteNumber(v.redScore, 0))),
    ...roomRules(normalizedRules),
    scoreLimit: normalizedRules.scoreLimit,
    timeLimitMs: normalizedRules.timeLimitMs,
    minimapRevealAll: normalizedRules.minimapRevealAll,
    minimapDirectional: normalizedRules.minimapDirectional,
    warmupEndsAt: Math.max(0, finiteNumber(v.warmupEndsAt, 0)),
    startedAt: Math.max(0, finiteNumber(v.startedAt, 0)),
    endsAt: Math.max(0, finiteNumber(v.endsAt, 0)),
    endedAt: Math.max(0, finiteNumber(v.endedAt, 0)),
    restartAt: Math.max(0, finiteNumber(v.restartAt, 0)),
    winner,
    winnerId: String(v.winnerId || '').slice(0, 80),
    winnerName: String(v.winnerName || '').slice(0, 24),
    reason: String(v.reason || '').slice(0, 24),
    updatedAt: Math.max(0, finiteNumber(v.updatedAt, now)),
  };
}

export function publicMatchState(value, now = Date.now()) {
  const match = normalizeMatchState(value, now, value);
  return { ...match, serverTime: now };
}

export function matchRulesAreDefault(match) {
  const normalized = normalizeMatchState(match, Date.now(), match),
    spec = gameModeSpec(normalized.mode);
  return (
    normalized.scoreLimit === spec.scoreLimit &&
    normalized.timeLimitMs === spec.timeLimitMs &&
    !normalized.minimapRevealAll &&
    normalized.teamLimit===DEFAULT_TEAM_LIMIT && !normalized.loopStreaks && normalized.keepStreaks &&
    !normalized.minimapDirectional
  );
}
