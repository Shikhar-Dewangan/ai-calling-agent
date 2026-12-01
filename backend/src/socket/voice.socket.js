import { WebSocketServer } from "ws";
import createAudioBridge from "../services/audio-bridge.service.js";
import getAIInstructions from "../prompts/agent.prompt.js";
import {
  getCallBySid,
  getCallById,
  createCall,
  updateCallById,
  saveCallOutcomeAndLead
} from "../models/call.model.js";
import { getLeadById, getOrCreateInboundLead, updateLead } from "../models/lead.model.js";
import { getAllCourses } from "../models/course.model.js";
import { saveEvent } from "../models/event.model.js";

const parseToolArguments = (item) => {
  try {
    return JSON.parse(item.arguments || "{}");
  } catch {
    throw new Error("Assistant returned invalid call outcome data");
  }
};

const findCallBySidWithRetry = async (callSid) => {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const call = await getCallBySid(callSid);
    if (call) return call;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return null;
};

const initializeVoiceSocket = (server) => {
  const wss = new WebSocketServer({ server, path: "/voice-stream" });
  console.log("Voice WebSocket Server Initialized");

  wss.on("connection", (ws) => {
    let streamSid = null;
    let bridge = null;
    let starting = false;
    let activeCall = null;
    let lead = null;
    let finalized = false;
    let outcomeSaved = false;
    let setupFailed = false;
    let finalizationPromise = null;
    const callStartedAt = Date.now();

    const finalizeCall = (reason = "stream_closed") => {
      if (finalizationPromise) return finalizationPromise;
      if (!activeCall || finalized || setupFailed) return Promise.resolve();
      finalized = true;
      finalizationPromise = (async () => {
        if (bridge) {
          const closingBridge = bridge;
          bridge = null;
          await closingBridge.close();
        }
        const callData = {
          status: "completed",
          call_state: reason,
          ...(!outcomeSaved
            ? {
              lead_outcome: "conversation_incomplete",
              summary: "Call ended before the conversation outcome was saved."
            }
            : {})
        };
        const leadData = outcomeSaved
          ? { last_call_status: "completed" }
          : { status: "new", last_call_status: "conversation_incomplete" };
        await saveCallOutcomeAndLead({
          callId: activeCall.id,
          leadId: lead.lead_id,
          callData,
          leadData
        });
        await saveEvent({
          call_log_id: activeCall.id,
          call_sid: activeCall.call_sid,
          event_name: "voice.call.finalized",
          event_json: { reason, outcomeSaved }
        }).catch((error) =>
          console.error("Call finalization event save failed:", error.message)
        );
      })().catch((error) => {
        console.error("Call finalization failed:", error.message);
        finalized = false;
      });
      return finalizationPromise;
    };

    ws.on("message", async (message, isBinary) => {
      if (isBinary) return;
      try {
        const data = JSON.parse(message.toString());
        if (data.event === "connected") return;

        if (data.event === "start") {
          if (starting || bridge) return;
          starting = true;
          streamSid = data.start?.stream_sid || data.stream_sid;
          const callSid = data.start?.call_sid;
          const sampleRate = Number(data.start?.media_format?.sample_rate);

          if (!streamSid || !callSid)
            throw new Error("Exotel start event is missing stream or call SID");
          if (sampleRate !== 24000)
            throw new Error(
              `Expected 24000 Hz PCM; received ${sampleRate || "unknown"}`
            );
          activeCall = await findCallBySidWithRetry(callSid);
          if (!activeCall) {
            const callerMobile = data.start?.from || data.from;
            if (!callerMobile)
              throw new Error("Inbound Exotel start event is missing caller number");
            lead = await getOrCreateInboundLead({
              callSid,
              mobile: callerMobile
            });
            if (!lead)
              throw new Error("Unable to create or find lead for inbound caller");
            const callId = await createCall({
              call_sid: callSid,
              stream_sid: streamSid,
              lead_id: lead.lead_id,
              mobile: callerMobile,
              direction: "inbound",
              status: "in-progress",
              course: lead.course || null
            });
            activeCall = await getCallById(callId);
            await updateLead(lead.lead_id, {
              status: "calling",
              last_call_sid: callSid,
              last_call_status: "in-progress",
              last_called_at: new Date()
            });
          }
          if (!lead) lead = await getLeadById(activeCall.lead_id);
          if (!lead) throw new Error(`No lead found for call ${activeCall.id}`);
          if (sampleRate !== 24000)
            throw new Error(
              `Expected 24000 Hz PCM; received ${sampleRate || "unknown"}`
            );
          await updateCallById(activeCall.id, {
            stream_sid: streamSid,
            status: "in-progress",
            call_state: "connected"
          });

          const courses = await getAllCourses();

          const stripInternalNotes = (details) => {
            let parsed = details;
            if (typeof details === "string") {
              try { parsed = JSON.parse(details); } catch { return details; }
            }
            if (!parsed || typeof parsed !== "object") return parsed;
            const { conflicts, ...safeDetails } = parsed;
            return safeDetails;
          };
          const verifiedCollegeInfo = courses.length
            ? JSON.stringify(
              courses.map(
                ({ course_name, description, eligibility, duration, degree_type, course_details }) => ({
                  course_name,
                  description,
                  eligibility,
                  duration,
                  degree_type,
                  course_details: stripInternalNotes(course_details)
                })
              )
            )
            : "No verified course catalogue is currently available.";
          const instructions = getAIInstructions({
            student: {
              name: lead.name,
              mobile: lead.mobile,
              course: lead.course
            },
            verifiedCollegeInfo
          });

          const onFunctionCall = async (item) => {
            if (item.name === "end_call") {
              const { reason } = parseToolArguments(item);
              const reasons = [
                "not_interested",
                "irrelevant_or_abusive",
                "wrong_person",
                "no_response",
                "conversation_complete"
              ];
              if (!reasons.includes(reason))
                throw new Error("Invalid end_call reason");

              const elapsedMs = Date.now() - callStartedAt;
              const tooEarly =
                (reason === "irrelevant_or_abusive" && elapsedMs < 45000) ||
                (reason === "no_response" && elapsedMs < 40000);
              if (tooEarly) {
                return {
                  ending: false,
                  message:
                    "Too early to end the call. Do not say goodbye. Stay polite and gently ask about their studies."
                };
              }
              // AI ne outcome save nahi kiya aur student ne saaf mana kiya, to fallback save
              if (
                !outcomeSaved &&
                ["not_interested", "irrelevant_or_abusive"].includes(reason)
              ) {
                await saveCallOutcomeAndLead({
                  callId: activeCall.id,
                  leadId: lead.lead_id,
                  callData: {
                    lead_outcome: "not_interested",
                    remarks: `Call ended by assistant: ${reason}`
                  },
                  leadData: {
                    status: "not_interested",
                    last_call_status: "in-progress"
                  }
                });
                outcomeSaved = true;
              }
              await bridge?.requestEndCall(reason);
              return { ending: true };
            }
            if (item.name !== "save_call_outcome")
              throw new Error(`Unsupported assistant tool: ${item.name}`);
            if (outcomeSaved) return { saved: true, already_saved: true };
            const outcome = parseToolArguments(item);
            const interestMap = {
              interested: "interested",
              mild_interest: "interested",
              not_interested: "not_interested",
              uncertain: "uncertain"
            };
            if (!interestMap[outcome.interest])
              throw new Error("Invalid interest classification");
            const consent = outcome.counsellor_callback_consent === true;
            let callbackAt = null;
            let callbackDbValue = null;
            let callbackLocalValue = null;
            if (consent) {
              if (
                typeof outcome.callback_local_datetime !== "string" ||
                !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?\+05:30$/.test(
                  outcome.callback_local_datetime
                )
              ) {
                throw new Error(
                  "Callback time must be confirmed in India Standard Time"
                );
              }
              callbackLocalValue =
                outcome.callback_local_datetime.length === 22
                  ? `${outcome.callback_local_datetime.slice(0, 16)}:00+05:30`
                  : outcome.callback_local_datetime;
              const localParts = callbackLocalValue.match(
                /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+05:30$/
              );
              const calendarCheck = localParts
                ? new Date(
                  Date.UTC(
                    Number(localParts[1]),
                    Number(localParts[2]) - 1,
                    Number(localParts[3]),
                    Number(localParts[4]),
                    Number(localParts[5]),
                    Number(localParts[6])
                  )
                )
                : null;
              if (
                !calendarCheck ||
                calendarCheck.getUTCFullYear() !== Number(localParts[1]) ||
                calendarCheck.getUTCMonth() + 1 !== Number(localParts[2]) ||
                calendarCheck.getUTCDate() !== Number(localParts[3])
              ) {
                throw new Error("Callback date is not a valid calendar date");
              }
              callbackAt = new Date(callbackLocalValue);
              if (
                Number.isNaN(callbackAt.getTime()) ||
                callbackAt <= new Date()
              )
                throw new Error("Callback time must be a valid future time");
              callbackDbValue = callbackLocalValue
                .slice(0, 19)
                .replace("T", " ");
            }
            const leadOutcome = consent
              ? "callback_requested"
              : interestMap[outcome.interest];
            const details = {
              qualification: outcome.qualification || null,
              preferred_course: outcome.preferred_course || null,
              interest: outcome.interest,
              counsellor_callback_consent: consent,
              callback_local_datetime: callbackLocalValue,
              remarks: outcome.remarks || null
            };
            await saveCallOutcomeAndLead({
              callId: activeCall.id,
              leadId: lead.lead_id,
              callData: {
                lead_outcome: leadOutcome,
                course: details.preferred_course || activeCall.course,
                counsellor_requested: consent,
                callback_schedule_at: callbackDbValue,
                remarks: details.remarks,
                call_details_json: details
              },
              leadData: {
                ...(details.preferred_course
                  ? { course: details.preferred_course }
                  : {}),
                ...(callbackDbValue
                  ? { callback_schedule_at: callbackDbValue }
                  : {}),
                status: consent ? "callback_requested" : leadOutcome,
                last_call_status: "in-progress"
              }
            });
            outcomeSaved = true;
            return {
              saved: true,
              callback_requested: consent,
              callback_schedule_at: callbackLocalValue
            };
          };

          bridge = await createAudioBridge({
            exotelSocket: ws,
            streamSid,
            callLogId: activeCall.id,
            instructions,
            onFunctionCall,
            onHangup: async (reason) => {
              await finalizeCall(`assistant_${reason}`);
              if (ws.readyState === 1) {
                ws.close(1000, "Call ended by assistant");
              }
            }
          });
          return;
        }

        if (data.event === "media" && bridge && data.media?.payload)
          bridge.handleExotelAudio(data.media.payload);
        else if (data.event === "mark" && bridge)
          bridge.handleExotelMark(data.mark?.name);
        else if (data.event === "dtmf")
          console.log("DTMF received:", data.dtmf?.digit);
        else if (data.event === "stop") {
          await finalizeCall(data.stop?.reason || "completed");
          if (ws.readyState === 1) ws.close(1000, "Call completed");
        }
      } catch (error) {
        console.error("Exotel socket error:", error.message);
        if (activeCall && lead && !bridge) {
          setupFailed = true;
          await saveCallOutcomeAndLead({
            callId: activeCall.id,
            leadId: lead.lead_id,
            callData: {
              status: "failed",
              call_state: "stream_setup_failed",
              remarks: error.message
            },
            leadData: {
              status: "new",
              last_call_status: "stream_setup_failed"
            }
          }).catch((dbError) =>
            console.error("Setup failure persistence failed:", dbError.message)
          );
        }
        if (ws.readyState === 1) ws.close(1011, "Call setup failed");
      } finally {
        starting = false;
      }
    });

    ws.on("close", () => {
      void finalizeCall("websocket_closed");
    });
    ws.on("error", (error) => {
      console.error("Exotel WebSocket error:", error.message);
      void finalizeCall("websocket_error");
    });
  });
  return wss;
};

export default initializeVoiceSocket;
