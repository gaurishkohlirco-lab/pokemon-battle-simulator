import type {
  BattleState,
  Move,
  PlayerAction,
  Pokemon,
  SideState,
  Status,
} from "./types";

import { buildPokemon, getMove, getMoveSet } from "./data";
import { calcDamage } from "./damage";
import { effectiveness } from "./typeChart";

/* =======================
   PP + Status constants
======================= */

const DEFAULT_PP_FALLBACK = 10;

const PARALYSIS_SPEED_MULT = 0.5;
const PARALYSIS_SKIP_CHANCE = 0.25;

const POISON_FRACTION = 8; // maxHp/8 per turn
const POISON_MIN_DAMAGE = 1;

/* =======================
   Deterministic RNG
======================= */

// Stable hash seed from teams + level (FNV-1a)
function hashString(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// LCG: updates next.rng and returns [0,1)
function rand(next: BattleState): number {
  if (!next.rng || next.rng <= 0) next.rng = 1;
  next.rng = (Math.imul(next.rng, 1664525) + 1013904223) >>> 0;
  return next.rng / 4294967296;
}

function chance(next: BattleState, p: number): boolean {
  return rand(next) < p;
}

/* =======================
   Utility helpers
======================= */

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

function rollAccuracy(next: BattleState, accuracy: number) {
  return rand(next) * 100 < accuracy;
}

function effectivenessText(mult: number) {
  if (mult === 0) return " It had no effect.";
  if (mult > 1) return " It’s super effective!";
  if (mult < 1) return " It’s not very effective...";
  return "";
}

function activePokemon(side: SideState): Pokemon {
  return side.team[side.active];
}

function hasAlive(side: SideState) {
  return side.team.some((p) => p.hp > 0);
}

function firstAliveIndex(side: SideState) {
  return side.team.findIndex((p) => p.hp > 0);
}

/* =======================
   Status helpers
======================= */

function statusLabel(s: Status) {
  if (s === "poison") return "PSN";
  if (s === "paralysis") return "PAR";
  return "";
}

function effectiveSpeed(p: Pokemon): number {
  const base = p.stats.spe;
  if (p.status === "paralysis") return Math.floor(base * PARALYSIS_SPEED_MULT);
  return base;
}

function playerGoesFirst(next: BattleState): boolean {
  const pSpe = effectiveSpeed(activePokemon(next.player));
  const eSpe = effectiveSpeed(activePokemon(next.enemy));

  if (pSpe > eSpe) return true;
  if (eSpe > pSpe) return false;
  return chance(next, 0.5);
}

function tryParalysisSkip(next: BattleState, attacker: Pokemon): boolean {
  if (attacker.hp <= 0) return true;
  if (attacker.status !== "paralysis") return false;

  if (chance(next, PARALYSIS_SKIP_CHANCE)) {
    next.log.push(`${attacker.name} is fully paralyzed! It can’t move!`);
    return true;
  }
  return false;
}

function applyEndOfTurnStatus(next: BattleState) {
  const p = activePokemon(next.player);
  const e = activePokemon(next.enemy);

  const applyPoison = (poke: Pokemon, owner: "You" | "Enemy") => {
    if (poke.hp <= 0) return;
    if (poke.status !== "poison") return;

    const dmg = Math.max(POISON_MIN_DAMAGE, Math.floor(poke.maxHp / POISON_FRACTION));
    poke.hp = clamp(poke.hp - dmg, 0, poke.maxHp);
    next.log.push(`${owner}'s ${poke.name} is hurt by poison! (-${dmg})`);

    if (poke.hp <= 0) {
      next.log.push(`${poke.name} fainted!`);
    }
  };

  applyPoison(p, "You");
  applyPoison(e, "Enemy");
}

function statusFromMoveName(moveName: string): Status | null {
  const m = moveName.toLowerCase();
  if (m === "thunder-wave") return "paralysis";
  if (m === "toxic") return "poison";
  if (m === "poison-powder") return "poison";
  return null;
}

function isImmuneToStatus(target: Pokemon, status: Status, sourceMoveName?: string): boolean {
  if (status === "poison") {
    if (target.types.includes("poison") || target.types.includes("steel")) return true;
  }

  if (status === "paralysis" && sourceMoveName?.toLowerCase() === "thunder-wave") {
    if (target.types.includes("ground")) return true;
  }

  return false;
}

function inflictStatusIfPossible(
  next: BattleState,
  target: Pokemon,
  status: Status,
  sourceMoveName?: string
) {
  if (target.hp <= 0) return;
  if (status === "none") return;
  if (target.status !== "none") return;

  if (isImmuneToStatus(target, status, sourceMoveName)) {
    next.log.push(`${target.name} is unaffected.`);
    return;
  }

  target.status = status;
  next.log.push(`${target.name} is afflicted with ${statusLabel(status)}!`);
}

/* =======================
   PP helpers (ENGINE-OWNED)
======================= */

function getActiveMoveNames(side: SideState): string[] {
  return side.movesets.teamMoves[side.active] ?? [];
}

function findMoveIndexForActive(side: SideState, moveName: string): number {
  const keys = getActiveMoveNames(side);
  return keys.findIndex((k) => k === moveName);
}

function getPP(side: SideState, moveIndex: number): number {
  const row = side.pp.current[side.active] ?? [];
  return row[moveIndex] ?? 0;
}

function consumePP(next: BattleState, attackerSide: "player" | "enemy", move: Move): boolean {
  const side = attackerSide === "player" ? next.player : next.enemy;

  const idx = findMoveIndexForActive(side, move.name);
  if (idx === -1) return true; // e.g. Struggle fallback

  const current = getPP(side, idx);
  if (current <= 0) {
    next.log.push(`${activePokemon(side).name} has no PP left for ${move.name}!`);
    return false;
  }

  side.pp.current[side.active][idx] = current - 1;
  return true;
}

function hasUsableMove(side: SideState): boolean {
  const row = side.pp.current[side.active] ?? [];
  return row.some((pp) => pp > 0);
}

/* =======================
   Switching logic
======================= */

function autoSwitchIfFainted(next: BattleState, sideName: "player" | "enemy") {
  const side = sideName === "player" ? next.player : next.enemy;
  const active = activePokemon(side);

  if (active.hp > 0) return;

  const idx = firstAliveIndex(side);
  if (idx === -1) {
    next.over = true;
    next.log.push(
      sideName === "enemy"
        ? "Enemy has no Pokémon left. You win!"
        : "You have no Pokémon left. You lose!"
    );
    return;
  }

  side.active = idx;
  next.log.push(
    `${sideName === "player" ? "You" : "Enemy"} sent out ${activePokemon(side).name}!`
  );
}

function doSwitch(next: BattleState, sideName: "player" | "enemy", to: number) {
  const side = sideName === "player" ? next.player : next.enemy;
  if (to < 0 || to >= side.team.length) return;
  if (to === side.active) return;
  if (side.team[to].hp <= 0) return;

  side.active = to;
  next.log.push(
    `${sideName === "player" ? "You" : "Enemy"} switched to ${activePokemon(side).name}!`
  );
}

/* =======================
   AI: scoring helpers
======================= */

type MoveCandidate = {
  move: Move;
  idx: number;
  pp: number;
  ppMax: number;
};

function getMoveCandidates(side: SideState, slotIndex: number): MoveCandidate[] {
  const moveKeys = side.movesets.teamMoves[slotIndex] ?? [];
  const ppRow = side.pp.current[slotIndex] ?? [];
  const ppMaxRow = side.pp.max[slotIndex] ?? [];
  const out: MoveCandidate[] = [];

  for (let i = 0; i < moveKeys.length; i++) {
    const k = moveKeys[i];
    const pp = ppRow[i] ?? 0;
    if (pp <= 0) continue;

    try {
      out.push({
        move: getMove(k),
        idx: i,
        pp,
        ppMax: ppMaxRow[i] ?? (getMove(k).pp ?? DEFAULT_PP_FALLBACK),
      });
    } catch {
      // ignore missing moves
    }
  }

  return out;
}

function estimateExpectedDamage(attacker: Pokemon, defender: Pokemon, move: Move): number {
  if ((move.power ?? 0) <= 0) return 0;

  const level = attacker.level;

  const attackStat = move.category === "physical" ? attacker.stats.atk : attacker.stats.spa;
  const defenseStat = move.category === "physical" ? defender.stats.def : defender.stats.spd;

  const base =
    (((2 * level) / 5 + 2) * (move.power ?? 0) * (attackStat / defenseStat)) / 50 + 2;

  const stabMult = attacker.types.includes(move.type) ? 1.5 : 1;
  const effMult = effectiveness(move.type, defender.types);
  const avgRand = 0.925;
  const acc = clamp(move.accuracy ?? 100, 0, 100) / 100;

  const expected = base * stabMult * effMult * avgRand * acc;
  return effMult === 0 ? 0 : expected;
}

function scoreMove(
  attacker: Pokemon,
  defender: Pokemon,
  cand: MoveCandidate
): { score: number; expectedDamage: number } {
  const m = cand.move;

  const expectedDamage = estimateExpectedDamage(attacker, defender, m);

  // Base score is expected damage.
  let score = expectedDamage;

  // KO-seeking: huge bonus for likely KO
  if (expectedDamage >= defender.hp) score += 10000;
  else if (expectedDamage >= defender.hp * 0.75) score += 500;
  else if (expectedDamage >= defender.hp * 0.5) score += 200;

  // Anti-resist bias: if a move is resisted heavily, discourage unless it’s still the best
  const eff = effectiveness(m.type, defender.types);
  if (eff > 0 && eff < 1) score *= 0.85;
  if (eff === 0) score = 0;

  // Status utility (only for moves we explicitly map)
  const inflicted = statusFromMoveName(m.name);
  if (inflicted && defender.status === "none" && !isImmuneToStatus(defender, inflicted, m.name)) {
    // paralysis: valuable if attacker is slower (helps future turns)
    if (inflicted === "paralysis") {
      const atkSpe = effectiveSpeed(attacker);
      const defSpe = effectiveSpeed(defender);
      if (atkSpe < defSpe) score += 220;
      else score += 120;
    }

    // poison: steady chip, valuable especially on bulky targets
    if (inflicted === "poison") {
      score += 160;
      if (defender.maxHp >= 160) score += 40;
    }

    // status moves often have no damage; make them playable even if expectedDamage=0
    if ((m.power ?? 0) <= 0) score += 60;
  }

  // PP conservation tiny preference: slightly prefer higher PP if scores close
  const ppRatio = cand.ppMax > 0 ? cand.pp / cand.ppMax : 0;
  score += ppRatio * 5;

  return { score, expectedDamage };
}

function bestMoveFor(side: SideState, slot: number, defender: Pokemon): Move | null {
  const attacker = side.team[slot];
  const candidates = getMoveCandidates(side, slot);

  if (candidates.length === 0) return null;

  let best = candidates[0];
  let bestScore = -Infinity;

  for (const c of candidates) {
    const { score } = scoreMove(attacker, defender, c);
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }

  return best.move;
}

function bestExpectedFrom(side: SideState, slot: number, defender: Pokemon): number {
  const attacker = side.team[slot];
  const candidates = getMoveCandidates(side, slot);
  let best = 0;

  for (const c of candidates) {
    const expected = estimateExpectedDamage(attacker, defender, c.move);
    if (expected > best) best = expected;
  }

  return best;
}

function bestIncomingFromPlayer(next: BattleState, defender: Pokemon): number {
  const playerSide = next.player;
  const pIdx = playerSide.active;
  return bestExpectedFrom(playerSide, pIdx, defender);
}

function bestOutgoingFromEnemy(next: BattleState, attackerIndex: number): number {
  const enemySide = next.enemy;
  const player = activePokemon(next.player);
  return bestExpectedFrom(enemySide, attackerIndex, player);
}

/* =======================
   AI: smarter switching
======================= */

function chooseBestEnemySwitch(next: BattleState): number | null {
  const enemy = next.enemy;
  const player = activePokemon(next.player);

  const currentIdx = enemy.active;
  const currentMon = enemy.team[currentIdx];

  const enemyHasBench = enemy.team.some((p, i) => i !== currentIdx && p.hp > 0);
  if (!enemyHasBench) return null;

  // If current has no usable move, we must switch.
  if (!hasUsableMove(enemy)) {
    for (let i = 0; i < enemy.team.length; i++) {
      if (i !== currentIdx && enemy.team[i].hp > 0) return i;
    }
    return null;
  }

  // Threat assessment (using real movesets)
  const currentIncoming = bestIncomingFromPlayer(next, currentMon); // player -> enemy current
  const currentOutgoing = bestOutgoingFromEnemy(next, currentIdx);  // enemy current -> player

  // Consider switching if we're likely to get chunked/KO'd and can't answer well
  const inDanger =
    currentIncoming >= currentMon.hp * 0.85 &&
    currentOutgoing < player.hp * 0.6;

  // Also consider switching if type matchup is ugly (player hits super-effective)
  const playerPrimary = player.types[0];
  const defensiveMult = effectiveness(playerPrimary, currentMon.types);
  const typeUgly = defensiveMult > 1;

  // If neither is true, usually don't switch
  if (!inDanger && !typeUgly) return null;

  // Find best bench: minimizes incoming damage, but must have some plan offensively
  let bestIdx: number | null = null;
  let bestScore = Infinity;

  for (let i = 0; i < enemy.team.length; i++) {
    if (i === currentIdx) continue;
    const cand = enemy.team[i];
    if (cand.hp <= 0) continue;

    const incoming = bestIncomingFromPlayer(next, cand);
    const outgoing = bestOutgoingFromEnemy(next, i);

    // avoid switching into something that does literally nothing
    if (outgoing <= 0) continue;

    if (incoming < bestScore) {
      bestScore = incoming;
      bestIdx = i;
    }
  }

  if (bestIdx === null) return null;

  // Only switch if it meaningfully reduces incoming damage
  const improvement = bestScore <= currentIncoming * 0.7; // 30% less expected damage
  if (!improvement) return null;

  // Small deterministic "human-like hesitation": sometimes stay in even if switch is good
  if (chance(next, 0.15)) return null;

  return bestIdx;
}

/* =======================
   Enemy AI: move choice
======================= */

function chooseEnemyMove(next: BattleState): Move {
  const enemySide = next.enemy;
  const enemyIdx = enemySide.active;

  const enemy = activePokemon(enemySide);
  const player = activePokemon(next.player);

  const candidates = getMoveCandidates(enemySide, enemyIdx);

  if (candidates.length === 0) {
    return {
      name: "Struggle",
      type: "normal",
      category: "physical",
      power: 50,
      accuracy: 100,
      pp: null,
    };
  }

  let best = candidates[0];
  let bestScore = -Infinity;

  for (const c of candidates) {
    const { score } = scoreMove(enemy, player, c);
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }

  return best.move;
}

/* =======================
   Damage execution
======================= */

function doMove(next: BattleState, attackerSide: "player" | "enemy", move: Move) {
  const atkSide = attackerSide === "player" ? next.player : next.enemy;
  const defSide = attackerSide === "player" ? next.enemy : next.player;

  const attacker = activePokemon(atkSide);
  const defender = activePokemon(defSide);

  if (tryParalysisSkip(next, attacker)) return;

  if (!consumePP(next, attackerSide, move)) return;

  if (!rollAccuracy(next, move.accuracy ?? 100)) {
    next.log.push(`${attacker.name} used ${move.name}! It missed!`);
    return;
  }

  const { damage, eff } = calcDamage(attacker, defender, move);
  defender.hp = clamp(defender.hp - damage, 0, defender.maxHp);

  next.log.push(
    `${attacker.name} used ${move.name}! ${defender.name} took ${damage} damage.${effectivenessText(eff)}`
  );

  const inflicted = statusFromMoveName(move.name);
  if (inflicted) {
    inflictStatusIfPossible(next, defender, inflicted, move.name);
  }
}

/* =======================
   Battle creation
======================= */

function buildPPRow(moveNames: string[]): { max: number[]; current: number[] } {
  const max: number[] = [];
  const current: number[] = [];

  for (const name of moveNames) {
    let ppMax = DEFAULT_PP_FALLBACK;
    try {
      const m = getMove(name);
      ppMax = m.pp ?? DEFAULT_PP_FALLBACK;
    } catch {
      ppMax = DEFAULT_PP_FALLBACK;
    }
    max.push(ppMax);
    current.push(ppMax);
  }

  return { max, current };
}

export function createBattle(): BattleState {
  return createBattleWithTeams(
    ["pikachu", "bulbasaur", "pikachu"],
    ["bulbasaur", "pikachu", "bulbasaur"],
    50
  );
}

export function createBattleWithTeams(
  playerKeys: string[],
  enemyKeys: string[],
  level: number
): BattleState {
  const playerTeam = playerKeys.map((k) => buildPokemon(k, level));
  const enemyTeam = enemyKeys.map((k) => buildPokemon(k, level));

  const playerMovesets = playerKeys.map((k) => getMoveSet(k));
  const enemyMovesets = enemyKeys.map((k) => getMoveSet(k));

  const playerPP = {
    max: playerMovesets.map((ms) => buildPPRow(ms).max),
    current: playerMovesets.map((ms) => buildPPRow(ms).current),
  };

  const enemyPP = {
    max: enemyMovesets.map((ms) => buildPPRow(ms).max),
    current: enemyMovesets.map((ms) => buildPPRow(ms).current),
  };

  const seedInput = `${level}|P:${playerKeys.join(",")}|E:${enemyKeys.join(",")}`;
  const seed = hashString(seedInput) || 1;

  return {
    turn: 1,
    rng: seed,
    player: {
      team: playerTeam,
      active: 0,
      movesets: { teamMoves: playerMovesets },
      pp: playerPP,
    },
    enemy: {
      team: enemyTeam,
      active: 0,
      movesets: { teamMoves: enemyMovesets },
      pp: enemyPP,
    },
    log: [],
    over: false,
  };
}

/* =======================
   Turn resolution
======================= */

export function applyTurn(state: BattleState, playerAction: PlayerAction): BattleState {
  if (state.over) return state;

  const next: BattleState = {
    ...state,
    rng: state.rng,
    player: {
      team: state.player.team.map((p) => ({ ...p, stats: { ...p.stats } })),
      active: state.player.active,
      movesets: { teamMoves: state.player.movesets.teamMoves.map((ms: string[]) => [...ms]) },
      pp: {
        max: state.player.pp.max.map((row) => [...row]),
        current: state.player.pp.current.map((row) => [...row]),
      },
    },
    enemy: {
      team: state.enemy.team.map((p) => ({ ...p, stats: { ...p.stats } })),
      active: state.enemy.active,
      movesets: { teamMoves: state.enemy.movesets.teamMoves.map((ms: string[]) => [...ms]) },
      pp: {
        max: state.enemy.pp.max.map((row) => [...row]),
        current: state.enemy.pp.current.map((row) => [...row]),
      },
    },
    log: [...state.log],
  };

  if (!hasAlive(next.player)) {
    next.over = true;
    next.log.push("You have no Pokémon left. You lose!");
    return next;
  }

  if (!hasAlive(next.enemy)) {
    next.over = true;
    next.log.push("Enemy has no Pokémon left. You win!");
    return next;
  }

  next.log.push(`Turn ${next.turn} begins.`);

  // ✅ Smarter pre-turn enemy switch (replaces random 20% switch)
  const enemySwitchIdx = chooseBestEnemySwitch(next);
  if (enemySwitchIdx !== null) {
    doSwitch(next, "enemy", enemySwitchIdx);

    if (playerAction.kind === "switch") {
      applyEndOfTurnStatus(next);
      autoSwitchIfFainted(next, "player");
      autoSwitchIfFainted(next, "enemy");
      if (!next.over) next.turn += 1;
      return next;
    }

    doMove(next, "player", playerAction.move);
    autoSwitchIfFainted(next, "enemy");

    if (!next.over) {
      applyEndOfTurnStatus(next);
      autoSwitchIfFainted(next, "player");
      autoSwitchIfFainted(next, "enemy");
      if (!next.over) next.turn += 1;
    }
    return next;
  }

  // Player switch
  if (playerAction.kind === "switch") {
    doSwitch(next, "player", playerAction.to);

    if (hasUsableMove(next.enemy)) {
      const enemyMove = chooseEnemyMove(next);
      doMove(next, "enemy", enemyMove);
      autoSwitchIfFainted(next, "player");
    } else {
      next.log.push(`${activePokemon(next.enemy).name} has no usable moves left!`);
    }

    if (!next.over) {
      applyEndOfTurnStatus(next);
      autoSwitchIfFainted(next, "player");
      autoSwitchIfFainted(next, "enemy");
      if (!next.over) next.turn += 1;
    }
    return next;
  }

  // Both attack
  const playerFirst = playerGoesFirst(next);
  const enemyCanMove = hasUsableMove(next.enemy);
  const enemyMove = enemyCanMove ? chooseEnemyMove(next) : null;

  if (playerFirst) {
    doMove(next, "player", playerAction.move);
    autoSwitchIfFainted(next, "enemy");
    if (next.over) return next;

    if (enemyMove) {
      doMove(next, "enemy", enemyMove);
      autoSwitchIfFainted(next, "player");
      if (next.over) return next;
    } else {
      next.log.push(`${activePokemon(next.enemy).name} has no usable moves left!`);
    }
  } else {
    if (enemyMove) {
      doMove(next, "enemy", enemyMove);
      autoSwitchIfFainted(next, "player");
      if (next.over) return next;
    } else {
      next.log.push(`${activePokemon(next.enemy).name} has no usable moves left!`);
    }

    doMove(next, "player", playerAction.move);
    autoSwitchIfFainted(next, "enemy");
    if (next.over) return next;
  }

  // End-of-turn status
  applyEndOfTurnStatus(next);
  autoSwitchIfFainted(next, "player");
  autoSwitchIfFainted(next, "enemy");

  if (!next.over) next.turn += 1;
  return next;
}
