import { pool } from "../config/db.js";

const CALL_FIELDS = [
  "call_sid",
  "stream_sid",
  "status",
  "call_state",
  "duration",
  "talk_time",
  "recording_url",
  "lead_outcome",
  "detected_language",
  "transcript_status",
  "transcript_text",
  "summary",
  "remarks",
  "course",
  "followup_date",
  "callback_schedule_at",
  "counsellor_requested",
  "counsellor_transfer_status",
  "request_json",
  "response_json",
  "call_details_json"
];
const CALL_JSON_FIELDS = new Set([
  "request_json",
  "response_json",
  "call_details_json"
]);
const LEAD_FIELDS = [
  "name",
  "mobile",
  "course",
  "status",
  "last_call_sid",
  "last_call_status",
  "last_called_at",
  "followup_date",
  "callback_schedule_at",
  "remarks"
];

const updateRow = async (connection, table, key, id, data, allowedFields) => {
  const fields = Object.keys(data).filter((field) =>
    allowedFields.includes(field)
  );
  if (!fields.length) return null;
  const values = fields.map((field) => {
    const value = data[field];
    return CALL_JSON_FIELDS.has(field) &&
      value != null &&
      typeof value === "object"
      ? JSON.stringify(value)
      : value;
  });
  const assignments = fields.map((field) => `\`${field}\` = ?`).join(", ");
  const [result] = await connection.execute(
    `UPDATE \`${table}\` SET ${assignments} WHERE \`${key}\` = ?`,
    [...values, id]
  );
  return result;
};

export const createCall = async (callData) => {
  const {
    call_sid,
    stream_sid,
    lead_id,
    mobile,
    direction = "outbound",
    status = "initiated",
    course
  } = callData;

  const [result] = await pool.execute(
    `INSERT INTO ai_call_logs
     (call_sid, stream_sid, lead_id, mobile, direction, status, course)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      call_sid || null,
      stream_sid || null,
      lead_id || null,
      mobile,
      direction,
      status,
      course || null
    ]
  );

  return result.insertId;
};

export const getCallBySid = async (callSid) => {
  const [rows] = await pool.execute(
    "SELECT * FROM ai_call_logs WHERE call_sid = ? LIMIT 1",
    [callSid]
  );

  return rows[0] || null;
};

export const getCallByStreamSid = async (streamSid) => {
  const [rows] = await pool.execute(
    "SELECT * FROM ai_call_logs WHERE stream_sid = ? LIMIT 1",
    [streamSid]
  );

  return rows[0] || null;
};

export const getCallById = async (id) => {
  const [rows] = await pool.execute(
    "SELECT * FROM ai_call_logs WHERE id = ? LIMIT 1",
    [id]
  );

  return rows[0] || null;
};

export const updateCall = async (callSid, data) => {
  return updateRow(
    pool,
    "ai_call_logs",
    "call_sid",
    callSid,
    data,
    CALL_FIELDS
  );
};

export const getCallsByLead = async (leadId) => {
  const [rows] = await pool.execute(
    `SELECT * FROM ai_call_logs
     WHERE lead_id = ?
     ORDER BY created_at DESC`,
    [leadId]
  );

  return rows;
};

export const updateCallById = async (callId, data) => {
  return updateRow(pool, "ai_call_logs", "id", callId, data, CALL_FIELDS);
};

export const updateRealtimeTranscriptText = async (callId, transcriptText) => {
  // Recording transcription is the authoritative final transcript when available.
  await pool.execute(
    `UPDATE ai_call_logs SET transcript_text = ?
     WHERE id = ? AND transcript_status <> 'completed'`,
    [transcriptText, callId]
  );
};

export const saveCallOutcomeAndLead = async ({
  callId,
  leadId,
  callData,
  leadData
}) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await updateRow(
      connection,
      "ai_call_logs",
      "id",
      callId,
      callData,
      CALL_FIELDS
    );
    await updateRow(
      connection,
      "leads",
      "lead_id",
      leadId,
      leadData,
      LEAD_FIELDS
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};

export const claimRecordingTranscript = async (callId) => {
  const [result] = await pool.execute(
    `UPDATE ai_call_logs
     SET transcript_status = 'recording_processing',
         recording_transcript_attempts = recording_transcript_attempts + 1
     WHERE id = ? AND recording_url IS NOT NULL
       AND recording_transcript_attempts < 3
       AND (transcript_status IN ('pending', 'recording_failed')
         OR (transcript_status = 'recording_processing'
             AND updated_at < DATE_SUB(NOW(), INTERVAL 15 MINUTE)))`,
    [callId]
  );
  return result.affectedRows === 1;
};

export const resetFailedRecordingTranscript = async (callId) => {
  const [result] = await pool.execute(
    `UPDATE ai_call_logs SET recording_transcript_attempts = 0
     WHERE id = ? AND transcript_status = 'recording_failed'`,
    [callId]
  );
  return result.affectedRows === 1;
};

export const getCallsPendingRecordingTranscript = async (limit = 20) => {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 20));
  const [rows] = await pool.execute(
    `SELECT id, call_sid, recording_url
     FROM ai_call_logs
     WHERE recording_url IS NOT NULL
       AND recording_transcript_attempts < 3
       AND (transcript_status IN ('pending', 'recording_failed')
         OR (transcript_status = 'recording_processing'
             AND updated_at < DATE_SUB(NOW(), INTERVAL 15 MINUTE)))
     ORDER BY updated_at ASC LIMIT ?`,
    [safeLimit]
  );
  return rows;
};

export const replaceRecordingTranscripts = async (callId, segments) => {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute(
      `DELETE FROM ai_call_transcripts WHERE call_log_id = ? AND transcript_source = 'recording'`,
      [callId]
    );
    for (const segment of segments) {
      await connection.execute(
        `INSERT INTO ai_call_transcripts
         (call_log_id, turn_id, realtime_item_id, event_id, speaker,
          transcript_text, language_code, start_ms, end_ms, is_final, transcript_source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, TRUE, 'recording')`,
        [
          callId,
          segment.turn_id || null,
          segment.realtime_item_id || null,
          segment.event_id || null,
          segment.speaker,
          segment.transcript_text,
          segment.language_code || null,
          segment.start_ms,
          segment.end_ms
        ]
      );
    }
    const combinedText = segments
      .map(
        ({ speaker, transcript_text }) =>
          `${speaker === "assistant" ? "Assistant" : speaker === "student" ? "Student" : speaker === "system" ? "Call transcript" : "Unidentified speaker"}: ${transcript_text}`
      )
      .join("\n");
    await connection.execute(
      `UPDATE ai_call_logs SET transcript_status = 'completed', transcript_text = ? WHERE id = ?`,
      [combinedText, callId]
    );
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
};
