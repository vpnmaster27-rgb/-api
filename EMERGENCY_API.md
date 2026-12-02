# Partner emergency-event intake

This deployment uses the `codex/emergency-intake` branch of the existing API
repository. Its root `server.js` is independent of `src/server.js` on `main`.
Do not change the existing dispatch service to this branch.

## Run

Requires Node.js 22 or newer. Copy `.env.example` to `.env`, populate the three
credentials, then run `npm ci`, `npm test`, and `npm start`.
Render: Node runtime, Singapore, build `npm ci`, start `npm start`.

`SUPABASE_SERVICE_ROLE_KEY` accepts an existing Supabase server-side secret key
(`sb_secret_...`) or a legacy service-role key. Never give this key to a partner.
The external caller receives only `PARTNER_API_KEY`.

## Contract

`POST /v1/emergency-tasks`, `Authorization: Bearer <PARTNER_API_KEY>`,
`Content-Type: application/json`:

```json
{
  "event_id": "partner-unique-event-id",
  "category": "POWER",
  "occurred_at": "2026-12-02T09:30:00+08:00",
  "location": "摩天大樓 14F",
  "severity": "YELLOW",
  "description": "現場狀況說明",
  "images": ["https://example.com/photo.jpg"]
}
```

Time must include a timezone. Severity is exactly `YELLOW` or `RED`.
Description and images default to an empty string and an empty array.
Image URLs are saved as supplied; this service does not download or host images.

- 201: `{ "task_id": "<uuid>" }`
- 400: missing/invalid fields or malformed JSON
- 401: missing/incorrect partner API key
- 409: duplicate event ID; no additional row or dispatch-hook invocation
- 413: JSON exceeds 1 MB
- 500: storage/server failure; error responses do not include credentials

`GET /health` returns `200` and `{ "status": "ok" }`.

The database insertion trigger now creates an `OPEN` emergency-module task in
the same transaction as accepting the event. Every authenticated employee can
see and claim unowned tasks. Supervisors can additionally assign tasks to present
staff. The dispatch API exposes authenticated `/api/emergencies` list, claim,
assignment, and status routes; a row lock prevents two employees claiming one task.
The asynchronous `triggerAutoDispatch(task)` verifies this initialization and logs
the created UUID. Restarting this intake service cannot lose a queued task.
The added schema and backfill live on the main backend branch in
`sql/external-emergency-dispatch.sql` and `sql/emergency-shared-claim.sql`. Apply
both migrations when recreating this setup in another database.

The database enforces event uniqueness and severity. RLS is enabled and public
client access is revoked. The Express server uses the server-side key.

Run `node test/live-curl.mjs <service-url>` for a curl-based live verification.
It leaves one clearly labelled integration-test event for database verification.
