const config = require("./config");
const { query } = require("./db");
const { fetchKrMarketCalendar } = require("./tossClient");
const { collectMarketInvestorFlows } = require("./marketInvestorFlowService");
const { parseDateInput, toSeoulDateString } = require("./dateUtils");

const MINUTE = 60_000;
const INTERVAL = 10 * MINUTE;
const CALENDAR_TTL = 30 * MINUTE;
const MARKETS = ["KOSPI", "KOSDAQ"];

function regularSession(day) {
  if (!day || !parseDateInput(day.date) || !Object.hasOwn(day, "integrated")) {
    throw new Error("Missing market calendar day.");
  }
  if (day.integrated === null || day.integrated.regularMarket === null) return null;
  const session = day.integrated.regularMarket;
  const open = Date.parse(session?.startTime);
  const close = Date.parse(session?.endTime);
  if (!Number.isFinite(open) || !Number.isFinite(close) || open >= close ||
      toSeoulDateString(new Date(open)) !== day.date || toSeoulDateString(new Date(close)) !== day.date) {
    throw new Error("Invalid regular market session.");
  }
  return { open, close };
}

// Latest due checkpoint per trade date. Delayed openings/closures follow Toss's calendar.
function dueJobs(calendar, now) {
  const timestamp = now.getTime();
  const today = toSeoulDateString(now);
  if (calendar.today?.date !== today || calendar.previousBusinessDay?.date >= today) {
    throw new Error("Stale or invalid market calendar.");
  }
  const current = regularSession(calendar.today);
  const previous = regularSession(calendar.previousBusinessDay);
  const jobs = [];
  const job = (date, phase, dueAt, close) => ({ key: `${date}:${phase}:${dueAt}`, tradeDate: date, phase, dueAt, close });
  if (previous) {
    // Recover a missed evening collection after downtime, even over holidays.
    const date = calendar.previousBusinessDay.date;
    const morning = Date.parse(`${today}T08:30:00+09:00`);
    const correctionDue = current && timestamp >= morning;
    const due = correctionDue ? morning : previous.close + 280 * MINUTE;
    if (timestamp >= due) jobs.push(job(date, correctionDue ? "next-day-correction" : "end-of-day", due, previous.close));
  }
  if (!current) return jobs;
  if (timestamp >= current.open && timestamp < current.close) {
    const due = current.open + Math.floor((timestamp - current.open) / INTERVAL) * INTERVAL;
    jobs.push(job(today, "intraday", due, current.close));
  } else {
    const checkpoints = [[10, "after-close"], [160, "evening"], [280, "end-of-day"]];
    const due = checkpoints.filter(([minutes]) => timestamp >= current.close + minutes * MINUTE).at(-1);
    if (due) jobs.push(job(today, due[1], current.close + due[0] * MINUTE, current.close));
  }
  return jobs;
}

async function readStoredState(tradeDate) {
  return (await query(`SELECT market, source_updated_at, collected_at
    FROM market_investor_flow_daily WHERE trade_date = $1::date`, [tradeDate])).rows;
}
function checkpointComplete(job, rows) {
  return MARKETS.every((market) => rows.some((row) => row.market === market &&
    new Date(row.collected_at).getTime() >= job.dueAt &&
    (job.phase === "intraday" || new Date(row.source_updated_at).getTime() >= job.close)));
}

function createMarketInvestorFlowScheduler({
  enabled = () => config.tossEnabled && config.tossMarketFlowEnabled,
  fetchCalendar = fetchKrMarketCalendar,
  collect = collectMarketInvestorFlows,
  readState = readStoredState,
  now = () => new Date(),
} = {}) {
  let running = false;
  let calendarCache = null;
  let calendarAttemptAt = -Infinity;
  // Failures/missing current-day records retry at the next ten-minute boundary.
  const attempts = new Map();
  return {
    async tick() {
      if (!enabled()) return { skipped: true, reason: "collection-disabled" };
      if (running) return { skipped: true, reason: "collection-running" };
      running = true;
      try {
        const current = now();
        const timestamp = current.getTime();
        const date = toSeoulDateString(current);
        if (!calendarCache || calendarCache.date !== date || timestamp - calendarCache.fetchedAt >= CALENDAR_TTL) {
          if (timestamp - calendarAttemptAt < INTERVAL) return { skipped: true, reason: "calendar-retry-backoff" };
          calendarAttemptAt = timestamp;
          // Never use yesterday's calendar or guess weekday/holiday schedules on failure.
          const calendar = await fetchCalendar(date);
          dueJobs(calendar, current); // Validate before caching.
          calendarCache = { date, fetchedAt: timestamp, calendar };
        }
        for (const [key, attempt] of attempts) {
          if (timestamp - attempt.attemptedAt > 2 * 86400000) attempts.delete(key);
        }
        const bucket = Math.floor(timestamp / INTERVAL);
        const results = [];
        for (const job of dueJobs(calendarCache.calendar, current)) {
          if (attempts.get(job.key)?.bucket === bucket || checkpointComplete(job, await readState(job.tradeDate))) continue;
          attempts.set(job.key, { bucket, attemptedAt: timestamp });
          // No checkpoint is completed until both target-date rows have been saved.
          // A stale response or failure therefore remains eligible for a later retry.
          try {
            const collection = await collect({ endDate: job.tradeDate });
            results.push({ tradeDate: job.tradeDate, phase: job.phase,
              complete: checkpointComplete(job, await readState(job.tradeDate)), collection });
          } catch (error) {
            results.push({ tradeDate: job.tradeDate, phase: job.phase, complete: false, error: error.message });
          }
        }
        return results.length ? { jobs: results } : { skipped: true, reason: "no-due-collection" };
      } finally { running = false; }
    },
  };
}

module.exports = { createMarketInvestorFlowScheduler, dueJobs, checkpointComplete };
