
import express from "express";

import {
  dispatchPendingCalls,
  initiateOutboundCall,
  transcribeCallRecording
} from "../controllers/call.controller.js";

import requireInternalAuth from "../middlewares/internal-auth.middleware.js";

const router = express.Router();

// Initiate outbound call for a lead
router.post(
  "/leads/:leadId",
  requireInternalAuth,
  initiateOutboundCall
);

router.post(
  "/dispatch-pending",
  requireInternalAuth,
  dispatchPendingCalls
);

router.post(
  "/:callId/transcribe-recording",
  requireInternalAuth,
  transcribeCallRecording
);

export default router;
