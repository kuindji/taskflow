/** Where the backend serves chat media: minted reads and attachment uploads. */
export const MEDIA_ROUTE_PREFIX = "/api/media";

type MediaRouteMatch =
    { kind: "read"; token: string; name: string } | { kind: "upload" | "preflight"; token: string };

/** A signer token: `base64url(claims) + "." + base64url(mac)`. */
const TOKEN = "[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+";
const READ_PATH = new RegExp(`^${MEDIA_ROUTE_PREFIX}/(${TOKEN})/([^/]+)$`);
const UPLOAD_PATH = new RegExp(`^${MEDIA_ROUTE_PREFIX}/upload/(${TOKEN})$`);

/**
 * The exact media routes the token alone authenticates: `GET|HEAD
 * /api/media/<token>/<name>` and `POST|OPTIONS /api/media/upload/<token>`.
 * Shared by the backend's auth check and route and the desktop app's download
 * check, so all agree on the shape. `name` is the decoded last segment; a name
 * that does not decode is no match.
 */
export function matchMediaRoute(method: string, pathname: string): MediaRouteMatch | null {
    if (method === "GET" || method === "HEAD") {
        const match = READ_PATH.exec(pathname);
        if (!match) return null;
        try {
            return { kind: "read", token: match[1], name: decodeURIComponent(match[2]) };
        } catch {
            return null;
        }
    }
    if (method === "POST" || method === "OPTIONS") {
        const match = UPLOAD_PATH.exec(pathname);
        if (!match) return null;
        return { kind: method === "POST" ? "upload" : "preflight", token: match[1] };
    }
    return null;
}
