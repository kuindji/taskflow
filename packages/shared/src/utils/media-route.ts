/** Where the backend serves chat media: minted reads and attachment uploads. */
export const MEDIA_ROUTE_PREFIX = "/api/media";

/**
 * `?preview=<longest side in pixels>` on a minted image URL asks for a small copy. An older
 * backend ignores it and sends the image itself.
 */
export const MEDIA_PREVIEW_PARAM = "preview";
/** The sizes offered: a thumbnail, and an image as wide as the chat. */
export const MEDIA_PREVIEW_SIZES = { thumbnail: 480, chat: 2048 } as const;
/**
 * On a page's URL: the client can show a page whose large media come from URLs of their own. Apps
 * older than this don't ask, and get the page whole.
 */
export const MEDIA_LIGHT_PAGE_PARAM = "light";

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

/**
 * The origin of a full media read URL, else null. Text matching only: the phone's `URL` is not
 * complete.
 */
export function mediaReadOrigin(url: string): string | null {
    const match = /^(https?:\/\/[^/?#@\\]+)(\/[^?#]*)/i.exec(url);
    return match && matchMediaRoute("GET", match[2])?.kind === "read"
        ? match[1].toLowerCase()
        : null;
}
