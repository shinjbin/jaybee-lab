function parsePositiveInteger(value, fallback) {
  const parsed = Number.parseInt(value, 10);

  if (Number.isNaN(parsed) || parsed <= 0) {
    return fallback;
  }

  return parsed;
}

function parseOptionalPositiveInteger(value, fallback = null) {
  if (value === undefined || value === null || String(value).trim() === "") {
    return fallback;
  }

  return parsePositiveInteger(value, fallback);
}

function parseBoolean(value, fallback = false) {
  if (value === undefined) {
    return fallback;
  }

  if (typeof value === "boolean") {
    return value;
  }

  const normalized = String(value).trim().toLowerCase();

  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }

  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }

  return fallback;
}

function parseJsonArray(value, fallback) {
  if (!value) {
    return fallback;
  }

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : fallback;
  } catch (_error) {
    return fallback;
  }
}

function normalizeBaseUrl(value, fallback) {
  return (value || fallback).replace(/\/$/, "");
}

function parseStringArray(value, fallback) {
  if (!value || !String(value).trim()) {
    return fallback;
  }

  return String(value)
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseNewsProviders(value) {
  const providers = new Set(
    parseStringArray(value, ["gnews"])
      .map((item) => item.toLowerCase())
      .filter((item) => item === "gnews" || item === "yahoo-finance")
  );

  if (providers.size === 0) {
    providers.add("gnews");
  }

  return [...providers];
}

const newsPollIntervalMs =
  parsePositiveInteger(process.env.NEWS_POLL_INTERVAL_MINUTES, 120) * 60 * 1000;
const gnewsBaseUrl = normalizeBaseUrl(
  process.env.GNEWS_BASE_URL,
  "https://gnews.io/api/v4"
);
const yahooFinanceBaseUrl = normalizeBaseUrl(
  process.env.YAHOO_FINANCE_BASE_URL,
  "https://query1.finance.yahoo.com"
);
const defaultTwelveDataSeries = [
  { symbol: "USD/KRW", displaySymbol: "USD/KRW", name: "USD to KRW", market: "FX" }
];
const defaultYahooIndexSeries = [
  { symbol: "^NDX", displaySymbol: "NASDAQ", name: "Nasdaq 100", market: "US" },
  { symbol: "^DJI", displaySymbol: "DOW", name: "Dow Jones", market: "US" },
  { symbol: "^GSPC", displaySymbol: "S&P 500", name: "S&P 500", market: "US" }
];

const defaultCommoditySeries = [
  {
    "symbol": "GC=F",
    "displaySymbol": "GOLD",
    "name": "금",
    "market": "COMEX",
    "unit": "USD/트로이온스"
  },
  {
    "symbol": "SI=F",
    "displaySymbol": "SILVER",
    "name": "은",
    "market": "COMEX",
    "unit": "USD/트로이온스"
  },
  {
    "symbol": "CL=F",
    "displaySymbol": "WTI",
    "name": "WTI",
    "market": "NYMEX",
    "unit": "USD/배럴"
  }
];

module.exports = {
  port: parsePositiveInteger(process.env.PORT, 3000),
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || "",
  telegramChatId: process.env.TELEGRAM_CHAT_ID || "",
  adminApiKey: process.env.ADMIN_API_KEY || "",
  databaseUrl: process.env.DATABASE_URL || "",
  databaseHost: process.env.DATABASE_HOST || "postgres",
  databaseName: process.env.DATABASE_NAME || "news_digest",
  databaseUser: process.env.DATABASE_USER || "news_app",
  databasePassword: process.env.DATABASE_PASSWORD || "",
  databaseInitRetries: parsePositiveInteger(
    process.env.DATABASE_INIT_RETRIES,
    20
  ),
  databaseRetryDelayMs: parsePositiveInteger(
    process.env.DATABASE_RETRY_DELAY_MS,
    3000
  ),
  newsSummaryBatchSize: parsePositiveInteger(
    process.env.NEWS_SUMMARY_BATCH_SIZE,
    10
  ),
  newsPollIntervalMs,
  briefingWindowHours: parsePositiveInteger(
    process.env.BRIEFING_WINDOW_HOURS,
    48
  ),
  collectorUserAgent:
    process.env.NEWS_COLLECTOR_USER_AGENT ||
    "JaybeeLabNewsBot/1.0 (+https://example.com)",
  newsProviders: parseNewsProviders(
    process.env.NEWS_PROVIDERS || process.env.NEWS_PROVIDER
  ),
  gnewsApiKey: process.env.GNEWS_API_KEY || "",
  gnewsBaseUrl,
  gnewsEndpoint:
    process.env.GNEWS_ENDPOINT === "top-headlines" ? "top-headlines" : "search",
  gnewsQuery:
    process.env.GNEWS_QUERY ||
    'stock market OR finance OR investing OR earnings OR inflation OR federal reserve',
  gnewsTopic: process.env.GNEWS_TOPIC || "business",
  gnewsLanguage: process.env.GNEWS_LANGUAGE || "en",
  gnewsCountry: process.env.GNEWS_COUNTRY || "us",
  gnewsMax: parsePositiveInteger(process.env.GNEWS_MAX, 10),
  gnewsCategory: process.env.GNEWS_CATEGORY || "market",
  yahooFinanceBaseUrl,
  yahooFinanceSearchTerms: parseStringArray(
    process.env.YAHOO_FINANCE_SEARCH_TERMS,
    ["stock market", "earnings", "inflation", "federal reserve"]
  ),
  yahooFinanceNewsCount: parsePositiveInteger(
    process.env.YAHOO_FINANCE_NEWS_COUNT,
    8
  ),
  yahooFinanceCategory: process.env.YAHOO_FINANCE_CATEGORY || "market",
  yahooIndexBaseUrl: normalizeBaseUrl(process.env.YAHOO_INDEX_BASE_URL, "https://query2.finance.yahoo.com"),
  yahooIndexSeries: parseJsonArray(process.env.YAHOO_INDEX_SERIES, defaultYahooIndexSeries),
  commoditySeries: parseJsonArray(process.env.COMMODITY_SERIES, defaultCommoditySeries),
  twelveDataApiKey: process.env.TWELVE_DATA_API_KEY || "",
  twelveDataBaseUrl: normalizeBaseUrl(
    process.env.TWELVE_DATA_BASE_URL,
    "https://api.twelvedata.com"
  ),
  twelveDataHistoryDays: parsePositiveInteger(
    process.env.TWELVE_DATA_HISTORY_DAYS,
    4000
  ),
  marketCacheTtlMs: parsePositiveInteger(process.env.MARKET_CACHE_TTL_SECONDS, 900) * 1000,
  twelveDataSeries: parseJsonArray(
    process.env.TWELVE_DATA_SERIES,
    defaultTwelveDataSeries
  ),
  openaiApiKey: process.env.OPENAI_API_KEY || "",
  openaiBaseUrl: (
    process.env.OPENAI_BASE_URL || "https://api.openai.com/v1"
  ).replace(/\/$/, ""),
  openaiModel: process.env.OPENAI_MODEL || "gpt-4o-mini",
  openaiTimeoutMs: parsePositiveInteger(process.env.OPENAI_TIMEOUT_MS, 20000),
  aiEnabled: Boolean(process.env.OPENAI_API_KEY),
  tossEnabled: Boolean(process.env.TOSS_CLIENT_ID) && Boolean(process.env.TOSS_CLIENT_SECRET),
  tossClientId: process.env.TOSS_CLIENT_ID || "",
  tossClientSecret: process.env.TOSS_CLIENT_SECRET || "",
  tossBaseUrl: normalizeBaseUrl(process.env.TOSS_BASE_URL, "https://openapi.tossinvest.com"),
  tossRequestIntervalMs: parsePositiveInteger(process.env.TOSS_REQUEST_INTERVAL_MS, 500),
  tossMarketFlowEnabled: parseBoolean(process.env.TOSS_MARKET_FLOW_ENABLED, true),
  tossMarketFlowHistoryDays: Math.min(3653, parsePositiveInteger(process.env.TOSS_MARKET_FLOW_HISTORY_DAYS, 1096)),
  tossFlowTopCount: parsePositiveInteger(process.env.TOSS_FLOW_TOP_COUNT, 10),
  tossFlowUniverseTopCount: parsePositiveInteger(
    process.env.TOSS_FLOW_UNIVERSE_TOP_COUNT,
    100
  ),
  tossFlowUniverseRefreshDays: parsePositiveInteger(
    process.env.TOSS_FLOW_UNIVERSE_REFRESH_DAYS,
    7
  ),
  tossFlowUniverseCount: parseOptionalPositiveInteger(
    process.env.TOSS_FLOW_UNIVERSE_COUNT,
    null
  ),
  tossFlowWeeklyWindowDays: parsePositiveInteger(process.env.TOSS_FLOW_WEEKLY_WINDOW_DAYS, 7),
  tossFlowCollectionStartHour: parsePositiveInteger(process.env.TOSS_FLOW_COLLECTION_START_HOUR, 8),
  tossFlowCollectionEndHour: parsePositiveInteger(process.env.TOSS_FLOW_COLLECTION_END_HOUR, 20),
  tossIndexHistoryDays: parsePositiveInteger(
    process.env.TOSS_INDEX_HISTORY_DAYS,
    parsePositiveInteger(process.env.KRX_KOSPI_HISTORY_DAYS, 4000)
  ),
  tossRequestTimeoutMs: parsePositiveInteger(
    process.env.TOSS_REQUEST_TIMEOUT_MS,
    15000
  ),
  krxKindBaseUrl: normalizeBaseUrl(
    process.env.KRX_KIND_BASE_URL,
    "https://kind.krx.co.kr"
  ),
  krxDataBaseUrl: normalizeBaseUrl(
    process.env.KRX_DATA_BASE_URL,
    "https://data.krx.co.kr"
  ),
  krxOpenApiBaseUrl: normalizeBaseUrl(
    process.env.KRX_OPEN_API_BASE_URL,
    "https://data-dbg.krx.co.kr"
  ),
  krxAuthKey: process.env.KRX_AUTH_KEY || "",
  krxKospiStocksPath:
    process.env.KRX_KOSPI_STOCKS_PATH || "/svc/apis/sto/stk_bydd_trd",
  krxRequestTimeoutMs: parsePositiveInteger(
    process.env.KRX_REQUEST_TIMEOUT_MS,
    15000
  )
};
