import type { ReactElement } from "react";

import type { SavedMachine } from "../lib/machines";
import { deviceKind } from "../native/device-name";
import { Button } from "../ui/Button";
import { CenterState } from "./CenterState";

export function RevokedScreen(props: {
    machine: SavedMachine;
    onPairAgain: () => void;
    onSwitch: () => void;
}): ReactElement {
    const label = props.machine.label;
    return (
        <CenterState
            icon="warning"
            tone="danger"
            title={`${label} removed this ${deviceKind()}`}
            body={`Someone revoked this device in Taskflow's Mobile Access settings. Pair it again from ${label}, or switch to another machine.`}>
            <Button variant="primary" icon="qr" label="Pair again" onPress={props.onPairAgain} />
            <Button
                variant="secondary"
                icon="monitor"
                label="Switch machine"
                onPress={props.onSwitch}
            />
        </CenterState>
    );
}
