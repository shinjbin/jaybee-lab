const config = require("./config");
const { query } = require("./db");
const { parseDateInput, toSeoulDateString } = require("./dateUtils");
const { fetchMarketInvestorTradingPage } = require("./tossClient");
const { createRefreshCache } = require("./refreshCache");

const MARKETS = ["KOSPI", "KOSDAQ"];
const TYPES = ["individual", "foreigner", "institution", "pensionFund"];
const MAX_DAYS = 3653;
function shiftDate(value, days) {
  const date = new Date(`${value}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}
function netAmount(value) {
  if (!value || !/^\d{1,30}$/.test(value.buyAmount) || !/^\d{1,30}$/.test(value.sellAmount)) {
    throw new Error("Invalid Toss market trading amount.");
  }
  return (BigInt(value.buyAmount) - BigInt(value.sellAmount)).toString();
}
function normalizeRecord(row) {
  if (!parseDateInput(row?.date) || !row.updatedAt || !Number.isFinite(Date.parse(row.updatedAt))) {
    throw new Error("Invalid Toss market trading date.");
  }
  for (const type of ["individual", "foreigner", "institution", "otherCorporation"]) netAmount(row[type]);
  const pension = row.institution.breakdown?.pensionFund;
  if (pension) netAmount(pension);
  return row;
}

// Called only by the worker or explicit backfill CLI. HTTP reads never call Toss.
async function collectMarketInvestorFlows({ backfill = false, endDate, onProgress = () => {} } = {}) {
  if (!config.tossEnabled || !config.tossMarketFlowEnabled) return { skipped: true, reason: "collection-disabled" };
  const today = endDate || toSeoulDateString();
  if (!parseDateInput(today) || today > toSeoulDateString()) throw new Error("Invalid collection end date.");
  const historyDays = config.tossMarketFlowHistoryDays || 1096;
  const historyStart = shiftDate(today, -(historyDays - 1));
  const results = [];
  for (const market of MARKETS) {
    const { rows } = await query(`SELECT MAX(trade_date)::text AS latest_date,
      MIN(trade_date)::text AS earliest_date FROM market_investor_flow_daily
      WHERE market = $1 AND trade_date <= $2::date`, [market, today]);
    const latest = rows[0]?.latest_date;
    const earliest = rows[0]?.earliest_date;
    // Fill missing initial history after interruption; refresh a week for revised data.
    const startDate = backfill || !latest || !earliest || earliest > shiftDate(historyStart, 7)
      ? historyStart : (latest < historyStart ? historyStart : shiftDate(latest, -7));
    let until = today;
    let saved = 0;
    let pages = 0;
    const seen = new Set();
    while (until >= startDate) {
      if (++pages > Math.ceil(historyDays / 100) + 15) throw new Error(`Toss ${market} pagination limit exceeded.`);
      const page = await fetchMarketInvestorTradingPage(market, { until, count: 100 });
      const records = page.records.map(normalizeRecord);
      const inRange = records.filter((row) => row.date >= startDate && row.date <= today);
      if (inRange.length) {
        await query(`INSERT INTO market_investor_flow_daily (market, trade_date, payload, source_updated_at)
          SELECT $1, (record->>'date')::date, record, (record->>'updatedAt')::timestamptz
          FROM jsonb_array_elements($2::jsonb) AS record
          ON CONFLICT (market, trade_date) DO UPDATE SET
            payload = EXCLUDED.payload, source_updated_at = EXCLUDED.source_updated_at, collected_at = NOW()
          WHERE EXCLUDED.source_updated_at >= market_investor_flow_daily.source_updated_at`,
        [market, JSON.stringify([...new Map(inRange.map((row) => [row.date, row])).values()])]);
        saved += inRange.length;
      }
      onProgress({ market, pages, saved, oldestDate: records.at(-1)?.date || null });
      const next = page.nextUntil;
      if (!records.length || !next || records.some((row) => row.date <= startDate)) break;
      if (!parseDateInput(next) || next >= until || seen.has(next)) throw new Error(`Invalid Toss ${market} pagination cursor.`);
      seen.add(next);
      until = next;
    }
    results.push({ market, startDate, saved, pages });
  }
  return { source: "toss-market-investor-trading", markets: results };
}

// Bound memory even when visitors request many distinct date ranges.
const rangeCaches = new Map();
async function getMarketInvestorFlows({ startDate, endDate } = {}) {
  if ((startDate !== undefined || endDate !== undefined) &&
      (!parseDateInput(startDate) || !parseDateInput(endDate) || startDate > endDate ||
        (Date.parse(endDate) - Date.parse(startDate)) / 86400000 >= MAX_DAYS)) {
    const error = new Error("조회 기간은 올바른 날짜로 최대 10년까지 지정해 주세요.");
    error.statusCode = 400;
    throw error;
  }
  const key = JSON.stringify([startDate || null, endDate || null]);
  if (!rangeCaches.has(key)) {
    if (rangeCaches.size >= 32) rangeCaches.delete(rangeCaches.keys().next().value);
    rangeCaches.set(key, createRefreshCache(() => readMarketInvestorFlows({ startDate, endDate }),
      { ttlMs: 600_000, failureTtlMs: 60_000 }));
  }
  return rangeCaches.get(key)();
}

async function readMarketInvestorFlows({ startDate, endDate }) {
  let end = endDate;
  if (!end) {
    const { rows } = await query("SELECT MAX(trade_date)::text AS latest_date FROM market_investor_flow_daily");
    end = rows[0]?.latest_date || toSeoulDateString();
  }
  const start = startDate || shiftDate(end, -365);
  const { rows } = await query(`SELECT market, trade_date::text,
    jsonb_build_object(
      'individual', payload->'individual',
      'foreigner', payload->'foreigner',
      'institution', jsonb_build_object(
        'buyAmount', payload->'institution'->'buyAmount',
        'sellAmount', payload->'institution'->'sellAmount',
        'breakdown', jsonb_build_object('pensionFund', payload->'institution'->'breakdown'->'pensionFund')
      )
    ) AS payload, source_updated_at
    FROM market_investor_flow_daily WHERE trade_date BETWEEN $1::date AND $2::date
    ORDER BY market, trade_date ASC`, [start, end]);
  return { source: "toss-market-investor-trading", marketScope: "KRX", unit: "KRW",
    requestedRange: { startDate: start, endDate: end },
    markets: MARKETS.map((market) => {
      const records = rows.filter((row) => row.market === market);
      const series = Object.fromEntries(TYPES.map((type) => [type, records.flatMap((row) => {
        const value = type === "pensionFund" ? row.payload.institution?.breakdown?.pensionFund : row.payload[type];
        return value ? [{ date: row.trade_date, netAmount: netAmount(value) }] : [];
      })]));
      return { market, name: market === "KOSPI" ? "코스피" : "코스닥", series,
        startDate: records[0]?.trade_date || null, endDate: records.at(-1)?.trade_date || null,
        tradingDays: records.length,
        updatedAt: records.reduce((latest, row) => !latest || new Date(row.source_updated_at) > new Date(latest) ? row.source_updated_at : latest, null) };
    }) };
}
module.exports = { collectMarketInvestorFlows, getMarketInvestorFlows, netAmount, normalizeRecord };
