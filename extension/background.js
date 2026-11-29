importScripts('quote-archive-core.js');

'use strict';

const ANALYZER_URL = 'https://wbpervago-commits.github.io/pocket-analyzer/';
const ARCHIVE_DB = 'PocketAnalyzerQuoteBridgeArchive';
const ARCHIVE_VERSION = 1;
const SECONDS_STORE = 'seconds';
const STATE_STORE = 'state';
const RETENTION_SECONDS = 7 * 86400;
const BATCH_LIMIT = 1000;

let dbPromise = null;
let writeQueue = Promise.resolve();
let cachedAnalyzerTabs = [];
let lastTabsRefresh = 0;
let tabsRefreshPromise = null;
let lastPruneAt = 0;

function openArchiveDb() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    let request;
    try {
      request = indexedDB.open(ARCHIVE_DB, ARCHIVE_VERSION);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(SECONDS_STORE)) {
        const store = db.createObjectStore(SECONDS_STORE, { keyPath: 'id' });
        store.createIndex('bySymbolSecond', ['symbol', 'second'], { unique: true });
        store.createIndex('bySecond', 'second', { unique: false });
      }
      if (!db.objectStoreNames.contains(STATE_STORE)) {
        db.createObjectStore(STATE_STORE, { keyPath: 'symbol' });
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        try { db.close(); } catch (_) {}
        dbPromise = null;
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('archive-open-failed'));
    request.onblocked = () => reject(new Error('archive-open-blocked'));
  });
  return dbPromise;
}

function persistQuote(symbol, timestamp, price) {
  return openArchiveDb().then(db => new Promise((resolve, reject) => {
    let result = { accepted: false, saved: false, reason: 'not-processed' };
    let tx;
    try {
      tx = db.transaction([SECONDS_STORE, STATE_STORE], 'readwrite');
    } catch (error) {
      reject(error);
      return;
    }
    const seconds = tx.objectStore(SECONDS_STORE);
    const states = tx.objectStore(STATE_STORE);
    const request = states.get(symbol);
    request.onsuccess = () => {
      try {
        const oldState = request.result || PocketQuoteArchiveCore.createInitialState(symbol);
        const update = PocketQuoteArchiveCore.ingestQuote(oldState, symbol, timestamp, price);
        if (!update.accepted) {
          result = { accepted: false, saved: true, reason: update.reason };
          return;
        }
        if (update.completed) seconds.put(update.completed);
        states.put(update.state);
        result = {
          accepted: true,
          saved: true,
          reason: 'stored',
          completedSecond: update.completed ? update.completed.second : null
        };
      } catch (error) {
        try { tx.abort(); } catch (_) {}
      }
    };
    request.onerror = () => {
      try { tx.abort(); } catch (_) {}
    };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error || new Error('archive-write-failed'));
    tx.onabort = () => reject(tx.error || new Error('archive-write-aborted'));
  }));
}

function pruneArchive() {
  const now = Date.now();
  if (now - lastPruneAt < 3600000) return Promise.resolve();
  lastPruneAt = now;
  return openArchiveDb().then(db => new Promise(resolve => {
    try {
      const cutoff = Math.floor(now / 1000) - RETENTION_SECONDS;
      const tx = db.transaction(SECONDS_STORE, 'readwrite');
      const index = tx.objectStore(SECONDS_STORE).index('bySecond');
      const request = index.openCursor(IDBKeyRange.upperBound(cutoff));
      request.onsuccess = () => {
        const cursor = request.result;
        if (cursor) {
          cursor.delete();
          cursor.continue();
        }
      };
      tx.oncomplete = resolve;
      tx.onerror = resolve;
      tx.onabort = resolve;
    } catch (_) {
      resolve();
    }
  }));
}

function readArchiveBatch(symbol, afterSecond, requestedLimit) {
  const limit = Math.max(1, Math.min(BATCH_LIMIT, Math.floor(Number(requestedLimit) || BATCH_LIMIT)));
  const after = Number.isFinite(Number(afterSecond)) ? Math.floor(Number(afterSecond)) : 0;
  return openArchiveDb().then(db => new Promise((resolve, reject) => {
    const rows = [];
    let snapshot = null;
    let hasMore = false;
    let tx;
    try {
      tx = db.transaction([SECONDS_STORE, STATE_STORE], 'readonly');
      const index = tx.objectStore(SECONDS_STORE).index('bySymbolSecond');
      const range = IDBKeyRange.bound(
        [symbol, after + 1],
        [symbol, Number.MAX_SAFE_INTEGER]
      );
      const cursorRequest = index.openCursor(range, 'next');
      const stateRequest = tx.objectStore(STATE_STORE).get(symbol);

      cursorRequest.onsuccess = () => {
        const cursor = cursorRequest.result;
        if (!cursor) return;
        if (rows.length >= limit) {
          hasMore = true;
          return;
        }
        rows.push(cursor.value);
        cursor.continue();
      };
      stateRequest.onsuccess = () => {
        const state = stateRequest.result;
        if (state) {
          snapshot = {
            symbol: state.symbol,
            lastPrice: state.lastPrice,
            lastStamp: state.lastStamp,
            current: state.current
          };
        }
      };
      tx.oncomplete = () => resolve({
        ok: true,
        version: chrome.runtime.getManifest().version,
        symbol,
        records: rows,
        hasMore,
        snapshot
      });
      tx.onerror = () => reject(tx.error || new Error('archive-read-failed'));
      tx.onabort = () => reject(tx.error || new Error('archive-read-aborted'));
    } catch (error) {
      reject(error);
    }
  }));
}

