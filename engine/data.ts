// engine/data.ts  (DROP-IN REPLACE ENTIRE FILE)

import pokemonJson from "../data/pokemon.json";
import movesJson from "../data/moves.json";
import setsJson from "../data/sets.json";

import type {
  Move,
  Pokemon,
  TypeName,
  MoveCategory,
} from "./types";

/* =======================
   JSON shapes
======================= */

type PokemonJsonEntry = {
  key: string;
  name: string;
  types: TypeName[];
  baseStats: {
    hp: number;
    atk: number;
    def: number;
    spa: number;
    spd: number;
    spe: number;
  };
};

type MoveJsonEntry = {
  name: string;
  type: TypeName | null;
  category: MoveCategory | null;
  power: number | null;
  accuracy: number | null;
  pp: number | null;
};

/* =======================
   Loaded data
======================= */

const POKEMON = pokemonJson as Record<string, PokemonJsonEntry>;
const MOVES = movesJson as Record<string, MoveJsonEntry>;

// sets.json supports either:
// { [pokemonKey]: string[] }
// OR { [pokemonKey]: { moves: string[] } }
type SetsShape =
  | Record<string, string[]>
  | Record<string, { moves: string[] }>;

const SETS = setsJson as SetsShape;

/* =======================
   Helpers
======================= */

function norm(s: string) {
  return String(s).trim().toLowerCase();
}

/* =======================
   Public API
======================= */

export function getMove(name: string): Move {
  const key = norm(name);
  const m = MOVES[key];
  if (!m) throw new Error(`Unknown move: ${name}`);

  const type = (m.type ?? "normal") as TypeName;
  const category = (m.category ?? "physical") as MoveCategory;

  return {
    name: m.name ?? key,
    type,
    category,
    power: m.power ?? null,
    accuracy: m.accuracy ?? 100,
    pp: m.pp ?? null,
  };
}

export function getMoveSet(pokemonKey: string): string[] {
  const k = norm(pokemonKey);
  const entry = (SETS as any)[k];

  if (!entry) return [];

  if (Array.isArray(entry)) {
    return entry.map((x) => norm(x));
  }

  if (entry && Array.isArray(entry.moves)) {
    return entry.moves.map((x: any) => norm(x));
  }

  return [];
}

export function buildPokemon(pokemonKey: string, level: number): Pokemon {
  const k = norm(pokemonKey);
  const base = POKEMON[k];
  if (!base) throw new Error(`Unknown Pokémon: ${pokemonKey}`);

  // Simple, deterministic stat scaling
  const stats = {
    hp: Math.floor(base.baseStats.hp + level * 2),
    atk: Math.floor(base.baseStats.atk + level),
    def: Math.floor(base.baseStats.def + level),
    spa: Math.floor(base.baseStats.spa + level),
    spd: Math.floor(base.baseStats.spd + level),
    spe: Math.floor(base.baseStats.spe + level),
  };

  const maxHp = stats.hp;

  return {
    key: base.key ?? k,
    name: base.name ?? k,
    level,
    types: base.types ?? ["normal"],
    stats,
    maxHp,
    hp: maxHp,

    // ✅ NEW: initialize status
    status: "none",
  };
}
