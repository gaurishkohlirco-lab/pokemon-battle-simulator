// scripts/fetchPokeData.mjs
// Node 18+ recommended (global fetch available)

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ROOT = path.resolve(__dirname, "..");
const DATA_DIR = path.join(ROOT, "data");

const OUT_POKEMON = path.join(DATA_DIR, "pokemon.json");
const OUT_SETS = path.join(DATA_DIR, "sets.json");
const OUT_MOVES = path.join(DATA_DIR, "moves.json");

// =================== CONFIG ===================
const SPECIES_LIMIT = 2000;
const TAKE_FIRST_N = 1025;

// Concurrency: be polite. If you get 429s a lot, drop this to 4–6.
const CONCURRENCY = 8;
const RETRIES = 6;
const BASE_DELAY_MS = 500;

// Learnset selection preferences
// We prefer Scarlet/Violet first; then fall back to recent generations if missing.
const PREFERRED_VERSION_GROUPS = [
  "scarlet-violet",
  "sword-shield",
  "ultra-sun-ultra-moon",
  "sun-moon",
  "omega-ruby-alpha-sapphire",
  "x-y",
  "black-2-white-2",
  "black-white",
];

// Candidate pool size per Pokémon before scoring.
// Larger = better sets, but more move-detail lookups.
const CANDIDATES_PER_POKEMON = 18;

// Final moves per Pokémon
const MOVES_PER_POKEMON = 4;
// ============================================

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function norm(s) {
  return String(s).trim().toLowerCase();
}

// Robust fetch with exponential backoff (handles 429 + 5xx politely)
async function fetchJson(url) {
  let lastErr = null;

  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    try {
      const res = await fetch(url);

      if (res.status === 429 || (res.status >= 500 && res.status <= 599)) {
        const retryAfter = res.headers.get("retry-after");
        const wait =
          retryAfter != null && !Number.isNaN(Number(retryAfter))
            ? Number(retryAfter) * 1000
            : BASE_DELAY_MS * Math.pow(2, attempt);

        await sleep(wait);
        continue;
      }

      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(`HTTP ${res.status} for ${url}\n${text.slice(0, 200)}`);
      }

      return await res.json();
    } catch (e) {
      lastErr = e;
      const wait = BASE_DELAY_MS * Math.pow(2, attempt);
      await sleep(wait);
    }
  }

  throw lastErr ?? new Error(`Failed to fetch ${url}`);
}

async function mapPool(items, concurrency, fn) {
  const results = new Array(items.length);
  let i = 0;

  async function worker() {
    while (true) {
      const idx = i++;
      if (idx >= items.length) return;
      results[idx] = await fn(items[idx], idx);
    }
  }

  const workers = Array.from({ length: concurrency }, () => worker());
  await Promise.all(workers);
  return results;
}

// ------------------------------------------------------------
// 1) Fetch ~1025 default-form Pokémon + base stats + types
// ------------------------------------------------------------
async function fetchDefaultFormPokemon() {
  console.log(`Fetching species list (limit=${SPECIES_LIMIT})...`);
  const speciesList = await fetchJson(
    `https://pokeapi.co/api/v2/pokemon-species?limit=${SPECIES_LIMIT}`
  );

  const species = (speciesList.results ?? []).slice(0, TAKE_FIRST_N);
  console.log(`Species fetched: ${species.length} (target=${TAKE_FIRST_N})`);

  console.log("Resolving default varieties from species...");
  const defaultPokemonNames = await mapPool(
    species,
    CONCURRENCY,
    async (sp) => {
      const data = await fetchJson(sp.url);
      const varieties = data.varieties ?? [];
      const def = varieties.find((v) => v.is_default)?.pokemon?.name;
      return def ? norm(def) : null;
    }
  );

  const names = defaultPokemonNames.filter(Boolean);
  console.log(`Default-form pokemon resolved: ${names.length}`);

  console.log("Fetching pokemon details (types + base stats + moves list)...");
  const entries = await mapPool(names, CONCURRENCY, async (name) => {
    const p = await fetchJson(`https://pokeapi.co/api/v2/pokemon/${name}`);

    const types = (p.types ?? [])
      .sort((a, b) => (a.slot ?? 999) - (b.slot ?? 999))
      .map((t) => norm(t.type?.name));

    const statsArr = p.stats ?? [];
    const stat = (n) => statsArr.find((s) => s.stat?.name === n)?.base_stat ?? 1;

    const baseStats = {
      hp: stat("hp"),
      atk: stat("attack"),
      def: stat("defense"),
      spa: stat("special-attack"),
      spd: stat("special-defense"),
      spe: stat("speed"),
    };

    // Keep the raw moves list here for sets generation (we won’t write it to pokemon.json)
    const moves = (p.moves ?? []).map((m) => m);

    return {
      key: norm(p.name),
      name: norm(p.name),
      types,
      baseStats,
      _moves: moves,
    };
  });

  const pokemonMap = {};
  const moveBlobByPokemon = {}; // used for sets generation
  for (const e of entries) {
    pokemonMap[e.key] = {
      key: e.key,
      name: e.name,
      types: e.types,
      baseStats: e.baseStats,
    };
    moveBlobByPokemon[e.key] = e._moves;
  }

  return { pokemonMap, moveBlobByPokemon };
}

