const assert = require('node:assert/strict');
const core = require('../quote-archive-core.js');

function close(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) < 1e-12, message);
}

let state = core.createInitialState('EURUSD_otc');
let result = core.ingestQuote(state, 'EURUSD_otc', 1700000000.1, 1.1000);
assert.equal(result.accepted, true);
state = result.state;

result = core.ingestQuote(state, 'EURUSD_otc', 1700000000.4, 1.1002);
assert.equal(result.accepted, true);
state = result.state;

result = core.ingestQuote(state, 'EURUSD_otc', 1700000001.1, 1.1001);
assert.equal(result.accepted, true);
assert.equal(result.completed.second, 1700000000);
assert.equal(result.completed.quotes, 2);
assert.equal(result.completed.upMoves, 1);
assert.equal(result.completed.downMoves, 0);
assert.equal(result.completed.flatMoves, 0);
close(result.completed.close, 1.1002, 'close of completed second');
state = result.state;

const beforeOutOfOrder = state;
result = core.ingestQuote(state, 'EURUSD_otc', 1700000000.9, 1.2000);
assert.equal(result.accepted, false);
assert.equal(result.reason, 'out-of-order-quote');
assert.equal(result.state, beforeOutOfOrder);

result = core.ingestQuote(state, 'EURUSD_otc', 1700000004.2, 1.1003);
assert.equal(result.accepted, true);
assert.equal(result.completed.second, 1700000001);
assert.equal(result.state.current.second, 1700000004);
assert.equal(result.state.current.upMoves, 1);
state = result.state;

const normalizedMs = core.normalizeTimestamp(1700000005000, 1700000005);
assert.equal(normalizedMs, 1700000005);
console.log('Quote Bridge archive core tests passed.');
