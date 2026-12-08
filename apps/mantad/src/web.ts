import { createReadStream, realpathSync, statSync, type ReadStream } from "node:fs";
import { extname, join } from "node:path";
import { isInside } from "@manta/runner";

/**
 * The web UI's delivery rules, shared by the two things that serve it: nginx (the edge) and the daemon itself when
 * there is no nginx. One set of types, headers and path rules, so the UI behaves the same either way.
 */

/** The web UI loads nothing from anywhere else, runs no inline script and cannot be framed. */
export const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/** The types of what the UI is made of. Anything else is a download, never something a browser runs. */
export const MIME_TYPES: Readonly<Record<string, string>> = {
  html: "text/html",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  json: "application/json",
  map: "application/json",
  webmanifest: "application/manifest+json",
  svg: "image/svg+xml",
  png: "image/png",
  ico: "image/x-icon",
  woff2: "font/woff2",
  txt: "text/plain",
};
export const FALLBACK_TYPE = "application/octet-stream";

export const contentTypeOf = (path: string): string => MIME_TYPES[extname(path).slice(1).toLowerCase()] ?? FALLBACK_TYPE;

export const IMMUTABLE_CACHE = "public, max-age=31536000, immutable";

/** Headers every response carries; the static ones add their cache rule and the CSP. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = {
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "x-frame-options": "DENY",
};

export type StaticFile = { stream: ReadStream; type: string; size: number; cache: string };

/**
 * The file a URL path names under `root`, or undefined. Refuses anything that is not a plain file inside the root:
 * dot segments and dotfiles, backslashes, NUL, malformed escapes, and symlinks that lead outside (the real path is
 * compared, not the spelled one). A path without an extension that names no file gets `index.html`: the app's own routes.
 */
export function openStatic(root: string, urlPath: string): StaticFile | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return undefined;
  }
  if (decoded.includes("\0") || decoded.includes("\\") || !decoded.startsWith("/")) return undefined;
  const segments = decoded.split("/").filter((s) => s !== "");
  if (segments.some((s) => s.startsWith("."))) return undefined;

  const realRoot = realpathSync(root);
  const plain = (...parts: string[]): string | undefined => {
    try {
      const real = realpathSync(join(realRoot, ...parts));
      return isInside(realRoot, real) && statSync(real).isFile() ? real : undefined;
    } catch {
      return undefined;
    }
  };
  const direct = segments.length ? plain(...segments) : undefined;
  const hit = direct ?? (extname(decoded) === "" && segments[0] !== "assets" ? plain("index.html") : undefined);
  if (!hit) return undefined;
  const isIndex = hit.endsWith("/index.html") && hit === plain("index.html");
  return { stream: createReadStream(hit), type: contentTypeOf(hit), size: statSync(hit).size, cache: isIndex ? "no-store" : segments[0] === "assets" ? IMMUTABLE_CACHE : "no-store" };
}
