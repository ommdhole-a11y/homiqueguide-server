// Articles do not send readers to outside sources: a "Sources" section is removed
// and links to other websites become plain words. Links to our own sites stay.
const OWN = /^(?:https?:)?\/\/(?:[a-z0-9-]+\.)*homiqueguide\.com(?:[/?#]|$)/i;

export function withoutSourceLinks(html) {
  return String(html || "")
    .replace(/<h([2-4])[^>]*>\s*(?:<strong>\s*)?(?:Official\s+)?(?:Sources?|References)\s*:?\s*(?:<\/strong>\s*)?<\/h\1>[\s\S]*?(?=<h[2-4][\s>]|$)/gi, "")
    .replace(/<a\s[^>]*?href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (all, href, words) => (/^(?:https?:)?\/\//i.test(href) && !OWN.test(href) ? words : all))
    .trim();
}
