import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import callRoutes from "./routes/call.routes.js";
import recordingRoutes from "./routes/recording.route.js";
import { handleExotelStatusCallback } from "./controllers/exotel-webhook.controller.js";

const app = express();

// Allowed frontend origins
const allowedOrigins = ["http://localhost:5173"].filter(Boolean);

// CORS Configuration
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.includes(origin)) {
        callback(null, true);
        return;
      }

      callback(new Error("Not allowed by CORS"));
    },
    credentials: true
  })
);

// Body Parsers
app.use(express.json({ limit: "10mb" }));
app.use(
  express.urlencoded({
    limit: "10mb",
    extended: true
  })
);

// Cookie Parser
app.use(cookieParser());

// Static Files
app.use(express.static("public"));

// Health Check API
app.get("/health", (req, res) => {
  res.status(200).json({
    success: true,
    message: "AI Calling Agent Backend is running"
  });
});

// routes for middleware

app.use("/api/v1/calls", callRoutes);
app.use("/api/v1/recording", recordingRoutes);  
app.post("/api/v1/webhooks/exotel/status", handleExotelStatusCallback);

export default app;
