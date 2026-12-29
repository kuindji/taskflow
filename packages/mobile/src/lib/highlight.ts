import Prism from "prismjs";
import "prismjs/components/prism-typescript";
import "prismjs/components/prism-jsx";
import "prismjs/components/prism-tsx";
import "prismjs/components/prism-json";
import "prismjs/components/prism-bash";
import "prismjs/components/prism-yaml";
import "prismjs/components/prism-python";
import "prismjs/components/prism-swift";
import "prismjs/components/prism-go";
import "prismjs/components/prism-rust";
import "prismjs/components/prism-diff";
import "prismjs/components/prism-sql";

import type { MobileTheme } from "./theme-build";

export type CodeTokenRole =
    | "plain"
    | "keyword"
    | "string"
    | "number"
    | "comment"
    | "function"
    | "type"
    | "punctuation"
    | "operator"
    | "variable";

export interface CodeSpan {
    text: string;
    role: CodeTokenRole;
}

const ALIASES: Record<string, string> = {
    ts: "typescript",
    js: "javascript",
    sh: "bash",
    shell: "bash",
    zsh: "bash",
    py: "python",
    yml: "yaml",
    rs: "rust",
    html: "markup",
    xml: "markup",
};

const ROLE_BY_TYPE: Record<string, CodeTokenRole> = {
    keyword: "keyword",
    boolean: "keyword",
    atrule: "keyword",
    builtin: "function",
    "class-name": "type",
    function: "function",
    "function-variable": "function",
    string: "string",
    char: "string",
    "template-string": "string",
    "attr-value": "string",
    regex: "string",
    number: "number",
    comment: "comment",
    prolog: "comment",
    doctype: "comment",
    punctuation: "punctuation",
    operator: "operator",
    "attr-name": "variable",
    property: "variable",
    variable: "variable",
    constant: "variable",
    symbol: "variable",
    important: "variable",
    tag: "keyword",
    inserted: "string",
    deleted: "keyword",
};

function roleOf(token: Prism.Token, inherited: CodeTokenRole): CodeTokenRole {
    const direct = ROLE_BY_TYPE[token.type];
    if (direct) return direct;
    if (typeof token.alias === "string") {
        return ROLE_BY_TYPE[token.alias] ?? inherited;
    }
    if (Array.isArray(token.alias)) {
        for (const alias of token.alias) {
            const mapped = ROLE_BY_TYPE[alias];
            if (mapped) return mapped;
        }
    }
    return inherited;
}

function flatten(
    tokens: (string | Prism.Token)[],
    inherited: CodeTokenRole,
    out: CodeSpan[],
): void {
    for (const token of tokens) {
        if (typeof token === "string") {
            if (token !== "") out.push({ text: token, role: inherited });
        } else if (typeof token.content === "string") {
            out.push({ text: token.content, role: roleOf(token, inherited) });
        } else if (Array.isArray(token.content)) {
            flatten(token.content, roleOf(token, inherited), out);
        } else {
            flatten([token.content], roleOf(token, inherited), out);
        }
    }
}

function splitLines(spans: CodeSpan[]): CodeSpan[][] {
    const lines: CodeSpan[][] = [[]];
    for (const span of spans) {
        span.text.split("\n").forEach((part, index) => {
            if (index > 0) lines.push([]);
            if (part !== "") lines[lines.length - 1]?.push({ text: part, role: span.role });
        });
    }
    return lines;
}

/** Highlights code into one span array per line. An unknown language gives all `plain`. */
export function highlightCode(code: string, language: string | undefined): CodeSpan[][] {
    const name = language ? (ALIASES[language.toLowerCase()] ?? language.toLowerCase()) : undefined;
    const grammar = name ? Prism.languages[name] : undefined;
    if (!grammar) return splitLines([{ text: code, role: "plain" }]);
    const spans: CodeSpan[] = [];
    flatten(Prism.tokenize(code, grammar), "plain", spans);
    return splitLines(spans);
}

/** Theme colour for a token role; tokens follow the machine's ANSI palette. */
export function codeRoleColor(role: CodeTokenRole, theme: MobileTheme): string {
    switch (role) {
        case "keyword":
            return theme.ansi.magenta;
        case "string":
            return theme.ansi.green;
        case "number":
            return theme.ansi.yellow;
        case "comment":
            return theme.mutedForeground;
        case "function":
            return theme.ansi.blue;
        case "type":
            return theme.ansi.cyan;
        case "operator":
            return theme.ansi.cyan;
        case "variable":
            return theme.ansi.red;
        case "punctuation":
        case "plain":
            return theme.foreground;
    }
}
