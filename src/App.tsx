import { useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { MAX_RECOMMENDATIONS, RECOMMENDATION_BATCH_SIZE } from "./types";
import type { Game, PriceOffer, Recommendation } from "./types";

const platformOptions = ["PC", "PlayStation 5", "Xbox Series X|S", "Nintendo Switch", "Nintendo Switch 2"];

function normalizeSearch(value: string) {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

type CatalogGame = {
  appId?: string;
  title: string;
  coverUrl?: string;
  genre?: string;
  year?: number;
  source: "steam" | "ai";
};

type HistoryOrder = "added" | "name" | "rating";

function isCatalogGame(value: unknown): value is CatalogGame {
  if (!value || typeof value !== "object") return false;
  const game = value as Record<string, unknown>;
  return (game.source === "steam" || game.source === "ai") &&
    typeof game.title === "string" &&
    (game.source === "steam" ? typeof game.appId === "string" : typeof game.genre === "string") &&
    (game.appId === undefined || typeof game.appId === "string") &&
    (game.coverUrl === undefined || typeof game.coverUrl === "string") &&
    (game.genre === undefined || typeof game.genre === "string") &&
    (game.year === undefined || typeof game.year === "number");
}

function isCatalogGameList(value: unknown): value is CatalogGame[] {
  return Array.isArray(value) && value.every(isCatalogGame);
}

function readPlatforms() {
  const stored = readLocal(
    "nextquest-platforms",
    [],
    (value): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string"),
  );
  return stored.filter((platform) => platformOptions.includes(platform));
}

function readLocal<T>(key: string, fallback: T, isValid: (value: unknown) => value is T): T {
  try {
    const stored = localStorage.getItem(key);
    if (!stored) return fallback;
    const value: unknown = JSON.parse(stored);
    return isValid(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

function isGame(value: unknown): value is Game {
  if (!value || typeof value !== "object") return false;
  const game = value as Record<string, unknown>;
  return typeof game.id === "string" &&
    typeof game.title === "string" &&
    typeof game.genre === "string" &&
    typeof game.rating === "number" &&
    typeof game.year === "number" &&
    (game.coverUrl === undefined || typeof game.coverUrl === "string");
}

function isGameList(value: unknown): value is Game[] {
  return Array.isArray(value) && value.every(isGame);
}

function isPriceOffer(value: unknown): value is PriceOffer {
  if (!value || typeof value !== "object") return false;
  const offer = value as Record<string, unknown>;
  return typeof offer.store === "string" &&
    typeof offer.price === "number" &&
    typeof offer.regularPrice === "number" &&
    typeof offer.dealUrl === "string";
}

function isPriceOfferList(value: unknown): value is PriceOffer[] {
  return Array.isArray(value) && value.every(isPriceOffer);
}

function isRecommendation(value: unknown): value is Recommendation {
  if (!value || typeof value !== "object") return false;
  const recommendation = value as Record<string, unknown>;
  return typeof recommendation.title === "string" &&
    typeof recommendation.genre === "string" &&
    Array.isArray(recommendation.platforms) &&
    recommendation.platforms.every((platform: unknown) => typeof platform === "string") &&
    typeof recommendation.description === "string" &&
    typeof recommendation.reason === "string" &&
    typeof recommendation.score === "number" &&
    (recommendation.coverUrl === undefined || typeof recommendation.coverUrl === "string") &&
    (recommendation.offers === undefined ||
      (Array.isArray(recommendation.offers) && recommendation.offers.every(isPriceOffer))) &&
    (recommendation.pricesCheckedAt === undefined || typeof recommendation.pricesCheckedAt === "string") &&
    (recommendation.priceError === undefined || typeof recommendation.priceError === "string");
}

function isRecommendationList(value: unknown): value is Recommendation[] {
  return Array.isArray(value) && value.every(isRecommendation);
}

function readRecommendations() {
  const saved = readLocal("nextquest-recommendations", [], isRecommendationList);
  if (saved.length < RECOMMENDATION_BATCH_SIZE || saved.length > MAX_RECOMMENDATIONS) return [];
  return saved
    .map((game) => ({ ...game, platforms: game.platforms.filter((platform) => platformOptions.includes(platform)) }))
    .filter((game) => game.platforms.length > 0);
}

function displayGenre(genre: string) {
  const legacyGenres: Record<string, string> = {
    Altro: "Other",
    GDR: "RPG",
    Strategia: "Strategy",
    Platform: "Platformer",
    Corse: "Racing",
    Simulazione: "Simulation",
    Azione: "Action",
    Avventura: "Adventure",
  };
  return legacyGenres[genre] ?? genre;
}

function rankFor(score: number) {
  if (score >= 92) return { label: "Highly recommended", className: "super" };
  if (score >= 82) return { label: "Recommended", className: "recommended" };
  return { label: "Worth a look", className: "consider" };
}

function money(value: number) {
  return new Intl.NumberFormat("en-IE", { style: "currency", currency: "EUR" }).format(value);
}

function GameCover({ title, src, className = "game-cover" }: { title: string; src?: string; className?: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className={className}>
      {src && !failed
        ? <img src={src} alt={`${title} cover`} onError={() => setFailed(true)} />
        : <div className="cover-fallback" aria-label={`Cover unavailable for ${title}`}><span>{title.slice(0, 1)}</span></div>}
    </div>
  );
}

function supportsPcPrices(game: Recommendation) {
  return game.platforms.includes("PC");
}

function priceSearchUrl(game: Recommendation) {
  const query = supportsPcPrices(game)
    ? game.title
    : `${game.title} ${game.platforms.join(" ")} price`;
  return supportsPcPrices(game)
    ? `https://store.steampowered.com/search/?term=${encodeURIComponent(query)}`
    : `https://www.google.com/search?q=${encodeURIComponent(query)}`;
}

function App() {
  const [games, setGames] = useState<Game[]>(() => readLocal("nextquest-games", [], isGameList));
  const [platforms, setPlatforms] = useState<string[]>(readPlatforms);
  const [selectedPlatforms, setSelectedPlatforms] = useState<string[]>(readPlatforms);
  const [recommendations, setRecommendations] = useState<Recommendation[]>(readRecommendations);
  const [wishlist, setWishlist] = useState<string[]>(() => readLocal(
    "nextquest-wishlist",
    [],
    (value): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string"),
  ));
  const [platformModalOpen, setPlatformModalOpen] = useState(() => readPlatforms().length === 0);
  const [gameModalOpen, setGameModalOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [historyOrder, setHistoryOrder] = useState<HistoryOrder>("added");
  const [title, setTitle] = useState("");
  const [catalogSuggestions, setCatalogSuggestions] = useState<CatalogGame[]>([]);
  const [selectedCatalogGame, setSelectedCatalogGame] = useState<CatalogGame | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogMessage, setCatalogMessage] = useState("");
  const catalogRequestId = useRef(0);
  const catalogCache = useRef<{ query: string; suggestions: CatalogGame[] }>({ query: "", suggestions: [] });
  const [rating, setRating] = useState(8);
  const [generating, setGenerating] = useState(false);
  const [refreshingPrices, setRefreshingPrices] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const query = title.trim();
    if (!gameModalOpen || query.length < 3 || selectedCatalogGame?.title === query) {
      if (catalogCache.current.suggestions.length > 0) {
        catalogCache.current = { query: "", suggestions: [] };
        setCatalogSuggestions([]);
      }
      setCatalogLoading(false);
      return;
    }

    const queryKey = normalizeSearch(query);
    const cachedQueryKey = normalizeSearch(catalogCache.current.query);
    const cachedSuggestions = catalogCache.current.suggestions;
    const hasReusableSuggestions = cachedSuggestions.length > 0 &&
      cachedQueryKey.length >= 3 &&
      queryKey.startsWith(cachedQueryKey);
    if (hasReusableSuggestions) {
      setCatalogLoading(false);
      return;
    }

    let active = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(async () => {
      setCatalogLoading(true);
      try {
        const response = await fetch(`/api/games/search?q=${encodeURIComponent(query)}`, { signal: controller.signal });
        const result: unknown = await response.json();
        if (!response.ok) {
          const message = (result as { error?: unknown }).error;
          throw new Error(typeof message === "string" ? message : "Game search is unavailable.");
        }
        const suggestions = (result as { suggestions?: unknown }).suggestions;
        if (!isCatalogGameList(suggestions)) throw new Error("Invalid catalog response.");
        if (active) {
          catalogCache.current = { query: suggestions.length > 0 ? query : "", suggestions };
          setCatalogSuggestions(suggestions);
          setCatalogMessage(suggestions.length
            ? suggestions[0]?.source === "ai"
              ? "Not found on Steam: check the AI-suggested titles."
              : "Select a game to add it to your library."
            : "No reliable results found; you can add the game manually.");
        }
      } catch (requestError) {
        if (!active || (requestError instanceof Error && requestError.name === "AbortError")) return;
        catalogCache.current = { query: "", suggestions: [] };
        setCatalogSuggestions([]);
        setCatalogMessage(requestError instanceof Error
          ? requestError.message
          : "Game search is currently unavailable.");
      } finally {
        if (active) setCatalogLoading(false);
      }
    }, 250);

    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [gameModalOpen, selectedCatalogGame?.title, title]);

  function persist<T>(key: string, value: T) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      setNotice("Could not save data in this browser. Check your available storage.");
      return false;
    }
  }

  function savePlatforms() {
    if (selectedPlatforms.length === 0) return;
    if (!persist("nextquest-platforms", selectedPlatforms)) return;
    setPlatforms(selectedPlatforms);
    setPlatformModalOpen(false);
  }

  function addGame(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) return;
    if (games.some((game) => game.title.toLowerCase() === cleanTitle.toLowerCase())) {
      setError("This game is already in your library.");
      return;
    }
    const nextGames = [{
      id: `${Date.now()}`,
      title: cleanTitle,
      genre: selectedCatalogGame?.genre ?? "Other",
      rating,
      year: selectedCatalogGame?.year ?? new Date().getFullYear(),
      ...(selectedCatalogGame?.coverUrl ? { coverUrl: selectedCatalogGame.coverUrl } : {}),
    }, ...games];
    if (!persist("nextquest-games", nextGames)) return;
    setGames(nextGames);
    setTitle("");
    setSelectedCatalogGame(null);
    catalogCache.current = { query: "", suggestions: [] };
    setCatalogSuggestions([]);
    setCatalogMessage("");
    setRating(8);
    setError("");
    setGameModalOpen(false);
  }

  async function selectCatalogGame(game: CatalogGame) {
    const requestId = ++catalogRequestId.current;
    setTitle(game.title);
    catalogCache.current = { query: "", suggestions: [] };
    setCatalogSuggestions([]);
    if (game.source === "ai") {
      setSelectedCatalogGame(game);
      setCatalogMessage("Title found with AI assistance.");
      return;
    }

    setSelectedCatalogGame({ ...game, genre: "Other" });
    setCatalogMessage("Checking game details…");
    try {
      const response = await fetch(`/api/games/${encodeURIComponent(game.appId ?? "")}`);
      const result: unknown = await response.json();
      if (!response.ok) {
        const message = (result as { error?: unknown }).error;
        throw new Error(typeof message === "string" ? message : "Genre unavailable.");
      }
      const details = result as { genre?: unknown; year?: unknown };
      if (requestId !== catalogRequestId.current) return;
      const genre = typeof details.genre === "string" ? details.genre : "Other";
      const year = typeof details.year === "number" ? details.year : undefined;
      setSelectedCatalogGame({ ...game, genre, ...(year ? { year } : {}) });
      setCatalogMessage("Title verified in the Steam catalog.");
    } catch {
      if (requestId !== catalogRequestId.current) return;
      setCatalogMessage("Details unavailable; the title can still be saved.");
    }
  }

  function changeTitle(value: string) {
    catalogRequestId.current += 1;
    const nextQuery = normalizeSearch(value.trim());
    const previousQuery = normalizeSearch(catalogCache.current.query);
    const canNarrowSuggestions = previousQuery.length >= 3 && nextQuery.startsWith(previousQuery);
    const matchingSuggestions = canNarrowSuggestions
      ? catalogCache.current.suggestions.filter((game) => normalizeSearch(game.title).includes(nextQuery))
      : [];
    setTitle(value);
    setSelectedCatalogGame(null);
    catalogCache.current = { query: matchingSuggestions.length > 0 ? value.trim() : "", suggestions: matchingSuggestions };
    setCatalogSuggestions(matchingSuggestions);
    setCatalogMessage("");
  }

  function removeGame(id: string) {
    const nextGames = games.filter((game) => game.id !== id);
    if (!persist("nextquest-games", nextGames)) return;
    setGames(nextGames);
  }

  async function getPrices(gameTitle: string) {
    const response = await fetch(`/api/prices?title=${encodeURIComponent(gameTitle)}`);
    const result: unknown = await response.json();
    if (!response.ok) {
      const message = (result as { error?: unknown }).error;
      throw new Error(typeof message === "string" ? message : "Prices unavailable.");
    }
    const data = result as { offers?: unknown; checkedAt?: unknown };
    if (!isPriceOfferList(data.offers) || typeof data.checkedAt !== "string") {
      throw new Error("Invalid price response.");
    }
    return { offers: data.offers, pricesCheckedAt: data.checkedAt };
  }

  async function getCover(gameTitle: string) {
    const response = await fetch(`/api/cover?title=${encodeURIComponent(gameTitle)}`);
    const result: unknown = await response.json();
    if (!response.ok) throw new Error("Steam cover unavailable.");
    const coverUrl = (result as { coverUrl?: unknown }).coverUrl;
    return typeof coverUrl === "string" ? coverUrl : undefined;
  }

  async function getPriceResult(game: Recommendation) {
    const coverRequest = getCover(game.title).catch(() => undefined);
    if (!supportsPcPrices(game)) {
      const coverUrl = await coverRequest;
      return {
        offers: [],
        priceError: "Automatic price comparison is available for PC.",
        ...(coverUrl ? { coverUrl } : {}),
      };
    }
    try {
      const [priceResult, coverUrl] = await Promise.all([getPrices(game.title), coverRequest]);
      return { ...priceResult, ...(coverUrl ? { coverUrl } : {}) };
    } catch (priceError) {
      const coverUrl = await coverRequest;
      return {
        offers: [],
        priceError: priceError instanceof Error ? priceError.message : "Prices unavailable.",
        ...(coverUrl ? { coverUrl } : {}),
      };
    }
  }

  async function getPriceResults(gamesToUpdate: Recommendation[]) {
    const results: Awaited<ReturnType<typeof getPriceResult>>[] = [];
    for (let index = 0; index < gamesToUpdate.length; index += 3) {
      const batch = await Promise.all(gamesToUpdate.slice(index, index + 3).map(getPriceResult));
      results.push(...batch);
    }
    return results;
  }

  async function requestRecommendationBatch(excludedTitles: string[]) {
    const response = await fetch("/api/recommendations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ games, platforms, excludeTitles: excludedTitles }),
    });
    const result: unknown = await response.json();
    if (!response.ok) {
      const message = (result as { error?: unknown }).error;
      throw new Error(typeof message === "string" ? message : "Could not generate recommendations.");
    }

    const items = (result as { recommendations?: unknown }).recommendations;
    if (!isRecommendationList(items) || items.length !== RECOMMENDATION_BATCH_SIZE) {
      throw new Error(`AI must return exactly ${RECOMMENDATION_BATCH_SIZE} new recommendations. Please try again.`);
    }

    const seenTitles = new Set([...games.map((game) => game.title), ...excludedTitles].map(normalizeSearch));
    for (const item of items) {
      const normalizedTitle = normalizeSearch(item.title);
      if (!normalizedTitle || seenTitles.has(normalizedTitle)) {
        throw new Error("AI repeated a game already in your library or recommendations. Please try again.");
      }
      seenTitles.add(normalizedTitle);
    }

    return [...items].sort((a, b) => b.score - a.score);
  }

  async function generateRecommendations() {
    if (games.length === 0) {
      setError("Add at least one completed game to get recommendations.");
      return;
    }
    if (platforms.length === 0) {
      setSelectedPlatforms(platforms);
      setPlatformModalOpen(true);
      return;
    }

    setGenerating(true);
    setError("");
    try {
      const sorted = await requestRecommendationBatch([]);
      setRecommendations(sorted);
      persist("nextquest-recommendations", sorted);
      setRefreshingPrices(true);
      const priceResults = await getPriceResults(sorted);
      const withPrices = sorted.map((game, index) => ({ ...game, ...priceResults[index] }));
      setRecommendations(withPrices);
      persist("nextquest-recommendations", withPrices);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unexpected error during the request.");
    } finally {
      setRefreshingPrices(false);
      setGenerating(false);
    }
  }

  async function generateMoreRecommendations() {
    if (generating || refreshingPrices || recommendations.length + RECOMMENDATION_BATCH_SIZE > MAX_RECOMMENDATIONS) return;

    setGenerating(true);
    setError("");
    try {
      const additions = await requestRecommendationBatch(recommendations.map((game) => game.title));
      const combined = [...recommendations, ...additions];
      setRecommendations(combined);
      persist("nextquest-recommendations", combined);

      setRefreshingPrices(true);
      const priceResults = await getPriceResults(additions);
      const additionsWithPrices = additions.map((game, index) => ({ ...game, ...priceResults[index] }));
      const updated = [...recommendations, ...additionsWithPrices];
      setRecommendations(updated);
      persist("nextquest-recommendations", updated);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Unexpected error during the request.");
    } finally {
      setRefreshingPrices(false);
      setGenerating(false);
    }
  }

  async function refreshPrices() {
    if (recommendations.length === 0) return;
    setRefreshingPrices(true);
    setError("");
    const priceResults = await getPriceResults(recommendations);
    const updated = recommendations.map((game, index) => ({ ...game, ...priceResults[index] }));
    setRecommendations(updated);
    persist("nextquest-recommendations", updated);
    setRefreshingPrices(false);
  }

  function toggleWishlist(gameTitle: string) {
    const nextWishlist = wishlist.includes(gameTitle)
      ? wishlist.filter((item) => item !== gameTitle)
      : [...wishlist, gameTitle];
    if (!persist("nextquest-wishlist", nextWishlist)) return;
    setWishlist(nextWishlist);
  }

  function addRecommendationToHistory(game: Recommendation) {
    if (games.some((played) => played.title.toLowerCase() === game.title.toLowerCase())) return;
    catalogRequestId.current += 1;
    setTitle(game.title);
    setSelectedCatalogGame({
      title: game.title,
      genre: game.genre,
      coverUrl: game.coverUrl,
      source: "ai",
    });
    catalogCache.current = { query: "", suggestions: [] };
    setCatalogSuggestions([]);
    setCatalogMessage("Give the game a rating to add it to your history.");
    setRating(8);
    setError("");
    setGameModalOpen(true);
  }

  const sortedRecommendations = [...recommendations];
  const filteredGames = games.filter((game) =>
    `${game.title} ${game.genre} ${displayGenre(game.genre)}`.toLowerCase().includes(search.toLowerCase()),
  );
  const orderedGames = [...filteredGames];
  if (historyOrder === "name") {
    orderedGames.sort((a, b) => a.title.localeCompare(b.title, "en", { sensitivity: "base" }));
  } else if (historyOrder === "rating") {
    orderedGames.sort((a, b) => b.rating - a.rating);
  }
  const average = games.length ? (games.reduce((sum, game) => sum + game.rating, 0) / games.length).toFixed(1) : "—";

  return (
    <main className="app">
      <header className="header">
        <a className="wordmark" href="#" aria-label="NextQuest">nextquest<span>.</span></a>
        <div className="header-actions">
          <button className="quiet-button" onClick={() => { setSelectedPlatforms(platforms); setPlatformModalOpen(true); }}>
            {platforms.length ? platforms.join(" · ") : "Choose platforms"}
          </button>
        </div>
      </header>

      <section className="intro">
        <div className="intro-main">
          <p className="eyebrow"><span className="signal-dot" /> PLAYER FILE / 001</p>
          <h1>Your next run,<br /><span>picked for you.</span></h1>
          <p className="intro-copy">Your history is the map. Your ratings point the way. Find your next game here.</p>
        </div>
        <aside className="intro-aside" aria-label="How NextQuest works">
          <span className="aside-index">HOW IT WORKS / NQ-01</span>
          <ol>
            <li><span>01</span> Log your games</li>
            <li><span>02</span> Rate what you played</li>
            <li><span>03</span> Find your next run</li>
          </ol>
          <span className="aside-foot">PLAY HISTORY <b>→</b> NEXT PICK</span>
        </aside>
      </section>

      <section className="stats" aria-label="Library summary">
        <div><strong>{games.length}</strong><span>games completed</span></div>
        <div><strong>{average}<small>/10</small></strong><span>average rating</span></div>
        <div><strong>{wishlist.length}</strong><span>saved for later</span></div>
        <span className="local-note"><span className="signal-dot" /> LOCAL LIBRARY</span>
      </section>

      <section className="section recommendations">
        <div className="section-heading">
          <div>
            <p className="eyebrow">
              PERSONALIZED SELECTION / {String(sortedRecommendations.length || RECOMMENDATION_BATCH_SIZE).padStart(2, "0")} OF {MAX_RECOMMENDATIONS} PICKS
            </p>
            <h2>Next run</h2>
          </div>
          <div className="section-actions">
            <button className="add-button" onClick={() => {
              catalogRequestId.current += 1;
              setError("");
              setTitle("");
              setSelectedCatalogGame(null);
              catalogCache.current = { query: "", suggestions: [] };
              setCatalogSuggestions([]);
              setCatalogMessage("");
              setGameModalOpen(true);
            }}>+ Add game</button>
            <button className="primary-button" onClick={generateRecommendations} disabled={generating || refreshingPrices}>
              {generating ? <><span className="loading-spinner" aria-hidden="true" />AI is working…</> : recommendations.length ? "New recommendations" : `Get ${RECOMMENDATION_BATCH_SIZE} recommendations`}
            </button>
            {recommendations.length > 0 && <button className="quiet-button" onClick={refreshPrices} disabled={refreshingPrices}>Refresh prices</button>}
          </div>
        </div>
        <p className="price-disclaimer">PC prices in euros · Steam and digital stores · prices may change at checkout.</p>
        {error && <div className="inline-error" role="status">{error}</div>}
        {sortedRecommendations.length ? (
          <div className="recommendation-list">
            {sortedRecommendations.map((game, index) => {
              const rank = rankFor(game.score);
              return (
                <article className="recommendation" key={game.title}>
                  <GameCover title={game.title} src={game.coverUrl} />
                  <div className="rank-number">{String(index + 1).padStart(2, "0")}</div>
                  <div className="recommendation-main">
                    <div className="recommendation-title-row">
                      <div>
                        <div className="recommendation-meta">{displayGenre(game.genre)} <span>·</span> {game.platforms.join(", ")}</div>
                        <h3>{game.title}</h3>
                      </div>
                      <span className={`rank-badge ${rank.className}`}>{rank.label}</span>
                    </div>
                    <p className="recommendation-description">{game.description}</p>
                    <p className="recommendation-reason">{game.reason}</p>
                    <div className="offers">
                      <div className="offers-heading">
                        <span>PRICES</span>
                        {game.pricesCheckedAt && <time dateTime={game.pricesCheckedAt}>updated {new Date(game.pricesCheckedAt).toLocaleDateString("en-GB")}</time>}
                      </div>
                      {game.offers?.length ? game.offers.slice(0, 3).map((offer) => (
                        <a className="offer" href={offer.dealUrl} key={`${game.title}-${offer.store}`} target="_blank" rel="noreferrer">
                          <span>{offer.store}</span>
                          <span className="offer-price">{money(offer.price)}{offer.regularPrice > offer.price && <del>{money(offer.regularPrice)}</del>}</span>
                          <span className="offer-arrow">↗</span>
                        </a>
                      )) : (
                        <div className="no-offers">{game.priceError || "No offers found."} <a href={priceSearchUrl(game)} target="_blank" rel="noreferrer">Search online ↗</a></div>
                      )}
                    </div>
                    <div className="recommendation-actions">
                      <button className={`wishlist-button ${wishlist.includes(game.title) ? "saved" : ""}`} onClick={() => toggleWishlist(game.title)}>
                        {wishlist.includes(game.title) ? "✓ Saved for later" : "+ Save for later"}
                      </button>
                      <button
                        className="played-button"
                        onClick={() => addRecommendationToHistory(game)}
                        disabled={games.some((played) => played.title.toLowerCase() === game.title.toLowerCase())}
                      >
                        {games.some((played) => played.title.toLowerCase() === game.title.toLowerCase())
                          ? "✓ In history"
                          : "Already played"}
                      </button>
                    </div>
                  </div>
                  <div className="score">{game.score}<small>%</small></div>
                </article>
              );
            })}
          </div>
        ) : (
          <div
            className={`empty-state${generating ? " loading-state" : ""}`}
            role={generating ? "status" : undefined}
            aria-live={generating ? "polite" : undefined}
          >
            {generating && <span className="loading-spinner" aria-hidden="true" />}
            {generating ? "AI is preparing your recommendations…" : "Add a few completed games and get your recommendations."}
          </div>
        )}
        {sortedRecommendations.length > 0 && sortedRecommendations.length + RECOMMENDATION_BATCH_SIZE <= MAX_RECOMMENDATIONS && (
          <div className="more-recommendations">
            <button
              className="primary-button"
              onClick={generateMoreRecommendations}
              disabled={generating || refreshingPrices}
            >
              {generating
                ? <><span className="loading-spinner" aria-hidden="true" />AI is finding {RECOMMENDATION_BATCH_SIZE} more…</>
                : `Get ${RECOMMENDATION_BATCH_SIZE} more`}
            </button>
          </div>
        )}
      </section>

      <section className="section library">
        <div className="section-heading">
          <div><p className="eyebrow">PLAYER FILE / LIBRARY</p><h2>Your history</h2></div>
          <div className="library-controls">
            <label className="search"><span>⌕</span><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search" aria-label="Search your games" /></label>
            <select
              className="history-sort"
              aria-label="Sort history"
              value={historyOrder}
              onChange={(event) => {
                const order = event.currentTarget.value;
                if (order === "added" || order === "name" || order === "rating") setHistoryOrder(order);
              }}
            >
              <option value="added">Recently added</option>
              <option value="name">Name A–Z</option>
              <option value="rating">Highest rated</option>
            </select>
          </div>
        </div>
        {orderedGames.length ? (
          <div className="game-list" role="region" aria-label="Game history" tabIndex={0}>
            {orderedGames.map((game) => (
              <article className="library-game" key={game.id}>
                <GameCover title={game.title} src={game.coverUrl} className="history-cover" />
                <div className="library-title"><strong>{game.title}</strong><span>{displayGenre(game.genre)}</span></div>
                <span className="library-score">★ {game.rating}/10</span>
                <button className="remove-button" onClick={() => removeGame(game.id)} aria-label={`Remove ${game.title}`}>×</button>
              </article>
            ))}
          </div>
        ) : <div className="empty-library">{games.length ? "No games found." : "Your library is empty: add a game you've finished."}</div>}
      </section>

      {wishlist.length > 0 && (
        <section className="section wishlist">
          <div className="section-heading"><div><p className="eyebrow">YOUR NEXT GAMES</p><h2>To play</h2></div></div>
          <div className="wishlist-list">
            {wishlist.map((gameTitle) => <button key={gameTitle} onClick={() => toggleWishlist(gameTitle)}>{gameTitle}<span>×</span></button>)}
          </div>
        </section>
      )}

      <footer className="footer">NextQuest · your data stays on this device.</footer>

      {gameModalOpen && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) setGameModalOpen(false); }}>
          <section className="modal" role="dialog" aria-modal="true" aria-labelledby="game-modal-title">
            <button className="modal-close" onClick={() => setGameModalOpen(false)} aria-label="Close">×</button>
            <p className="eyebrow">NEW GAME</p>
            <h2 id="game-modal-title">What have you finished?</h2>
            <form onSubmit={addGame}>
              <div className="form-field game-title-field">
                <label htmlFor="game-title">Title</label>
                <div className="game-search-wrap">
                  <input
                    id="game-title"
                    autoFocus
                    autoComplete="off"
                    value={title}
                    onChange={(event) => changeTitle(event.target.value)}
                    placeholder="Search for a game, e.g. Hades"
                    required
                    maxLength={100}
                    role="combobox"
                    aria-autocomplete="list"
                    aria-expanded={catalogSuggestions.length > 0}
                    aria-controls="game-suggestions"
                  />
                  {catalogSuggestions.length > 0 && (
                    <div className="game-suggestions" id="game-suggestions" role="listbox" aria-label="Games found in catalogs">
                      {catalogSuggestions.map((game) => (
                        <button className="game-suggestion" type="button" role="option" key={`${game.source}-${game.appId ?? game.title}`} onClick={() => selectCatalogGame(game)}>
                          <span className="suggestion-cover">
                            {game.coverUrl ? <img src={game.coverUrl} alt="" /> : <span>↗</span>}
                          </span>
                          <span className="suggestion-title">{game.title}</span>
                          <span className="suggestion-source">{game.source === "ai" ? "AI" : "STEAM"}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <span className="catalog-status" aria-live="polite">
                  {catalogLoading ? "Searching the Steam catalog…" : catalogMessage}
                </span>
              </div>
              <label className="form-field">Rating <span className="rating-value">{rating}/10</span><input type="range" min="1" max="10" value={rating} onChange={(event) => setRating(Number(event.target.value))} /></label>
              {error && <p className="inline-error">{error}</p>}
              <button className="primary-button modal-submit" type="submit">Save game</button>
            </form>
          </section>
        </div>
      )}

      {platformModalOpen && (
        <div className="modal-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && platforms.length > 0) setPlatformModalOpen(false); }}>
          <section className="modal" role="dialog" aria-modal="true" aria-labelledby="platform-modal-title">
            {platforms.length > 0 && <button className="modal-close" onClick={() => setPlatformModalOpen(false)} aria-label="Close">×</button>}
            <p className="eyebrow">PREFERENCES</p>
            <h2 id="platform-modal-title">Where do you play?</h2>
            <p className="modal-copy">Choose your platforms to filter recommendations.</p>
            <div className="platform-options">
              {platformOptions.map((platform) => (
                <label className={`platform-option ${selectedPlatforms.includes(platform) ? "selected" : ""}`} key={platform}>
                  <input type="checkbox" checked={selectedPlatforms.includes(platform)} onChange={(event) => setSelectedPlatforms((current) =>
                    event.target.checked ? [...current, platform] : current.filter((item) => item !== platform),
                  )} />
                  <span className="platform-check">{selectedPlatforms.includes(platform) ? "✓" : ""}</span>
                  {platform}
                </label>
              ))}
            </div>
            <button className="primary-button modal-submit" onClick={savePlatforms} disabled={selectedPlatforms.length === 0}>Save platforms</button>
          </section>
        </div>
      )}

      {notice && <div className="toast" role="status">{notice}<button onClick={() => setNotice("")}>×</button></div>}
    </main>
  );
}

export default App;
