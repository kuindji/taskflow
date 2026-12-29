const EXT_TO_LANGUAGE: Record<string, string> = {
    ts: "typescript",
    tsx: "typescript",
    js: "javascript",
    jsx: "javascript",
    json: "json",
    md: "markdown",
    css: "css",
    html: "html",
    py: "python",
    rs: "rust",
    go: "go",
    swift: "swift",
    yml: "yaml",
    yaml: "yaml",
    toml: "ini",
    sh: "shell",
    bash: "shell",
};

function getLanguage(path: string): string {
    const fileName = path.split(/[\\/]/).pop() ?? "";
    const dotIndex = fileName.lastIndexOf(".");
    if (dotIndex <= 0) return "plaintext";
    const ext = fileName.slice(dotIndex + 1).toLowerCase();
    return EXT_TO_LANGUAGE[ext] ?? "plaintext";
}

export { getLanguage };
