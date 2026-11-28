
import crypto from "crypto";

const requireInternalAuth = (req, res, next) => {
    const expectedKey = process.env.INTERNAL_API_KEY;
    const providedKey = req.headers["x-internal-api-key"];

    if (!expectedKey) {
        console.error("INTERNAL_API_KEY is not configured");

        return res.status(503).json({
            success: false,
            message: "Calling service is not configured"
        });
    }

    if (
        typeof providedKey !== "string" ||
        providedKey.length !== expectedKey.length
    ) {
        return res.status(401).json({
            success: false,
            message: "Unauthorized access"
        });
    }

    const expectedBuffer = Buffer.from(expectedKey);
    const providedBuffer = Buffer.from(providedKey);

    if (!crypto.timingSafeEqual(expectedBuffer, providedBuffer)) {
        return res.status(401).json({
            success: false,
            message: "Unauthorized access"
        });
    }

    next();
};

export default requireInternalAuth;
