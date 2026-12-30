// Admin: builder pages. Mounted at /api/admin/builders. Every change is audited.
import { Router } from "express";
import db from "../db.js";
import { requireAuth } from "../middleware/auth.js";
import { audit } from "../lib/security.js";
import { builderProjects, getBuilder, mapBuilder, namesWithoutPage, readBuilder, saveBuilder } from "../lib/builders.js";

const router = Router();
router.use(requireAuth);
const view = (b) => ({ ...mapBuilder(b, { staff: true }), projects: builderProjects(b).length, enquiries: db.prepare("SELECT COUNT(*) n FROM leads WHERE builder_id = ? AND deleted_at IS NULL").get(b.id).n });

router.get("/", (_req, res) => res.json({ data: { builders: db.prepare("SELECT * FROM builders ORDER BY name COLLATE NOCASE").all().map(view), suggestions: namesWithoutPage() } }));
const save = (req, res) => {
  const old = req.params.id ? getBuilder(req.params.id) : null;
  if (req.params.id && !old) return res.status(404).json({ error: "Builder page not found." });
  const { fields, row } = readBuilder(req.body || {}, old);
  if (fields) return res.status(400).json({ error: "Please fix the marked fields.", fields });
  const b = saveBuilder(row, old?.id);
  audit(req, "builder_page.saved", { entity: "builder", entityId: b.id, meta: { slug: b.slug, active: Boolean(b.active), agreed: b.agreed_at } });
  res.status(old ? 200 : 201).json({ data: view(b) });
};
router.post("/", save);
router.put("/:id", save);
export default router;
