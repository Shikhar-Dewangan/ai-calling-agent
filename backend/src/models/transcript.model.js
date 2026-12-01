import { pool } from "../config/db.js";

export const saveTranscript = async (data) => {
  const {
    call_log_id,
    turn_id,
    realtime_item_id,
    event_id,
    speaker,
    transcript_text,
    language_code,
    start_ms,
    end_ms,
    is_final = true,
    transcript_source = "realtime"
  } = data;

  const [result] = await pool.execute(
    `INSERT INTO ai_call_transcripts
     (call_log_id, turn_id, realtime_item_id, event_id,
      speaker, transcript_text, language_code,
      start_ms, end_ms, is_final, transcript_source)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      call_log_id,
      turn_id || null,
      realtime_item_id || null,
      event_id || null,
      speaker,
      transcript_text,
      language_code || null,
      start_ms ?? null,
      end_ms ?? null,
      is_final,
      transcript_source
    ]
  );

  return result.insertId;
};

export const getTranscriptByCall = async (callLogId) => {
  const [rows] = await pool.execute(
    `SELECT * FROM ai_call_transcripts
     WHERE call_log_id = ?
     ORDER BY transcript_source ASC, COALESCE(start_ms, id) ASC, id ASC`,
    [callLogId]
  );

  return rows;
};

export const getFinalTranscripts = async (callLogId) => {
  const [rows] = await pool.execute(
    `SELECT * FROM ai_call_transcripts
     WHERE call_log_id = ? AND is_final = TRUE
     ORDER BY transcript_source ASC, COALESCE(start_ms, id) ASC, id ASC`,
    [callLogId]
  );

  return rows;
};

export const getTranscriptsBySource = async (
  callLogId,
  source = "realtime"
) => {
  const [rows] = await pool.execute(
    `SELECT * FROM ai_call_transcripts
     WHERE call_log_id = ? AND transcript_source = ?
     ORDER BY id ASC`,
    [callLogId, source]
  );
  return rows;
};
