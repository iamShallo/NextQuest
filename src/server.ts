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
  if (!Array.isArray(value)) return "Altro";
  const descriptions = value.flatMap((genre: unknown) => {
    if (!genre || typeof genre !== "object") return [];
    const description = (genre as Record<string, unknown>).description;
    return typeof description === "string" ? [description] : [];
  });
  const genreRules: Array<[RegExp, string]> = [
    [/roguelike|roguelite/i, "Roguelike"],
    [/horror/i, "Horror"],
    [/role.playing|\brpg\b|\bgdr\b|gioco di ruolo/i, "GDR"],
    [/strategy|strategia/i, "Strategia"],
    [/platformer|platform/i, "Platform"],
    [/racing|corse/i, "Corse"],
    [/sport/i, "Sport"],
    [/simulation|simulazione/i, "Simulazione"],
    [/action|azione/i, "Azione"],
    [/adventure|avventura/i, "Avventura"],
    [/indie|casual/i, "Indie"],
  ];
  return genreRules.find(([pattern]) => descriptions.some((description) => pattern.test(description)))?.[1]
    ?? descriptions[0]
    ?? "Altro";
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
  if (status === 400) return "Gemini ha rifiutato il modello o il formato della richiesta (HTTP 400).";
  if (status === 401 || status === 403) return "Chiave Gemini non valida o senza autorizzazione. Controlla GEMINI_API_KEY.";
  if (status === 404) return "Modello Gemini non trovato (HTTP 404).";
  if (status === 429) return "Quota Gemini esaurita o limite di richieste raggiunto.";
  return `Gemini non è disponibile in questo momento (HTTP ${status}).`;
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
    "Sei un catalogatore di videogiochi. Trova fino a 5 videogiochi reali e già pubblicati il cui titolo corrisponde alla ricerca.",
    "Non inventare titoli. Non proporre giochi soltanto simili: includi solo corrispondenze che riconosci con alta sicurezza.",
    "Se non puoi confermare che un titolo esista o non trovi una corrispondenza affidabile, omettilo.",
    "Rispondi con titoli ufficiali, genere breve in italiano, anno di uscita originale e un confidence da 0 a 1.",
    `Ricerca: ${JSON.stringify(query)}`,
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
  if (!text) throw new Error("Gemini ha restituito una risposta vuota.");
  const payload: unknown = JSON.parse(text);
  const games = (payload as { games?: unknown }).games;
  if (!Array.isArray(games)) throw new Error("Risposta Gemini non valida.");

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
      genre: game.genre.trim() || "Altro",
      year: game.year,
      source: "ai" as const,
    }];
  }).slice(0, 5);
}

app.get("/api/games/search", async (request, response) => {
  const query = request.query.q;
  if (typeof query !== "string" || query.trim().length < 3 || query.length > 100) {
    response.status(400).json({ error: "Inserisci almeno tre caratteri per cercare un gioco." });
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
    searchUrl.search = new URLSearchParams({ term: query.trim(), l: "italian", cc: "IT" }).toString();
    const searchResponse = await fetch(searchUrl, { signal: AbortSignal.timeout(4_000) });
    if (!searchResponse.ok) throw new Error("Ricerca Steam non disponibile.");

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
      response.status(503).json({ error: "Steam non è raggiungibile e la ricerca AI richiede GEMINI_API_KEY nel file .env." });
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
    const detail = error instanceof Error ? error.message : "Errore inatteso.";
    response.status(502).json({ error: `Steam non ha trovato il gioco. ${detail}` });
  }
});

