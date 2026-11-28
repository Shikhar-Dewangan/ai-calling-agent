import crypto from "node:crypto";
import {
    getCallBySid,
    getCallById,
    updateCallById,
    saveCallOutcomeAndLead
} from "../models/call.model.js";
import { getLeadById } from "../models/lead.model.js";
import { saveEvent } from "../models/event.model.js";
import { getCallDetails } from "../services/exotel.service.js";
import { generateRecordingTranscript } from "../services/recording-transcription.service.js";

const timingSafeTokenEquals = (provided, expected) => {
    if (typeof provided !== "string" || typeof expected !== "string") return false;
    const providedBuffer = Buffer.from(provided);
    const expectedBuffer = Buffer.from(expected);
    return providedBuffer.length === expectedBuffer.length &&
        crypto.timingSafeEqual(providedBuffer, expectedBuffer);
};

const findCallWithRetry = async (callSid) => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
        const call = await getCallBySid(callSid);
        if (call) return call;
        await new Promise((resolve) => setTimeout(resolve, 300));
    }
    return null;
};

const recoverRecordingUrl = async (callId, callSid) => {
    for (let attempt = 0; attempt < 6; attempt += 1) {
        const detail = await getCallDetails(callSid).catch(() => null);
        if (detail?.RecordingUrl) {
            await updateCallById(callId, { recording_url: detail.RecordingUrl });
            return detail.RecordingUrl;
        }
        await new Promise((resolve) => setTimeout(resolve, 10000));
    }
    return null;
};

const processRecording = async (callId, callSid, hasRecordingUrl) => {
    try {
        const recordingUrl = hasRecordingUrl || await recoverRecordingUrl(callId, callSid);
        if (!recordingUrl) {
            await updateCallById(callId, { transcript_status: "recording_failed" });
            return;
        }
        await generateRecordingTranscript(callId);
    } catch (error) {
        console.error(`Recording transcription failed for call ${callId}:`, error.message);
    }
};

export const handleExotelStatusCallback = async (req, res) => {
    if (!timingSafeTokenEquals(req.query.token, process.env.EXOTEL_STATUS_CALLBACK_TOKEN)) {
        return res.status(401).send("Unauthorized");
    }

    const payload = req.body || {};
    const callSid = payload.CallSid || payload.call_sid;
    const status = String(payload.Status || payload.status || "").toLowerCase();
    const eventType = String(payload.EventType || payload.event_type || "").toLowerCase();
    if (typeof callSid !== "string" || !callSid.trim()) {
        return res.status(400).send("CallSid is required");
    }

    try {
        const call = await findCallWithRetry(callSid);
        if (!call) return res.status(404).send("Call not found");

        const terminalStatuses = new Set(["completed", "failed", "busy", "no-answer"]);
        const duration = Number(payload.ConversationDuration ?? payload.Duration);
        const callData = {
            ...(status ? { status } : {}),
            ...(eventType ? { call_state: eventType === "terminal" ? status || "completed" : eventType } : {}),
            ...(Number.isFinite(duration) && duration >= 0 ? { duration, talk_time: duration } : {}),
            ...(typeof payload.RecordingUrl === "string" && payload.RecordingUrl ? { recording_url: payload.RecordingUrl } : {})
        };

        if (terminalStatuses.has(status)) {
            const finalCall = await getCallById(call.id);
            const lead = finalCall?.lead_id ? await getLeadById(finalCall.lead_id) : null;
            if (lead) {
                const failedToConnect = ["failed", "busy", "no-answer"].includes(status);
                // A completed call can arrive here even if the voice WebSocket
                // closed before its stop/finalize handler ran. Release only a
                // still-claimed lead with no saved outcome; preserve a real
                // interested/not-interested/callback outcome.
                const incompleteCall = status === "completed" &&
                    !finalCall.lead_outcome && lead.status === "calling";
                await saveCallOutcomeAndLead({
                    callId: call.id,
                    leadId: lead.lead_id,
                    callData,
                    leadData: failedToConnect
                        ? { status: "new", last_call_status: status }
                        : incompleteCall
                            ? { status: "new", last_call_status: "conversation_incomplete" }
                        : { last_call_status: status }
                });
            } else {
                await updateCallById(call.id, callData);
            }
        } else if (Object.keys(callData).length) {
            await updateCallById(call.id, callData);
        }

        await saveEvent({
            call_log_id: call.id,
            call_sid: callSid,
            event_name: `exotel.status.${eventType || status || "update"}`,
            event_json: {
                status: status || null,
                eventType: eventType || null,
                recordingAvailable: Boolean(payload.RecordingUrl),
                duration: Number.isFinite(duration) ? duration : null
            }
        }).catch((error) => console.error("Exotel event save failed:", error.message));

        if (terminalStatuses.has(status)) {
            setImmediate(() => processRecording(call.id, callSid, payload.RecordingUrl || null));
        }
        return res.status(200).send("OK");
    } catch (error) {
        console.error("Exotel status callback failed:", error.message);
        return res.status(500).send("Callback processing failed");
    }
};
