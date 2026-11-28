
import { pool } from '../config/db.js';

export const createLead = async (leadData) => {
  const { lead_id, name, mobile, course, source } = leadData;

  const [result] = await pool.execute(
    `INSERT INTO leads (lead_id, name, mobile, course, source)
     VALUES (?, ?, ?, ?, ?)`,
    [lead_id, name || null, mobile, course || null, source || null]
  );

  return result;
};

export const getLeadById = async (leadId) => {
  const [rows] = await pool.execute(
    'SELECT * FROM leads WHERE lead_id = ? LIMIT 1',
    [leadId]
  );

  return rows[0] || null;
};

export const getPendingLeads = async (limit = 10) => {
  const [rows] = await pool.execute(
    `SELECT * FROM leads
     WHERE status = 'new'
     ORDER BY created_at ASC
     LIMIT ?`,
    [limit]
  );

  return rows;
};

export const claimLeadForCall = async (leadId) => {
  const [result] = await pool.execute(
    `UPDATE leads
     SET status = 'calling'
     WHERE lead_id = ?
     AND status = 'new'`,
    [leadId]
  );

  return result.affectedRows === 1;
};

export const updateLead = async (leadId, data) => {
  const allowedFields = [
    'name',
    'mobile',
    'course',
    'status',
    'last_call_sid',
    'last_call_status',
    'last_called_at',
    'followup_date',
    'callback_schedule_at',
    'remarks'
  ];

  const fields = Object.keys(data).filter(
    (field) => allowedFields.includes(field)
  );

  if (!fields.length) return null;

  const values = fields.map((field) => data[field]);
  const setClause = fields.map((field) => `${field} = ?`).join(', ');

  const [result] = await pool.execute(
    `UPDATE leads SET ${setClause} WHERE lead_id = ?`,
    [...values, leadId]
  );

  return result;
};
