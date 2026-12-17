import * as Device from "expo-device";

/** The name the machine shows in its device list. */
export function deviceName(): string {
    const name = Device.deviceName?.trim();
    if (name) return name;
    return deviceKind();
}

/** "iPad" or "iPhone", for copy such as "<machine> removed this iPhone". */
export function deviceKind(): "iPhone" | "iPad" {
    return Device.deviceType === Device.DeviceType.TABLET ? "iPad" : "iPhone";
}
