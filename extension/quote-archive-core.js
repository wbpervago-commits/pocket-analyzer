/* Durable quote archive core. Shared by the MV3 worker and Node tests. */
(function (root) {
  'use strict';
  function finite(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }
  function normalizeTimestamp(value, nowSeconds) {
    let stamp = Number(value);
    if (!finite(stamp)) return null;
    if (stamp > 1e12) stamp /= 1000;
    const now = finite(nowSeconds) ? Number(nowSeconds) : Date.now() / 1000;
    const aheadSeconds = stamp - now;
    if (aheadSeconds > 3600 && aheadSeconds <= 4 * 3600) {
      const offsetHours = Math.round(aheadSeconds / 3600);
      const offsetSeconds = offsetHours * 3600;
      if (offsetHours >= 1 && offsetHours <= 3 &&
          Math.abs(aheadSeconds - offsetSeconds) <= 300) {
        stamp -= offsetSeconds;
      }
    }
    return stamp;
  }
  function createInitialState(symbol) {
    return { symbol: String(symbol || ''), lastPrice: null, lastStamp: null, current: null };
  }
  function moveOf(price, previous) {
    if (!finite(previous)) return 0;
    return price > previous ? 1 : price < previous ? -1 : 0;
  }
  function newBar(symbol, second, price, previous) {
    const move = moveOf(price, previous);
    return {
      id: symbol + '|' + second, symbol, second,
      open: price, high: price, low: price, close: price,
      quotes: 1,
      upMoves: move > 0 ? 1 : 0,
      downMoves: move < 0 ? 1 : 0,
      flatMoves: move === 0 && finite(previous) ? 1 : 0
    };
  }
  function ingestQuote(previousState, symbol, stamp, price) {
    const name = String(symbol || '');
    const time = Number(stamp);
    const value = Number(price);
    if (!previousState || name !== String(previousState.symbol || '') || !name ||
        !finite(time) || time <= 0 || !finite(value) || value <= 0) {
      return { accepted: false, reason: 'invalid-quote', state: previousState, completed: null };
    }
    if (finite(previousState.lastStamp) && time < previousState.lastStamp) {
      return { accepted: false, reason: 'out-of-order-quote', state: previousState, completed: null };
    }
    const second = Math.floor(time);
    const previousPrice = finite(previousState.lastPrice) ? previousState.lastPrice : null;
    const next = {
      symbol: name,
      lastPrice: value,
      lastStamp: time,
      current: previousState.current ? Object.assign({}, previousState.current) : null
    };
    let completed = null;
    if (!next.current) {
      next.current = newBar(name, second, value, previousPrice);
    } else if (second < next.current.second) {
      return { accepted: false, reason: 'older-second', state: previousState, completed: null };
    } else if (second > next.current.second) {
      completed = next.current;
      next.current = newBar(name, second, value, previousPrice);
    } else {
      const bar = next.current;
      const move = moveOf(value, previousPrice);
      bar.high = Math.max(bar.high, value);
      bar.low = Math.min(bar.low, value);
      bar.close = value;
      bar.quotes++;
      if (move > 0) bar.upMoves++;
      else if (move < 0) bar.downMoves++;
      else if (finite(previousPrice)) bar.flatMoves++;
    }
    return { accepted: true, reason: 'accepted', state: next, completed };
  }
  const api = { normalizeTimestamp, createInitialState, ingestQuote };
  root.PocketQuoteArchiveCore = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
