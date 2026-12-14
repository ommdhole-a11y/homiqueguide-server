// Starting blog articles, added once by migration 008_blog_posts.
import { posts1 } from "./blogPosts1.js";
import { posts2 } from "./blogPosts2.js";
import { extras, extras2 } from "./blogExtras.js";

// Each extra section goes just before the post's closing summary heading.
const withExtras = (p) => {
  const extra = (extras[p.slug] || "") + (extras2[p.slug] || "");
  if (!extra) return p;
  const mark = p.content.lastIndexOf("<h2>Key takeaways</h2>") >= 0 ? "<h2>Key takeaways</h2>" : "<h2>Quick checklist</h2>";
  const at = p.content.lastIndexOf(mark);
  return { ...p, content: at < 0 ? p.content + extra : p.content.slice(0, at) + extra.trim() + "\n\n" + p.content.slice(at) };
};

export const SEED_BLOG_POSTS = [...posts1, ...posts2].map(withExtras);
