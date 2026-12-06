-- 025_notifications_content_columns.sql
-- Production's notifications table was created by db.js initDb with
-- (id, user_id, type, payload, read_at, created_at). The code (lib/notify.js, crons,
-- admin, payments, PAC supervision) writes title / body / link, so every
-- notification INSERT failed with "column does not exist" (caught and only logged):
-- the bell stayed empty and GET /api/notifications returned 500.
-- Read state stays in read_at (already indexed); the code now derives `read` from it.
-- Nullable on purpose: existing rows have no title.
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS title TEXT;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS body  TEXT;
ALTER TABLE notifications ADD COLUMN IF NOT EXISTS link  TEXT;
