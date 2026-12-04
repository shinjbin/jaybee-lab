const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { createRequire } = require("node:module");
const path = require("node:path");
const vm = require("node:vm");
function service(query, fetchPage = () => assert.fail("HTTP reads must not call Toss"), config = {}) {
  const filename = path.resolve(__dirname, "../src/marketInvestorFlowService.js");
  const original = createRequire(filename);
  const overrides = { "./db": { query }, "./config": { tossEnabled: true, tossMarketFlowEnabled: true, ...config },
    "./tossClient": { fetchMarketInvestorTradingPage: fetchPage } };
  const context = { module: { exports: {} }, require: (name) => overrides[name] || original(name), Date, Intl };
  vm.runInNewContext(readFileSync(filename, "utf8"), context);
  return context.module.exports;
}
const amount = (buy, sell) => ({ buyAmount: String(buy), sellAmount: String(sell) });
const record = (date) => ({ date, updatedAt: `${date}T18:10:00+09:00`, individual: amount(100, 200),
  foreigner: amount(200, 100), institution: { ...amount(100, 100), breakdown: { pensionFund: amount(20, 30) } }, otherCorporation: amount(0, 0) });

test("market flow reads persisted KRW amounts for both markets without upstream requests", async () => {
  const api = service(async (sql, params) => {
    assert.match(sql, /SELECT/);
    if (sql.includes('MAX(trade_date)')) return { rows: [{ latest_date: '2026-11-27' }] };
    assert.deepEqual(Array.from(params), ['2025-11-27', '2026-11-27']);
    return { rows: ['KOSDAQ', 'KOSPI'].map((market) => ({ market, trade_date: '2026-11-27', payload: record('2026-11-27'), source_updated_at: '2026-11-27T18:10:00+09:00' })) };
  });
  const data = await api.getMarketInvestorFlows();
  assert.equal(data.unit, 'KRW');
  assert.equal(data.markets.length, 2);
  for (const market of data.markets) {
    assert.equal(market.tradingDays, 1);
    assert.equal(market.series.individual[0].netAmount, '-100');
    assert.equal(market.series.foreigner[0].netAmount, '100');
    assert.equal(market.series.pensionFund[0].netAmount, '-10');
  }
});
test("empty database returns explicit empty series; invalid ranges fail before database reads", async () => {
  let calls = 0;
  const api = service(async () => { calls++; return { rows: [] }; });
  for (const input of [{ startDate: '2026-02-30', endDate: '2026-11-27' }, { startDate: '2026-11-27' },
    { startDate: '2026-11-28', endDate: '2026-11-27' }, { startDate: [], endDate: '2026-11-27' },
    { startDate: '1900-01-01', endDate: '2026-11-27' }]) {
    await assert.rejects(api.getMarketInvestorFlows(input), (error) => error.statusCode === 400);
  }
  assert.equal(calls, 0);
  const data = await api.getMarketInvestorFlows();
  assert.equal(data.markets[0].series.individual.length, 0);
  assert.equal(data.markets[0].endDate, null);
});

test("market flow ranges share concurrent reads and repeated visits reuse saved results", async () => {
  let reads = 0;
  const api = service(async () => { reads++; return { rows: [] }; });
  await Promise.all(Array.from({ length: 20 }, () => api.getMarketInvestorFlows()));
  assert.equal(reads, 2, "default range needs only the latest date and one data query");
  await api.getMarketInvestorFlows();
  assert.equal(reads, 2);
  const range = { startDate: "2026-11-01", endDate: "2026-11-27" };
  await api.getMarketInvestorFlows(range);
  await api.getMarketInvestorFlows(range);
  assert.equal(reads, 3, "explicit ranges have their own reusable cache");
  for (let day = 1; day <= 31; day++) {
    await api.getMarketInvestorFlows({ startDate: `2026-10-${String(day).padStart(2, "0")}`, endDate: range.endDate });
  }
  await api.getMarketInvestorFlows();
  assert.equal(reads, 36, "old ranges must be evicted to keep cache memory bounded");
});
test("collector paginates both markets, upserts exact API records, and stops at history boundary", async () => {
  const writes = [];
  const requests = [];
  const today = require('../src/dateUtils').toSeoulDateString();
  const shift = (days) => { const d = new Date(today); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
  const api = service(async (sql, params) => {
    if (sql.includes('INSERT')) { writes.push({ sql, params }); return { rows: [] }; }
    return { rows: [] };
  }, async (market, options) => {
    requests.push([market, options.until]);
    return options.until === today ? { records: [record(today)], nextUntil: shift(-1) }
      : { records: [record(shift(-1)), record(shift(-4))], nextUntil: shift(-5) };
  }, { tossMarketFlowHistoryDays: 3 });
  const result = await api.collectMarketInvestorFlows();
  assert.equal(requests.length, 4);
  assert.equal(result.markets[0].saved, 2);
  assert.equal(writes.length, 4);
  assert.deepEqual(JSON.parse(writes[0].params[1]), [record(today)]);
  assert.match(writes[0].sql, /EXCLUDED.source_updated_at >=/);
});
test("incremental refresh revisits recent records and rejects stuck pagination or malformed amounts", async () => {
  const today = require('../src/dateUtils').toSeoulDateString();
  const db = async () => ({ rows: [{ latest_date: today, earliest_date: '2020-01-01' }] });
  let calls = 0;
  const api = service(db, async () => { calls++; return { records: [record(today)], nextUntil: today }; });
  await assert.rejects(api.collectMarketInvestorFlows(), /pagination cursor/);
  assert.equal(calls, 1);
  const malformed = record(today); malformed.individual.buyAmount = null;
  assert.throws(() => api.normalizeRecord(malformed), /trading amount/);
  assert.equal(api.netAmount(amount('900719925474099312345', '900719925474099312346')), '-1');
});

test("a next-day reconciliation explicitly queries and stores the prior trading date", async () => {
  const requests = [];
  const writes = [];
  const api = service(async (sql, params) => {
    if (sql.includes('SELECT MAX')) {
      assert.match(sql, /trade_date <= \$2::date/);
      assert.equal(params[1], '2026-11-26');
      return { rows: [{ latest_date: '2026-11-26', earliest_date: '2023-01-01' }] };
    }
    writes.push(JSON.parse(params[1]));
    return { rows: [] };
  }, async (market, options) => {
    requests.push([market, options.until]);
    return { records: [record('2026-11-26')], nextUntil: null };
  });
  await api.collectMarketInvestorFlows({ endDate: '2026-11-26' });
  assert.deepEqual(requests, [['KOSPI', '2026-11-26'], ['KOSDAQ', '2026-11-26']]);
  assert.equal(writes[0][0].date, '2026-11-26');
  await assert.rejects(api.collectMarketInvestorFlows({ endDate: '2026-02-30' }), /end date/);
});
