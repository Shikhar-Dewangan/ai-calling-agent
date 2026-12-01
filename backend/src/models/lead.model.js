import { pool } from "../config/db.js";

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
    "SELECT * FROM leads WHERE lead_id = ? LIMIT 1",
    [leadId]
  );

  return rows[0] || null;
};

export const getLeadByMobile = async (mobile) => {
  const [rows] = await pool.execute(
    `SELECT * FROM leads WHERE mobile = ? ORDER BY updated_at DESC LIMIT 1`,
    [mobile]
  );

  return rows[0] || null;
};

export const getOrCreateInboundLead = async ({ callSid, mobile }) => {
  const existingLead = await getLeadByMobile(mobile);
  if (existingLead) return existingLead;

  // Keep unknown inbound callers in the existing lead/call lifecycle without
  // requiring a separate inbound-calls schema.
  const leadId = `inbound-${String(callSid).slice(0, 90)}`;
  try {
    await createLead({
      lead_id: leadId,
      mobile,
      source: "inbound_call"
    });
  } catch (error) {
    // A repeated Exotel start event may race with another socket for this call.
    if (error.code !== "ER_DUP_ENTRY") throw error;
  }

  return (await getLeadById(leadId)) || (await getLeadByMobile(mobile));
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

  const fields = Object.keys(data).filter((field) =>
    allowedFields.includes(field)
  );

  if (!fields.length) return null;

  const values = fields.map((field) => data[field]);
  const setClause = fields.map((field) => `${field} = ?`).join(", ");

  const [result] = await pool.execute(
    `UPDATE leads SET ${setClause} WHERE lead_id = ?`,
    [...values, leadId]
  );

  return result;
};
