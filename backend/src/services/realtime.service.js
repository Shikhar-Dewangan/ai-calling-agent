import WebSocket from "ws";

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const GEMINI_MODEL = process.env.GEMINI_REALTIME_MODEL || "gemini-3.8-live";
const GEMINI_WS_URL = "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";
const EXOTEL_SAMPLE_RATE = 24000;
const GEMINI_INPUT_SAMPLE_RATE = 16000;

const resample24kTo16k = (pcm) => {
    const sampleCount = Math.floor(pcm.length / 2);
    const outputCount = Math.floor(sampleCount * 2 / 3);
    const output = Buffer.allocUnsafe(outputCount * 2);

    for (let index = 0; index < outputCount; index += 1) {
        const position = index * 1.5;
        const leftIndex = Math.floor(position);
        const rightIndex = Math.min(leftIndex + 1, sampleCount - 1);
        const fraction = position - leftIndex;
        const left = pcm.readInt16LE(leftIndex * 2);
        const right = pcm.readInt16LE(rightIndex * 2);
        const value = Math.max(-32768, Math.min(32767, Math.round(left + (right - left) * fraction)));
        output.writeInt16LE(value, index * 2);
    }

    return output;
};

const toolDeclaration = {
    name: "save_call_outcome",
    description: "Save facts established during the call. Only set callback consent after the student explicitly agrees and confirms a specific future time.",
    parameters: {
        type: "OBJECT",
        properties: {
            qualification: { type: "STRING", description: "Qualification stated by the student, or an empty string if unknown." },
            preferred_course: { type: "STRING", description: "Course stated by the student, or an empty string if unknown." },
            interest: { type: "STRING", enum: ["interested", "mild_interest", "not_interested", "uncertain"] },
            counsellor_callback_consent: { type: "BOOLEAN" },
            callback_local_datetime: { type: "STRING", description: "Student-confirmed future date/time in ISO 8601 with +05:30, or an empty string when no callback was confirmed." },
            remarks: { type: "STRING", description: "Brief factual call notes, or an empty string if none." }
        },
        required: ["qualification", "preferred_course", "interest", "counsellor_callback_consent", "callback_local_datetime", "remarks"]
    }
};

