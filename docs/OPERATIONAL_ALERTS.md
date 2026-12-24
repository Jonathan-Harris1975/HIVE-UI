# Operational alerts in HIVE-UI

**Status:** Ready for production events  
**Last reviewed:** 22 June 2026

The Ops page reads the authenticated HIVE endpoint `GET /v1/system/ops-events`. The Operational activity panel brings latest MAST job receipts and stored operational alerts into one list. Explicit MAST scheduled-job failure alerts for a known job appear as inspectable nested evidence on its latest receipt, not another job card. A receipt does not expose the run key, so the UI does not conflate an older alert with the latest attempt. Unmatched alerts remain distinct, and successful receipts without alerts have a separate expandable history. Operators can delete one alert or clear the inbox after an explicit confirmation; HIVE-UI never receives the event-ingest token.

## Data flow

1. A provider watcher or runtime service sends a redacted event to HIVE.
2. HIVE validates the dedicated ingest token, redacts sensitive keys and stores the bounded event.
3. HIVE-UI obtains events through its existing server-side HIVE admin proxy.
4. Selecting a card opens the existing inspector with the event metadata and provider link.
5. Confirmed deletion calls HIVE's authenticated `DELETE /v1/system/ops-events` route. One alert can be removed by ID, or the operator can clear the inbox. Provider-side run and deployment records are unaffected.

A failed event fetch does not break the Ops dashboard. Repository health and workflows continue to load, while alert availability is explicitly unknown. Likewise, unavailable or stale scheduler evidence cannot hide stored alerts.

## Production acceptance

- Trigger a manual test event with a harmless summary.
- Confirm it appears only for an authenticated HIVE-UI session.
- Confirm no bearer token, provider credential or raw log is present.
- Confirm MAST is labelled `Background Worker` and uses the R2 heartbeat health contract.
- Confirm critical, warning and informational events are visually distinct and keyboard accessible.

## Required backend settings

HIVE must enable `OPS_EVENT_INGEST_ENABLED` and use a dedicated `OPS_EVENT_INGEST_TOKEN`. GitHub repositories use the matching token only through encrypted Actions secrets.
