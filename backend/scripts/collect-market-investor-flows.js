// Credentials and database connection are read from the environment, never logged.
const { collectMarketInvestorFlows } = require("../src/marketInvestorFlowService");
const { closePool } = require("../src/db");
collectMarketInvestorFlows({ backfill: process.argv.includes("--backfill"), onProgress: (progress) => console.log(JSON.stringify(progress)) })
  .then((result) => console.log(JSON.stringify(result)))
  .catch((error) => { console.error(`Market investor flow collection failed: ${error.message}`); process.exitCode = 1; })
  .finally(closePool);
