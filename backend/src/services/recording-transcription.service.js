import axios from "axios";
import {
    claimRecordingTranscript,
    getCallById,
    replaceRecordingTranscripts,
    resetFailedRecordingTranscript,
    updateCallById
} from "../models/call.model.js";
import { saveEvent } from "../models/event.model.js";
import { getCallDetails } from "./exotel.service.js";

const MAX_RECORDING_BYTES = 24 * 1024 * 1024;

const validateRecordingUrl = (value) => {
    const url = new URL(value);
    const allowedHost = /^s3(?:[.-][a-z0-9-]+)?\.amazonaws\.com$/i.test(url.hostname);
    if (url.protocol !== "https:" || !allowedHost || url.username || url.password) {
        throw new Error("Recording URL is not an approved Exotel storage URL");
    }
    return url.toString();
};

const requestTranscription = async (audioBuffer, audioType) => {
    const apiKey = process.env.GEMINI_API_KEY;
    const model = process.env.GEMINI_RECORDING_TRANSCRIBE_MODEL || "gemini-3.8-flash";
    if (!apiKey) throw new Error("GEMINI_API_KEY is missing");

    const uploadStart = await axios.post(
        "https://generativelanguage.googleapis.com/upload/v1beta/files",
        { file: { display_name: "exotel-call-recording" } },
        {
            headers: {
                "x-goog-api-key": apiKey,
                "Content-Type": "application/json",
                "X-Goog-Upload-Protocol": "resumable",
                "X-Goog-Upload-Command": "start",
                "X-Goog-Upload-Header-Content-Length": String(audioBuffer.length),
                "X-Goog-Upload-Header-Content-Type": audioType.contentType
            },
            timeout: 30000
        }
    );
    const uploadUrl = uploadStart.headers["x-goog-upload-url"];
    if (!uploadUrl) throw new Error("Gemini file upload did not return an upload URL");

    const uploadResponse = await axios.post(uploadUrl, audioBuffer, {
        headers: {
            "Content-Length": String(audioBuffer.length),
            "X-Goog-Upload-Offset": "0",
            "X-Goog-Upload-Command": "upload, finalize",
            "Content-Type": audioType.contentType
        },
        timeout: 120000,
        maxBodyLength: MAX_RECORDING_BYTES
    });
    const uploadedFile = uploadResponse.data?.file || uploadResponse.data;
    const fileName = uploadedFile?.name;
    const fileUri = uploadedFile?.uri;
    if (!fileName || !fileUri) throw new Error("Gemini file upload response is missing file metadata");

    try {
        const response = await axios.post(
            `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
            {
                contents: [{
                    role: "user",
                    parts: [
                        { text: "Transcribe all spoken words in this call recording verbatim. Preserve the languages as spoken. Return only the transcript, without a summary or commentary." },
                        { fileData: { mimeType: uploadedFile.mimeType || audioType.contentType, fileUri } }
                    ]
                }],
                generationConfig: { temperature: 0 }
            },
            {
                headers: { "x-goog-api-key": apiKey },
                timeout: 180000,
                maxContentLength: 2 * 1024 * 1024
            }
        );
        const text = (response.data?.candidates?.[0]?.content?.parts || [])
            .map((part) => part.text || "")
            .join("")
            .trim();
        if (!text) throw new Error("Gemini returned an empty recording transcript");
        return text;
    } finally {
        await axios.delete(
            `https://generativelanguage.googleapis.com/v1beta/${fileName}`,
            { headers: { "x-goog-api-key": apiKey }, timeout: 15000 }
        ).catch(() => {});
    }
};

export const generateRecordingTranscript = async (callId, { forceRetry = false } = {}) => {
    const call = await getCallById(callId);
    if (!call?.recording_url) throw new Error("Call does not have a recording URL yet");
    if (!process.env.GEMINI_API_KEY) throw new Error("GEMINI_API_KEY is missing");

    if (forceRetry) await resetFailedRecordingTranscript(callId);
    const claimed = await claimRecordingTranscript(callId);
    if (!claimed) return { started: false, status: "already_processing_or_complete" };

    try {
        const callDetails = call.call_sid ? await getCallDetails(call.call_sid).catch(() => null) : null;
        const recordingUrl = validateRecordingUrl(callDetails?.RecordingUrl || call.recording_url);
        const recordingResponse = await axios.get(recordingUrl, {
            responseType: "arraybuffer",
            timeout: 60000,
            maxRedirects: 0,
            maxContentLength: MAX_RECORDING_BYTES,
            validateStatus: (status) => status >= 200 && status < 300
        });
        const audio = Buffer.from(recordingResponse.data);
        if (!audio.length || audio.length > MAX_RECORDING_BYTES) {
            throw new Error("Recording is empty or exceeds the transcription upload limit");
        }

        const contentType = String(recordingResponse.headers["content-type"] || "audio/mpeg").split(";")[0].toLowerCase();
        const audioType = ({
            "audio/mpeg": { extension: "mp3", contentType: "audio/mpeg" },
            "audio/mp3": { extension: "mp3", contentType: "audio/mpeg" },
            "audio/wav": { extension: "wav", contentType: "audio/wav" },
            "audio/x-wav": { extension: "wav", contentType: "audio/wav" },
            "audio/mp4": { extension: "m4a", contentType: "audio/mp4" },
            "audio/webm": { extension: "webm", contentType: "audio/webm" }
        })[contentType] || { extension: "mp3", contentType: "audio/mpeg" };
        const transcript = await requestTranscription(audio, audioType);
        const segments = [{
            turn_id: "recording",
            realtime_item_id: "recording-full-text",
            event_id: null,
            speaker: "system",
            transcript_text: transcript,
            language_code: null,
            start_ms: 0,
            end_ms: null
        }];

        await replaceRecordingTranscripts(callId, segments);
        await saveEvent({
            call_log_id: callId,
            call_sid: call.call_sid,
            event_name: "recording.transcription.completed",
            event_json: { segmentCount: segments.length, duration: result.duration || null }
        });
        return { started: true, status: "completed", segmentCount: segments.length };
    } catch (error) {
        await updateCallById(callId, { transcript_status: "recording_failed" });
        await saveEvent({
            call_log_id: callId,
            call_sid: call.call_sid,
            event_name: "recording.transcription.failed",
            event_json: { message: error.message }
        }).catch((eventError) => console.error("Transcription event save failed:", eventError.message));
        throw error;
    }
};
