const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createMarketInvestorFlowScheduler, dueJobs } = require('../src/marketInvestorFlowScheduler');
const at = (date, time) => new Date(`${date}T${time}:00+09:00`);
const day = (date, open = '09:00', close = '15:30') => ({ date, integrated: { regularMarket: {
  startTime: at(date, open).toISOString(), endTime: at(date, close).toISOString(),
} } });
const calendar = (date = '2026-11-27', previous = '2026-11-26', session = day(date)) => ({
  today: session, previousBusinessDay: day(previous), nextBusinessDay: day('2026-11-30'),
});
function harness({ initial = at('2026-11-27', '09:00'), getCalendar, collect: customCollect, state = new Map() } = {}) {
  let clock = initial;
  const requests = [];
  const calendars = [];
  // Previous-day completion is persisted already, as on a normally operating worker.
  if (!state.has('2026-11-26')) state.set('2026-11-26', ['KOSPI', 'KOSDAQ'].map((market) => ({ market,
    source_updated_at: at('2026-11-26', '20:00'), collected_at: initial })));
  const options = { enabled: () => true, now: () => clock,
    fetchCalendar: async (date) => { calendars.push(date); return getCalendar ? getCalendar(date) : calendar(date); },
    readState: async (date) => state.get(date) || [],
    collect: async ({ endDate }) => {
      requests.push({ date: endDate, at: new Date(clock) });
      if (customCollect) return customCollect({ date: endDate, now: clock, state });
      state.set(endDate, ['KOSPI', 'KOSDAQ'].map((market) => ({ market, collected_at: new Date(clock), source_updated_at: new Date(clock) })));
      return { saved: true };
    },
  };
  return { options, state, requests, calendars, scheduler: createMarketInvestorFlowScheduler(options),
    setTime: (date, time) => { clock = at(date, time); } };
}

test('regular trading collects at opening and ten-minute boundaries, not every scheduler tick', async () => {
  const h = harness();
  await h.scheduler.tick();
  h.setTime('2026-11-27', '09:09'); await h.scheduler.tick();
  assert.equal(h.requests.length, 1);
  h.setTime('2026-11-27', '09:10'); await h.scheduler.tick();
  assert.equal(h.requests.length, 2);
  assert.equal(h.requests[1].date, '2026-11-27');
  const restarted = createMarketInvestorFlowScheduler(h.options);
  await restarted.tick();
  assert.equal(h.requests.length, 2, 'restart consults saved timestamps and avoids duplicate checkpoint');
});

test('calendar holidays skip intraday data calls and delayed sessions use the actual open/close', async () => {
  const h = harness({ getCalendar: (date) => calendar(date, '2026-11-26', { date, integrated: null }) });
  await h.scheduler.tick();
  assert.equal(h.requests.length, 0);
  const delayed = calendar('2026-11-27', '2026-11-26', day('2026-11-27', '10:00', '16:30'));
  assert.equal(dueJobs(delayed, at('2026-11-27', '09:30')).some((job) => job.phase === 'intraday'), false);
  assert.equal(dueJobs(delayed, at('2026-11-27', '10:00')).at(-1).phase, 'intraday');
  assert.equal(dueJobs(delayed, at('2026-11-27', '16:40')).at(-1).phase, 'after-close');
  assert.equal(dueJobs(delayed, at('2026-11-27', '21:10')).at(-1).phase, 'end-of-day');
});

test('post-close, evening and end-of-day checkpoints resave values and survive restart', async () => {
  const h = harness({ initial: at('2026-11-27', '15:30') });
  await h.scheduler.tick(); assert.equal(h.requests.length, 0);
  for (const [time, phase] of [['15:40', 'after-close'], ['18:10', 'evening'], ['20:10', 'end-of-day']]) {
    h.setTime('2026-11-27', time);
    const result = await h.scheduler.tick();
    assert.equal(result.jobs[0].phase, phase);
    assert.equal(result.jobs[0].complete, true);
  }
  const restarted = createMarketInvestorFlowScheduler(h.options);
  await restarted.tick();
  assert.equal(h.requests.length, 3);
});

