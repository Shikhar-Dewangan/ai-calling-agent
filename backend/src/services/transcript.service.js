
import {
    saveTranscript,
    getTranscriptByCall,
    getFinalTranscripts,
    getTranscriptsBySource
} from "../models/transcript.model.js";
import { updateRealtimeTranscriptText } from "../models/call.model.js";

const createTranscriptService = async ({ callLogId }) => {

    if (!callLogId) {
        throw new Error("Call Log ID is required for transcript storage");
    }

    // Already saved transcript IDs maintain karenge
    const savedEventIds = new Set();
    const savedFallbackKeys = new Set();

    let savedCount = 0;

    // Previous transcripts load karenge
    const existingTranscripts = await getTranscriptByCall(callLogId);

    for (const transcript of existingTranscripts.filter((row) => row.transcript_source === "realtime")) {

        if (transcript.event_id) {
            savedEventIds.add(transcript.event_id);
        }

        if (!transcript.event_id) {
            savedFallbackKeys.add(
                `${transcript.speaker}:${transcript.realtime_item_id}:${transcript.transcript_text}`
            );
        }
    }

    // Database operations sequentially execute hongi
    let saveQueue = Promise.resolve();

    const handleRealtimeEvent = (event) => {

        let transcriptData = null;

        // STUDENT TRANSCRIPT
        if (
            event.type ===
            "conversation.item.input_audio_transcription.completed"
        ) {
            transcriptData = {
                call_log_id: callLogId,
                turn_id: event.response_id || null,
                realtime_item_id: event.item_id || null,
                event_id: event.event_id || null,
                speaker: "student",
                transcript_text: event.transcript,
                language_code: event.languages?.map(({ code }) => code).filter(Boolean).join(",") || null,
                start_ms: null,
                end_ms: null,
                is_final: true
            };
        }

        // AI TRANSCRIPT
        else if (
            event.type ===
            "response.output_audio_transcript.done"
        ) {
            transcriptData = {
                call_log_id: callLogId,
                turn_id: event.response_id || null,
                realtime_item_id: event.item_id || null,
                event_id: event.event_id || null,
                speaker: "assistant",
                transcript_text: event.transcript,
                language_code: null,
                start_ms: null,
                end_ms: null,
                is_final: true
            };
        }

        // Other events ko ignore karenge
        if (!transcriptData) {
            return Promise.resolve(null);
        }

        const transcriptText = transcriptData.transcript_text;

        if (
            typeof transcriptText !== "string" ||
            !transcriptText.trim()
        ) {
            return Promise.resolve(null);
        }

        transcriptData.transcript_text = transcriptText.trim();

        // Duplicate event check
        const fallbackKey =
            `${transcriptData.speaker}:${transcriptData.realtime_item_id}:${transcriptData.transcript_text}`;

        if (
            transcriptData.event_id &&
            savedEventIds.has(transcriptData.event_id)
        ) {
            return Promise.resolve(null);
        }

        if (
            !transcriptData.event_id &&
            savedFallbackKeys.has(fallbackKey)
        ) {
            return Promise.resolve(null);
        }

        // Queue mein save operation add karenge
        saveQueue = saveQueue
            .catch((error) => {
                console.error("Previous Queue Error:", error.message);
            })
            .then(async () => {

                // Queue wait karte waqt bhi duplicate check
                if (
                    transcriptData.event_id &&
                    savedEventIds.has(transcriptData.event_id)
                ) {
                    return null;
                }

                if (
                    !transcriptData.event_id &&
                    savedFallbackKeys.has(fallbackKey)
                ) {
                    return null;
                }

                try {
                    const transcriptId = await saveTranscript(
                        transcriptData
                    );

                    if (transcriptData.event_id) {
                        savedEventIds.add(transcriptData.event_id);
                    }

                    savedFallbackKeys.add(fallbackKey);

                    savedCount++;

                    console.log(
                        `Transcript Saved | ID: ${transcriptId} | Speaker: ${transcriptData.speaker}`
                    );

                    return transcriptId;

                } catch (error) {
                    console.error(
                        "Transcript Database Error:",
                        error.message
                    );

                    throw error;
                }
            });

        return saveQueue;
    };

    // Pending database operations complete hone ka wait
    const flush = async () => {
        await saveQueue;
        const rows = await getTranscriptsBySource(callLogId, "realtime");
        const transcriptText = rows
            .map(({ speaker, transcript_text }) => `${speaker === "assistant" ? "Assistant" : "Student"}: ${transcript_text}`)
            .join("\n");
        if (transcriptText) await updateRealtimeTranscriptText(callLogId, transcriptText);
    };

    // Complete transcript fetch karna
    const getAllTranscripts = async () => {
        await flush();

        return await getTranscriptByCall(callLogId);
    };

    // Sirf final transcript fetch karna
    const getFinalTranscriptList = async () => {
        await flush();

        return await getFinalTranscripts(callLogId);
    };

    return {
        handleRealtimeEvent,
        flush,
        getAllTranscripts,
        getFinalTranscriptList,

        getSavedCount: () => savedCount
    };
};

export default createTranscriptService;
