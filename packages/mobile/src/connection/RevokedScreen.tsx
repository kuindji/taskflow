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
            title={`${label} removed this ${deviceKind()}`}
            body={`Someone revoked this device in Taskflow's Mobile Access settings. Pair it again from ${label}, or switch to another machine.`}>
            <Button variant="primary" label="Pair again" onPress={props.onPairAgain} />
            <Button label="Switch machine" onPress={props.onSwitch} />
        </CenterState>
    );
}
