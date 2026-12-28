import type { ReactNode } from "react";

import { createElement } from "./test-react";

/** Test helper: `Animated` and `Easing` for a `react-native` mock. Every animation ends at once. */
export const instantAnimations = {
    Animated: {
        Value: class {
            setValue() {}
            interpolate() {
                return this;
            }
        },
        View: (props: { children?: ReactNode; accessibilityElementsHidden?: boolean }) =>
            createElement(
                "div",
                { "aria-hidden": props.accessibilityElementsHidden },
                props.children,
            ),
        multiply: () => 0,
        timing: () => ({
            start: (done?: (result: { finished: boolean }) => void) => done?.({ finished: true }),
            stop: () => {},
        }),
    },
    Easing: { bezier: () => (t: number) => t },
};
