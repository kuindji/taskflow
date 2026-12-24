import { describe, expect, it } from "bun:test";
import { describeCommand, describeFolder, plainArguments } from "../../src/services/server-label";

describe("describeCommand", () => {
    const cases: Array<[argv: string[], label: string]> = [
        [["node", "/p/node_modules/.bin/expo", "start", "--port", "8086"], "expo start"],
        [["node", "/p/node_modules/vite/bin/vite.js", "--host"], "vite"],
        [["node", "node_modules/vite/bin/vite.js"], "vite"],
        [["node", "/p/node_modules/@scope/tool/dist/cli.js", "serve"], "@scope/tool serve"],
        [["/Users/me/.bun/bin/bun", "run", "src/index.ts"], "bun run src/index.ts"],
        [["/x/python3", "-I", "/p/tools/debug_sink.py"], "python3 tools/debug_sink.py"],
        [["python3", "-m", "http.server", "8000"], "python3 -m http.server 8000"],
        [["/x/Python.app/Contents/MacOS/Python", "/p/app.py"], "python app.py"],
        [["node", "--require", "./hook.js", "server.js"], "node server.js"],
        [["node", "/other/place/server.js"], "node server.js"],
        [["/x/tool", "--api-key", "sk-secret", "serve"], "tool"],
        [["npm run dev", "", "", ""], "npm run dev"],
        [["tool --key sk-1 https://u:p@h.example/x"], "tool"],
        [["node", "/opt/bin/pnpm", "run", "web"], "pnpm run web"],
        [["bun", "run", "--filter", "web", "dev"], "bun run dev"],
        [["bun", "run", "--cwd", "packages/web", "dev"], "bun run dev"],
        [["bun", "--watch", "run", "/p/src/index.ts", "--port", "1"], "bun run src/index.ts"],
        [["next-server (v15.1.0)"], "next-server (v15.1.0)"],
        [["/x/opencode.exe", "serve", "--stdio", "--port", "0"], "opencode serve"],
        [["/x/My Tools/tool", "serve"], "tool serve"],
        [["/x/My Tools/tool"], "tool"],
        [["/x/tool", "serve", "TOKEN=abc", "more"], "tool serve"],
        [["/x/tool", "two\nlines"], "tool two"],
        [[], "Unknown command"],
        [[""], "Unknown command"],
    ];
    for (const [argv, label] of cases) {
        it(`${JSON.stringify(argv)} is ${label}`, () => {
            expect(describeCommand(argv, "/p")).toBe(label);
        });
    }

    const addresses: Array<[address: string, shown: string]> = [
        ["postgres://user:pass@db.local/app", "postgres://db.local"],
        ["https://h.example/mcp?token=abc", "https://h.example"],
        ["https://h.example:8443?token=abc", "https://h.example"],
        ["postgres://user:p/ss@db.local/app", "postgres://"],
        ["postgres://user:p@ss@db.local/app", "postgres://db.local"],
    ];
    for (const [address, shown] of addresses) {
        it(`cuts ${address} to ${shown}`, () => {
            expect(describeCommand(["/x/tool", address], "/p")).toBe(`tool ${shown}`);
        });
    }

    it("never shows code given on the command line", () => {
        expect(describeCommand(["node", "-e", "serve('secret')"], "/p")).toBe("node");
        expect(describeCommand(["bun", "--eval", "serve('secret')"], "/p")).toBe("bun");
        expect(describeCommand(["python3", "-c", "serve('secret')"], "/p")).toBe("python3");
        expect(describeCommand(["/bin/zsh", "-c", "serve secret"], "/p")).toBe("zsh");
        expect(describeCommand(["node", "-pe", "'secret'"], "/p")).toBe("node");
        expect(describeCommand(["node", "--eval='secret'", "secret"], "/p")).toBe("node");
        expect(describeCommand(["python3", "-uc", "'secret'"], "/p")).toBe("python3");
        expect(describeCommand(["python3", "-Ic", "'secret'"], "/p")).toBe("python3");
        expect(describeCommand(["ruby", "-ne", "'secret'"], "/p")).toBe("ruby");
        expect(describeCommand(["deno", "eval", "'secret'"], "/p")).toBe("deno eval");
    });

    it("cuts a title that begins with a path", () => {
        expect(describeCommand(["/x/tool --key sk-1", "", ""], "/p")).toBe("tool");
        expect(describeCommand(["/x/My Tools/tool KEY=sk-1"], "/p")).toBe("tool");
        expect(describeCommand(["/x/tool https://u:p@h.example/x"], "/p")).toBe("tool");
        expect(describeCommand(["/x/tool --key sk-1", "serve"], "/p")).toBe("tool serve");
    });

    it("cuts a whole command given as one argument", () => {
        const shown = (argument: string) => describeCommand(["ttyd", argument], "/p");
        expect(shown("mysql --password=sk-1 app")).toBe("ttyd mysql");
        expect(shown("EXEC:tool -p sk-1")).toBe("ttyd EXEC:tool");
        expect(shown("env TOKEN=sk-1 tool")).toBe("ttyd env");
        expect(shown("env 'TOKEN=sk-1' tool")).toBe("ttyd env");
        expect(shown("cd x;TOKEN=sk-1 tool")).toBe("ttyd cd");
        expect(shown("EXEC:TOKEN=sk-1 tool")).toBe("ttyd");
        expect(shown("curl https://u:p@h.example")).toBe("ttyd curl");
    });

    it("skips the value of an interpreter's option", () => {
        for (const option of ["--define", "-d", "--conditions", "--config", "--title"]) {
            expect(describeCommand(["bun", option, "K:sk-1", "run", "src/x.ts"], "/p")).toBe(
                "bun run src/x.ts",
            );
        }
    });

    it("hides the password of an address without a scheme", () => {
        const shown = (address: string) => describeCommand(["tool", address], "/p");
        expect(shown("user:pass@db.local/app")).toBe("tool db.local/app");
        expect(shown("user:p@ss@tcp(db.local:3306)/app")).toBe("tool tcp(db.local:3306)/app");
        expect(shown("h.example/mcp?token=abc")).toBe("tool h.example/mcp");
        expect(shown("h.example/mcp#abc")).toBe("tool h.example/mcp");
        expect(shown("@scope/server@1.2.0")).toBe("tool @scope/server@1.2.0");
        expect(shown("npm:vite@5")).toBe("tool npm:vite@5");
    });

    it("shows a script by its name when the folder is unknown", () => {
        expect(describeCommand(["node", "/p/src/server.js"], undefined)).toBe("node server.js");
    });

    it("cuts a long command to 60 characters", () => {
        expect(describeCommand(["tool", "x".repeat(55)], "/p")).toBe(`tool ${"x".repeat(55)}`);
        expect(describeCommand(["tool", "x".repeat(56)], "/p")).toBe(`tool ${"x".repeat(54)}…`);
    });
});

