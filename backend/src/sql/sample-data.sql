-- Select the same database name used by DB_NAME in backend/.env.
USE ai_calling_agent;

-- Replace +91XXXXXXXXXX with your own E.164 number before testing a real call.
-- This placeholder is intentionally invalid, so the API will reject it safely
-- until you replace it with a number you are authorized to call.
INSERT INTO leads (lead_id, name, mobile, course, source, status)
VALUES (
    'TEST-LEAD-001',
    'Sample Student',
    '+91XXXXXXXXXX',
    NULL,
    'manual_test',
    'new'
);

-- The API path uses lead_id (TEST-LEAD-001), not the auto-increment id.
SELECT id, lead_id, name, status
FROM leads
WHERE lead_id = 'TEST-LEAD-001';
