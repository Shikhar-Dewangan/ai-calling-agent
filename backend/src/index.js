
import http from "http";

import "./config/env.js";
import connectDB from "./config/db.js";
import app from "./app.js";
import initializeVoiceSocket from "./socket/voice.socket.js";
import { getCallsPendingRecordingTranscript } from "./models/call.model.js";
import { generateRecordingTranscript } from "./services/recording-transcription.service.js";

const server = http.createServer(app);

initializeVoiceSocket(server);

const startServer = async () => {
    try {
        await connectDB();

        let recoveringTranscripts = false;
        const recoverPendingTranscripts = async () => {
            if (recoveringTranscripts) return;
            recoveringTranscripts = true;
            try {
                const pending = await getCallsPendingRecordingTranscript(5);
                for (const call of pending) {
                    await generateRecordingTranscript(call.id).catch((error) =>
                        console.error(`Recording transcript recovery failed for call ${call.id}:`, error.message)
                    );
                }
            } catch (error) {
                console.error("Recording transcript recovery scan failed:", error.message);
            } finally {
                recoveringTranscripts = false;
            }
        };
        server.listen(process.env.PORT || 8000, () => {
            console.log(`Server is running on port ${process.env.PORT || 8000}`);
            console.log(`WebSocket server is ready`);
            void recoverPendingTranscripts();
        });
        const recoveryTimer = setInterval(recoverPendingTranscripts, 5 * 60 * 1000);
        recoveryTimer.unref();

    } catch (error) {
        console.error("Error connecting to the database:", error);
        process.exit(1);
    }
};

startServer();
