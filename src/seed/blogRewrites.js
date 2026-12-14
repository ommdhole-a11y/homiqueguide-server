// December 2026 rewrite of the starting articles, applied once by migration
// 009_blog_rewrite_dec_2026. After that they are edited in the admin panel.
import { rewrites1 } from "./blogRewrites1.js";
import { rewrites2 } from "./blogRewrites2.js";

export const BLOG_REWRITES_DEC_2026 = [...rewrites1, ...rewrites2];
