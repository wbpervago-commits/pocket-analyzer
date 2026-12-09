/* Pocket Analyzer: Trend-20 / 2 / 55.
 * Research-only paper signals. No order placement.
 * Uses completed one-second quote bars; gaps are never bridged.
 */
(function (root) {
  'use strict';

  const DEFAULTS = Object.freeze({
    windowSeconds: 20,
    minAbsPriceChange: 0.00002,
    minDirectionalShare: 0.55,
    minDirectionalImbalance: 2,
    maxFlatShare: 0.30,
    entryDelaySeconds: 5,
    expirySeconds: 90,
    payout: 0.90
  });

  // Trade timing is part of the Trend-20 / 2 / 55 model definition.
  // Caller overrides may tune signal filters, but can never alter trade duration.
  const FIXED_TRADE_TIMING = Object.freeze({
    entryDelaySeconds: 5,
    expirySeconds: 90
  });

  function resolveOptions(overrides = {}) {
    return Object.assign({}, DEFAULTS, overrides, FIXED_TRADE_TIMING);
  }

  function finite(value) {
    return typeof value === 'number' && Number.isFinite(value);
  }

  function normalizeBars(input) {
    if (!Array.isArray(input)) return [];
    const bySecond = new Map();
    for (const raw of input) {
      if (!raw || typeof raw !== 'object') continue;
      const second = Math.floor(Number(raw.second));
      const close = Number(raw.close);
      const upMoves = Number(raw.upMoves);
      const downMoves = Number(raw.downMoves);
      const flatMoves = Number(raw.flatMoves);
      if (!Number.isFinite(second) || second <= 0 || !finite(close) || close <= 0) continue;
      if (![upMoves, downMoves, flatMoves].every(v => Number.isInteger(v) && v >= 0)) continue;
      bySecond.set(second, {
        id: raw.id || null, symbol: String(raw.symbol || ''), second,
        open: Number(raw.open), high: Number(raw.high), low: Number(raw.low),
        close, quotes: Number(raw.quotes) || 0, upMoves, downMoves, flatMoves
      });
    }
    return [...bySecond.values()].sort((a, b) => a.second - b.second);
  }

  function evaluateNormalizedWindow(rows, options) {
    const required = Math.max(2, Math.floor(Number(options.windowSeconds)) || 20);
    if (!Array.isArray(rows) || rows.length < required) return { direction: 'NONE', reason: 'insufficient-window' };
    const window = rows.slice(-required);
    for (let i = 1; i < window.length; i++) {
      if (window[i].second !== window[i - 1].second + 1) {
        return { direction: 'NONE', reason: 'gap-in-window' };
      }
    }

    const first = window[0].close;
    const last = window[window.length - 1].close;
    const priceChange = last - first;
    if (Math.abs(priceChange) < Number(options.minAbsPriceChange)) {
      return { direction: 'NONE', reason: 'price-change-below-minimum' };
    }
    const direction = priceChange > 0 ? 'UP' : 'DOWN';
    let directionalChanges = 0;
    for (let i = 1; i < window.length; i++) {
      const delta = window[i].close - window[i - 1].close;
      if ((direction === 'UP' && delta > 0) || (direction === 'DOWN' && delta < 0)) directionalChanges++;
    }
    const changeCount = window.length - 1;
    const directionalShare = changeCount ? directionalChanges / changeCount : 0;
    const up = window.reduce((sum, row) => sum + row.upMoves, 0);
    const down = window.reduce((sum, row) => sum + row.downMoves, 0);
    const flat = window.reduce((sum, row) => sum + row.flatMoves, 0);
    const total = up + down + flat;
    const imbalance = up - down;
    const signedImbalance = direction === 'UP' ? imbalance : -imbalance;
    const flatShare = total > 0 ? flat / total : 1;
    const common = {
      signalSecond: window[window.length - 1].second,
      direction, priceChange, directionalChanges, changeCount, directionalShare,
      upMoves: up, downMoves: down, flatMoves: flat, totalMoves: total,
      imbalance, signedImbalance, flatShare, windowSeconds: required
    };

    if (directionalShare < Number(options.minDirectionalShare)) {
      return Object.assign({}, common, { direction: 'NONE', reason: 'directional-share-below-limit' });
    }
    if (signedImbalance < Number(options.minDirectionalImbalance)) {
      return Object.assign({}, common, { direction: 'NONE', reason: 'imbalance-does-not-confirm-direction' });
    }
    if (flatShare > Number(options.maxFlatShare)) {
      return Object.assign({}, common, { direction: 'NONE', reason: 'flat-share-above-limit' });
    }

    return Object.assign({}, common, {
      reason: 'trend-confirmed',
      entrySecond: common.signalSecond + Number(options.entryDelaySeconds),
      expirySecond: common.signalSecond + Number(options.entryDelaySeconds) + Number(options.expirySeconds)
    });
  }

  function evaluateSignal(input, overrides = {}) {
    return evaluateNormalizedWindow(normalizeBars(input), resolveOptions(overrides));
  }

  function splitFragments(rows) {
    const fragments = [];
    let current = [];
    for (const row of rows) {
      if (current.length && row.second !== current[current.length - 1].second + 1) {
        fragments.push(current); current = [];
      }
      current.push(row);
    }
    if (current.length) fragments.push(current);
    return fragments;
  }

  function backtest(input, overrides = {}) {
    const options = resolveOptions(overrides);
    const rows = normalizeBars(input);
    const fragments = splitFragments(rows);
    const trades = [];
    let coverageSeconds = 0;
    fragments.forEach((fragment, fragmentIndex) => {
      coverageSeconds += fragment.length;
      let lastExpirySecond = -Infinity;
      const lastSignalIndex = fragment.length - Number(options.entryDelaySeconds) - Number(options.expirySeconds) - 1;
      for (let i = Number(options.windowSeconds) - 1; i <= lastSignalIndex; i++) {
        const signalSecond = fragment[i].second;
        if (signalSecond <= lastExpirySecond) continue;
        const signal = evaluateNormalizedWindow(fragment.slice(i - Number(options.windowSeconds) + 1, i + 1), options);
        if (signal.direction === 'NONE') continue;
        const entryIndex = i + Number(options.entryDelaySeconds);
        const expiryIndex = entryIndex + Number(options.expirySeconds);
        if (expiryIndex >= fragment.length) continue;
        const entryPrice = fragment[entryIndex].close;
        const expiryPrice = fragment[expiryIndex].close;
        const delta = expiryPrice - entryPrice;
        const outcome = Math.abs(delta) < 1e-12 ? 'tie' :
          (((signal.direction === 'UP' && delta > 0) || (signal.direction === 'DOWN' && delta < 0)) ? 'win' : 'loss');
        trades.push({
          fragment: fragmentIndex, signalSecond, entrySecond: fragment[entryIndex].second,
          expirySecond: fragment[expiryIndex].second, direction: signal.direction,
          priceChange: signal.priceChange, directionalShare: signal.directionalShare,
          signedImbalance: signal.signedImbalance, flatShare: signal.flatShare,
          entryPrice, expiryPrice, outcome
        });
        lastExpirySecond = fragment[expiryIndex].second;
      }
    });

    const wins = trades.filter(row => row.outcome === 'win').length;
    const losses = trades.filter(row => row.outcome === 'loss').length;
    const ties = trades.filter(row => row.outcome === 'tie').length;
    const decisive = wins + losses;
    const streakCounts = { 2: 0, 3: 0, 4: 0, 5: 0 };
    let maxLossStreak = 0, run = 0, priorFragment = null;
    const finishRun = () => {
      if (!run) return;
      maxLossStreak = Math.max(maxLossStreak, run);
      for (const level of [2, 3, 4, 5]) if (run >= level) streakCounts[level]++;
      run = 0;
    };
    for (const trade of trades) {
      if (priorFragment !== null && trade.fragment !== priorFragment) finishRun();
      priorFragment = trade.fragment;
      if (trade.outcome === 'loss') run++; else finishRun();
    }
    finishRun();
    const hours = coverageSeconds / 3600;
    const count = trades.length;
    return {
      strategy: 'Trend-20/2/55', options, records: rows.length,
      fragments: fragments.length, coverageSeconds, coverageHours: hours,
      trades: count, wins, losses, ties, winRate: decisive ? wins / decisive : null,
      tradesPerHour: hours > 0 ? count / hours : null,
      winsPerHour: hours > 0 ? wins / hours : null,
      maxLossStreak, streakCounts,
      ev: count ? (wins * Number(options.payout) - losses) / count : null,
      tradesLog: trades
    };
  }

  function createLiveState() {
    return { bars: [], lastSecond: null, active: null, lastExpirySecond: -Infinity, lastResult: null, sessionTrades: [] };
  }

  function processLiveBar(state, input, overrides = {}) {
    const options = resolveOptions(overrides);
    const row = normalizeBars([input])[0];
    const events = [];
    if (!state || !row) return { events, reason: 'invalid-bar' };
    if (state.lastSecond !== null && row.second <= state.lastSecond) return { events, reason: 'duplicate-or-out-of-order' };
    if (state.lastSecond !== null && row.second !== state.lastSecond + 1) {
      // A data gap invalidates the rolling signal window, but it must NOT
      // erase an already scheduled paper trade or its no-overlap lock.
      events.push({
        type: 'gap', from: state.lastSecond, to: row.second,
        activePhase: state.active ? state.active.phase : null,
        protectedUntil: Number.isFinite(state.lastExpirySecond) ? state.lastExpirySecond : null
      });
      state.bars = [];
    }
    state.lastSecond = row.second;
    state.bars.push(row);
    if (state.bars.length > 120) state.bars.shift();

    if (state.active && state.active.phase === 'waiting-entry') {
      if (row.second === state.active.entrySecond) {
        state.active.entryPrice = row.close; state.active.phase = 'open';
        events.push({ type: 'entry', trade: Object.assign({}, state.active) });
      } else if (row.second > state.active.entrySecond) {
        events.push({ type: 'cancelled', reason: 'entry-second-missed' }); state.active = null;
      }
    }
    if (state.active && state.active.phase === 'open') {
      if (row.second === state.active.expirySecond) {
        const delta = row.close - state.active.entryPrice;
        const outcome = Math.abs(delta) < 1e-12 ? 'tie' :
          (((state.active.direction === 'UP' && delta > 0) || (state.active.direction === 'DOWN' && delta < 0)) ? 'win' : 'loss');
        const completed = Object.assign({}, state.active, { expiryPrice: row.close, outcome, status: 'settled' });
        state.sessionTrades.push(completed);
        if (state.sessionTrades.length > 500) state.sessionTrades.shift();
        state.lastResult = completed; state.active = null;
        events.push({ type: 'settled', trade: completed });
      } else if (row.second > state.active.expirySecond) {
        // The exact expiry quote was missed: do not settle using a later quote.
        // Keep this as an unknown/void result and retain the expiry lock.
        const voided = Object.assign({}, state.active, {
          outcome: 'unknown', status: 'voided', voidReason: 'expiry-second-missed'
        });
        state.lastResult = voided;
        state.sessionTrades.push(voided);
        if (state.sessionTrades.length > 500) state.sessionTrades.shift();
        events.push({ type: 'voided', reason: 'expiry-second-missed', trade: voided });
        state.active = null;
      }
    }
    if (!state.active && row.second > state.lastExpirySecond) {
      const signal = evaluateNormalizedWindow(state.bars, options);
      if (signal.direction !== 'NONE') {
        state.active = Object.assign({}, signal, { phase: 'waiting-entry', status: 'pending' });
        state.lastExpirySecond = signal.expirySecond;
        events.push({ type: 'signal', trade: Object.assign({}, state.active) });
      }
    }
    return { events, active: state.active, lastResult: state.lastResult, lastSecond: state.lastSecond };
  }

  root.PocketImpulseStrategy = {
    defaults: DEFAULTS, fixedTradeTiming: FIXED_TRADE_TIMING, normalizeBars, evaluateSignal, backtest,
    createLiveState, processLiveBar
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.PocketImpulseStrategy;
})(typeof window !== 'undefined' ? window : globalThis);
