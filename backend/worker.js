const { createMarketInvestorFlowScheduler } = require("./src/marketInvestorFlowScheduler");
const config = require("./src/config");
const { runMarketIndexCollectionCycle } = require("./src/marketIndexService");
const { createStartupHealth } = require("./src/startupHealth");
const { getSeoulDateParts, isWithinSeoulTimeWindow } = require("./src/dateUtils");
const { closePool, initializeDatabaseWithRetry } = require("./src/db");
const { runInvestorFlowCollectionCycle } = require("./src/investorFlowService");
const { runCollectionCycle } = require("./src/newsService");

let isRunning = false;
let intervalHandle = null;
let marketIntervalHandle = null;
let investorFlowIntervalHandle = null;

function shouldCollectInvestorFlows(now = new Date()) {
  if (!config.tossEnabled || !config.tossMarketFlowEnabled) {
    return false;
  }

  return isWithinSeoulTimeWindow(
    config.tossFlowCollectionStartHour,
    config.tossFlowCollectionEndHour,
    now
  );
}

function getInvestorFlowSkipReason(now = new Date()) {
  const parts = getSeoulDateParts(now);

  return `outside investor flow collection window (${config.tossFlowCollectionStartHour}:00-${config.tossFlowCollectionEndHour}:59 KST, now ${String(parts.hour).padStart(2, "0")}:${String(parts.minute).padStart(2, "0")})`;
}

async function executeCycle(trigger) {
  if (isRunning) {
    console.log(`Skipping ${trigger} cycle because another run is still active.`);
    return;
  }

  isRunning = true;

  try {
    const news = await runCollectionCycle(trigger);
    let investorFlows = {
      enabled: config.tossEnabled && config.tossMarketFlowEnabled,
      skipped: true,
      reason: getInvestorFlowSkipReason()
    };

    if (shouldCollectInvestorFlows()) {
      investorFlows = await runInvestorFlowCollectionCycle();
    }

    console.log(
      `Collection cycle finished (${trigger})`,
      JSON.stringify({ news, investorFlows })
    );
  } catch (error) {
    console.error(`Collection cycle failed (${trigger})`, error);
  } finally {
    isRunning = false;
  }
}

async function shutdown(signal) {
  if (intervalHandle) {
    clearInterval(intervalHandle);
  }

  if (marketIntervalHandle) clearInterval(marketIntervalHandle);
  if (investorFlowIntervalHandle) clearInterval(investorFlowIntervalHandle);

  console.log(`Received ${signal}, shutting down worker.`);
  await closePool();
  process.exit(0);
}

async function startWorker() {
  await initializeDatabaseWithRetry();
  const investorFlowScheduler = createMarketInvestorFlowScheduler();
  const refreshInvestorMarketFlows = async () => {
    try {
      const result = await investorFlowScheduler.tick();
      if (!result.skipped) console.log("Market investor flow collection", JSON.stringify(result));
    } catch (error) {
      console.warn(`Market investor flow schedule failed; retaining saved data: ${error.message}`);
    }
  };
  // Check the calendar/checkpoints every 30 seconds; fetch flows only when due.
  refreshInvestorMarketFlows();
  investorFlowIntervalHandle = setInterval(refreshInvestorMarketFlows, 30_000);
  const refreshMarkets = () => runMarketIndexCollectionCycle().catch(() => {
    console.warn("Market index collection failed; retaining saved data.");
  });
  // Independent timer: news collection cannot delay market snapshot refreshes.
  refreshMarkets();
  marketIntervalHandle = setInterval(refreshMarkets, Math.max(60_000, config.marketCacheTtlMs || 900_000));
  await createStartupHealth().report("worker");
  await executeCycle("startup");

  intervalHandle = setInterval(() => {
    executeCycle("schedule");
  }, config.newsPollIntervalMs);

  console.log(
    `Worker polling every ${Math.round(config.newsPollIntervalMs / 60000)} minutes.`
  );
  console.log("Market investor flows: every 10 minutes during regular trading; post-close and next-day reconciliation enabled.");
  const providerLogs = [];

  if (config.newsProviders.includes("gnews")) {
    providerLogs.push(`GNews (${config.gnewsEndpoint})`);
  }

  if (config.newsProviders.includes("yahoo-finance")) {
    providerLogs.push(
      `Yahoo Finance search (${config.yahooFinanceSearchTerms.join(", ")})`
    );
  }

  console.log(`News providers: ${providerLogs.join(" + ")}.`);
  console.log(
    `Stock-ranking collection window: ${config.tossFlowCollectionStartHour}:00-${config.tossFlowCollectionEndHour}:59 KST.`
  );
}

process.on("SIGINT", () => {
  shutdown("SIGINT");
});

process.on("SIGTERM", () => {
  shutdown("SIGTERM");
});

startWorker().catch((error) => {
  console.error("Failed to start worker", error);
  process.exit(1);
});
