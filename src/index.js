import "dotenv/config";
import express from "express";
import cors from "cors";
import db, { uploadsDir } from "./db.js";
import { seed } from "./seed.js";
import authRoutes from "./routes/auth.js";
import propertyRoutes from "./routes/properties.js";
import leadRoutes from "./routes/leads.js";
import faqRoutes from "./routes/faqs.js";
import seoRoutes from "./routes/seo.js";
import settingsRoutes from "./routes/settings.js";
import publicRoutes from "./routes/public.js";
import dashboardRoutes from "./routes/dashboard.js";
import bannerRoutes from "./routes/banners.js";
import uploadRoutes from "./routes/uploads.js";
import { optimizeUploads } from "./optimizeUploads.js";

const userCount = db.prepare("SELECT COUNT(*) AS c FROM users").get().c;
if (userCount === 0) {
  seed();
}

const app = express();
const port = Number(process.env.PORT) || 4000;

const allowedOrigins = (process.env.CORS_ORIGINS || "")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

app.use(
  cors({
    origin(origin, callback) {
      if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(new Error(`CORS blocked for origin: ${origin}`));
      }
    },
    credentials: true,
  })
);
app.use(express.json({ limit: "1mb" }));

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    service: "homiqueguide-server",
    regions: ["India", "UK", "US"],
  });
});

app.use("/api/auth", authRoutes);
app.use("/api/properties", propertyRoutes);
app.use("/api/leads", leadRoutes);
app.use("/api/faqs", faqRoutes);
app.use("/api/seo-pages", seoRoutes);
app.use("/api/settings", settingsRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/public", publicRoutes);
app.use("/api/banners", bannerRoutes);
app.use("/api/uploads", uploadRoutes);

// Uploaded images: file names are random and never reused, so cache hard.
app.use(
  "/uploads",
  express.static(uploadsDir, {
    immutable: true,
    maxAge: "365d",
    index: false,
    setHeaders: (res) => {
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    },
  })
);

app.use((err, _req, res, _next) => {
  console.error(err);
  res.status(500).json({ error: err.message || "Internal server error." });
});

app.listen(port, () => {
  console.log(`HomiqueGuide API running on http://localhost:${port}`);
  optimizeUploads().catch((e) => console.error("Upload optimisation failed:", e.message));
});
