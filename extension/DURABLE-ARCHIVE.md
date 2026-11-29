# Quote Bridge 1.0.3 — durable local archive

## Purpose

This version separates quote persistence from the Pocket Analyzer page. The Pocket Option content script sends quote updates to the extension service worker. The worker stores completed one-second bars and its aggregation checkpoint in extension IndexedDB before forwarding each quote to the analyzer tab.

If the analyzer tab is frozen, closed, or reloaded while the Pocket Option tab and browser remain active, the extension continues collecting. On recovery, bridge-archive-sync.js asks the extension for completed bars newer than the analyzer's local checkpoint and imports them into the page archive.

## Storage

- Extension database: PocketAnalyzerQuoteBridgeArchive
- Completed bars store: seconds
- Current aggregation checkpoint store: state
- Retention: 7 days
- Analyzer page archive: remains PocketAnalyzerMicrostructure, also 7 days
- Archive reads are paged in batches of up to 1,000 seconds.
- The worker writes the checkpoint and any just-completed bar in one IndexedDB transaction.
- WebSocket message decoding is serialized to preserve source order.
- A failed page-archive write no longer truncates its in-memory retry queue at 10,000 rows.

## What this protects

- Analyzer page rendering / JavaScript hangs, provided the Pocket Option tab and Chrome extension service worker continue receiving messages.
- Analyzer page reloads and accidental tab closures.
- Temporary page-side IndexedDB write errors, with retry rather than silent truncation.
- Short disconnects between the analyzer page and extension archive; the page catches up after it responds again.

## What this cannot protect

- Computer shutdown, sleep, browser shutdown, or a full Chrome process freeze.
- Loss of internet or loss of the Pocket Option websocket feed. No new quote can be collected while the source feed is unavailable.
- Quotes that Pocket Option never delivered to the browser.
- Gaps in source timestamps. Missing seconds are left as gaps; no synthetic records are created.

The extension archive is a local backup on the same computer, not an off-device backup. A future remote backup can be added separately.

## Manual validation checklist

1. Install/reload Quote Bridge 1.0.3.
2. Keep Pocket Option open and receiving quotes.
3. Confirm the analyzer status says "Резерв расширения активен".
4. Leave Pocket Option open, then freeze/reload/close only the Pocket Analyzer tab for 1–2 minutes.
5. Reopen Pocket Analyzer. The status should report recovered completed one-second bars.
6. Export the microtick archive. Compare its latest timestamps with the time when the analyzer tab was paused.
7. Confirm no artificial seconds were inserted across a source gap.

The extension update is independent of the model rules. Impulse-30/45-27 parameters are unchanged.
