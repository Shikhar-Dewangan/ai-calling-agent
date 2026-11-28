-- Run once against existing databases before deploying recording transcription.
ALTER TABLE ai_call_transcripts
    ADD COLUMN transcript_source ENUM('realtime', 'recording')
    NOT NULL DEFAULT 'realtime' AFTER is_final;

CREATE INDEX idx_transcript_call_source_time
    ON ai_call_transcripts (call_log_id, transcript_source, start_ms);
