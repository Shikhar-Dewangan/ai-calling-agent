
import axios from "axios";
import FormData from "form-data";

const readXmlTag = (xml, tag) => {
    const match = xml.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
    return match?.[1]?.trim() || null;
};

const parseCallResponse = (body) => {
    if (body && typeof body === "object" && !Buffer.isBuffer(body)) {
        return body.Call || body.call || body.TwilioResponse?.Call || null;
    }

    const xml = Buffer.isBuffer(body) ? body.toString("utf8") : body;
    if (typeof xml !== "string") return null;
    const callXml = xml.match(/<Call\b[^>]*>([\s\S]*?)<\/Call>/i)?.[1];
    if (!callXml) return null;

    return {
        Sid: readXmlTag(callXml, "Sid"),
        Status: readXmlTag(callXml, "Status"),
        Direction: readXmlTag(callXml, "Direction"),
        RecordingUrl: readXmlTag(callXml, "RecordingUrl")
    };
};

const getExotelConfig = () => {
    const publicBaseUrl = process.env.PUBLIC_BASE_URL;
    const callbackToken = process.env.EXOTEL_STATUS_CALLBACK_TOKEN;
    let statusCallbackUrl = process.env.EXOTEL_STATUS_CALLBACK_URL;

    if (statusCallbackUrl && callbackToken) {
        const callbackUrl = new URL(statusCallbackUrl);
        
        if (callbackUrl.protocol !== "https:") throw new Error("Exotel status callback URL must use HTTPS");
        callbackUrl.searchParams.set("token", callbackToken);
        statusCallbackUrl = callbackUrl.toString();
    } else if (!statusCallbackUrl && publicBaseUrl && callbackToken) {
        const baseUrl = new URL(publicBaseUrl);
        if (baseUrl.protocol !== "https:") throw new Error("PUBLIC_BASE_URL must use HTTPS");
        const callbackUrl = new URL("/api/v1/webhooks/exotel/status", baseUrl);
        callbackUrl.searchParams.set("token", callbackToken);
        statusCallbackUrl = callbackUrl.toString();
    }
    const config = {
        baseUrl: process.env.EXOTEL_BASE_URL,
        apiKey: process.env.EXOTEL_API_KEY,
        apiToken: process.env.EXOTEL_API_TOKEN,
        sid: process.env.EXOTEL_SID,
        callerId: process.env.EXOTEL_CALLER_ID,
        streamUrl: process.env.EXOTEL_STREAM_URL,
        statusCallbackUrl,
        callbackToken,
        sampleRate: process.env.EXOTEL_STREAM_SAMPLE_RATE || "24000",
        recordCalls: process.env.EXOTEL_RECORD_CALLS !== "false",
        maxCallSeconds: Number(process.env.EXOTEL_MAX_CALL_SECONDS) || 1800
    };

    const required = [
        "baseUrl",
        "apiKey",
        "apiToken",
        "sid",
        "callerId",
        "streamUrl"
    ];

    for (const key of required) {
        if (!config[key]) {
            throw new Error(
                `Exotel configuration missing: ${key}`
            );
        }
    }

    if (config.sampleRate !== "24000") {
        throw new Error("Exotel stream sample rate must be 24000 to match Gemini Live output PCM audio");
    }
    try {
        if (new URL(config.streamUrl).protocol !== "wss:") throw new Error();
    } catch {
        throw new Error("EXOTEL_STREAM_URL must be a valid public wss:// URL");
    }
    if (!config.callbackToken || !config.statusCallbackUrl) {
        throw new Error("Set EXOTEL_STATUS_CALLBACK_TOKEN and either PUBLIC_BASE_URL or EXOTEL_STATUS_CALLBACK_URL");
    }

    return config;
};


// Validate and prepare WebSocket URL
const getStreamUrl = (streamUrl, sampleRate) => {
    let parsedUrl;

    try {
        parsedUrl = new URL(streamUrl);
    } catch {
        throw new Error("Invalid Exotel Stream URL");
    }

    if (!["ws:", "wss:"].includes(parsedUrl.protocol)) {
        throw new Error("Stream URL must use ws:// or wss://");
    }

    parsedUrl.searchParams.set("sample-rate", sampleRate);

    const finalUrl = parsedUrl.toString();

    if (finalUrl.length > 600) {
        throw new Error("Exotel Stream URL exceeds 600 characters");
    }

    return finalUrl;
};


