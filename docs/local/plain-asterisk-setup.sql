-- OpDesk on plain Asterisk (no FreePBX / Issabel): one-time database preparation.
-- Run as a MySQL/MariaDB admin on the Asterisk server. Edit the table names to match yours.
--
-- 1. Point OpDesk at the Asterisk database for CDR data (no separate asteriskcdrdb):
--      backend/.env   ->   DB_CDR=asterisk      then restart the OpDesk service.
--
-- 2. OpDesk reads call records from tables named `cdr` and `cel`. If yours are named
--    differently (here: cdr_conf), expose them through views. Asterisk keeps writing to
--    the real table.

-- 3. OpDesk's call-history query also needs these FreePBX-style CDR columns. Add them to
--    the real table (MariaDB syntax; on MySQL, drop IF NOT EXISTS and skip existing columns).
ALTER TABLE asterisk.cdr_conf
  ADD COLUMN IF NOT EXISTS recordingfile VARCHAR(255) NOT NULL DEFAULT '',
  ADD COLUMN IF NOT EXISTS cnam          VARCHAR(80)  NOT NULL DEFAULT '';

-- 4. A view named cdr. `SELECT *` is expanded when the view is created, so recreate the
--    view whenever columns are added to the table.
CREATE OR REPLACE VIEW asterisk.cdr AS SELECT * FROM asterisk.cdr_conf;

-- 5. Only if you log CEL under another name (OpDesk reads `cel` for call outcomes):
-- CREATE OR REPLACE VIEW asterisk.cel AS SELECT * FROM asterisk.cel_conf;

-- 6. Extension names on the Extensions page come from ps_endpoints.callerid
--    ("Alice Smith" <1001>), then users.name, then ps_endpoints.description. Nothing to
--    create: set a caller ID with a name on each PJSIP endpoint.

-- Check:
--   SHOW COLUMNS FROM asterisk.cdr;   SHOW TABLES FROM asterisk LIKE 'c%';
