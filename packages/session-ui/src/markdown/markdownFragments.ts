// Adapted from t3code (MIT, https://github.com/pingdotgg/t3code, 33ee8713): apps/web/src/components/chat/markdownFragments.ts, apps/web/src/components/chat/markdownHast.logic.ts
import type { MouseEvent as ReactMouseEvent } from "react";

const SANITIZED_FRAGMENT_PREFIX = "user-content-";

function hastPlainTextDeep(node: unknown): string {
    if (!node || typeof node !== "object") return "";
    if (
        "type" in node &&
        node.type === "text" &&
        "value" in node &&
        typeof node.value === "string"
    ) {
        return node.value;
    }
    if (!("children" in node) || !Array.isArray(node.children)) return "";
    return node.children.map(hastPlainTextDeep).join("");
}

function decodeMarkdownFragmentId(href: string): string {
    const encodedId = href.slice(1);
    try {
        return decodeURIComponent(encodedId);
    } catch {
        return encodedId;
    }
}

function normalizeSanitizedFragmentId(id: string): string {
    let normalizedId = id;
    while (normalizedId.startsWith(SANITIZED_FRAGMENT_PREFIX)) {
        normalizedId = normalizedId.slice(SANITIZED_FRAGMENT_PREFIX.length);
    }
    return normalizedId;
}

export function normalizeMarkdownFragmentId(hrefOrId: string): string {
    const raw = hrefOrId.startsWith("#") ? decodeMarkdownFragmentId(hrefOrId) : hrefOrId;
    return normalizeSanitizedFragmentId(raw);
}

function findMarkdownFragmentTarget(anchor: HTMLAnchorElement, href: string): HTMLElement | null {
    const decodedId = decodeMarkdownFragmentId(href);
    // Add the sanitizer prefix without stripping prefixes that belong to the authored slug.
    const sanitizedId = `${SANITIZED_FRAGMENT_PREFIX}${decodedId}`;
    const normalizedId = normalizeSanitizedFragmentId(decodedId);
    const matchesFragment = (element: HTMLElement) =>
        element.id === decodedId || normalizeSanitizedFragmentId(element.id) === normalizedId;
    const markdownRoot = anchor.closest<HTMLElement>(".sdk-markdown");
    if (markdownRoot) {
        const localTargets = Array.from(markdownRoot.querySelectorAll<HTMLElement>("[id]"));
        const localTarget =
            localTargets.find((element) => element.id === sanitizedId) ??
            localTargets.find(matchesFragment);
        if (localTarget) return localTarget;
    }

    return (
        document.getElementById(sanitizedId) ??
        document.getElementById(decodedId) ??
        Array.from(document.querySelectorAll<HTMLElement>("[id]")).find(matchesFragment) ??
        null
    );
}

export function handleMarkdownFragmentClick(
    event: ReactMouseEvent<HTMLAnchorElement>,
    href: string,
): void {
    if (
        event.defaultPrevented ||
        event.button !== 0 ||
        event.metaKey ||
        event.ctrlKey ||
        event.shiftKey ||
        event.altKey
    ) {
        return;
    }

    // Never let the browser follow the fragment or write it to the URL.
    event.preventDefault();
    findMarkdownFragmentTarget(event.currentTarget, href)?.scrollIntoView({ block: "start" });
}

interface HeadingHastNode {
    type?: string;
    tagName?: string;
    properties?: Record<string, unknown>;
    children?: HeadingHastNode[];
}

// GitHub keeps Ruby's \p{Word} (UTS #18 \w), spaces and hyphens.
export function githubHeadingSlug(text: string): string {
    return text
        .trim()
        .toLowerCase()
        .replace(/[^\p{Alphabetic}\p{M}\p{Nd}\p{Pc}\p{Join_Control} -]/gu, "")
        .replace(/ /g, "-");
}

/**
 * Adds GitHub-style `user-content-<slug>` heading IDs so fragment links work
 * without colliding with app element IDs.
 */
export function rehypeHeadingIds() {
    return (tree: HeadingHastNode) => {
        const taken = new Set<string>();
        const collect = (node: HeadingHastNode) => {
            const id = node.properties?.id;
            if (typeof id === "string") taken.add(id);
            node.children?.forEach(collect);
        };
        collect(tree);
        const nextSuffix = new Map<string, number>();
        const visit = (node: HeadingHastNode) => {
            if (node.type === "element" && node.tagName && /^h[1-6]$/.test(node.tagName)) {
                const slug = githubHeadingSlug(hastPlainTextDeep(node));
                if (node.properties?.id === undefined && slug) {
                    let count = nextSuffix.get(slug) ?? 0;
                    let id = `${SANITIZED_FRAGMENT_PREFIX}${slug}`;
                    while (taken.has(id)) {
                        count += 1;
                        id = `${SANITIZED_FRAGMENT_PREFIX}${slug}-${count}`;
                    }
                    nextSuffix.set(slug, count);
                    taken.add(id);
                    node.properties = { ...node.properties, id };
                }
                return;
            }
            node.children?.forEach(visit);
        };
        visit(tree);
    };
}
