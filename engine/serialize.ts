// engine/serialize.ts
import type { BattleState } from "./types";

export const BATTLE_STORAGE_KEY = "poke_battle_state_v1";

type SavedBattleV1 = {
  v: 1;
  savedAt: number;
  battle: BattleState;
};

function safeJsonParse<T>(s: string): T | null {
  try {
    return JSON.parse(s) as T;
  } catch {
    return null;
  }
}

// Base64URL helpers (works in browser; Buffer fallback for Node just in case)
function toBase64Url(str: string): string {
  const b64 =
    typeof window !== "undefined" && typeof window.btoa === "function"
      ? window.btoa(unescape(encodeURIComponent(str)))
      : Buffer.from(str, "utf8").toString("base64");

  return b64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(b64url: string): string | null {
  const b64 = b64url.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((b64url.length + 3) % 4);
  try {
    return typeof window !== "undefined" && typeof window.atob === "function"
      ? decodeURIComponent(escape(window.atob(b64)))
      : Buffer.from(b64, "base64").toString("utf8");
  } catch {
    return null;
  }
}

/** Save/load to localStorage */
export function saveBattleToStorage(battle: BattleState) {
  if (typeof window === "undefined") return;
  const payload: SavedBattleV1 = { v: 1, savedAt: Date.now(), battle };
  localStorage.setItem(BATTLE_STORAGE_KEY, JSON.stringify(payload));
}

export function loadBattleFromStorage(): BattleState | null {
  if (typeof window === "undefined") return null;
  const raw = localStorage.getItem(BATTLE_STORAGE_KEY);
  if (!raw) return null;

  const parsed = safeJsonParse<SavedBattleV1>(raw);
  if (!parsed || parsed.v !== 1 || !parsed.battle) return null;

  return parsed.battle;
}

export function clearBattleStorage() {
  if (typeof window === "undefined") return;
  localStorage.removeItem(BATTLE_STORAGE_KEY);
}

/** Share CURRENT battle state via URL param (compact base64url) */
export function encodeBattleForShare(battle: BattleState, opts?: { includeLog?: boolean }) {
  const includeLog = opts?.includeLog ?? false;

  // Keep links short: omit log by default (still fully playable)
  const battleForUrl: BattleState = includeLog ? battle : { ...battle, log: [] };

  return toBase64Url(JSON.stringify({ v: 1, battle: battleForUrl }));
}

export function decodeBattleFromShareParam(param: string): BattleState | null {
  const json = fromBase64Url(param);
  if (!json) return null;

  const parsed = safeJsonParse<{ v: 1; battle: BattleState }>(json);
  if (!parsed || parsed.v !== 1 || !parsed.battle) return null;

  return parsed.battle;
}