// ------------------------------------------------------------
// 2) Build “real-ish” sets from learnsets (Option B)
// ------------------------------------------------------------

function pickBestVersionGroupDetails(vgdList) {
  // Try preferred version groups in order, pick the first match.
  for (const vg of PREFERRED_VERSION_GROUPS) {
    const match = vgdList.find((d) => norm(d.version_group?.name) === vg);
    if (match) return match;
  }
  // fallback: just return the first entry
  return vgdList[0] ?? null;
}

function extractCandidatesForPokemon(pokemonKey, types, moveBlob) {
  // moveBlob is array from /pokemon endpoint: { move, version_group_details[] }
  // We will create candidates with:
  // - learn method preference: level-up > machine > tutor > egg > other
  // - lower learned level is better for level-up
  const candidates = [];

  for (const m of moveBlob ?? []) {
    const moveName = norm(m.move?.name);
    const vgd = pickBestVersionGroupDetails(m.version_group_details ?? []);
    if (!moveName || !vgd) continue;

    const method = norm(vgd.move_learn_method?.name ?? "");
    const level = vgd.level_learned_at ?? 0;

    let methodScore = 0;
    if (method === "level-up") methodScore = 4;
    else if (method === "machine") methodScore = 3;
    else if (method === "tutor") methodScore = 2;
    else if (method === "egg") methodScore = 1;
    else methodScore = 0;

    candidates.push({
      moveName,
      method,
      level,
      methodScore,
      // we’ll score with move details later (power/type/category)
    });
  }

  // Sort: prefer better method, then earlier level for level-up
  candidates.sort((a, b) => {
    if (b.methodScore !== a.methodScore) return b.methodScore - a.methodScore;
    // for level-up: lower level earlier
    if (a.method === "level-up" && b.method === "level-up") return a.level - b.level;
    // otherwise stable
    return a.moveName.localeCompare(b.moveName);
  });

  // De-dupe by moveName
  const seen = new Set();
  const uniq = [];
  for (const c of candidates) {
    if (seen.has(c.moveName)) continue;
    seen.add(c.moveName);
    uniq.push(c);
    if (uniq.length >= CANDIDATES_PER_POKEMON) break;
  }

  return uniq;
}

async function fetchMoveDetailsCached(moveNames) {
  // Fetch move details for a set of move names, with caching in-memory.
  const cache = new Map();

  const names = Array.from(new Set(moveNames.map(norm))).filter(Boolean);

  const results = await mapPool(names, CONCURRENCY, async (name) => {
    if (cache.has(name)) return [name, cache.get(name)];
    const m = await fetchJson(`https://pokeapi.co/api/v2/move/${name}`);
    const entry = {
      name: norm(m.name),
      type: norm(m.type?.name ?? "normal"),
      category: norm(m.damage_class?.name ?? "physical"),
      power: m.power ?? null,
      accuracy: m.accuracy ?? null,
      pp: m.pp ?? null,
    };
    cache.set(name, entry);
    return [name, entry];
  });

  const map = {};
  for (const [k, v] of results) map[k] = v;
  return map;
}

function scoreMoveForPokemon(moveDetail, pokemonTypes) {
  // Goal: pick “reasonable damaging moves”
  // Prefer: power > 0, accuracy, not status, STAB, higher power
  if (!moveDetail) return -999;

  const category = moveDetail.category;
  const power = moveDetail.power ?? 0;
  const acc = moveDetail.accuracy ?? 100;
  const type = moveDetail.type ?? "normal";

  // hard filter: avoid pure status moves unless we’re desperate
  const isStatus = category === "status";
  const isDamaging = power > 0 && !isStatus;

  let score = 0;

  if (isDamaging) score += 200;
  else score -= 100;

  // STAB bonus
  if (pokemonTypes.includes(type)) score += 25;

  // higher power preferred
  score += Math.min(150, power); // cap influence

  // accuracy preferred (null means “always hits” for many, treat as 100 earlier)
  score += Math.floor(acc / 5); // up to +20

  // prefer physical/special over status slightly (already handled)
  if (category === "physical" || category === "special") score += 10;

  return score;
}

