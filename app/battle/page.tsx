"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";

import pokemonJson from "@/data/pokemon.json";
import { applyTurn, createBattleWithTeams } from "@/engine/battle";
import { getMove } from "@/engine/data";
import type { BattleState, Move, TypeName } from "@/engine/types";

import {
  clearBattleStorage,
  decodeBattleFromShareParam,
  encodeBattleForShare,
  loadBattleFromStorage,
  saveBattleToStorage,
} from "@/engine/serialize";

/* =========================
   Type colors (Pokémon vibe)
========================= */

const TYPE_STYLE: Record<TypeName, { bg: string; text: string; border: string }> = {
  normal: { bg: "rgba(168, 167, 122, 0.25)", text: "#e9e9e9", border: "rgba(168,167,122,0.55)" },
  fire: { bg: "rgba(238, 129, 48, 0.25)", text: "#ffe9de", border: "rgba(238,129,48,0.60)" },
  water: { bg: "rgba(99, 144, 240, 0.25)", text: "#e7f0ff", border: "rgba(99,144,240,0.60)" },
  electric: { bg: "rgba(247, 208, 44, 0.25)", text: "#fff5c7", border: "rgba(247,208,44,0.70)" },
  grass: { bg: "rgba(122, 199, 76, 0.25)", text: "#e9ffe1", border: "rgba(122,199,76,0.60)" },
  ice: { bg: "rgba(150, 217, 214, 0.25)", text: "#eaffff", border: "rgba(150,217,214,0.70)" },
  fighting: { bg: "rgba(194, 46, 40, 0.25)", text: "#ffe1e1", border: "rgba(194,46,40,0.65)" },
  poison: { bg: "rgba(163, 62, 161, 0.25)", text: "#ffe6ff", border: "rgba(163,62,161,0.65)" },
  ground: { bg: "rgba(226, 191, 101, 0.25)", text: "#fff1d6", border: "rgba(226,191,101,0.70)" },
  flying: { bg: "rgba(169, 143, 243, 0.25)", text: "#f2edff", border: "rgba(169,143,243,0.70)" },
  psychic: { bg: "rgba(249, 85, 135, 0.25)", text: "#ffe1ec", border: "rgba(249,85,135,0.70)" },
  bug: { bg: "rgba(166, 185, 26, 0.25)", text: "#f4ffd0", border: "rgba(166,185,26,0.70)" },
  rock: { bg: "rgba(182, 161, 54, 0.25)", text: "#fff6c9", border: "rgba(182,161,54,0.70)" },
  ghost: { bg: "rgba(115, 87, 151, 0.25)", text: "#f1e8ff", border: "rgba(115,87,151,0.70)" },
  dragon: { bg: "rgba(111, 53, 252, 0.25)", text: "#efe6ff", border: "rgba(111,53,252,0.70)" },
  dark: { bg: "rgba(112, 87, 70, 0.25)", text: "#f3ece7", border: "rgba(112,87,70,0.70)" },
  steel: { bg: "rgba(183, 183, 206, 0.22)", text: "#f0f3ff", border: "rgba(183,183,206,0.70)" },
  fairy: { bg: "rgba(214, 133, 173, 0.25)", text: "#ffe7f3", border: "rgba(214,133,173,0.70)" },
};

function typeBadge(type: TypeName) {
  const s = TYPE_STYLE[type] ?? TYPE_STYLE.normal;
  return (
    <span
      className="poke-chip inline-flex items-center gap-2"
      style={{ background: s.bg, borderColor: s.border, color: s.text }}
    >
      <span className="h-2 w-2 rounded-full" style={{ background: s.border }} />
      {type}
    </span>
  );
}

/* =========================
   Helpers
========================= */

type PokemonDexEntry = {
  key: string;
  name: string;
  types: TypeName[];
};

const DEFAULT_PLAYER_KEYS = ["bulbasaur", "pikachu", "bulbasaur"];
const DEFAULT_ENEMY_KEYS = ["pikachu", "bulbasaur", "pikachu"];
const DEFAULT_LEVEL = 50;

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

function hpColorPct(pct: number) {
  return clamp(pct, 0, 100);
}

