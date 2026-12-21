import type { ReactElement } from "react";

import type { SavedMachine } from "../lib/machines";
import { Button } from "../ui/Button";
import { CenterState } from "./CenterState";

export function IncompatibleScreen(props: {
    machine: SavedMachine;
    verdict: "app-outdated" | "backend-outdated";
    onRetry: () => void;
    onSwitch: () => void;
}): ReactElement {
    const label = props.machine.label;
    const body =
        props.verdict === "app-outdated"
            ? `This app is older than ${label} supports. Install the latest build from the Mac.`
            : `${label} needs a Taskflow update before this app can use it.`;
    return (
        <CenterState icon="warning" title={`Can't use ${label}`} body={body}>
            <Button variant="primary" icon="restart" label="Try again" onPress={props.onRetry} />
            <Button
                variant="secondary"
                icon="monitor"
                label="Switch machine"
                onPress={props.onSwitch}
            />
        </CenterState>
    );
}
