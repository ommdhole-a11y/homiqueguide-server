import express from "express";
import fs from "fs";
import path from "path";
import cors from "cors";
import db, { uploadsDir } from "./db.js";
import { storageDriver, mediaBaseUrl } from "./lib/storage.js";
import { isOpenFile, signatureOk } from "./lib/privateFiles.js";
import authRoutes from "./routes/auth.js";
import accountRoutes from "./routes/account.js";
import propertyRoutes from "./routes/properties.js";
import leadRoutes from "./routes/leads.js";
import faqRoutes from "./routes/faqs.js";
import seoRoutes from "./routes/seo.js";
import settingsRoutes from "./routes/settings.js";
import publicRoutes from "./routes/public.js";
import dashboardRoutes from "./routes/dashboard.js";
import bannerRoutes from "./routes/banners.js";
import blogRoutes from "./routes/blog.js";
import newsRoutes from "./routes/news.js";
import uploadRoutes from "./routes/uploads.js";
import appRoutes from "./routes/app/index.js";
import adminRoutes from "./routes/admin.js";
import adminListingRoutes from "./routes/adminListings.js";
import publicSmartRoutes from "./routes/publicSmart.js";
import publicPlacesRoutes from "./routes/publicPlaces.js";
import adminSmartRoutes from "./routes/adminSmart.js";
import adminMailRoutes from "./routes/adminMail.js";
import adminOutreachRoutes from "./routes/adminOutreach.js";
import adminStaffRoutes from "./routes/adminStaff.js";
import adminBuilderRoutes from "./routes/adminBuilders.js";
import adminCommerceRoutes from "./routes/adminCommerce.js";
import publicCommerceRoutes from "./routes/publicCommerce.js";
import adminWhatsappRoutes from "./routes/adminWhatsapp.js";
import { securityHeaders, rateLimit, isProduction, isTrustedServer } from "./lib/security.js";
import { logLine, requestMetrics } from "./lib/metrics.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  // nginx sits in front; trust exactly one proxy hop for req.ip.
  app.set("trust proxy", 1);

  const allowedOrigins = (process.env.CORS_ORIGINS || "")
    .split(",")
    .map((o) => o.trim())
    .filter(Boolean);

  app.use(requestMetrics);
  app.use(securityHeaders);
  app.use(
    cors({
      origin(origin, callback) {
        // No Origin header: same-origin, server-side fetches (Next.js) or curl.
        if (!origin) return callback(null, true);
        if (allowedOrigins.includes(origin)) return callback(null, true);
        // Local development without a list allows any origin; production never does.
        if (allowedOrigins.length === 0 && !isProduction()) return callback(null, true);
        return callback(null, false);
      },
      credentials: true,
    })
  );
  // The raw body is kept only for webhooks, which sign it.
  app.use(express.json({ limit: "1mb", verify: (req, _res, buf) => { if (/^\/api\/public\/(whatsapp|payments\/)/.test(req.originalUrl)) req.rawBody = buf; } }));

  // Broad per-IP ceiling for the whole API; tighter limits sit on auth routes.
  app.use("/api", rateLimit({ name: "api", limit: 600, windowMs: 60_000, skip: isTrustedServer }));

  // Also reads the database, so a deploy that cannot open it counts as failed.
  app.get("/api/health", (_req, res) => {
    db.prepare("SELECT 1 FROM users LIMIT 1").get();
    res.json({ ok: true, service: "homiqueguide-server", regions: ["India", "UK", "US"] });
  });

  app.use("/api/auth", authRoutes);
  app.use("/api/account", accountRoutes);
  app.use("/api/properties", propertyRoutes);
  app.use("/api/leads", leadRoutes);
  app.use("/api/faqs", faqRoutes);
  app.use("/api/seo-pages", seoRoutes);
  app.use("/api/settings", settingsRoutes);
  app.use("/api/dashboard", dashboardRoutes);
  app.use("/api/public", publicPlacesRoutes);
  app.use("/api/public", publicSmartRoutes);
  app.use("/api/public", publicCommerceRoutes);
  app.use("/api/public", publicRoutes);
  app.use("/api/banners", bannerRoutes);
  app.use("/api/blog", blogRoutes);
  app.use("/api/news", newsRoutes);
  app.use("/api/uploads", uploadRoutes);
  app.use("/api/app", appRoutes);
  app.use("/api/admin/listings", adminListingRoutes);
  app.use("/api/admin/builders", adminBuilderRoutes);
  app.use("/api/admin/whatsapp", adminWhatsappRoutes);
  app.use("/api/admin/outreach", adminOutreachRoutes);
  app.use("/api/admin/staff", adminStaffRoutes);
  app.use("/api/admin", adminMailRoutes); // before the others: mail staff may open only this
  app.use("/api/admin", adminSmartRoutes);
  app.use("/api/admin", adminCommerceRoutes);
  app.use("/api/admin", adminRoutes);

  // Papers need a signed link (lib/privateFiles.js). Only files that exist here
  // are checked, so the redirects to cloud storage below keep working.
  app.use("/uploads", (req, res, next) => {
    let name;
    try {
      name = path.posix.normalize(decodeURIComponent(req.path)).replace(/^\/+/, "");
    } catch {
      return res.status(400).json({ error: "Bad address." });
    }
    if (name.includes("/") || !fs.existsSync(path.join(uploadsDir, name))) return next();
    if (isOpenFile(name)) return next();
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Robots-Tag", "noindex");
    if (!signatureOk(name, req.query.t)) return res.status(403).json({ error: "This file is private. Open it again from your account." });
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
    res.sendFile(name, { root: uploadsDir, cacheControl: false });
  });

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
  // Images moved to cloud storage: old /uploads links keep working by
  // redirecting to the new address once the local copy is gone.
  app.get("/uploads/*", (req, res, next) => {
    if (storageDriver() === "local") return next();
    const rest = req.path.slice("/uploads/".length);
    if (/^(properties|banners|blog)\/([a-z0-9-]+\/){1,3}[A-Za-z0-9_-]+\.webp$/.test(rest)) {
      return res.redirect(301, `${mediaBaseUrl()}/${rest}`);
    }
    const flat = /^([A-Za-z0-9_-]+?)(-640|-1080)?\.webp$/.exec(rest);
    if (flat) {
      const row = db.prepare("SELECT key FROM media_files WHERE key LIKE ? ESCAPE '\\' LIMIT 1").get(`%/legacy/${flat[1].replace(/[\\%_]/g, "\\$&")}.webp`);
      if (row) return res.redirect(301, `${mediaBaseUrl()}/${row.key.replace(/\.webp$/, `${flat[2] || ""}.webp`)}`);
    }
    next();
  });

  app.use("/api", (_req, res) => res.status(404).json({ error: "Not found." }));

  // Never leak internal error text to clients; it goes to the server log.
  app.use((err, req, res, _next) => {
    if (err?.type === "entity.parse.failed") return res.status(400).json({ error: "Invalid JSON body." });
    if (err?.type === "entity.too.large") return res.status(413).json({ error: "Request is too large." });
    const status = Number(err?.status) >= 400 && Number(err?.status) < 500 ? Number(err.status) : 500;
    if (status === 500) logLine("error", err?.message || "Unknown error", { id: req.id, stack: err?.stack });
    res.status(status).json({ error: status === 500 ? "Something went wrong. Please try again." : err.message });
  });

  return app;
}
