import {
    claimLeadForCall,
    getLeadById,
    getPendingLeads,
    updateLead
} from "../models/lead.model.js";
import { createCall, updateCallById } from "../models/call.model.js";
import { initiateCall, validateMobile } from "../services/exotel.service.js";
import { generateRecordingTranscript } from "../services/recording-transcription.service.js";

const initiateCallForLead = async (leadId) => {
    if (typeof leadId !== "string" || !leadId.trim() || leadId.length > 100) {
        const error = new Error("Valid lead ID is required");
        error.statusCode = 400;
        throw error;
    }

    const lead = await getLeadById(leadId.trim());
    if (!lead) {
        const error = new Error(`Lead not found for lead_id: ${leadId.trim()}`);
        error.statusCode = 404;
        throw error;
    }
    // Validate before claiming so bad data cannot strand a lead in `calling`.
    const mobile = validateMobile(lead.mobile);
    const claimed = await claimLeadForCall(lead.lead_id);
    if (!claimed) {
        const error = new Error("Lead is already being processed or is not pending");
        error.statusCode = 409;
        throw error;
    }

    let callId = null;
    let requestWasSent = false;
    let exotelResponse = null;
    try {
        callId = await createCall({
            call_sid: null,
            stream_sid: null,
            lead_id: lead.lead_id,
            mobile,
            direction: "outbound",
            status: "initiating",
            course: lead.course || null
        });

        exotelResponse = await initiateCall({
            mobile,
            leadId: lead.lead_id,
            onRequestStart: () => { requestWasSent = true; }
        });

        await updateCallById(callId, {
            call_sid: exotelResponse.callSid,
            recording_url: exotelResponse.recordingUrl,
            status: exotelResponse.status || "initiated",
            call_state: "initiated",
            request_json: { leadId: lead.lead_id, mobile },
            response_json: exotelResponse.rawResponse
        });
        await updateLead(lead.lead_id, {
            last_call_sid: exotelResponse.callSid,
            last_call_status: exotelResponse.status || "initiated",
            last_called_at: new Date()
        });

        return {
            leadId: lead.lead_id,
            callId,
            callSid: exotelResponse.callSid,
            status: exotelResponse.status || "initiated"
        };
    } catch (error) {
        if (callId) {
            const isDefiniteRejection = Number.isInteger(error.statusCode) &&
                error.statusCode >= 400 && error.statusCode < 500;
            try {
                await updateCallById(callId, {
                    ...(exotelResponse?.callSid ? { call_sid: exotelResponse.callSid } : {}),
                    status: isDefiniteRejection ? "failed" : requestWasSent ? "unknown" : "failed",
                    call_state: isDefiniteRejection ? "initiation_rejected" : requestWasSent ? "initiation_unknown" : "initiation_failed",
                    response_json: {
                        error: error.message,
                        exotelResponse: error.exotelResponse || exotelResponse?.rawResponse || null
                    }
                });
            } catch (dbError) {
                console.error("Call initiation reconciliation update failed:", dbError.message);
            }

            // Unknown network outcomes stay claimed to prevent duplicate calls.
            if (!requestWasSent || isDefiniteRejection) {
                await updateLead(lead.lead_id, {
                    status: "new",
                    last_call_status: "initiation_failed"
                }).catch((dbError) => console.error("Lead release failed:", dbError.message));
            } else {
                await updateLead(lead.lead_id, {
                    last_call_status: "unknown"
                }).catch((dbError) => console.error("Ambiguous call status update failed:", dbError.message));
            }
        } else {
            await updateLead(lead.lead_id, {
                status: "new",
                last_call_status: "initiation_failed"
            }).catch((dbError) => console.error("Lead release failed:", dbError.message));
        }
        throw error;
    }
};

export const initiateOutboundCall = async (req, res) => {
    try {
        const result = await initiateCallForLead(req.params.leadId);
        return res.status(202).json({
            success: true,
            message: "Outbound call initiated successfully",
            data: result
        });
    } catch (error) {
        console.error("Outbound Call Controller Error:", error.message);
        const status = error.statusCode || 500;
        return res.status(status).json({
            success: false,
            message: status === 409 ? error.message : "Unable to initiate outbound call",
            error: error.message
        });
    }
};

export const dispatchPendingCalls = async (req, res) => {
    const requestedLimit = Number(req.body?.limit ?? 5);
    if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 25) {
        return res.status(400).json({ success: false, message: "limit must be an integer from 1 to 25" });
    }

    try {
        const leads = await getPendingLeads(requestedLimit);
        const results = [];
        for (const lead of leads) {
            try {
                results.push({ success: true, ...(await initiateCallForLead(lead.lead_id)) });
            } catch (error) {
                results.push({ success: false, leadId: lead.lead_id, error: error.message });
            }
        }
        return res.status(202).json({ success: true, selected: leads.length, results });
    } catch (error) {
        console.error("Pending Lead Dispatch Error:", error.message);
        return res.status(500).json({ success: false, message: "Unable to dispatch pending leads" });
    }
};

export const transcribeCallRecording = async (req, res) => {
    const callId = Number(req.params.callId);
    if (!Number.isSafeInteger(callId) || callId <= 0) {
        return res.status(400).json({ success: false, message: "Valid call ID is required" });
    }
    try {
        const result = await generateRecordingTranscript(callId, { forceRetry: req.body?.forceRetry === true });
        return res.status(result.started ? 202 : 200).json({ success: true, data: result });
    } catch (error) {
        console.error("Manual recording transcription failed:", error.message);
        return res.status(500).json({ success: false, message: error.message });
    }
};