app.get("/api/games/:appId", async (request, response) => {
  const { appId } = request.params;
  if (!/^\d{1,12}$/.test(appId)) {
    response.status(400).json({ error: "Identificativo gioco non valido." });
    return;
  }

  try {
    const detailUrl = new URL("https://store.steampowered.com/api/appdetails");
    detailUrl.search = new URLSearchParams({
      appids: appId,
      filters: "genres,release_date",
      l: "italian",
      cc: "IT",
    }).toString();
    const detailResponse = await fetch(detailUrl, { signal: AbortSignal.timeout(12_000) });
    if (!detailResponse.ok) throw new Error("Dettagli Steam non disponibili.");

    const payload: unknown = await detailResponse.json();
    const result = (payload as Record<string, unknown>)[appId];
    if (!result || typeof result !== "object") {
      response.status(404).json({ error: "Dettagli gioco non trovati." });
      return;
    }
    const appDetails = result as { success?: unknown; data?: unknown };
    if (appDetails.success !== true || !appDetails.data || typeof appDetails.data !== "object") {
      response.status(404).json({ error: "Dettagli gioco non trovati." });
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
    response.status(502).json({ error: "Non riesco a recuperare i dettagli Steam in questo momento." });
  }
});

app.get("/api/cover", async (request, response) => {
  const title = request.query.title;
  if (typeof title !== "string" || title.trim().length === 0 || title.length > 100) {
    response.status(400).json({ error: "Inserisci il titolo del gioco da cercare." });
    return;
  }

  try {
    const searchUrl = new URL("https://store.steampowered.com/api/storesearch/");
    searchUrl.search = new URLSearchParams({ term: title.trim(), l: "italian", cc: "IT" }).toString();
    const searchResponse = await fetch(searchUrl, { signal: AbortSignal.timeout(12_000) });
    if (!searchResponse.ok) throw new Error("Ricerca Steam non disponibile.");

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
    detailUrl.search = new URLSearchParams({ appids: String(item.id), l: "italian", cc: "IT" }).toString();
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
    response.status(502).json({ error: "Non riesco a recuperare la copertina Steam in questo momento." });
  }
});

async function getStoreNames() {
  if (storeNames && Date.now() - storeNamesFetchedAt < 86_400_000) return storeNames;

  const response = await fetch(`${cheapSharkApi}/stores?region=EU`, {
    headers: { "User-Agent": "NextQuest/0.1.0 (local game recommendations)" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error("Non è stato possibile recuperare i negozi disponibili.");

  const data: unknown = await response.json();
  if (!Array.isArray(data)) throw new Error("Risposta negozi non valida.");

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
    response.status(400).json({ error: "Inserisci il titolo del gioco da cercare." });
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
    if (!dealsResponse.ok) throw new Error("Il servizio prezzi non è disponibile.");

    const deals: unknown = await dealsResponse.json();
    if (!Array.isArray(deals)) throw new Error("Risposta prezzi non valida.");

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
        store: names.get(deal.storeID) ?? "Negozio digitale",
        price,
        regularPrice,
        dealUrl: `https://www.cheapshark.com/redirect?dealID=${encodeURIComponent(deal.dealID)}`,
      }];
    });

    response.json({ offers: offers.slice(0, 5), checkedAt: new Date().toISOString() });
  } catch {
    response.status(502).json({ error: "Non riesco a recuperare i prezzi in questo momento. Riprova tra poco." });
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
    response.status(503).json({ error: "Configura GEMINI_API_KEY nel file .env per attivare i consigli AI." });
    return;
  }

  const games: unknown = request.body?.games;
  const selectedPlatforms: unknown = request.body?.platforms;
  const requestedExcludedTitles: unknown = request.body?.excludeTitles ?? [];
  if (!isGameList(games)) {
    response.status(400).json({ error: "Aggiungi almeno un gioco valido alla libreria prima di chiedere consigli." });
    return;
  }

  if (!isPlatformList(selectedPlatforms)) {
    response.status(400).json({ error: "Seleziona almeno una piattaforma per ricevere consigli compatibili." });
    return;
  }

  if (!isExcludedTitleList(requestedExcludedTitles)) {
    response.status(400).json({ error: "La lista dei titoli già consigliati non è valida." });
    return;
  }

  const excludedTitles = [...games.map((game) => game.title), ...requestedExcludedTitles];
  const prompt = [
    "Sei NextQuest, un esperto di videogiochi che crea consigli personalizzati.",
    "Usa i titoli, generi e voti per inferire i gusti del giocatore.",
    `Consiglia esattamente ${RECOMMENDATION_BATCH_SIZE} videogiochi non presenti nella libreria e non compresi tra i titoli già consigliati, giocabili su almeno una delle piattaforme selezionate: ${selectedPlatforms.join(", ")}.`,
    `Non ripetere questi titoli: ${JSON.stringify(excludedTitles)}`,
    "Non inventare disponibilità sulle piattaforme. Nel campo platforms inserisci solo piattaforme selezionate su cui il gioco è effettivamente disponibile; se non sei sicuro, non includerla. Rispondi in italiano con descrizioni brevi e motivazioni specifiche basate sui giochi e sui voti.",
    "Per score usa un intero da 70 a 99 che esprima quanto il gioco è adatto al profilo.",
    `Libreria completata: ${JSON.stringify(games.map(({ title, genre, rating }) => ({ title, genre, rating })))}`,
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
      ? "Gemini non ha risposto entro 45 secondi. Riprova."
      : "La connessione al servizio Gemini non è riuscita. Verifica rete, proxy o certificati del server e riprova.";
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
    response.status(502).json({ error: "Gemini ha restituito una risposta non leggibile. Riprova." });
    return;
  }

  const text = interactionText(payload);
  if (!text) {
    response.status(502).json({ error: "Gemini ha restituito una risposta vuota o in un formato inatteso. Riprova." });
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    response.status(502).json({ error: "Gemini ha restituito un testo in formato non valido. Riprova." });
    return;
  }

  const recommendations = (parsed as { recommendations?: unknown }).recommendations;
  if (!isRecommendationList(recommendations, selectedPlatforms, excludedTitles)) {
    response.status(502).json({ error: "Gemini ha restituito consigli in un formato non valido. Riprova." });
    return;
  }

  response.json({ recommendations });
});

app.use(express.static(resolve(process.cwd(), "dist")));
app.listen(port, () => {
  console.log(`NextQuest API pronta sulla porta ${port}`);
});
