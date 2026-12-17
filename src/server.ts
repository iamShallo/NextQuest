import "dotenv/config";
import express from "express";
import { resolve } from "node:path";
import { MAX_RECOMMENDATIONS, RECOMMENDATION_BATCH_SIZE } from "./types";
import type { Game, Recommendation } from "./types";

const app = express();
const port = Number(process.env.PORT ?? 3001);
const cheapSharkApi = "https://www.cheapshark.com/api/1.0";
const geminiModel = "gemini-4-hydrogen";
const platforms = [
  "PC",
  "PlayStation 5",
  "Xbox Series X|S",
  "Nintendo Switch",
  "Nintendo Switch 2",
];
type GameCatalogSuggestion = {
  appId?: string;
  title: string;
  coverUrl?: string;
  genre?: string;
  year?: number;
  source: "steam" | "ai";
};
const gameSearchCache = new Map<string, { suggestions: GameCatalogSuggestion[]; expiresAt: number }>();
let storeNames: Map<string, string> | undefined;
let storeNamesFetchedAt = 0;

function steamImageUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.endsWith("steamstatic.com")
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

function normalizeTitle(value: string) {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

function inferSteamGenre(value: unknown) {
  if (!Array.isArray(value)) return "Other";
  const descriptions = value.flatMap((genre: unknown) => {
    if (!genre || typeof genre !== "object") return [];
    const description = (genre as Record<string, unknown>).description;
    return typeof description === "string" ? [description] : [];
  });
  const genreRules: Array<[RegExp, string]> = [
    [/roguelike|roguelite/i, "Roguelike"],
    [/horror/i, "Horror"],
    [/role.playing|\brpg\b|\bgdr\b|gioco di ruolo/i, "RPG"],
    [/strategy|strategia/i, "Strategy"],
    [/platformer|platform/i, "Platformer"],
    [/racing|corse/i, "Racing"],
    [/sport/i, "Sport"],
    [/simulation|simulazione/i, "Simulation"],
    [/action|azione/i, "Action"],
    [/adventure|avventura/i, "Adventure"],
    [/indie|casual/i, "Indie"],
  ];
  return genreRules.find(([pattern]) => descriptions.some((description) => pattern.test(description)))?.[1]
    ?? descriptions[0]
    ?? "Other";
}

function interactionText(payload: unknown) {
  if (!payload || typeof payload !== "object") return undefined;
  const steps = (payload as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return undefined;

  for (const step of steps) {
    if (
      !step ||
      typeof step !== "object" ||
      !("type" in step) ||
      step.type !== "model_output" ||
      !("content" in step) ||
      !Array.isArray(step.content)
    ) continue;

    const text = step.content.find((part: unknown) =>
      part !== null &&
      typeof part === "object" &&
      "type" in part &&
      part.type === "text" &&
      "text" in part &&
      typeof part.text === "string"
    );
    if (text && "text" in text && typeof text.text === "string") return text.text;
  }
}

function geminiRequestError(status: number) {
  if (status === 400) return "Gemini rejected the model or request format (HTTP 400).";
  if (status === 401 || status === 403) return "Gemini API key is invalid or unauthorized. Check GEMINI_API_KEY.";
  if (status === 404) return "Gemini model not found (HTTP 404).";
  if (status === 429) return "Gemini quota exhausted or rate limit reached.";
  return `Gemini is currently unavailable (HTTP ${status}).`;
}

function cacheGameSearch(query: string, suggestions: GameCatalogSuggestion[]) {
  if (gameSearchCache.size >= 100 && !gameSearchCache.has(query)) {
    const oldestQuery = gameSearchCache.keys().next().value;
    if (oldestQuery !== undefined) gameSearchCache.delete(oldestQuery);
  }
  gameSearchCache.set(query, { suggestions, expiresAt: Date.now() + 600_000 });
}

async function searchAiGameTitles(query: string, apiKey: string): Promise<GameCatalogSuggestion[]> {
  const prompt = [
    "You are a video game cataloger. Find up to 5 real, released video games whose titles match the search.",
    "Do not invent titles or suggest merely similar games: include only matches you recognize with high confidence.",
    "Omit any title whose existence you cannot confirm or for which you cannot find a reliable match.",
    "Respond with official titles, a short genre in English, original release year and confidence from 0 to 1.",
    `Search: ${JSON.stringify(query)}`,
  ].join("\n");
  const aiResponse = await fetch("https://generativelanguage.googleapis.com/v1beta/interactions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      model: geminiModel,
      input: prompt,
      store: false,
      response_format: {
        type: "text",
        mime_type: "application/json",
        schema: {
          type: "object",
          properties: {
            games: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  title: { type: "string" },
                  genre: { type: "string" },
                  year: { type: "integer" },
                  confidence: { type: "number" },
                },
                required: ["title", "genre", "year", "confidence"],
              },
            },
          },
          required: ["games"],
        },
      },
    }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!aiResponse.ok) throw new Error(geminiRequestError(aiResponse.status));

  const text = interactionText(await aiResponse.json());
  if (!text) throw new Error("Gemini returned an empty response.");
  const payload: unknown = JSON.parse(text);
  const games = (payload as { games?: unknown }).games;
  if (!Array.isArray(games)) throw new Error("Invalid Gemini response.");

  const seenTitles = new Set<string>();
  return games.flatMap((value: unknown) => {
    if (!value || typeof value !== "object") return [];
    const game = value as Record<string, unknown>;
    if (
      typeof game.title !== "string" ||
      game.title.trim().length === 0 ||
      game.title.length > 100 ||
      typeof game.genre !== "string" ||
      game.genre.length > 50 ||
      typeof game.year !== "number" ||
      game.year < 1970 ||
      game.year > new Date().getFullYear() + 2 ||
      typeof game.confidence !== "number" ||
      game.confidence < 0.8
    ) return [];

    const titleKey = normalizeTitle(game.title) || game.title.trim().toLocaleLowerCase();
    if (seenTitles.has(titleKey)) return [];
    seenTitles.add(titleKey);
    return [{
      title: game.title.trim(),
      genre: game.genre.trim() || "Other",
      year: game.year,
      source: "ai" as const,
    }];
  }).slice(0, 5);
}

