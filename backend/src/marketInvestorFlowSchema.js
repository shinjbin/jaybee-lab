module.exports = `
  CREATE TABLE IF NOT EXISTS market_investor_flow_daily (
    market TEXT NOT NULL CHECK (market IN ('KOSPI', 'KOSDAQ')),
    trade_date DATE NOT NULL,
    payload JSONB NOT NULL CHECK (jsonb_typeof(payload) = 'object'),
    source_updated_at TIMESTAMPTZ NOT NULL,
    collected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (market, trade_date)
  );
  ALTER TABLE market_investor_flow_daily ENABLE ROW LEVEL SECURITY;
  REVOKE ALL ON market_investor_flow_daily FROM PUBLIC;
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      REVOKE ALL ON market_investor_flow_daily FROM anon;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      REVOKE ALL ON market_investor_flow_daily FROM authenticated;
    END IF;
  END $$;
`;
