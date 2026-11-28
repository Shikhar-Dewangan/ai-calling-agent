
import { pool } from '../config/db.js';

export const saveEvent = async (data) => {
  const {
    call_log_id,
    call_sid,
    event_name,
    event_json
  } = data;

  const [result] = await pool.execute(
    `INSERT INTO ai_call_events
     (call_log_id, call_sid, event_name, event_json)
     VALUES (?, ?, ?, ?)`,
    [
      call_log_id || null,
      call_sid || null,
      event_name,
      event_json == null ? null : JSON.stringify(event_json)
    ]
  );

  return result.insertId;
};

export const getEventsByCall = async (callLogId) => {
  const [rows] = await pool.execute(
    `SELECT * FROM ai_call_events
     WHERE call_log_id = ?
     ORDER BY created_at ASC`,
    [callLogId]
  );

  return rows;
};
