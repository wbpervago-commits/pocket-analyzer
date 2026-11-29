/* Backfills bars persisted by Quote Bridge 1.0.3 after analyzer-tab stalls. */
(function () {
  'use strict';

  const MARKER = 'POCKET_ANALYZER_QUOTE_BRIDGE';
  const LIMIT = 1000;
  const MAX_PAGES = 700;
  const RETENTION_SECONDS = 7 * 86400;
  const CHECKPOINT_PREFIX = 'pocketAnalyzerBridgeArchiveCheckpoint:v1:';
  const pending = new Map();
  let sequence = 0;
  let syncing = false;
  let retryAfter = 0;
  let lastVersion = null;

  function statusNode() {
    let node = document.getElementById('bridgeArchiveStatus');
    if (node) return node;
    const anchor = document.getElementById('microCaptureStatus');
    if (!anchor) return null;
    node = document.createElement('p');
    node.id = 'bridgeArchiveStatus';
    node.className = 'sub';
    node.style.margin = '5px 0 0';
    node.textContent = 'Резерв расширения: проверка…';
    anchor.insertAdjacentElement('afterend', node);
    return node;
  }

  function setStatus(message, good) {
    const node = statusNode();
    if (!node) return;
    node.textContent = message;
    node.style.color = good ? '#20c997' : '#f4c15d';
  }

  function requestBatch(symbol, afterSecond) {
    const requestId = 'archive-' + Date.now() + '-' + (++sequence);
    return new Promise(resolve => {
      const timeout = setTimeout(() => {
        pending.delete(requestId);
        resolve(null);
      }, 10000);
      pending.set(requestId, result => {
        clearTimeout(timeout);
        pending.delete(requestId);
        resolve(result);
      });
      window.postMessage({
        source: MARKER,
        kind: 'archive-sync-request',
        requestId,
        symbol,
        afterSecond,
        limit: LIMIT
      }, location.origin);
    });
  }

  function rebuildLiveState(rows) {
    try {
      if (typeof impulseLiveState === 'undefined' || !window.PocketImpulseStrategy) return;
      impulseLiveState = window.PocketImpulseStrategy.createLiveState();
      for (const bar of rows.slice(-180)) {
        window.PocketImpulseStrategy.processLiveBar(impulseLiveState, bar);
      }
      if (typeof renderImpulseLive === 'function') renderImpulseLive();
    } catch (_) {
      // The persisted archive remains authoritative even if live-state replay fails.
    }
  }

  async function syncArchive() {
    if (syncing || Date.now() < retryAfter) return;
    if (typeof pair === 'undefined' || typeof microCapture === 'undefined') return;
    syncing = true;
    const symbol = pair.value;
    let totalImported = 0;
    let version = lastVersion || '1.0.3';
    try {
      const localLatest = await microCapture.readLatestSecond(symbol);
      let storedCheckpoint = null;
      try {
        storedCheckpoint = Number(localStorage.getItem(CHECKPOINT_PREFIX + symbol));
      } catch (_) {}
      let afterSecond = Number.isFinite(storedCheckpoint) && storedCheckpoint > 0
        ? storedCheckpoint
        : (Number(localLatest) || 0);
      afterSecond = Math.max(afterSecond, Math.floor(Date.now() / 1000) - RETENTION_SECONDS);
      let page = 0;
      let snapshot = null;

      while (page < MAX_PAGES) {
        const response = await requestBatch(symbol, afterSecond);
        if (!response || !response.result || !response.result.ok) {
          const reason = response && response.result && response.result.reason;
          throw new Error(reason || 'bridge-timeout-or-version-old');
        }
        const result = response.result;
        version = result.version || version;
        const rows = Array.isArray(result.records) ? result.records : [];

        if (rows.length) {
          const imported = await microCapture.importBars(rows);
          if (!imported) throw new Error('page-archive-write-failed');
          totalImported += imported;
          for (const row of rows) {
            if (Number(row.second) > afterSecond) afterSecond = Number(row.second);
          }
          // Checkpoint advances only after the page IndexedDB transaction succeeded.
          try { localStorage.setItem(CHECKPOINT_PREFIX + symbol, String(afterSecond)); } catch (_) {}
        }
        if (result.snapshot) snapshot = result.snapshot;
        if (!result.hasMore || !rows.length) break;
        page++;
      }

      if (snapshot) microCapture.restoreSnapshot(snapshot);

      const archive = window.PocketImpulseStrategy.normalizeBars(
        await microCapture.readLastHours(symbol, 24)
      );
      if (typeof loadImpulseArchive === 'function') await loadImpulseArchive();
      if (totalImported > 0 ||
          (typeof impulseLiveState !== 'undefined' && !impulseLiveState.lastSecond)) {
        rebuildLiveState(archive);
      }

      lastVersion = version;
      retryAfter = Date.now() + 30000;
      setStatus(
        'Резерв расширения активен · Quote Bridge ' + version +
        ' · восстановлено секундных баров: ' + totalImported.toLocaleString('ru-RU') +
        ' · синхронизация каждые 30 с',
        true
      );
    } catch (error) {
      retryAfter = Date.now() + 120000;
      const message = String(error && error.message || error);
      setStatus(
        'Резерв расширения не подключён · ' +
        (message.includes('timeout') || message.includes('version-old')
          ? 'нужен Quote Bridge 1.0.3; текущая запись страницы продолжает работать'
          : 'ошибка синхронизации: ' + message),
        false
      );
    } finally {
      syncing = false;
    }
  }

  window.addEventListener('message', event => {
    if (event.source !== window || event.origin !== location.origin ||
        event.data?.source !== MARKER) return;

    if (event.data.kind === 'archive-batch') {
      const callback = pending.get(String(event.data.requestId || ''));
      if (callback) callback(event.data);
    } else if (event.data.kind === 'archive-status' && event.data.durable === false) {
      setStatus('Ошибка резервной записи расширения: ' + String(event.data.message || 'неизвестная ошибка'), false);
    } else if (event.data.kind === 'bridge-status' && event.data.status === 'analyzer-extension-ready') {
      lastVersion = String(event.data.version || 'unknown');
      if (lastVersion !== '1.0.3') {
        setStatus('Установлен Quote Bridge ' + lastVersion + ' · для защиты от зависаний требуется версия 1.0.3', false);
      } else {
        setStatus('Quote Bridge 1.0.3 подключён · проверяем резервный архив…', true);
      }
    }
  });

  function scheduleSync() {
    void syncArchive();
  }

  if (typeof pair !== 'undefined' && pair) {
    pair.addEventListener('change', () => {
      retryAfter = 0;
      setTimeout(scheduleSync, 500);
    });
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') scheduleSync();
  });
  window.addEventListener('focus', scheduleSync);
  setTimeout(scheduleSync, 1200);
  setInterval(scheduleSync, 30000);
})();