function finalizeSets(pokemonMap, candidatesByPokemon, moveDetailsByName) {
  const sets = {};

  // Fallback pool if a mon ends up with too few damaging moves
  const universalFallback = ["tackle", "swift", "bite", "quick-attack"];

  for (const pokeKey of Object.keys(pokemonMap)) {
    const p = pokemonMap[pokeKey];
    const pokemonTypes = (p.types ?? []).map(norm);

    const candidates = candidatesByPokemon[pokeKey] ?? [];
    const scored = [];

    for (const c of candidates) {
      const d = moveDetailsByName[c.moveName];
      const s = scoreMoveForPokemon(d, pokemonTypes);

      // Small preference for learn-method (level-up > machine > tutor > egg)
      const methodBoost = c.methodScore * 2;
      const levelBoost = c.method === "level-up" ? Math.max(0, 20 - Math.min(20, c.level)) : 0;

      scored.push({
        name: c.moveName,
        score: s + methodBoost + levelBoost,
      });
    }

    scored.sort((a, b) => b.score - a.score);

    const picked = [];
    const seen = new Set();

    for (const s of scored) {
      if (seen.has(s.name)) continue;
      seen.add(s.name);

      const d = moveDetailsByName[s.name];
      // Prefer damaging; but allow a non-damaging if we’re short later
      picked.push(s.name);
      if (picked.length >= MOVES_PER_POKEMON) break;
    }

    // If still short, fill with universal fallback (only if available in moveDetailsByName)
    if (picked.length < MOVES_PER_POKEMON) {
      for (const fb of universalFallback) {
        if (picked.length >= MOVES_PER_POKEMON) break;
        if (picked.includes(fb)) continue;
        picked.push(fb);
      }
    }

    // Final guarantee: exactly 4
    sets[pokeKey] = picked.slice(0, MOVES_PER_POKEMON);
  }

  return sets;
}

// ------------------------------------------------------------
// 3) Fetch move details ONLY for moves used in final sets
// ------------------------------------------------------------
async function fetchMoves(moveNames) {
  const uniq = Array.from(new Set(moveNames.map(norm))).filter(Boolean);
  console.log(`Fetching move details for final sets: ${uniq.length} unique moves`);

  const moveEntries = await mapPool(uniq, CONCURRENCY, async (name) => {
    const m = await fetchJson(`https://pokeapi.co/api/v2/move/${name}`);
    const entry = {
      name: norm(m.name),
      type: norm(m.type?.name ?? "normal"),
      category: norm(m.damage_class?.name ?? "physical"),
      power: m.power ?? null,
      accuracy: m.accuracy ?? null,
      pp: m.pp ?? null,
    };
    return [entry.name, entry];
  });

  const movesMap = {};
  for (const [k, v] of moveEntries) movesMap[k] = v;
  return movesMap;
}

function extractMovesFromSets(sets) {
  const out = new Set();
  for (const k of Object.keys(sets)) {
    const arr = sets[k];
    if (Array.isArray(arr)) for (const m of arr) out.add(norm(m));
  }
  return Array.from(out);
}

// ------------------------------------------------------------
// MAIN
// ------------------------------------------------------------
async function main() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

  // 1) Pokemon base data + raw move blobs
  const { pokemonMap, moveBlobByPokemon } = await fetchDefaultFormPokemon();

  // 2) Generate learnset-based sets (Option B)
  console.log("Building candidate pools per Pokémon...");
  const candidatesByPokemon = {};
  const unionCandidateMoves = new Set();

  for (const pokeKey of Object.keys(pokemonMap)) {
    const types = pokemonMap[pokeKey].types ?? [];
    const blob = moveBlobByPokemon[pokeKey] ?? [];

    const candidates = extractCandidatesForPokemon(pokeKey, types, blob);
    candidatesByPokemon[pokeKey] = candidates;

    for (const c of candidates) unionCandidateMoves.add(c.moveName);
  }

  console.log(`Union candidate moves to look up: ${unionCandidateMoves.size}`);

  console.log("Fetching move details for candidate union (cached)...");
  const candidateDetails = await fetchMoveDetailsCached(Array.from(unionCandidateMoves));

  console.log("Finalizing sets (scoring + selecting 4 moves each)...");
  const sets = finalizeSets(pokemonMap, candidatesByPokemon, candidateDetails);

  // 3) Fetch details only for moves actually used in sets.json
  const finalMoveNames = extractMovesFromSets(sets);
  const moves = await fetchMoves(finalMoveNames);

  // 4) Write outputs
  fs.writeFileSync(OUT_POKEMON, JSON.stringify(pokemonMap, null, 2), "utf8");
  fs.writeFileSync(OUT_SETS, JSON.stringify(sets, null, 2), "utf8");
  fs.writeFileSync(OUT_MOVES, JSON.stringify(moves, null, 2), "utf8");

  console.log(`✅ Wrote: ${OUT_POKEMON} (${Object.keys(pokemonMap).length} pokemon)`);
  console.log(`✅ Wrote: ${OUT_SETS} (${Object.keys(sets).length} sets)`);
  console.log(`✅ Wrote: ${OUT_MOVES} (${Object.keys(moves).length} moves)`);
  console.log("Done.");
}

main().catch((e) => {
  console.error("❌ fetchPokeData failed:");
  console.error(e);
  process.exit(1);
});
