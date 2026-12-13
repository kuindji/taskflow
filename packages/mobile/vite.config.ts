import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { execFileSync } from "child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "fs";
import { homedir } from "os";
import path from "path";

const ROOT_LICENSES_FILE = path.resolve(__dirname, "../../THIRD_PARTY_LICENSES.md");

function copyThirdPartyLicensesPlugin(): Plugin {
    let outDir = path.resolve(__dirname, "dist");
    return {
        name: "taskflow-copy-third-party-licenses",
        configResolved(config) {
            outDir = path.resolve(config.root, config.build.outDir);
        },
        configureServer(server) {
            server.middlewares.use("/mobile/THIRD_PARTY_LICENSES.txt", (_req, res, next) => {
                if (!existsSync(ROOT_LICENSES_FILE)) {
                    next();
                    return;
                }
                res.setHeader("Content-Type", "text/plain; charset=utf-8");
                res.end(readFileSync(ROOT_LICENSES_FILE, "utf-8"));
            });
        },
        closeBundle() {
            if (!existsSync(ROOT_LICENSES_FILE)) {
                throw new Error(`Missing required license file: ${ROOT_LICENSES_FILE}`);
            }
            mkdirSync(outDir, { recursive: true });
            copyFileSync(ROOT_LICENSES_FILE, path.join(outDir, "THIRD_PARTY_LICENSES.txt"));
        },
    };
}

function toSafeLabel(value: string): string {
    const cleaned = value.replace(/[^A-Za-z0-9._-]/g, "-").replace(/^[^A-Za-z0-9]+/, "");
    return cleaned.slice(0, 64) || "unknown";
}

function resolveConfigDir(): string {
    const override = process.env.TASKFLOW_CONFIG_DIR?.trim();
    if (override) return override;
    if (process.platform === "win32") {
        const appData = process.env.APPDATA || path.join(homedir(), "AppData", "Roaming");
        return path.join(appData, "taskflow");
    }
    return path.join(homedir(), ".config", "taskflow");
}

function discoverDevBackendPort(): number | null {
    const configDir = resolveConfigDir();
    const candidates: string[] = [];
    if (process.env.TASKFLOW_DEV_BRANCH) {
        candidates.push(`dev-${toSafeLabel(process.env.TASKFLOW_DEV_BRANCH)}.port`);
    } else {
        try {
            const branch = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
                encoding: "utf-8",
                timeout: 1500,
            })
                .trim()
                .replace(/\//g, "-");
            if (branch) {
                candidates.push(`${toSafeLabel(`dev-${branch}`)}.port`);
            }
        } catch {
            // Ignore git lookup failure outside a repository.
        }
    }
    candidates.push("main.port");

    for (const file of candidates) {
        const fullPath = path.join(configDir, file);
        if (!existsSync(fullPath)) continue;
        try {
            const raw = readFileSync(fullPath, "utf-8").trim();
            const parsed = Number.parseInt(raw, 10);
            if (Number.isInteger(parsed) && parsed > 0) return parsed;
        } catch {
            // Try next candidate port file.
        }
    }
    return null;
}

function resolveDevBackendTarget(): string {
    if (process.env.TASKFLOW_DEV_BACKEND_URL) {
        return process.env.TASKFLOW_DEV_BACKEND_URL;
    }
    if (process.env.TASKFLOW_DEV_PORT) {
        return `http://127.0.0.1:${process.env.TASKFLOW_DEV_PORT}`;
    }
    const discoveredPort = discoverDevBackendPort();
    if (discoveredPort !== null) {
        return `http://127.0.0.1:${discoveredPort}`;
    }
    return "http://127.0.0.1:3001";
}

const devBackendTarget = resolveDevBackendTarget();

function createDynamicProxy(opts: {
    ws?: boolean;
    shouldProxy?: (req: {
        url?: string;
        headers: Record<string, string | string[] | undefined>;
    }) => boolean;
}) {
    let proxyServer: { options?: { target?: string } } | null = null;
    const refreshTarget = (proxyOpts: { target?: string | object }) => {
        const nextTarget = resolveDevBackendTarget();
        proxyOpts.target = nextTarget;
        if (proxyServer?.options) {
            proxyServer.options.target = nextTarget;
        }
    };

    return {
        target: devBackendTarget,
        ws: opts.ws,
        changeOrigin: false,
        configure(proxy: unknown) {
            proxyServer = proxy as { options?: { target?: string } };
        },
        bypass(
            req: { url?: string; headers: Record<string, string | string[] | undefined> },
            _res: unknown,
            proxyOpts: { target?: string | object },
        ) {
            if (opts.shouldProxy && !opts.shouldProxy(req)) {
                return req.url ?? "/";
            }
            refreshTarget(proxyOpts);
            return undefined;
        },
    };
}

export default defineConfig({
    plugins: [react(), tailwindcss(), copyThirdPartyLicensesPlugin()],
    resolve: {
        alias: {
            "@": path.resolve(__dirname, "./src"),
        },
    },
    base: "/mobile/",
    build: {
        outDir: "dist",
        emptyOutDir: true,
    },
    server: {
        port: 5174,
        proxy: {
            "/api": createDynamicProxy({}),
            "/": createDynamicProxy({
                ws: true,
                shouldProxy(req) {
                    const upgradeHeader = req.headers.upgrade;
                    const upgrade =
                        typeof upgradeHeader === "string" &&
                        upgradeHeader.toLowerCase() === "websocket";
                    const rawProtocols = req.headers["sec-websocket-protocol"];
                    const protocols = Array.isArray(rawProtocols)
                        ? rawProtocols.join(",")
                        : (rawProtocols ?? "");
                    return (
                        upgrade && protocols.split(",").some((part) => part.trim() === "taskflow")
                    );
                },
            }),
        },
    },
});