const connectRealtime = ({ instructions, onEvent, onAudioDelta, onError, onReady, onFunctionCall }) => {
    return new Promise((resolve, reject) => {
        if (!GEMINI_API_KEY) return reject(new Error("GEMINI_API_KEY is missing"));

        const url = new URL(GEMINI_WS_URL);
        url.searchParams.set("key", GEMINI_API_KEY);
        const ws = new WebSocket(url);
        let isReady = false;
        let isSettled = false;
        let toolCallPending = false;
        let responseSequence = 0;
        let activeResponseAudioBytes = 0;
        let activeResponseAudioPeak = 0;
        let activeResponseAudioSquareSum = 0;
        let activeResponseAudioSamples = 0;
        let activeResponseMimeType = null;
        let inputSequence = 0;
        let activeResponseId = null;
        let setupTimer;

        const sendEvent = (event) => {
            if (ws.readyState !== WebSocket.OPEN) return false;
            ws.send(JSON.stringify(event));
            return true;
        };

        const sendAudio = (base64Audio) => {
            if (!isReady || toolCallPending || typeof base64Audio !== "string") return false;
            const pcm24k = Buffer.from(base64Audio, "base64");
            if (pcm24k.length < 2) return false;
            const pcm16k = resample24kTo16k(pcm24k);
            return sendEvent({
                realtimeInput: {
                    audio: {
                        data: pcm16k.toString("base64"),
                        mimeType: `audio/pcm;rate=${GEMINI_INPUT_SAMPLE_RATE}`
                    }
                }
            });
        };

        const createResponse = () => sendEvent({
            clientContent: {
                turns: [{
                    role: "user",
                    parts: [{ text: "Begin the outbound call now. Give the opening greeting described in your instructions." }]
                }],
                turnComplete: true
            }
        });

        const close = () => {
            clearTimeout(setupTimer);
            if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) ws.close();
        };

        const connection = {
            ws,
            sendEvent,
            sendAudio,
            createResponse,
            cancelResponse: () => false,
            // Gemini manages interrupted output in-session; Exotel playback is cleared by the bridge.
            truncateItem: () => false,
            close,
            isReady: () => isReady
        };

        const settleSetupError = (error) => {
            if (isSettled || isReady) return;
            isSettled = true;
            clearTimeout(setupTimer);
            reject(error instanceof Error ? error : new Error(String(error)));
        };

        const handleToolCall = async (toolCall) => {
            const calls = toolCall?.functionCalls || [];
            if (!calls.length) return;
            toolCallPending = true;
            const functionResponses = [];

            for (const call of calls) {
                let result;
                try {
                    if (call.name !== "save_call_outcome") throw new Error(`Unsupported Gemini tool: ${call.name}`);
                    result = await onFunctionCall?.({
                        name: call.name,
                        arguments: JSON.stringify(call.args || {}),
                        call_id: call.id
                    });
                } catch (error) {
                    console.error("Gemini tool execution failed:", error.message);
                    result = { saved: false, message: "Save failed. Do not claim the request was recorded." };
                }
                functionResponses.push({
                    id: call.id,
                    name: call.name,
                    response: result || { saved: false }
                });
            }

            sendEvent({ toolResponse: { functionResponses } });
            toolCallPending = false;
        };

        const publishAudio = (data, mimeType) => {
            if (!data) return;
            if (!activeResponseId) {
                activeResponseId = `gemini-response-${++responseSequence}`;
                activeResponseAudioBytes = 0;
                activeResponseAudioPeak = 0;
                activeResponseAudioSquareSum = 0;
                activeResponseAudioSamples = 0;
                activeResponseMimeType = mimeType || null;
            }
            const pcm = Buffer.from(data, "base64");
            activeResponseAudioBytes += pcm.length;
            activeResponseMimeType = mimeType || activeResponseMimeType;
            for (let offset = 0; offset + 1 < pcm.length; offset += 2) {
                const sample = pcm.readInt16LE(offset);
                const magnitude = Math.abs(sample);
                activeResponseAudioPeak = Math.max(activeResponseAudioPeak, magnitude);
                activeResponseAudioSquareSum += sample * sample;
                activeResponseAudioSamples += 1;
            }
            const event = {
                type: "response.output_audio.delta",
                delta: data,
                mime_type: mimeType || null,
                item_id: activeResponseId,
                content_index: 0
            };
            onAudioDelta?.(data);
            onEvent?.(event);
        };

        const publishTranscript = (type, text) => {
            if (typeof text !== "string" || !text.trim()) return;
            if (type === "input") {
                onEvent?.({
                    type: "conversation.item.input_audio_transcription.completed",
                    item_id: `gemini-input-${++inputSequence}`,
                    transcript: text.trim()
                });
                return;
            }

            const itemId = activeResponseId || `gemini-response-${++responseSequence}`;
            onEvent?.({
                type: "response.output_audio_transcript.done",
                item_id: itemId,
                transcript: text.trim()
            });
        };

        ws.on("open", () => {
            console.log("Gemini Live API connected");
            sendEvent({
                setup: {
                    model: `models/${GEMINI_MODEL}`,
                    generationConfig: { responseModalities: ["AUDIO"] },
                    systemInstruction: { parts: [{ text: instructions || "You are a helpful voice assistant." }] },
                    inputAudioTranscription: {},
                    outputAudioTranscription: {},
                    tools: [{ functionDeclarations: [toolDeclaration] }],
                    realtimeInputConfig: {
                        automaticActivityDetection: { disabled: false }
                    }
                }
            });
        });

        ws.on("message", (message) => {
            let event;
            try {
                event = JSON.parse(message.toString());
            } catch (error) {
                console.error("Gemini Live message parse failed:", error.message);
                return;
            }

            if (event.error) {
                const error = new Error(event.error.message || "Gemini Live API error");
                console.error("Gemini Live API error:", event.error);
                onError?.(event.error);
                settleSetupError(error);
                return;
            }

            if (event.setupComplete) {
                isReady = true;
                isSettled = true;
                clearTimeout(setupTimer);
                console.log("Gemini Live session configured");
                onReady?.();
                resolve(connection);
                return;
            }

            if (event.toolCall) {
                void handleToolCall(event.toolCall);
            }

            const content = event.serverContent;
            if (content?.interrupted || event.voiceActivity?.type === "ACTIVITY_START") {
                onEvent?.({ type: "input_audio_buffer.speech_started" });
            }

            if (!content) return;

            for (const part of content.modelTurn?.parts || []) {
                if (part.inlineData?.data) {
                    const mimeType = part.inlineData.mimeType || "";
                    if (!mimeType.toLowerCase().startsWith("audio/pcm")) {
                        console.warn("Gemini returned non-PCM audio output:", mimeType || "unknown MIME type");
                        continue;
                    }
                    publishAudio(part.inlineData.data, mimeType);
                }
            }

            if (content.inputTranscription?.text) publishTranscript("input", content.inputTranscription.text);
            if (content.outputTranscription?.text) publishTranscript("output", content.outputTranscription.text);

            if (content.generationComplete || content.turnComplete || content.interrupted) {
                if (activeResponseId) {
                    onEvent?.({
                        type: "response.output_audio.done",
                        item_id: activeResponseId,
                        audio_bytes: activeResponseAudioBytes,
                        audio_peak: activeResponseAudioPeak,
                        audio_rms: activeResponseAudioSamples
                            ? Math.round(Math.sqrt(activeResponseAudioSquareSum / activeResponseAudioSamples))
                            : 0,
                        audio_mime_type: activeResponseMimeType
                    });
                    activeResponseId = null;
                    activeResponseAudioBytes = 0;
                    activeResponseAudioPeak = 0;
                    activeResponseAudioSquareSum = 0;
                    activeResponseAudioSamples = 0;
                    activeResponseMimeType = null;
                }
            }
        });

        ws.on("error", (error) => {
            console.error("Gemini Live WebSocket error:", error.message);
            onError?.(error);
            settleSetupError(error);
        });

        ws.on("close", (code, reason) => {
            clearTimeout(setupTimer);
            console.log("Gemini Live disconnected:", code, reason.toString());
            settleSetupError(new Error(`Gemini Live closed before setup (code ${code})`));
        });

        setupTimer = setTimeout(() => {
            settleSetupError(new Error("Timed out waiting for Gemini Live setupComplete"));
            close();
        }, 20000);
        setupTimer.unref?.();
    });
};

export default connectRealtime;
