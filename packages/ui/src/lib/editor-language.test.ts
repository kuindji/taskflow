import { describe, expect, test } from "bun:test";
import { getLanguage } from "./editor-language";

describe("getLanguage", () => {
    test("maps Swift files to the swift Monaco language", () => {
        expect(getLanguage("Sources/App/ContentView.swift")).toBe("swift");
        expect(getLanguage("Package.swift")).toBe("swift");
        expect(getLanguage("C:\\project\\Main.SWIFT")).toBe("swift");
    });

    test("maps existing supported extensions", () => {
        expect(getLanguage("src/index.ts")).toBe("typescript");
        expect(getLanguage("src/App.tsx")).toBe("typescript");
        expect(getLanguage("scripts/run.sh")).toBe("shell");
        expect(getLanguage("config.yaml")).toBe("yaml");
    });

    test("falls back to plaintext for unknown, extensionless, or dotfile paths", () => {
        expect(getLanguage("/tmp/swift")).toBe("plaintext");
        expect(getLanguage("a.b/swift")).toBe("plaintext");
        expect(getLanguage(".swift")).toBe("plaintext");
        expect(getLanguage("README.unknown")).toBe("plaintext");
    });
});
