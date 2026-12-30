/** The short code shown ahead of a project's name in a selector: "TF" for Task Flow. */
export function projectCodeWell(name: string): string {
    const tokens = name
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .split(/[\s._\-/]+/)
        .map((part) => part.replace(/[^a-zA-Z0-9]/g, ""))
        .filter((part) => part.length > 0);
    if (tokens.length >= 2) {
        return tokens
            .slice(0, 4)
            .map((part) => part[0] ?? "")
            .join("")
            .toUpperCase();
    }
    const single = tokens[0] ?? name.replace(/[^a-zA-Z0-9]/g, "");
    if (!single) return "PRJ";
    return single.slice(0, single.length <= 4 ? single.length : 3).toUpperCase();
}
