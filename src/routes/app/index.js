// Dashboard API for signed-in public accounts (my.homiqueguide.com).
// Mounted at /api/app. Session cookie required; writes need X-HQ-Client.
import { Router } from "express";
import { requireClientHeader, rateLimit } from "../../lib/security.js";
import { loadAccount, requireAccount } from "../../lib/accounts.js";
import org from "./org.js";
import properties from "./properties.js";
import voice from "./voice.js";
import leads from "./leads.js";
import notifications from "./notifications.js";
import business from "./business.js";
import analytics from "./analytics.js";
import uploads from "./uploads.js";
import smart from "./smart.js";
import commerce from "./commerce.js";

const router = Router();
router.use(requireClientHeader, loadAccount, requireAccount);
// Per-account ceiling on writes, on top of the per-IP API limit.
router.use(
  rateLimit({
    name: "app-writes",
    limit: 300,
    windowMs: 10 * 60_000,
    key: (req) => req.account.id,
    skip: (req) => req.method === "GET",
  })
);
router.use("/uploads", uploads);
router.use(smart);
router.use(commerce);
router.use("/properties", properties);
router.use("/voice", voice);
router.use(org);
router.use(leads);
router.use(notifications);
router.use(business);
router.use(analytics);

export default router;