test('stale, missing or partial target-date responses retry every ten minutes without being finalized', async () => {
  const h = harness({ initial: at('2026-11-27', '20:10'), collect: async ({ date, now, state }) => {
    // KOSPI is post-close, KOSDAQ still has a provisional pre-close record.
    state.set(date, [
      { market: 'KOSPI', collected_at: now, source_updated_at: now },
      { market: 'KOSDAQ', collected_at: now, source_updated_at: at(date, '15:20') },
    ]);
    return {};
  } });
  assert.equal((await h.scheduler.tick()).jobs[0].complete, false);
  h.setTime('2026-11-27', '20:11'); await h.scheduler.tick();
  assert.equal(h.requests.length, 1);
  h.setTime('2026-11-27', '20:20'); await h.scheduler.tick();
  assert.equal(h.requests.length, 2);
  const missing = harness({ collect: async () => ({}) });
  assert.equal((await missing.scheduler.tick()).jobs[0].complete, false);
  missing.setTime('2026-11-27', '09:01'); await missing.scheduler.tick();
  assert.equal(missing.requests.length, 1);
});

test('failed collections retain retry eligibility and do not loop inside a ten-minute slot', async () => {
  const h = harness({ collect: async () => { throw new Error('429 rate-limit'); } });
  assert.match((await h.scheduler.tick()).jobs[0].error, /429/);
  h.setTime('2026-11-27', '09:01'); await h.scheduler.tick();
  assert.equal(h.requests.length, 1);
  h.setTime('2026-11-27', '09:10'); await h.scheduler.tick();
  assert.equal(h.requests.length, 2);
});

test('next trading morning revisits the prior trading date, including over a weekend', async () => {
  const h = harness({ initial: at('2026-11-30', '08:30'), getCalendar: (date) => calendar(date, '2026-11-27') });
  const result = await h.scheduler.tick();
  assert.equal(result.jobs[0].tradeDate, '2026-11-27');
  assert.equal(result.jobs[0].phase, 'next-day-correction');
  assert.equal(result.jobs[0].complete, true);
  assert.equal(h.requests.length, 1);
  await createMarketInvestorFlowScheduler(h.options).tick();
  assert.equal(h.requests.length, 1);
});

test('holiday startup recovers a missed prior-day close without inventing holiday data', async () => {
  const h = harness({ initial: at('2026-11-29', '12:00'), getCalendar: (date) => calendar(date, '2026-11-27', { date, integrated: null }) });
  const result = await h.scheduler.tick();
  assert.equal(result.jobs[0].tradeDate, '2026-11-27');
  assert.equal(result.jobs[0].phase, 'end-of-day');
  assert.equal(h.requests.some((request) => request.date === '2026-11-29'), false);
});

test('calendar outages fail closed with backoff; stale/invalid calendar times are rejected', async () => {
  const h = harness({ getCalendar: () => { throw new Error('calendar outage'); } });
  await assert.rejects(h.scheduler.tick(), /calendar outage/);
  assert.equal(h.requests.length, 0);
  assert.equal((await h.scheduler.tick()).reason, 'calendar-retry-backoff');
  assert.equal(h.calendars.length, 1);
  h.setTime('2026-11-27', '09:10'); await assert.rejects(h.scheduler.tick(), /calendar outage/);
  assert.equal(h.calendars.length, 2);
  assert.throws(() => dueJobs(calendar('2026-11-26'), at('2026-11-27', '09:00')), /Stale/);
  assert.throws(() => dueJobs(calendar('2026-11-27', '2026-11-26', day('2026-11-27', '15:30', '09:00')), at('2026-11-27', '09:00')), /Invalid regular/);
});

test('overlapping ticks do not start concurrent collections; disabled config makes no requests', async () => {
  let release;
  const h = harness({ collect: () => new Promise((resolve) => { release = resolve; }) });
  const active = h.scheduler.tick();
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  assert.equal((await h.scheduler.tick()).reason, 'collection-running');
  release({}); await active;
  const disabled = createMarketInvestorFlowScheduler({ ...h.options, enabled: () => false });
  assert.equal((await disabled.tick()).reason, 'collection-disabled');
  assert.equal(h.requests.length, 1);
});
