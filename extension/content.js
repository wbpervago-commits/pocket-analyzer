(() => {
  const MARKER = "POCKET_ANALYZER_QUOTE_BRIDGE";
  const analyzerHost = "wbpervago-commits.github.io";
  const isAnalyzer = location.hostname === analyzerHost;
  const runtimeAvailable = () => {
    try { return !!(globalThis.chrome && chrome.runtime && chrome.runtime.id); }
    catch (_) { return false; }
  };
  const safeSendMessage = message => {
    if (!runtimeAvailable()) return;
    try {
      const pending = chrome.runtime.sendMessage(message);
      if (pending && typeof pending.catch === "function") pending.catch(() => {});
    } catch (_) {}
  };

  if (!runtimeAvailable()) return;
  if (isAnalyzer) {
    chrome.runtime.onMessage.addListener(message => {
      if (message?.type === "POCKET_ANALYZER_QUOTE") {
        window.postMessage({
          source: MARKER,
          kind: "quote",
          quote: message.quote
        }, location.origin);
      } else if (message?.type === "POCKET_ANALYZER_ARCHIVE_STATUS") {
        window.postMessage({
          source: MARKER,
          kind: "archive-status",
          durable: !!message.durable,
          message: String(message.message || "")
        }, location.origin);
      }
    });

    window.addEventListener("message", event => {
      if (event.source !== window || event.origin !== location.origin ||
          event.data?.source !== MARKER || event.data.kind !== "archive-sync-request") return;

      const request = {
        type: "POCKET_ANALYZER_ARCHIVE_READ",
        symbol: String(event.data.symbol || ""),
        afterSecond: Number(event.data.afterSecond) || 0,
        limit: Number(event.data.limit) || 1000
      };
      const requestId = String(event.data.requestId || "");
      try {
        chrome.runtime.sendMessage(request).then(result => {
          window.postMessage({
            source: MARKER,
            kind: "archive-batch",
            requestId,
            result: result || { ok: false, reason: "empty-response" }
          }, location.origin);
        }).catch(error => {
          window.postMessage({
            source: MARKER,
            kind: "archive-batch",
            requestId,
            result: { ok: false, reason: String(error && error.message || error) }
          }, location.origin);
        });
      } catch (error) {
        window.postMessage({
          source: MARKER,
          kind: "archive-batch",
          requestId,
          result: { ok: false, reason: String(error && error.message || error) }
        }, location.origin);
      }
    });

    let version = "unknown";
    try { version = chrome.runtime.getManifest().version; } catch (_) {}
    window.postMessage({
      source: MARKER,
      kind: "bridge-status",
      status: "analyzer-extension-ready",
      version
    }, location.origin);
    return;
  }

  window.addEventListener("message", event => {
    if (event.source !== window || event.data?.source !== MARKER) return;
    if (event.data.kind === "quote" && Array.isArray(event.data.quote)) {
      safeSendMessage({
        type: "POCKET_ANALYZER_QUOTE",
        quote: event.data.quote
      });
    }
  });
})();