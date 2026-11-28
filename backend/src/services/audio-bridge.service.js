
import createTranscriptService from "./transcript.service.js";
import connectRealtime from "./realtime.service.js";

const createAudioBridge = async ({
    exotelSocket,
    streamSid,
    callLogId,
    instructions,
    onFunctionCall
}) => {
    if (!exotelSocket) {
        throw new Error("Exotel WebSocket is required");
    }

    if (!streamSid) {
        throw new Error("Exotel Stream SID is required");
    }

    if (!callLogId) {
        throw new Error("Call Log ID is required");
    }

    // Transcript service initialize
    const transcriptService = await createTranscriptService({
        callLogId
    });

    let isClosed = false;
    let realtime = null;
    let markCounter = 0;
    let activePlaybackItemId = null;
    const playbackByItem = new Map();
    const pendingMarks = new Map();
    const interruptedItems = new Set();

    // Exotel ko audio bhejne ka helper
    const sendAudioToExotel = (audioPayload) => {
        if (
            isClosed ||
            exotelSocket.readyState !== 1 ||
            !audioPayload
        ) {
            return;
        }

        const message = {
            event: "media",
            stream_sid: streamSid,
            media: {
                payload: audioPayload
            }
        };

        exotelSocket.send(JSON.stringify(message));
    };

    const sendAlignedAudio = (state, chunk) => {
        if (chunk.length < 3200 || chunk.length > 100000 || chunk.length % 320 !== 0) {
            console.error("Skipping invalid Exotel audio frame size:", chunk.length);
            return;
        }
        sendAudioToExotel(chunk.toString("base64"));
        state.sentBytes += chunk.length;
        markExotelAudio(
            state.itemId,
            state.contentIndex,
            state.sentBytes / (2 * 24000) * 1000
        );
    };

    const flushAudioBuffer = (itemId, contentIndex, padRemainder = false) => {
        const key = `${itemId}:${contentIndex}`;
        const state = playbackByItem.get(key);
        if (!state?.pendingBuffer?.length) return;

        while (state.pendingBuffer.length >= 3200) {
            const chunkLength = Math.min(
                Math.floor(state.pendingBuffer.length / 320) * 320,
                Math.floor(100000 / 320) * 320
            );
            const chunk = state.pendingBuffer.subarray(0, chunkLength);
            state.pendingBuffer = state.pendingBuffer.subarray(chunkLength);
            sendAlignedAudio(state, chunk);
        }

        if (padRemainder && state.pendingBuffer.length) {
            const frameLength = Math.max(3200, Math.ceil(state.pendingBuffer.length / 320) * 320);
            const finalFrame = Buffer.alloc(frameLength);
            state.pendingBuffer.copy(finalFrame);
            state.pendingBuffer = Buffer.alloc(0);
            sendAlignedAudio(state, finalFrame);
        }
    };

    // Exotel ko clear command bhejne ka helper
    const clearExotelAudio = () => {
        if (isClosed || exotelSocket.readyState !== 1) {
            return;
        }

        exotelSocket.send(
            JSON.stringify({
                event: "clear",
                stream_sid: streamSid
            })
        );
    };

    const markExotelAudio = (itemId, contentIndex, playedMs) => {
        if (isClosed || exotelSocket.readyState !== 1) return;
        const name = `rt-${++markCounter}`;
        pendingMarks.set(name, { itemId, contentIndex, playedMs });
        exotelSocket.send(JSON.stringify({
            event: "mark",
            stream_sid: streamSid,
            mark: { name }
        }));
    };

    // Gemini Live connection
    realtime = await connectRealtime({
        instructions,
        onFunctionCall,

        onEvent: (event) => {
            if (!event || isClosed) return;

            // 1. Save student and AI final transcripts
            transcriptService
                .handleRealtimeEvent(event)
                .catch((error) => {
                    console.error(
                        "Transcript Save Failed:",
                        error.message
                    );
                });

            // 2. Gemini generated audio
            if (event.type === "response.output_audio.delta") {
                if (event.item_id && interruptedItems.has(event.item_id)) return;
              
                if (event.item_id && event.delta) {
                    activePlaybackItemId = event.item_id;
                    const contentIndex = Number(event.content_index) || 0;
                    const key = `${event.item_id}:${contentIndex}`;
                    const state = playbackByItem.get(key) || {
                        itemId: event.item_id,
                        contentIndex,
                        generatedMs: 0,
                        playedMs: 0,
                        sentBytes: 0,
                        pendingBuffer: Buffer.alloc(0)
                    };
                    const outputRate = event.mime_type?.match(/rate=(\d+)/i)?.[1];
                    if (outputRate && Number(outputRate) !== 24000) {
                        console.error("Unexpected Gemini audio sample rate:", event.mime_type);
                        return;
                    }
                    const audioChunk = Buffer.from(event.delta, "base64");
                    const chunkMs = audioChunk.length / (2 * 24000) * 1000;
                    state.generatedMs += chunkMs;
                    state.pendingBuffer = Buffer.concat([state.pendingBuffer, audioChunk]);
                    playbackByItem.set(key, state);
                    flushAudioBuffer(event.item_id, contentIndex);
                }
            }

            if (event.type === "response.output_audio.done" && event.item_id) {
                flushAudioBuffer(event.item_id, Number(event.content_index) || 0, true);
                const state = playbackByItem.get(`${event.item_id}:${Number(event.content_index) || 0}`);
                console.log(`Gemini audio output complete | mime=${event.audio_mime_type || "unknown"} | bytes=${event.audio_bytes || 0} | peak=${event.audio_peak || 0} | rms=${event.audio_rms || 0} | Exotel bytes queued=${state?.sentBytes || 0}`);
            }

            // 3. Student started speaking
            if (
                event.type ===
                "input_audio_buffer.speech_started"
            ) {
                clearExotelAudio();
                if (activePlaybackItemId) {
                    interruptedItems.add(activePlaybackItemId);
                    for (const [key, state] of playbackByItem) {
                        if (state.itemId === activePlaybackItemId) {
                            state.pendingBuffer = Buffer.alloc(0);
                            realtime?.truncateItem(state.itemId, state.contentIndex, state.playedMs);
                            playbackByItem.delete(key);
                        }
                    }
                    activePlaybackItemId = null;
                }
            }

            // 4. Gemini errors
            if (event.type === "error") {
                console.error(
                    "Gemini Live Error:",
                    event.error
                );
            }
        }
    });
    // The socket connection resolves only after Gemini sends setupComplete, so this first
    // response reliably starts the assistant's opening greeting.
    realtime.createResponse();

    const handleExotelAudio = (audioPayload) => {
        if (isClosed || !realtime || !audioPayload) return false;
        return realtime.sendAudio(audioPayload);
    };

    const handleExotelMark = (markName) => {
        const mark = pendingMarks.get(markName);
        if (!mark) return;
        const key = `${mark.itemId}:${mark.contentIndex}`;
        const state = playbackByItem.get(key);
        if (state) state.playedMs = Math.max(state.playedMs, mark.playedMs);
        console.log(`Exotel playback mark received | played_ms=${mark.playedMs} | item=${mark.itemId}`);
        pendingMarks.delete(markName);
    };

    // Close audio bridge
    const close = async () => {
        if (isClosed) return;

        isClosed = true;

        console.log("Closing Audio Bridge...");

        try {
            // Close Realtime connection
            // close() should resolve after the WebSocket closes.
            if (realtime?.close) {
                await realtime.close();
            }

            // Wait for pending transcript database operations
            await transcriptService.flush();

            console.log(
                "Total Transcripts Saved:",
                transcriptService.getSavedCount()
            );

        } catch (error) {
            console.error(
                "Audio Bridge Close Error:",
                error.message
            );
        }

        console.log("Audio Bridge Closed");
    };

    return {
        close,
        transcriptService,
        handleExotelAudio,
        handleExotelMark
    };
};

export default createAudioBridge;
