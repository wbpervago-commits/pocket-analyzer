'use strict';

const assert = require('node:assert/strict');
const strategy = require('../impulse-strategy.js');

function bar(second) {
  const close = 1.100000 + second * 0.000002;
  return {
    id: 'EURUSD_otc|' + second,
    symbol: 'EURUSD_otc',
    second,
    open: close,
    high: close,
    low: close,
    close,
    quotes: 1,
    upMoves: second === 1 ? 0 : 1,
    downMoves: 0,
    flatMoves: 0
  };
}

const LIVE_RULES = Object.freeze({ entryDelaySeconds: 5, expirySeconds: 90 });

function feed(state, second) {
  return strategy.processLiveBar(state, bar(second), LIVE_RULES);
}

assert.equal(strategy.defaults.entryDelaySeconds, 5);
assert.equal(strategy.defaults.expirySeconds, 90);

const sample = Array.from({ length: 20 }, (_, i) => bar(i + 1));
const signal = strategy.evaluateSignal(sample);
assert.equal(signal.direction, 'UP');
assert.equal(signal.signalSecond, 20);
assert.equal(signal.entrySecond, 25);
assert.equal(signal.expirySecond, 115);

// The strategy timing is immutable across every public calculation path.
// Explicit 40s/60s overrides must never produce a shorter or longer trade.
assert.deepEqual(strategy.fixedTradeTiming, {
  entryDelaySeconds: 5,
  expirySeconds: 90
});
for (const requestedExpiry of [40, 60, 120, 300]) {
  const overridden = strategy.evaluateSignal(sample, {
    entryDelaySeconds: 0,
    expirySeconds: requestedExpiry
  });
  assert.equal(overridden.entrySecond - overridden.signalSecond, 5);
  assert.equal(overridden.expirySecond - overridden.entrySecond, 90);
}

const backtestRows = Array.from({ length: 320 }, (_, i) => bar(i + 1));
for (const requestedExpiry of [40, 60]) {
  const backtest = strategy.backtest(backtestRows, {
    entryDelaySeconds: 0,
    expirySeconds: requestedExpiry
  });
  assert.ok(backtest.tradesLog.length > 0);
  for (const trade of backtest.tradesLog) {
    assert.equal(trade.entrySecond - trade.signalSecond, 5);
    assert.equal(trade.expirySecond - trade.entrySecond, 90);
  }
}

for (const requestedExpiry of [40, 60]) {
  const liveOverrideState = strategy.createLiveState();
  let signalEvent = null;
  let entryEvent = null;
  for (let second = 1; second <= 25; second++) {
    const liveResult = strategy.processLiveBar(liveOverrideState, bar(second), {
      entryDelaySeconds: 0,
      expirySeconds: requestedExpiry
    });
    signalEvent ||= liveResult.events.find(event => event.type === 'signal') || null;
    entryEvent ||= liveResult.events.find(event => event.type === 'entry') || null;
  }
  assert.ok(signalEvent, 'live signal must be emitted for requested expiry ' + requestedExpiry);
  assert.ok(entryEvent, 'live entry must be emitted for requested expiry ' + requestedExpiry);
  assert.equal(entryEvent.trade.expirySecond - entryEvent.trade.entrySecond, 90);
  assert.equal(liveOverrideState.active.expirySecond - liveOverrideState.active.entrySecond, 90);
}

// Establish a trade, enter at +5 seconds, then cross the +60-second point.
// A quote gap must not erase the open trade or its expiry lock.
const state = strategy.createLiveState();
let result;
for (let second = 1; second <= 50; second++) {
  result = feed(state, second);
  if (second === 20) {
    assert.ok(result.events.some(event => event.type === 'signal'));
    assert.equal(state.active.phase, 'waiting-entry');
  }
  if (second === 25) {
    assert.ok(result.events.some(event => event.type === 'entry'));
    assert.equal(state.active.phase, 'open');
  }
}
assert.equal(state.active.expirySecond, 115);
assert.equal(state.lastExpirySecond, 115);

// Skip second 51 to simulate a bridge/quote interruption.
result = feed(state, 52);
assert.ok(result.events.some(event => event.type === 'gap'));
assert.equal(state.active.phase, 'open');
assert.equal(state.lastExpirySecond, 115);

// At second 85, exactly 60 seconds after entry, the first trade must remain open
// and no opposite/new signal may be emitted.
for (let second = 53; second <= 85; second++) {
  result = feed(state, second);
  assert.equal(state.active.phase, 'open');
  assert.equal(state.active.expirySecond, 115);
  assert.equal(state.lastExpirySecond, 115);
  assert.equal(result.events.some(event => event.type === 'signal'), false);
  assert.equal(result.events.some(event => event.type === 'entry'), false);
}

// It settles only at the scheduled 90-second expiry after entry.
for (let second = 86; second <= 115; second++) {
  result = feed(state, second);
  if (second < 115) {
    assert.equal(state.active.phase, 'open');
    assert.equal(result.events.some(event => event.type === 'signal'), false);
  } else {
    assert.ok(result.events.some(event => event.type === 'settled'));
    assert.equal(state.active, null);
  }
}

// The next eligible bar is after the locked expiry second, not at +60 seconds.
result = feed(state, 116);
assert.ok(result.events.some(event => event.type === 'signal'));
assert.equal(state.active.entrySecond, 121);
assert.equal(state.active.expirySecond, 211);

console.log('Trend-20 live strategy tests passed');
