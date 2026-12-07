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
    upMoves: second === 0 ? 0 : 1,
    downMoves: 0,
    flatMoves: 0
  };
}

function feed(state, second) {
  return strategy.processLiveBar(state, bar(second));
}

assert.equal(strategy.defaults.entryDelaySeconds, 5);
assert.equal(strategy.defaults.expirySeconds, 90);

const sample = Array.from({ length: 20 }, (_, second) => bar(second));
const signal = strategy.evaluateSignal(sample);
assert.equal(signal.direction, 'UP');
assert.equal(signal.signalSecond, 19);
assert.equal(signal.entrySecond, 24);
assert.equal(signal.expirySecond, 114);

// Establish a trade, enter at +5 seconds, then cross the +60-second point.
// A quote gap must not erase the open trade or its expiry lock.
const state = strategy.createLiveState();
let result;
for (let second = 0; second <= 50; second++) {
  result = feed(state, second);
  if (second === 19) {
    assert.ok(result.events.some(event => event.type === 'signal'));
    assert.equal(state.active.phase, 'waiting-entry');
  }
  if (second === 24) {
    assert.ok(result.events.some(event => event.type === 'entry'));
    assert.equal(state.active.phase, 'open');
  }
}
assert.equal(state.active.expirySecond, 114);
assert.equal(state.lastExpirySecond, 114);

// Skip second 51 to simulate a bridge/quote interruption.
result = feed(state, 52);
assert.ok(result.events.some(event => event.type === 'gap'));
assert.equal(state.active.phase, 'open');
assert.equal(state.lastExpirySecond, 114);

// At second 84, exactly 60 seconds after entry, the first trade must remain open
// and no opposite/new signal may be emitted.
for (let second = 53; second <= 84; second++) {
  result = feed(state, second);
  assert.equal(state.active.phase, 'open');
  assert.equal(state.active.expirySecond, 114);
  assert.equal(state.lastExpirySecond, 114);
  assert.equal(result.events.some(event => event.type === 'signal'), false);
  assert.equal(result.events.some(event => event.type === 'entry'), false);
}

// It settles only at the scheduled 90-second expiry after entry.
for (let second = 85; second <= 114; second++) {
  result = feed(state, second);
  if (second < 114) {
    assert.equal(state.active.phase, 'open');
    assert.equal(result.events.some(event => event.type === 'signal'), false);
  } else {
    assert.ok(result.events.some(event => event.type === 'settled'));
    assert.equal(state.active, null);
  }
}

// The next eligible bar is after the locked expiry second, not at +60 seconds.
result = feed(state, 115);
assert.ok(result.events.some(event => event.type === 'signal'));
assert.equal(state.active.entrySecond, 120);
assert.equal(state.active.expirySecond, 210);

console.log('Trend-20 live strategy tests passed');
