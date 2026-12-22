import { afterEach, describe, expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import type { SessionRef } from "@taskflow/shared";

import { act, createElement, createRoot } from "../lib/test-react";

interface CapturedViewProps {
    style?: Record<string, unknown>;
    accessible?: boolean;
    importantForAccessibility?: string;
    pointerEvents?: string;
}

interface CapturedSvgAstProps {
    ast: unknown;
    override?: { color?: unknown; width?: number; height?: number };
}

const captured: {
    viewProps: CapturedViewProps[];
    svgAstProps: CapturedSvgAstProps[];
    parseCalls: string[];
} = {
    viewProps: [],
    svgAstProps: [],
    parseCalls: [],
};

await mock.module("react-native", () => ({
    View: (props: CapturedViewProps & { children?: ReactNode }) => {
        const { children, ...rest } = props;
        captured.viewProps.push(rest);
        return createElement("div", null, children);
    },
}));

await mock.module("react-native-svg", () => ({
    parse: (source: string) => {
        captured.parseCalls.push(source);
        return { tag: "svg", props: {}, children: [], source };
    },
    SvgAst: (props: CapturedSvgAstProps) => {
        captured.svgAstProps.push(props);
        return createElement("svg", null);
    },
}));

const { MOBILE_PEN_ICON_NAMES, MOBILE_PEN_ICON_SOURCES } = await import("./pen-icons.generated");
const { agentPenIconName } = await import("./pen-icon-names");
const { PenIcon } = await import("./PenIcon");

const cleanups: (() => void)[] = [];

afterEach(() => {
    cleanups.splice(0).forEach((fn) => fn());
    document.body.innerHTML = "";
    captured.viewProps.length = 0;
    captured.svgAstProps.length = 0;
    captured.parseCalls.length = 0;
});

function mount(node: ReactNode) {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const render = (el: ReactNode) => {
        act(() => {
            root.render(el);
        });
    };
    render(node);
    cleanups.push(() => act(() => root.unmount()));
    return { render };
}

describe("PenIcon", () => {
    test("omits the transform key completely when turn is undefined and applies turns when set", () => {
        const { render } = mount(<PenIcon name="chevron" color="#ff9638" size={16} />);
        const initialStyle = captured.viewProps.at(-1)?.style;
        expect(initialStyle).toEqual({ width: 16, height: 16 });
        expect(initialStyle && "transform" in initialStyle).toBe(false);

        render(<PenIcon name="chevron" color="#ff9638" size={16} turn="down" />);
        expect(captured.viewProps.at(-1)?.style).toEqual({
            width: 16,
            height: 16,
            transform: [{ rotate: "90deg" }],
        });

        render(<PenIcon name="chevron" color="#ff9638" size={16} turn="up" />);
        expect(captured.viewProps.at(-1)?.style).toEqual({
            width: 16,
            height: 16,
            transform: [{ rotate: "-90deg" }],
        });

        render(<PenIcon name="chevron" color="#ff9638" size={16} turn="mirror" />);
        expect(captured.viewProps.at(-1)?.style).toEqual({
            width: 16,
            height: 16,
            transform: [{ scaleX: -1 }],
        });

        // Losing a turn must omit `transform` again (never pass `transform: undefined`).
        render(<PenIcon name="chevron" color="#ff9638" size={16} />);
        const unturnedStyle = captured.viewProps.at(-1)?.style;
        expect(unturnedStyle).toEqual({ width: 16, height: 16 });
        expect(unturnedStyle && "transform" in unturnedStyle).toBe(false);
    });

    test("parses each icon source once via module-level AST cache and passes size/color override", () => {
        const { render } = mount(<PenIcon name="arrow" color="#ffffff" size={20} />);
        expect(captured.parseCalls).toHaveLength(1);
        expect(captured.parseCalls[0]).toBe(MOBILE_PEN_ICON_SOURCES.arrow);
        expect(captured.svgAstProps.at(-1)?.override).toEqual({
            color: "#ffffff",
            width: 20,
            height: 20,
        });

        render(<PenIcon name="arrow" color="#000000" size={24} />);
        expect(captured.parseCalls).toHaveLength(1);
        expect(captured.svgAstProps.at(-1)?.override).toEqual({
            color: "#000000",
            width: 24,
            height: 24,
        });
    });
});

describe("agentPenIconName and mobile Pen manifest", () => {
    test("bundles all 27 mobile Pen icons with root viewBox", () => {
        expect(MOBILE_PEN_ICON_NAMES).toHaveLength(27);
        for (const name of MOBILE_PEN_ICON_NAMES) {
            expect(MOBILE_PEN_ICON_SOURCES[name]).toStartWith('<svg viewBox="0 0 24 24">');
            expect(MOBILE_PEN_ICON_SOURCES[name]).toEndWith("</svg>");
        }
    });

    test("maps every SessionRef type to a bundled mobile Pen icon", () => {
        const expected: Record<SessionRef["type"], (typeof MOBILE_PEN_ICON_NAMES)[number]> = {
            claude: "agent-claude",
            codex: "agent-codex",
            opencode: "agent-opencode",
            pi: "agent-pi",
            kimi: "agent-kimi",
            antigravity: "agent-antigravity",
            shell: "terminal",
            editor: "notes",
        };
        for (const [sessionType, iconName] of Object.entries(expected) as [
            SessionRef["type"],
            (typeof MOBILE_PEN_ICON_NAMES)[number],
        ][]) {
            expect(agentPenIconName(sessionType)).toBe(iconName);
            expect(MOBILE_PEN_ICON_SOURCES[agentPenIconName(sessionType)]).toBeDefined();
        }
    });
});