function placeholderSvgDataUrl(label: string) {
  const safe = (label || "poke").slice(0, 12);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96">
    <rect width="100%" height="100%" rx="18" ry="18" fill="rgba(0,0,0,0.35)"/>
    <text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle"
      font-family="Arial" font-size="14" fill="rgba(255,255,255,0.7)">${safe}</text>
  </svg>`;
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

function toSpriteSlug(keyOrName: string) {
  const raw = (keyOrName || "").trim().toLowerCase();

  const ALIAS: Record<string, string> = {
    "mr. mime": "mr-mime",
    "mr mime": "mr-mime",
    "mr-mime": "mr-mime",
    "mime jr.": "mime-jr",
    "mime jr": "mime-jr",
    "mime-jr": "mime-jr",
    "farfetch'd": "farfetchd",
    "sirfetch'd": "sirfetchd",
    "nidoran♀": "nidoran-f",
    "nidoran♂": "nidoran-m",
    "type: null": "type-null",
    "ho-oh": "ho-oh",
    "porygon-z": "porygon-z",
  };

  if (ALIAS[raw]) return ALIAS[raw];

  return raw
    .replace(/[’']/g, "")
    .replace(/\./g, "")
    .replace(/:/g, "")
    .replace(/\s+/g, "-")
    .replace(/[^a-z0-9-]/g, "");
}

function showdownAniUrl(slug: string) {
  return `https://play.pokemonshowdown.com/sprites/ani/${slug}.gif`;
}
function showdownDexUrl(slug: string) {
  return `https://play.pokemonshowdown.com/sprites/dex/${slug}.png`;
}
function pokespriteGen8Url(slug: string) {
  return `https://raw.githubusercontent.com/msikma/pokesprite/master/pokemon-gen8/regular/${slug}.png`;
}

function getSpriteSources(slug: string, variant: "battle" | "party") {
  const srcs: string[] = [];
  if (variant === "battle") {
    srcs.push(showdownAniUrl(slug));
    srcs.push(showdownDexUrl(slug));
    srcs.push(pokespriteGen8Url(slug));
  } else {
    srcs.push(showdownDexUrl(slug));
    srcs.push(pokespriteGen8Url(slug));
  }
  srcs.push(placeholderSvgDataUrl(slug));
  return srcs;
}

function cycleImgSrc(img: HTMLImageElement, srcs: string[]) {
  const i = Number(img.dataset.srcIndex ?? "0");
  const next = i + 1;
  if (next >= srcs.length) return;
  img.dataset.srcIndex = String(next);
  img.src = srcs[next];
}

function statusChip(status: string) {
  if (!status || status === "none") return null;
  const isPSN = status === "poison";
  const label = isPSN ? "PSN" : status === "paralysis" ? "PAR" : status.toUpperCase();

  const bg = isPSN ? "rgba(163,62,161,0.25)" : "rgba(247,208,44,0.22)";
  const border = isPSN ? "rgba(163,62,161,0.70)" : "rgba(247,208,44,0.75)";
  const text = isPSN ? "#ffe6ff" : "#fff5c7";

  return (
    <span className="poke-chip ml-2" style={{ background: bg, borderColor: border, color: text }}>
      {label}
    </span>
  );
}

function parseTeamParam(s: string | null, fallback: string[]) {
  if (!s) return fallback;
  const parts = s
    .split(",")
    .map((x) => x.trim().toLowerCase())
    .filter(Boolean);

  if (parts.length === 0) return fallback;

  const out = parts.slice(0, 3);
  while (out.length < 3) out.push(fallback[out.length] ?? fallback[0]);
  return out;
}

function parseLevelParam(s: string | null, fallback: number) {
  const n = Number(s);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(1, Math.min(100, Math.floor(n)));
}

async function copyText(text: string) {
  // only called on click; safe
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      return true;
    } catch {
      return false;
    }
  }
}

/* =========================
   Page
========================= */

