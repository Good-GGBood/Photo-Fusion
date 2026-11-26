-- Entries belong to the EXISTING analysis_jobs task and its lease/cursor.
-- These tables do not claim work or execute another queue.
CREATE TABLE IF NOT EXISTS analysis_plans (
 job_id INTEGER PRIMARY KEY REFERENCES analysis_jobs(id),
 total INTEGER NOT NULL DEFAULT 0 CHECK(total>=0),
 error_count INTEGER NOT NULL DEFAULT 0 CHECK(error_count>=0),
 ready INTEGER NOT NULL DEFAULT 1 CHECK(ready IN (0,1)),
 high_id INTEGER,
 scan_id INTEGER NOT NULL DEFAULT 0,
 origin TEXT
);
CREATE TABLE IF NOT EXISTS analysis_plan_items (
 job_id INTEGER NOT NULL REFERENCES analysis_jobs(id),
 position INTEGER NOT NULL CHECK(position>=0),
 source_key TEXT,
 payload TEXT NOT NULL,
 PRIMARY KEY(job_id,position)
);
CREATE INDEX IF NOT EXISTS analysis_plan_source ON analysis_plan_items(job_id,source_key);
CREATE TABLE IF NOT EXISTS analysis_plan_errors (
 job_id INTEGER NOT NULL REFERENCES analysis_jobs(id),
 position INTEGER NOT NULL CHECK(position>=0),
 source_key TEXT,
 payload TEXT NOT NULL,
 PRIMARY KEY(job_id,position)
);
CREATE INDEX IF NOT EXISTS analysis_plan_error_source ON analysis_plan_errors(job_id,source_key);
CREATE TRIGGER IF NOT EXISTS analysis_job_plan_cleanup AFTER DELETE ON analysis_jobs
BEGIN
 DELETE FROM analysis_plan_items WHERE job_id=OLD.id;
 DELETE FROM analysis_plan_errors WHERE job_id=OLD.id;
 DELETE FROM analysis_plans WHERE job_id=OLD.id;
END;
-- Cache legacy/non-semantic totals once, rather than decoding payload in wire().
CREATE TRIGGER IF NOT EXISTS analysis_payload_count_insert AFTER INSERT ON analysis_jobs
BEGIN
 UPDATE analysis_jobs SET payload_count=CASE WHEN json_valid(NEW.payload)
   THEN COALESCE(json_array_length(NEW.payload),0) ELSE 0 END WHERE id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS analysis_payload_count_update AFTER UPDATE OF payload ON analysis_jobs
WHEN OLD.payload IS NOT NEW.payload
BEGIN
 UPDATE analysis_jobs SET payload_count=CASE WHEN json_valid(NEW.payload)
   THEN COALESCE(json_array_length(NEW.payload),0) ELSE 0 END WHERE id=NEW.id;
END;
CREATE INDEX IF NOT EXISTS analysis_missing_payload_count ON analysis_jobs(id) WHERE payload_count IS NULL;
UPDATE analysis_jobs SET payload_count=CASE WHEN json_valid(payload)
 THEN COALESCE(json_array_length(payload),0) ELSE 0 END WHERE payload_count IS NULL;
-- Preserve legacy error JSON byte-for-byte; cache only its count. -1 records
-- corrupt/non-array history so readers can show a diagnostic without losing it.
CREATE TRIGGER IF NOT EXISTS analysis_error_count_insert AFTER INSERT ON analysis_jobs
BEGIN
 UPDATE analysis_jobs SET legacy_error_count=CASE WHEN json_valid(NEW.errors)
 THEN CASE WHEN json_type(NEW.errors)='array' THEN json_array_length(NEW.errors) ELSE -1 END ELSE -1 END WHERE id=NEW.id;
END;
CREATE TRIGGER IF NOT EXISTS analysis_error_count_update AFTER UPDATE OF errors ON analysis_jobs
WHEN OLD.errors IS NOT NEW.errors
BEGIN
 UPDATE analysis_jobs SET legacy_error_count=CASE WHEN json_valid(NEW.errors)
 THEN CASE WHEN json_type(NEW.errors)='array' THEN json_array_length(NEW.errors) ELSE -1 END ELSE -1 END WHERE id=NEW.id;
END;
CREATE INDEX IF NOT EXISTS analysis_missing_error_count ON analysis_jobs(id) WHERE legacy_error_count IS NULL;
UPDATE analysis_jobs SET legacy_error_count=CASE WHEN json_valid(errors)
 THEN CASE WHEN json_type(errors)='array' THEN json_array_length(errors) ELSE -1 END ELSE -1 END WHERE legacy_error_count IS NULL;
CREATE INDEX IF NOT EXISTS analysis_job_library_order ON analysis_jobs(library,id DESC);
-- Scheduling seeks only active semantic tasks, including after wrapping its
-- durable round-robin cursor; completed history must not be walked per turn.
CREATE INDEX IF NOT EXISTS analysis_semantic_active_id ON analysis_jobs(id)
 WHERE kind='semantic' AND cancel=0 AND state IN ('pending','running');
