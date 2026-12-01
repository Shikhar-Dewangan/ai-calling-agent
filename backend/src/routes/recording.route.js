import express from "express";
import { getCallBySid, updateCallById } from "../models/call.model.js";

const router = express.Router();

router.post("/recording", async (req, res) => {
  const payload = {
    ...(req.query || {}),
    ...(req.body && typeof req.body === "object" ? req.body : {})
  };

  const callSid = payload.CallSid || payload.call_sid;
  const recordingUrl =
    payload.RecordingUrl || payload.RecordingURL || payload.recording_url;

  if (!callSid || !recordingUrl) {
    console.error("Recording callback missing fields:", Object.keys(payload));
    return res.status(400).json({ error: "CallSid or RecordingUrl is missing" });
  }

  try {
    const url = new URL(recordingUrl);
    if (url.protocol !== "https:" || url.username || url.password) {
      return res.status(400).json({ error: "Invalid recording URL" });
    }

    const call = await getCallBySid(callSid);
    if (!call) {
      console.error("No call row found for CallSid:", callSid);
      return res.status(404).json({ error: "Call not found for CallSid" });
    }

    await updateCallById(call.id, { recording_url: url.toString() });
    console.log("Recording URL saved:", { callId: call.id, host: url.hostname });

    return res.sendStatus(200);
  } catch (error) {
    console.error("Exotel recording callback failed:", error.message);
    return res.status(500).json({ error: "Could not save recording URL" });
  }
});

export default router;