// Validate student mobile number
export const validateMobile = (mobile) => {
    if (!mobile) {
        throw new Error("Student mobile number is required");
    }

    // E.164 format: + followed by 8 to 15 digits
    if (!/^\+[1-9]\d{7,14}$/.test(String(mobile))) {
        throw new Error(
            "Mobile number must be in E.164 format, e.g. +919876543210"
        );
    }

    return String(mobile);
};


// Initiate outbound AI call
export const initiateCall = async ({
    mobile,
    leadId,
    onRequestStart
}) => {
    const config = getExotelConfig();

    const studentMobile = validateMobile(mobile);

    if (
        leadId === undefined ||
        leadId === null ||
        String(leadId).trim() === ""
    ) {
        throw new Error("Lead ID is required");
    }

    const streamUrl = getStreamUrl(
        config.streamUrl,
        config.sampleRate
    );

    const formData = new FormData();

    // Required Exotel parameters
    formData.append("From", studentMobile);
    formData.append("CallerId", config.callerId);
    formData.append("StreamUrl", streamUrl);
    formData.append("StreamType", "bidirectional");
    formData.append("TimeLimit", String(config.maxCallSeconds));

    // Optional recording configuration
    formData.append(
        "Record",
        config.recordCalls ? "true" : "false"
    );

    // Lead tracking
    formData.append("CustomField", String(leadId));

    // Optional status callback
    if (config.statusCallbackUrl) {
        formData.append(
            "StatusCallback",
            config.statusCallbackUrl
        );

        formData.append(
            "StatusCallbackEvents[]",
            "answered"
        );

        formData.append(
            "StatusCallbackEvents[]",
            "terminal"
        );
    }

    const apiUrl =
        `${config.baseUrl.replace(/\/$/, "")}/v1/Accounts/${config.sid}/Calls/connect`;

    try {
        onRequestStart?.();
        const response = await axios.post(
            apiUrl,
            formData,
            {
                auth: {
                    username: config.apiKey,
                    password: config.apiToken
                },

                headers: {
                    ...formData.getHeaders()
                },

                timeout: 30000
            }
        );

        const callData = parseCallResponse(response.data);

        if (!callData?.Sid) {
            const error = new Error("Exotel response does not contain Call SID");
            error.statusCode = response.status;
            error.exotelResponse = response.data;
            throw error;
        }

        console.log(
            `Exotel Call Initiated | Lead ID: ${leadId} | Call SID: ${callData.Sid}`
        );

        return {
            success: true,

            callSid: callData.Sid,
            status: callData.Status || "initiated",

            mobile: studentMobile,

            direction: callData.Direction || "outbound-api",

            recordingUrl: callData.RecordingUrl || null,

            rawResponse: {
                contentType: response.headers?.["content-type"] || null,
                body: response.data
            }
        };

    } catch (error) {
        const statusCode = error.statusCode || error.response?.status || null;

        const errorDetails = error.exotelResponse || error.response?.data || null;

        console.error("Exotel API Error:", {
            statusCode,
            message: error.message,
            details: errorDetails
        });

        const exotelError = new Error(
            errorDetails
                ? `Exotel API failed: ${JSON.stringify(errorDetails)}`
                : `Exotel API failed: ${error.message}`
        );

        exotelError.statusCode = statusCode;
        exotelError.exotelResponse = errorDetails;

        throw exotelError;
    }
};

export const getCallDetails = async (callSid) => {
    const config = getExotelConfig();
    const apiUrl = `${config.baseUrl.replace(/\/$/, "")}/v1/Accounts/${config.sid}/Calls/${encodeURIComponent(callSid)}.json`;
    
    const response = await axios.get(apiUrl, {
        auth: { username: config.apiKey, password: config.apiToken },
        params: { RecordingUrlValidity: 60 },
        timeout: 15000
    });
    return parseCallResponse(response.data);
};
