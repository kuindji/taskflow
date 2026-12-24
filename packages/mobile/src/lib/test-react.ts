import { mock } from "bun:test";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { ReactNode } from "react";

interface ReactDomRoot {
    render(children: ReactNode): void;
    unmount(): void;
}

interface SessionUiReactDom {
    createRoot(container: Element): ReactDomRoot;
}

const sessionUiRequire = createRequire(
    resolve(import.meta.dir, "../../../session-ui/package.json"),
);
const sessionUiReact = sessionUiRequire("react") as typeof import("react");
const sessionUiJsxRuntime = sessionUiRequire("react/jsx-runtime") as Record<string, unknown>;
const sessionUiJsxDevRuntime = sessionUiRequire("react/jsx-dev-runtime") as Record<string, unknown>;
const sessionUiReactDom = sessionUiRequire("react-dom/client") as SessionUiReactDom;

// Unify React across @taskflow/mobile, @taskflow/session-ui, and react-dom/client in Bun tests
// (Metro enforces the same singleton in production via metro.config.js).
await mock.module("react", () => ({ ...sessionUiReact, default: sessionUiReact }));
await mock.module("react/jsx-runtime", () => sessionUiJsxRuntime);
await mock.module("react/jsx-dev-runtime", () => sessionUiJsxDevRuntime);

// @ts-expect-error react act env flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

export const { act, createElement, useState } = sessionUiReact;
export const { createRoot } = sessionUiReactDom;