app.get("/api/games/search", async (request, response) => {
  const query = request.query.q;
  if (typeof query !== "string" || query.trim().length < 3 || query.length > 100) {
    response.status(400).json({ error: "Enter at least three characters to search for a game." });
    return;
  }

  const normalizedQuery = normalizeTitle(query) || query.trim().toLocaleLowerCase();
  const cached = gameSearchCache.get(normalizedQuery);
  if (cached && cached.expiresAt > Date.now()) {
    response.json({ suggestions: cached.suggestions });
    return;
  }
  if (cached) gameSearchCache.delete(normalizedQuery);

  const cachedPrefix = [...gameSearchCache.entries()]
    .filter(([key, result]) => normalizedQuery.startsWith(key) && result.expiresAt > Date.now() && result.suggestions.length > 0)
    .sort(([a], [b]) => b.length - a.length)
    .find(([, result]) => result.suggestions.some((game) => {
      const titleKey = normalizeTitle(game.title) || game.title.toLowerCase();
      return titleKey.includes(normalizedQuery);
    }));
  if (cachedPrefix) {
    const suggestions = cachedPrefix[1].suggestions.filter((game) => {
      const titleKey = normalizeTitle(game.title) || game.title.toLowerCase();
      return titleKey.includes(normalizedQuery);
    });
    cacheGameSearch(normalizedQuery, suggestions);
    response.json({ suggestions });
    return;
  }

  let steamSuggestions: GameCatalogSuggestion[] = [];
  let steamUnavailable = false;
  try {
    const searchUrl = new URL("https://store.steampowered.com/api/storesearch/");
    searchUrl.search = new URLSearchParams({ term: query.trim(), l: "english", cc: "IT" }).toString();
    const searchResponse = await fetch(searchUrl, { signal: AbortSignal.timeout(4_000) });
    if (!searchResponse.ok) throw new Error("Steam search unavailable.");

    const payload: unknown = await searchResponse.json();
    const items = (payload as { items?: unknown }).items;
    steamSuggestions = Array.isArray(items)
      ? items.flatMap((value: unknown) => {
        if (!value || typeof value !== "object") return [];
        const item = value as Record<string, unknown>;
        if (
          item.type !== "app" ||
          (typeof item.id !== "number" && typeof item.id !== "string") ||
          typeof item.name !== "string"
        ) return [];
        const coverUrl = steamImageUrl(item.tiny_image);
        return [{
          appId: String(item.id),
          title: item.name,
          source: "steam" as const,
          ...(coverUrl ? { coverUrl } : {}),
        }];
      }).slice(0, 7)
      : [];
  } catch {
    steamUnavailable = true;
  }

  if (steamSuggestions.length > 0) {
    cacheGameSearch(normalizedQuery, steamSuggestions);
    response.json({ suggestions: steamSuggestions });
    return;
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    if (steamUnavailable) {
      response.status(503).json({ error: "Steam is unavailable and AI search requires GEMINI_API_KEY in .env." });
      return;
    }
    response.json({ suggestions: [] });
    return;
  }

  try {
    const suggestions = await searchAiGameTitles(query.trim(), apiKey);
    cacheGameSearch(normalizedQuery, suggestions);
    response.json({ suggestions });
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Unexpected error.";
    response.status(502).json({ error: `Steam did not find the game. ${detail}` });
  }
});

