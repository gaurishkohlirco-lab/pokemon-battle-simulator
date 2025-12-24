// engine/damage.ts
import type { Move, Pokemon } from "./types";
import { effectiveness } from "./typeChart";

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

function stab(moveType: string, attackerTypes: string[]) {
  return attackerTypes.includes(moveType) ? 1.5 : 1;
}

export function calcDamage(attacker: Pokemon, defender: Pokemon, move: Move): { damage: number; eff: number } {
  // ✅ Status / non-damaging moves
  const power = move.power ?? 0;
  if (power <= 0) {
    const eff0 = effectiveness(move.type, defender.types);
    return { damage: 0, eff: eff0 };
  }

  const level = attacker.level;

  const attackStat = move.category === "physical" ? attacker.stats.atk : attacker.stats.spa;
  const defenseStat = move.category === "physical" ? defender.stats.def : defender.stats.spd;

  // simplified “Pokémon-like” core
  const base =
    (((2 * level) / 5 + 2) * power * (attackStat / Math.max(1, defenseStat))) / 50 + 2;

  const s = stab(move.type, attacker.types);
  const e = effectiveness(move.type, defender.types);

  // If immune, no damage
  if (e === 0) return { damage: 0, eff: 0 };

  const rand = 0.85 + Math.random() * 0.15;

  const dmg = Math.floor(base * s * e * rand);

  // Minimum 1 damage if it hits and isn't immune
  const damage = clamp(dmg, 1, defender.hp);

  return { damage, eff: e };
}