export default function BattlePage() {
  const didInit = useRef(false);

  const dex = useMemo(() => {
    const raw = pokemonJson as Record<string, PokemonDexEntry>;
    const keys = Object.keys(raw);
    keys.sort((a, b) => a.localeCompare(b));
    return keys.map((k) => raw[k]);
  }, []);

  const [playerKeys, setPlayerKeys] = useState<string[]>(DEFAULT_PLAYER_KEYS);
  const [enemyKeys, setEnemyKeys] = useState<string[]>(DEFAULT_ENEMY_KEYS);
  const [level, setLevel] = useState<number>(DEFAULT_LEVEL);

  // must be safe during build
  const [battle, setBattle] = useState<BattleState>(() =>
    createBattleWithTeams(DEFAULT_PLAYER_KEYS, DEFAULT_ENEMY_KEYS, DEFAULT_LEVEL)
  );

  function startNewBattle() {
    setBattle(createBattleWithTeams(playerKeys, enemyKeys, level));
  }

  // Phase 7 init: URL state > URL setup > localStorage > defaults
  useEffect(() => {
    if (didInit.current) return;
    didInit.current = true;

    if (typeof window === "undefined") return;

    const sp = new URLSearchParams(window.location.search);

    // a) Share current state: ?state=...
    const stateParam = sp.get("state");
    if (stateParam) {
      const loaded = decodeBattleFromShareParam(stateParam);
      if (loaded) {
        setBattle(loaded);
        setPlayerKeys(loaded.player.team.map((p) => p.key));
        setEnemyKeys(loaded.enemy.team.map((p) => p.key));
        setLevel(loaded.player.team[0]?.level ?? DEFAULT_LEVEL);
        return;
      }
    }

    // b) Share setup: ?p=a,b,c&e=x,y,z&lvl=50
    const pParam = sp.get("p");
    const eParam = sp.get("e");
    const lvlParam = sp.get("lvl");

    if (pParam || eParam || lvlParam) {
      const pTeam = parseTeamParam(pParam, DEFAULT_PLAYER_KEYS);
      const eTeam = parseTeamParam(eParam, DEFAULT_ENEMY_KEYS);
      const lvl = parseLevelParam(lvlParam, DEFAULT_LEVEL);

      setPlayerKeys(pTeam);
      setEnemyKeys(eTeam);
      setLevel(lvl);
      setBattle(createBattleWithTeams(pTeam, eTeam, lvl));
      return;
    }

    // c) Local save
    const saved = loadBattleFromStorage();
    if (saved) {
      setBattle(saved);
      setPlayerKeys(saved.player.team.map((p) => p.key));
      setEnemyKeys(saved.enemy.team.map((p) => p.key));
      setLevel(saved.player.team[0]?.level ?? DEFAULT_LEVEL);
      return;
    }

    // d) Defaults
    setBattle(createBattleWithTeams(DEFAULT_PLAYER_KEYS, DEFAULT_ENEMY_KEYS, DEFAULT_LEVEL));
  }, []);

  // Autosave (client only)
  useEffect(() => {
    if (typeof window === "undefined") return;
    saveBattleToStorage(battle);
  }, [battle]);

  function resetSaveAndUrl() {
    if (typeof window === "undefined") return;

    clearBattleStorage();

    // remove querystring safely without next/router
    const url = new URL(window.location.href);
    url.search = "";
    window.history.replaceState(null, "", url.toString());

    setPlayerKeys(DEFAULT_PLAYER_KEYS);
    setEnemyKeys(DEFAULT_ENEMY_KEYS);
    setLevel(DEFAULT_LEVEL);
    setBattle(createBattleWithTeams(DEFAULT_PLAYER_KEYS, DEFAULT_ENEMY_KEYS, DEFAULT_LEVEL));
  }

  async function copyShareSetupLink() {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    url.searchParams.delete("state");
    url.searchParams.set("p", playerKeys.join(","));
    url.searchParams.set("e", enemyKeys.join(","));
    url.searchParams.set("lvl", String(level));
    await copyText(url.toString());
  }

  async function copyShareCurrentStateLink() {
    if (typeof window === "undefined") return;
    const state = encodeBattleForShare(battle, { includeLog: false });
    const url = new URL(window.location.href);
    url.searchParams.set("state", state);
    url.searchParams.set("p", playerKeys.join(","));
    url.searchParams.set("e", enemyKeys.join(","));
    url.searchParams.set("lvl", String(level));
    await copyText(url.toString());
  }

  const pSide = battle.player;
  const eSide = battle.enemy;
  const pActive = pSide.team[pSide.active];
  const eActive = eSide.team[eSide.active];

  const pMoves = pSide.movesets.teamMoves[pSide.active] ?? [];
  const pPPRow = pSide.pp.current[pSide.active] ?? [];
  const pPPMaxRow = pSide.pp.max[pSide.active] ?? [];

  const pMoveDetails: Move[] = useMemo(() => {
    return pMoves
      .map((m) => {
        try {
          return getMove(m);
        } catch {
          return null;
        }
      })
      .filter(Boolean) as Move[];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pSide.active, pMoves.join("|")]);

  function onUseMove(move: Move) {
    if (battle.over) return;
    setBattle((prev) => applyTurn(prev, { kind: "move", move }));
  }

  function onSwitch(to: number) {
    if (battle.over) return;
    setBattle((prev) => applyTurn(prev, { kind: "switch", to }));
  }

  function setTeamKey(side: "player" | "enemy", slot: number, key: string) {
    const k = key.trim().toLowerCase();
    if (side === "player") {
      setPlayerKeys((prev) => {
        const next = [...prev];
        next[slot] = k;
        return next;
      });
    } else {
      setEnemyKeys((prev) => {
        const next = [...prev];
        next[slot] = k;
        return next;
      });
    }
  }

  return (
    <div className="poke-bg min-h-screen text-white">
      <div className="mx-auto max-w-6xl px-4 py-8">
        {/* Header */}
        <div className="poke-panel p-6">
          <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <div>
              <h1 className="poke-title text-3xl font-extrabold">Pokémon Battle Sim</h1>
              <div className="mt-1 text-sm text-white/70">
                Full-dex data + deterministic engine (no backend)
              </div>
              <div className="mt-4 poke-hud-line" />
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="poke-panel--subtle px-4 py-3">
                <div className="text-xs text-white/70">Level</div>
                <input
                  className="poke-input mt-1 w-24"
                  type="number"
                  value={level}
                  min={1}
                  max={100}
                  onChange={(e) => setLevel(Number(e.target.value || 1))}
                />
              </div>

              <button className="poke-btn poke-btn--yellow px-5 py-3 font-bold" onClick={startNewBattle}>
                Start New Battle
              </button>

              {/* Phase 7 controls */}
              <button className="poke-btn px-5 py-3 font-bold" onClick={copyShareSetupLink}>
                Copy Setup Link
              </button>

              <button className="poke-btn px-5 py-3 font-bold" onClick={copyShareCurrentStateLink}>
                Copy Current Battle Link
              </button>

              <button className="poke-btn px-5 py-3 font-bold" onClick={resetSaveAndUrl}>
                Reset Save
              </button>

              <div className="poke-panel--subtle px-4 py-3">
                <div className="text-xs text-white/70">Turn</div>
                <div className="mt-1 text-lg font-bold">{battle.turn}</div>
              </div>
            </div>
          </div>
        </div>

        {/* Main grid */}
        <div className="mt-6 grid gap-6 md:grid-cols-[1.8fr_1fr]">
          {/* Battle stage */}
          <div className="poke-panel p-6">
            {/* Enemy */}
            <div className="poke-panel--subtle p-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="text-xs text-white/60">Enemy</div>
                  <div className="mt-1 flex items-center gap-2">
                    <span className="text-2xl font-extrabold">{eActive.name}</span>
                    <span className="text-sm text-white/70">Lv {eActive.level}</span>
                    {statusChip((eActive as any).status)}
                  </div>

                  <div className="mt-2 flex flex-wrap gap-2">
                    {eActive.types.map((t) => (
                      <React.Fragment key={t}>{typeBadge(t)}</React.Fragment>
                    ))}
                  </div>

                  {/* HP */}
                  <div className="mt-3">
                    <div className="flex items-center justify-between text-xs text-white/70">
                      <span>HP</span>
                      <span>
                        {eActive.hp}/{eActive.maxHp}
                      </span>
                    </div>
                    <div className="mt-2 h-3 w-full rounded-full border border-white/10 bg-black/40">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${hpColorPct((eActive.hp / eActive.maxHp) * 100)}%`,
                          background:
                            "linear-gradient(90deg, rgba(255,210,0,0.9), rgba(31,79,191,0.9))",
                        }}
                      />
                    </div>
                  </div>
                </div>

                <div className="flex flex-col items-center">
                  {(() => {
                    const slug = toSpriteSlug(eActive.key || eActive.name);
                    const srcs = getSpriteSources(slug, "battle");
                    return (
                      <img
                        src={srcs[0]}
                        alt={eActive.name}
                        className="h-24 w-24 rounded-2xl border border-white/10 bg-black/30 p-2"
                        onError={(ev) => cycleImgSrc(ev.currentTarget as HTMLImageElement, srcs)}
                      />
                    );
                  })()}
                </div>
              </div>
            </div>

            {/* Player */}
            <div className="mt-4 poke-panel--subtle p-4">
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div className="text-xs text-white/60">You</div>
                  <div className="mt-1 flex items-center gap-2">
                    <span className="text-2xl font-extrabold">{pActive.name}</span>
                    <span className="text-sm text-white/70">Lv {pActive.level}</span>
                    {statusChip((pActive as any).status)}
                  </div>

                  <div className="mt-2 flex flex-wrap gap-2">
                    {pActive.types.map((t) => (
                      <React.Fragment key={t}>{typeBadge(t)}</React.Fragment>
                    ))}
                  </div>

                  {/* HP */}
                  <div className="mt-3">
                    <div className="flex items-center justify-between text-xs text-white/70">
                      <span>HP</span>
                      <span>
                        {pActive.hp}/{pActive.maxHp}
                      </span>
                    </div>
                    <div className="mt-2 h-3 w-full rounded-full border border-white/10 bg-black/40">
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${hpColorPct((pActive.hp / pActive.maxHp) * 100)}%`,
                          background:
                            "linear-gradient(90deg, rgba(255,210,0,0.9), rgba(31,79,191,0.9))",
                        }}
                      />
                    </div>
                  </div>
                </div>

                <div className="flex flex-col items-center">
                  {(() => {
                    const slug = toSpriteSlug(pActive.key || pActive.name);
                    const srcs = getSpriteSources(slug, "battle");
                    return (
                      <img
                        src={srcs[0]}
                        alt={pActive.name}
                        className="h-24 w-24 rounded-2xl border border-white/10 bg-black/30 p-2"
                        onError={(ev) => cycleImgSrc(ev.currentTarget as HTMLImageElement, srcs)}
                      />
                    );
                  })()}
                </div>
              </div>

              {/* Moves */}
              <div className="mt-4">
                <div className="text-sm font-bold">Moves</div>

                <div className="mt-3 grid gap-3 sm:grid-cols-2">
                  {pMoveDetails.map((m, idx) => {
                    const pp = pPPRow[idx] ?? 0;
                    const ppMax = pPPMaxRow[idx] ?? 0;
                    const disabled = battle.over || pp <= 0 || pActive.hp <= 0;

                    const ts = TYPE_STYLE[m.type] ?? TYPE_STYLE.normal;

                    return (
                      <button
                        key={`${m.name}-${idx}`}
                        className="poke-panel--subtle w-full p-3 text-left transition hover:brightness-110 disabled:opacity-40"
                        onClick={() => onUseMove(m)}
                        disabled={disabled}
                        style={{
                          borderColor: ts.border,
                          background: `linear-gradient(180deg, ${ts.bg}, rgba(0,0,0,0.35))`,
                        }}
                      >
                        <div className="flex items-start justify-between gap-3">
                          <div>
                            <div className="font-extrabold">{m.name}</div>
                            <div className="mt-2 flex flex-wrap gap-2">
                              {typeBadge(m.type)}
                              <span className="poke-chip text-white/80">Pow: {m.power ?? "-"}</span>
                              <span className="poke-chip text-white/80">Acc: {m.accuracy ?? 100}</span>
                            </div>
                          </div>

                          <div className="text-right">
                            <div className="text-xs text-white/70">PP</div>
                            <div className="mt-1 font-bold">
                              {pp}/{ppMax}
                            </div>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>

                {battle.over && (
                  <div className="mt-4 poke-panel--subtle p-3 text-sm text-white/85">
                    Battle over. Press <b>Start New Battle</b> to play again.
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Sidebar */}
          <div className="space-y-6">
            {/* Team setup */}
            <div className="poke-panel p-5">
              <div className="text-lg font-extrabold">Team Setup</div>
              <div className="mt-1 text-sm text-white/70">
                Edit teams, then press <b>Start New Battle</b>.
              </div>

              <div className="mt-4 grid gap-4">
                <div className="poke-panel--subtle p-4">
                  <div className="text-sm font-bold">Your Team</div>
                  <div className="mt-3 grid gap-2">
                    {playerKeys.map((k, i) => (
                      <select
                        key={`p-${i}`}
                        className="poke-input w-full"
                        value={k}
                        onChange={(e) => setTeamKey("player", i, e.target.value)}
                      >
                        {dex.map((d) => (
                          <option key={d.key} value={d.key}>
                            {d.key}
                          </option>
                        ))}
                      </select>
                    ))}
                  </div>
                </div>

                <div className="poke-panel--subtle p-4">
                  <div className="text-sm font-bold">Enemy Team</div>
                  <div className="mt-3 grid gap-2">
                    {enemyKeys.map((k, i) => (
                      <select
                        key={`e-${i}`}
                        className="poke-input w-full"
                        value={k}
                        onChange={(e) => setTeamKey("enemy", i, e.target.value)}
                      >
                        {dex.map((d) => (
                          <option key={d.key} value={d.key}>
                            {d.key}
                          </option>
                        ))}
                      </select>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Party switch */}
            <div className="poke-panel p-5">
              <div className="text-lg font-extrabold">Your Party</div>
              <div className="mt-3 space-y-2">
                {pSide.team.map((p, idx) => {
                  const active = idx === pSide.active;
                  const fainted = p.hp <= 0;

                  const pct = p.maxHp > 0 ? (p.hp / p.maxHp) * 100 : 0;

                  return (
                    <button
                      key={`${p.key}-${idx}`}
                      className="poke-panel--subtle w-full p-3 text-left disabled:opacity-40"
                      onClick={() => onSwitch(idx)}
                      disabled={battle.over || active || fainted}
                      style={{
                        boxShadow: active ? "0 0 0 2px rgba(255,210,0,0.35)" : undefined,
                        borderColor: active ? "rgba(255,210,0,0.55)" : "rgba(255,255,255,0.12)",
                      }}
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="flex items-center gap-3">
                          {(() => {
                            const slug = toSpriteSlug(p.key || p.name);
                            const srcs = getSpriteSources(slug, "party");
                            return (
                              <img
                                src={srcs[0]}
                                alt={p.name}
                                className="h-10 w-10 rounded-xl border border-white/10 bg-black/30 p-1"
                                onError={(ev) => cycleImgSrc(ev.currentTarget as HTMLImageElement, srcs)}
                              />
                            );
                          })()}

                          <div>
                            <div className="font-bold">
                              {p.name} {active ? "(active)" : ""}
                              {statusChip((p as any).status)}
                            </div>
                            <div className="mt-1 flex flex-wrap gap-1">
                              {p.types.slice(0, 2).map((t) => (
                                <React.Fragment key={`${p.key}-${t}`}>{typeBadge(t)}</React.Fragment>
                              ))}
                            </div>
                          </div>
                        </div>

                        <div className="text-right text-sm text-white/80">
                          {p.hp}/{p.maxHp}
                        </div>
                      </div>

                      <div className="mt-2 h-2 w-full rounded-full border border-white/10 bg-black/40">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${hpColorPct(pct)}%`,
                            background:
                              "linear-gradient(90deg, rgba(255,210,0,0.9), rgba(31,79,191,0.9))",
                          }}
                        />
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* Battle log */}
            <div className="poke-panel p-5">
              <div className="text-lg font-extrabold">Battle Log</div>
              <div className="mt-3 poke-panel--subtle max-h-[320px] overflow-auto p-3 text-sm text-white/85">
                {battle.log.length === 0 ? (
                  <div className="text-white/60">Use a move to start the fight.</div>
                ) : (
                  <ul className="space-y-2">
                    {battle.log
                      .slice()
                      .reverse()
                      .map((line, i) => (
                        <li key={i} className="border-b border-white/5 pb-2 last:border-0 last:pb-0">
                          {line}
                        </li>
                      ))}
                  </ul>
                )}
              </div>

              <div className="mt-3 text-xs text-white/60">
                Tip: You now have full-dex data. Movesets come from <b>sets.json</b>.
              </div>
            </div>
          </div>
        </div>

        <div className="mt-6 text-center text-xs text-white/45">
          Built with a deterministic engine + local data (no backend).
        </div>
      </div>
    </div>
  );
}
