/** The words that may stay in the address of a page or route that works without signing in. Everything else there can be a token. */
const PUBLIC_WORDS = new Set([
  "public", "portal", "client-portal", "share", "calendar", "content", "content-calendar", "proposal", "proposals",
  "approve", "reject", "request-changes", "ideas", "posts", "pin-comment", "accept", "sign",
]);
const PUBLIC_ROOTS = new Set(["public", "portal", "share", "content-calendar"]);
const PLAIN_WORD = /^[a-z][a-z-]{0,22}$/i;

/**
 * The address without anything private in it: no host, query or fragment, and `:id` in place of every id, date and token.
 * Used for text that leaves the server log (error alerts) and for paths a browser sends. The access log has its own
 * lighter mask, maskPublicTokens in middleware/errorHandler.ts. Pure: no imports, and it never throws.
 */
export function maskPath(url: string): string {
  if (typeof url !== "string") return "";
  const path = url.split(/[?#]/, 1)[0].replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, "");
  const segments = path.split("/");

  // The first real segment after an optional /api and /v1 decides which rule applies.
  let start = segments.findIndex(Boolean);
  const skip = (word: string) => {
    if (start < 0 || segments[start].toLowerCase() !== word) return;
    const next = segments.findIndex((s, i) => i > start && s !== "");
    start = next;
  };
  skip("api");
  skip("v1");
  if (start < 0) return path;

  const isPublic = PUBLIC_ROOTS.has(segments[start].toLowerCase());
  return segments
    .map((segment, i) => {
      if (segment === "" || i < start) return segment;
      if (isPublic) return PUBLIC_WORDS.has(segment.toLowerCase()) ? segment : ":id";
      return PLAIN_WORD.test(segment) || segment.toLowerCase() === "v1" ? segment : ":id";
    })
    .join("/");
}