describe("plainArguments", () => {
    const cases: Array<[argv: string[], words: string[]]> = [
        [
            ["node", "/p/node_modules/.bin/next", "dev", "--port", "1"],
            ["next", "dev"],
        ],
        [
            ["npm run dev", "", ""],
            ["npm", "run", "dev"],
        ],
        [
            ["node", "/p/src/server.js", "dev"],
            ["node", "/p/src/server.js", "dev"],
        ],
        [
            ["pytest", "/p/tests/server"],
            ["pytest", "/p/tests/server"],
        ],
        [
            ["/bin/bash", "run-tests.sh"],
            ["bash", "run-tests.sh"],
        ],
        [
            ["bun", "run", "src/x.ts"],
            ["bun", "run", "src/x.ts"],
        ],
        [[], []],
    ];
    for (const [argv, words] of cases) {
        it(`${JSON.stringify(argv)} gives ${JSON.stringify(words)}`, () => {
            expect(plainArguments(argv)).toEqual(words);
        });
    }
});

describe("describeFolder", () => {
    const home = "/Users/me";

    it("is relative to the root it is in", () => {
        expect(describeFolder("/p/apps/journal", ["/p"], home)).toBe("apps/journal");
        expect(describeFolder("/p/apps/journal", ["/p/"], home)).toBe("apps/journal");
    });

    it("leaves the root itself out", () => {
        expect(describeFolder("/p", ["/p"], home)).toBeUndefined();
    });

    it("takes the longest root", () => {
        expect(describeFolder("/p/w/one/app", ["/p", "/p/w/one"], home)).toBe("app");
        expect(describeFolder("/p/w/one", ["/p/w/one", "/p"], home)).toBeUndefined();
    });

    it("doesn't take a longer name for a folder inside", () => {
        expect(describeFolder("/pp", ["/p"], home)).toBe("/pp");
    });

    it("starts with ~ below the home folder", () => {
        expect(describeFolder("/Users/me/x", ["/p"], home)).toBe("~/x");
        expect(describeFolder("/Users/me", ["/p"], home)).toBe("~");
    });
});