app.get("/api/games/:appId", async (request, response) => {
  const { appId } = request.params;
  if (!/^\d{1,12}$/.test(appId)) {
    response.status(400).json({ error: "Invalid game ID." });
    return;
  }

  try {
    const detailUrl = new URL("https://store.steampowered.com/api/appdetails");
    detailUrl.search = new URLSearchParams({
      appids: appId,
      filters: "genres,release_date",
      l: "english",
      cc: "IT",
    }).toString();
    const detailResponse = await fetch(detailUrl, { signal: AbortSignal.timeout(12_000) });
    if (!detailResponse.ok) throw new Error("Steam details unavailable.");

    const payload: unknown = await detailResponse.json();
    const result = (payload as Record<string, unknown>)[appId];
    if (!result || typeof result !== "object") {
      response.status(404).json({ error: "Game details not found." });
      return;
    }
    const appDetails = result as { success?: unknown; data?: unknown };
    if (appDetails.success !== true || !appDetails.data || typeof appDetails.data !== "object") {
      response.status(404).json({ error: "Game details not found." });
      return;
    }

    const data = appDetails.data as Record<string, unknown>;
    const releaseDate = data.release_date && typeof data.release_date === "object"
      ? (data.release_date as Record<string, unknown>).date
      : undefined;
    const yearMatch = typeof releaseDate === "string" ? releaseDate.match(/\b(?:19|20)\d{2}\b/) : null;
    response.json({
      genre: inferSteamGenre(data.genres),
      ...(yearMatch ? { year: Number(yearMatch[0]) } : {}),
    });
  } catch {
    response.status(502).json({ error: "Could not retrieve Steam details right now." });
  }
});

app.get("/api/cover", async (request, response) => {
  const title = request.query.title;
  if (typeof title !== "string" || title.trim().length === 0 || title.length > 100) {
    response.status(400).json({ error: "Enter a game title to search for." });
    return;
  }

  try {
    const searchUrl = new URL("https://store.steampowered.com/api/storesearch/");
    searchUrl.search = new URLSearchParams({ term: title.trim(), l: "english", cc: "IT" }).toString();
    const searchResponse = await fetch(searchUrl, { signal: AbortSignal.timeout(12_000) });
    if (!searchResponse.ok) throw new Error("Steam search unavailable.");

    const searchPayload: unknown = await searchResponse.json();
    const items = (searchPayload as { items?: unknown }).items;
    if (!Array.isArray(items)) {
      response.json({ coverUrl: null });
      return;
    }

    const wanted = normalizeTitle(title);
    const candidate = items.find((value: unknown) => {
      if (!value || typeof value !== "object") return false;
      const item = value as Record<string, unknown>;
      return item.type === "app" && typeof item.name === "string" && normalizeTitle(item.name) === wanted;
    });
    if (!candidate || typeof candidate !== "object") {
      response.json({ coverUrl: null });
      return;
    }

    const item = candidate as Record<string, unknown>;
    const fallbackCover = steamImageUrl(item.tiny_image);
    if (typeof item.id !== "number" && typeof item.id !== "string") {
      response.json({ coverUrl: fallbackCover ?? null });
      return;
    }

    const detailUrl = new URL("https://store.steampowered.com/api/appdetails");
    detailUrl.search = new URLSearchParams({ appids: String(item.id), l: "english", cc: "IT" }).toString();
    const detailResponse = await fetch(detailUrl, { signal: AbortSignal.timeout(12_000) });
    if (!detailResponse.ok) {
      response.json({ coverUrl: fallbackCover ?? null });
      return;
    }

    const detailPayload: unknown = await detailResponse.json();
    const appDetails = (detailPayload as Record<string, unknown>)[String(item.id)];
    const details = appDetails && typeof appDetails === "object"
      ? (appDetails as { data?: unknown }).data
      : undefined;
    const coverUrl = details && typeof details === "object"
      ? steamImageUrl((details as Record<string, unknown>).header_image) ?? fallbackCover
      : fallbackCover;
    response.json({ coverUrl: coverUrl ?? null });
  } catch {
    response.status(502).json({ error: "Could not retrieve the Steam cover right now." });
  }
});

