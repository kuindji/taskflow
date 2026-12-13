import { realpath, stat } from "fs/promises";
import { extname, resolve, sep } from "path";

export const MOBILE_CSP =
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self' wss: ws:; img-src 'self' data: blob:; frame-ancestors 'none'";

const MIME_TYPES: Record<string, string> = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff": "font/woff",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
    ".map": "application/json; charset=utf-8",
};

function baseSecurityHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
        "Content-Security-Policy": MOBILE_CSP,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        ...extra,
    };
}

function isWithinRoot(root: string, candidate: string): boolean {
    return candidate === root || candidate.startsWith(root + sep);
}

async function resolveContainedFile(rootReal: string, filePath: string): Promise<string | null> {
    try {
        const info = await stat(filePath);
        if (!info.isFile()) return null;
        const real = await realpath(filePath);
        if (!isWithinRoot(rootReal, real)) return null;
        return real;
    } catch {
        return null;
    }
}

export async function serveMobileStatic(
    _req: Request,
    url: URL,
    mobileDir: string | undefined,
): Promise<Response> {
    if (!mobileDir) {
        return new Response("Mobile companion bundle is not available", {
            status: 404,
            headers: baseSecurityHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
        });
    }

    let rootReal: string;
    try {
        rootReal = await realpath(resolve(mobileDir));
    } catch {
        return new Response("Mobile companion bundle is not available", {
            status: 404,
            headers: baseSecurityHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
        });
    }

    const rawSuffix = url.pathname === "/mobile" ? "" : url.pathname.slice("/mobile/".length);

    let decodedSuffix: string;
    try {
        decodedSuffix = decodeURIComponent(rawSuffix);
    } catch {
        return new Response("Bad Request", {
            status: 400,
            headers: baseSecurityHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
        });
    }

    if (decodedSuffix.includes("\0") || decodedSuffix.includes("\\")) {
        return new Response("Forbidden", {
            status: 403,
            headers: baseSecurityHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
        });
    }

    const segments = decodedSuffix.split("/").filter((seg) => seg.length > 0);
    if (segments.some((seg) => seg === "." || seg === "..")) {
        return new Response("Forbidden", {
            status: 403,
            headers: baseSecurityHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
        });
    }

    const relPath = segments.length === 0 ? "index.html" : segments.join("/");
    const rootResolved = resolve(mobileDir);
    const candidate = resolve(rootResolved, relPath);
    if (!isWithinRoot(rootResolved, candidate)) {
        return new Response("Forbidden", {
            status: 403,
            headers: baseSecurityHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
        });
    }

    const contained = await resolveContainedFile(rootReal, candidate);
    if (contained) {
        const ext = extname(contained).toLowerCase();
        const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
        const isImmutableAsset = segments[0] === "assets" && segments.length > 1;
        const cacheControl = isImmutableAsset ? "public, max-age=31536000, immutable" : "no-cache";
        return new Response(Bun.file(contained), {
            status: 200,
            headers: baseSecurityHeaders({
                "Content-Type": contentType,
                "Cache-Control": cacheControl,
            }),
        });
    }

    // SPA fallback for extensionless /mobile/* routes (e.g. /mobile/pair, /mobile/tasks/123).
    const lastSegment = segments[segments.length - 1] ?? "";
    if (extname(lastSegment) === "") {
        const indexPath = await resolveContainedFile(rootReal, resolve(rootResolved, "index.html"));
        if (indexPath) {
            return new Response(Bun.file(indexPath), {
                status: 200,
                headers: baseSecurityHeaders({
                    "Content-Type": "text/html; charset=utf-8",
                    "Cache-Control": "no-cache",
                }),
            });
        }
    }

    return new Response("Not Found", {
        status: 404,
        headers: baseSecurityHeaders({ "Content-Type": "text/plain; charset=utf-8" }),
    });
}
