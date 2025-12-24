// engine/types.ts

export type TypeName =
  | "normal" | "fire" | "water" | "electric" | "grass" | "ice"
  | "fighting" | "poison" | "ground" | "flying" | "psychic" | "bug"
  | "rock" | "ghost" | "dragon" | "dark" | "steel" | "fairy";

export type MoveCategory = "physical" | "special" | "status";

/** Status conditions supported right now */
export type Status = "none" | "poison" | "paralysis";

export type Move = {
  name: string;
  type: TypeName;
  category: MoveCategory;
  power: number | null;
  accuracy: number | null;
  pp: number | null; // ✅ needed for PP init
};

export type Pokemon = {
  key: string;
  name: string;
  level: number;
  types: TypeName[];

  stats: {
    hp: number; // base/max HP stat
    atk: number;
    def: number;
    spa: number;
    spd: number;
    spe: number;
  };

  maxHp: number;
  hp: number;

  /** battle status stored on each Pokémon */
  status: Status;
};

export type SideMoveSets = {
  teamMoves: string[][];
};

export type SidePPState = {
  max: number[][];
  current: number[][];
};

export type SideState = {
  team: Pokemon[];
  active: number;
  movesets: SideMoveSets;

  // ✅ engine-owned PP aligned with movesets.teamMoves
  pp: SidePPState;
};

export type BattleState = {
  turn: number;
  player: SideState;
  enemy: SideState;
  log: string[];
  over: boolean;

  /** ✅ deterministic RNG state (seeded at battle creation, advanced per roll) */
  rng: number;
};

export type PlayerAction =
  | { kind: "move"; move: Move }
  | { kind: "switch"; to: number };

// ✅ keeps TS happy if it ever gets confused about module-ness
export {};