async function getStoreNames() {
  if (storeNames && Date.now() - storeNamesFetchedAt < 86_400_000) return storeNames;

  const response = await fetch(`${cheapSharkApi}/stores?region=EU`, {
    headers: { "User-Agent": "NextQuest/0.1.0 (local game recommendations)" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("Could not retrieve available stores.");

  const data: unknown = await response.json();
  if (!Array.isArray(data)) throw new Error("Invalid store response.");

  const names = new Map<string, string>();
  data.forEach((value: unknown) => {
    if (!value || typeof value !== "object") return;
    const store = value as Record<string, unknown>;
    if (typeof store.storeID === "string" && typeof store.storeName === "string") {
      names.set(store.storeID, store.storeName);
    }
  });
  storeNames = names;
  storeNamesFetchedAt = Date.now();
  return names;
}

app.get("/api/prices", async (request, response) => {
  const title = request.query.title;
  if (typeof title !== "string" || title.trim().length === 0 || title.length > 100) {
    response.status(400).json({ error: "Enter a game title to search for." });
    return;
  }

  try {
    const query = new URLSearchParams({
      title: title.trim(),
      region: "EU",
      sortBy: "Price",
      pageSize: "10",
    });
    const [dealsResponse, names] = await Promise.all([
      fetch(`${cheapSharkApi}/deals?${query}`, {
        headers: { "User-Agent": "NextQuest/0.1.0 (local game recommendations)" },
        signal: AbortSignal.timeout(15_000),
      }),
      getStoreNames(),
    ]);
    if (!dealsResponse.ok) throw new Error("The price service is unavailable.");

    const deals: unknown = await dealsResponse.json();
    if (!Array.isArray(deals)) throw new Error("Invalid price response.");

    const offers = deals.flatMap((value: unknown) => {
      if (!value || typeof value !== "object") return [];
      const deal = value as Record<string, unknown>;
      const price = Number(deal.salePrice);
      const regularPrice = Number(deal.normalPrice);
      if (
        typeof deal.dealID !== "string" ||
        typeof deal.storeID !== "string" ||
        !Number.isFinite(price) ||
        !Number.isFinite(regularPrice)
      ) return [];

      return [{
        store: names.get(deal.storeID) ?? "Digital store",
        price,
        regularPrice,
        dealUrl: `https://www.cheapshark.com/redirect?dealID=${encodeURIComponent(deal.dealID)}`,
      }];
    });

    response.json({ offers: offers.slice(0, 5), checkedAt: new Date().toISOString() });
  } catch {
    response.status(502).json({ error: "Could not retrieve prices right now. Please try again later." });
  }
});

function isGame(value: unknown): value is Game {
  if (!value || typeof value !== "object") return false;
  const game = value as Record<string, unknown>;
  return typeof game.id === "string" &&
    typeof game.title === "string" && game.title.length > 0 && game.title.length <= 100 &&
    typeof game.genre === "string" && game.genre.length > 0 && game.genre.length <= 50 &&
    typeof game.rating === "number" && game.rating >= 1 && game.rating <= 10 &&
    typeof game.year === "number";
}

function isGameList(value: unknown): value is Game[] {
  return Array.isArray(value) && value.length > 0 && value.length <= 100 && value.every(isGame);
}

function isPlatformList(value: unknown): value is string[] {
  return Array.isArray(value) &&
    value.length > 0 &&
    value.every((platform: unknown) => typeof platform === "string" && platforms.includes(platform));
}

function isExcludedTitleList(value: unknown): value is string[] {
  return Array.isArray(value) &&
    value.length <= MAX_RECOMMENDATIONS &&
    value.every((title: unknown) => typeof title === "string" && title.trim().length > 0 && title.length <= 100);
}

function isRecommendation(value: unknown, selectedPlatforms: string[]): value is Recommendation {
  if (!value || typeof value !== "object") return false;
  const item = value as Record<string, unknown>;
  return typeof item.title === "string" &&
    typeof item.genre === "string" &&
    Array.isArray(item.platforms) &&
    item.platforms.length > 0 &&
    item.platforms.every((platform: unknown) => typeof platform === "string" && selectedPlatforms.includes(platform)) &&
    typeof item.description === "string" &&
    typeof item.reason === "string" &&
    typeof item.score === "number" && item.score >= 0 && item.score <= 100;
}

function isRecommendationList(
  value: unknown,
  selectedPlatforms: string[],
  excludedTitles: string[],
): value is Recommendation[] {
  if (!Array.isArray(value) || value.length !== RECOMMENDATION_BATCH_SIZE) return false;
  const seenTitles = new Set(excludedTitles.map(normalizeTitle));
  for (const item of value) {
    if (!isRecommendation(item, selectedPlatforms)) return false;
    const normalizedTitle = normalizeTitle(item.title);
    if (!normalizedTitle || seenTitles.has(normalizedTitle)) return false;
    seenTitles.add(normalizedTitle);
  }
  return true;
}

app.use(express.json({ limit: "32kb" }));

app.post("/api/recommendations", async (request, response) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    response.status(503).json({ error: "Set GEMINI_API_KEY in .env to enable AI recommendations." });
    return;
  }

  const games: unknown = request.body?.games;
  const selectedPlatforms: unknown = request.body?.platforms;
  const requestedExcludedTitles: unknown = request.body?.excludeTitles ?? [];
  if (!isGameList(games)) {
    response.status(400).json({ error: "Add at least one valid game to your library before requesting recommendations." });
    return;
  }

  if (!isPlatformList(selectedPlatforms)) {
    response.status(400).json({ error: "Select at least one platform to receive compatible recommendations." });
    return;
  }

  if (!isExcludedTitleList(requestedExcludedTitles)) {
    response.status(400).json({ error: "The list of previously recommended titles is invalid." });
    return;
  }

  const excludedTitles = [...games.map((game) => game.title), ...requestedExcludedTitles];
  const prompt = [
    "You are NextQuest, a video game expert who creates personalized recommendations.",
    "Use the titles, genres and ratings to infer the player's tastes.",
    `Recommend exactly ${RECOMMENDATION_BATCH_SIZE} video games that are not in the library or among previous recommendations, playable on at least one selected platform: ${selectedPlatforms.join(", ")}.`,
    `Do not repeat these titles: ${JSON.stringify(excludedTitles)}`,
    "Do not invent platform availability. In the platforms field include only selected platforms where the game is actually available; if unsure, omit the platform. Respond in English, with brief descriptions and specific reasons based on the games and ratings.",
    "For score, use an integer from 70 to 99 expressing how well the game fits the player's profile.",
    `Completed library: ${JSON.stringify(games.map(({ title, genre, rating }) => ({ title, genre, rating })))}`,
  ].join("\n");

  let geminiResponse: Response;
  try {
    geminiResponse = await fetch(
      "https://generativelanguage.googleapis.com/v1beta/interactions",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify({
          model: geminiModel,
          input: prompt,
          store: false,
          response_format: {
            type: "text",
            mime_type: "application/json",
            schema: {
              type: "object",
              properties: {
                recommendations: {
                  type: "array",
                  items: {
                    type: "object",
                    properties: {
                      title: { type: "string" },
                      genre: { type: "string" },
                      platforms: { type: "array", items: { type: "string" } },
                      description: { type: "string" },
                      reason: { type: "string" },
                      score: { type: "integer" },
                    },
                    required: ["title", "genre", "platforms", "description", "reason", "score"],
                  },
                },
              },
              required: ["recommendations"],
            },
          },
        }),
        signal: AbortSignal.timeout(45_000),
      },
    );
  } catch (error) {
    const message = error instanceof Error && error.name === "TimeoutError"
      ? "Gemini did not respond within 45 seconds. Please try again."
      : "Could not connect to Gemini. Check the server's network, proxy or certificates and try again.";
    response.status(502).json({ error: message });
    return;
  }

  if (!geminiResponse.ok) {
    response.status(502).json({ error: geminiRequestError(geminiResponse.status) });
    return;
  }

  let payload: unknown;
  try {
    payload = await geminiResponse.json();
  } catch {
    response.status(502).json({ error: "Gemini returned an unreadable response. Please try again." });
    return;
  }

  const text = interactionText(payload);
  if (!text) {
    response.status(502).json({ error: "Gemini returned an empty or unexpected response. Please try again." });
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    response.status(502).json({ error: "Gemini returned text in an invalid format. Please try again." });
    return;
  }

  const recommendations = (parsed as { recommendations?: unknown }).recommendations;
  if (!isRecommendationList(recommendations, selectedPlatforms, excludedTitles)) {
    response.status(502).json({ error: "Gemini returned recommendations in an invalid format. Please try again." });
    return;
  }

  response.json({ recommendations });
});

app.use(express.static(resolve(process.cwd(), "dist")));
app.listen(port, () => {
  console.log(`NextQuest API ready on port ${port}`);
});