function isPocketOptionSender(sender) {
  const url = sender && (sender.url || (sender.tab && sender.tab.url)) || '';
  if (!url) return true;
  try {
    const host = new URL(url).hostname;
    return host === 'pocketoption.com' || host.endsWith('.pocketoption.com') ||
      host.endsWith('.po.market') || host === 'po.market';
  } catch (_) {
    return false;
  }
}

function isAnalyzerSender(sender) {
  const url = sender && (sender.url || (sender.tab && sender.tab.url)) || '';
  try {
    return new URL(url).hostname === 'wbpervago-commits.github.io';
  } catch (_) {
    return false;
  }
}

function getAnalyzerTabs() {
  const now = Date.now();
  if (now - lastTabsRefresh < 1500 && !tabsRefreshPromise) {
    return Promise.resolve(cachedAnalyzerTabs);
  }
  if (tabsRefreshPromise) return tabsRefreshPromise;
  tabsRefreshPromise = new Promise(resolve => {
    chrome.tabs.query({ url: ANALYZER_URL + '*' }, tabs => {
      cachedAnalyzerTabs = (tabs || []).filter(tab => tab && tab.id != null).map(tab => tab.id);
      lastTabsRefresh = Date.now();
      tabsRefreshPromise = null;
      resolve(cachedAnalyzerTabs);
    });
  });
  return tabsRefreshPromise;
}

function sendToAnalyzer(message) {
  return getAnalyzerTabs().then(tabs => {
    for (const tabId of tabs) {
      try {
        const pending = chrome.tabs.sendMessage(tabId, message);
        if (pending && typeof pending.catch === 'function') pending.catch(() => {});
      } catch (_) {}
    }
  }).catch(() => {});
}

function forwardQuote(symbol, timestamp, price) {
  void sendToAnalyzer({
    type: 'POCKET_ANALYZER_QUOTE',
    quote: [symbol, timestamp, price]
  });
}

function notifyArchiveFailure(error) {
  void sendToAnalyzer({
    type: 'POCKET_ANALYZER_ARCHIVE_STATUS',
    durable: false,
    message: String(error && error.message || error || 'archive-write-failed')
  });
}

chrome.tabs.onCreated.addListener(() => { lastTabsRefresh = 0; });
chrome.tabs.onRemoved.addListener(() => { lastTabsRefresh = 0; });
chrome.tabs.onUpdated.addListener(() => { lastTabsRefresh = 0; });

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message && message.type === 'POCKET_ANALYZER_QUOTE' && Array.isArray(message.quote)) {
    if (!isPocketOptionSender(sender)) {
      sendResponse({ ok: false, reason: 'sender-not-allowed' });
      return false;
    }

    const symbol = message.quote[0];
    const rawTimestamp = message.quote[1];
    const price = message.quote[2];
    if (typeof symbol !== 'string' || !symbol ||
        typeof rawTimestamp !== 'number' || typeof price !== 'number' ||
        !Number.isFinite(rawTimestamp) || !Number.isFinite(price) || price <= 0) {
      sendResponse({ ok: false, reason: 'invalid-quote' });
      return false;
    }

    const timestamp = PocketQuoteArchiveCore.normalizeTimestamp(rawTimestamp);
    if (!Number.isFinite(timestamp) || timestamp <= 0) {
      sendResponse({ ok: false, reason: 'invalid-timestamp' });
      return false;
    }

    const task = writeQueue.then(() => persistQuote(symbol, timestamp, price));
    writeQueue = task.catch(() => {});
    task.then(result => {
      if (result.accepted) forwardQuote(symbol, timestamp, price);
      if (!result.saved) notifyArchiveFailure(result.reason);
      if (typeof sendResponse === 'function') {
        sendResponse({ ok: !!result.saved, accepted: !!result.accepted, reason: result.reason });
      }
      void pruneArchive();
    }).catch(error => {
      // Keep the live display working, but clearly mark that the durable copy failed.
      forwardQuote(symbol, timestamp, price);
      notifyArchiveFailure(error);
      if (typeof sendResponse === 'function') {
        sendResponse({ ok: false, accepted: false, reason: String(error && error.message || error) });
      }
    });
    return true;
  }

  if (message && message.type === 'POCKET_ANALYZER_ARCHIVE_READ') {
    if (!isAnalyzerSender(sender)) {
      sendResponse({ ok: false, reason: 'sender-not-allowed' });
      return false;
    }
    const symbol = String(message.symbol || '');
    if (!/^[A-Z]{6}_otc$/i.test(symbol)) {
      sendResponse({ ok: false, reason: 'invalid-symbol' });
      return false;
    }
    readArchiveBatch(symbol, message.afterSecond, message.limit)
      .then(sendResponse)
      .catch(error => sendResponse({
        ok: false,
        reason: String(error && error.message || error)
      }));
    return true;
  }
  return false;
});
