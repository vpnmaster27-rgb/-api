# App repair synchronization

Apply `sql/repair-tasks.sql` with the existing PostgreSQL admin connection before deploying. The table has RLS enabled, no public Data API grants, and is separate from maintenance work orders. No existing tasks are deleted or moved.

All `/api/repairs` endpoints require the current App bearer session. Lists contain the account's tasks; supervisors can fetch all tasks. The App's four status categories still show only the assignee's tasks. Ordinary accounts can create only for themselves. Supervisors can create for any existing staff member. All current staff belong to the same building; no additional building model is introduced.

New cases and status changes are persisted to PostgreSQL before the App reports success. Status and transfer writes require the assignee account and the current revision; stale requests are rejected. A completed case cannot be changed or transferred. A transfer may target any other staff member, including supervisors, and returns the case to `todo` (待接取), following maintenance handoffs. Existing photos, description, notes and assignment history remain. Prior processing time is closed as a handoff, not falsely counted as completion; the recipient starts a new interval on acceptance. Waiting-for-material pauses remain excluded from completed durations.

The upgraded App imports existing local repair cases once when their owner (or a supervisor on that device) next goes online. IDs are idempotent: subsequent imports never overwrite an existing case or reclaim a transferred case. Unsynchronized files remain on their original devices until they connect; installing the new APK on another device does not import files from the old device.

The App caches repairs per account. Offline startup and viewing use the cache without HTTP calls. Create/status/transfer require network connectivity and a valid session. Foreground repair lists refresh every 30 seconds and when returning to the App or reconnecting; homepage snapshots refresh every 60 seconds. Emergency tasks remain local.

Run `node scripts/repair-sync-test.mjs` to exercise the API locally with temporary sessions and tasks. Set `REPAIR_TEST_BASE` to the Render URL to exercise deployment. The script uses existing staff identities, never reads their passwords, and deletes its temporary sessions, cases and timing records in `finally`.
