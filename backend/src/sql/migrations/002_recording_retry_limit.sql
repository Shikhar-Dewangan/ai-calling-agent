ALTER TABLE ai_call_logs
    ADD COLUMN recording_transcript_attempts TINYINT UNSIGNED NOT NULL DEFAULT 0
    AFTER transcript_status;
