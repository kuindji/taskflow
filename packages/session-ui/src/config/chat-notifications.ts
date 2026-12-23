import type { ChatNotifications } from "@taskflow/shared";
import type { SdkConfigOption } from "../types";

/** The choices for one chat's phone notifications; a chat without its own value is on Default. */
export const CHAT_NOTIFICATION_OPTIONS: readonly SdkConfigOption[] = [
    { value: "default", label: "Default" },
    { value: "on", label: "On" },
    { value: "off", label: "Off" },
];

export function chatNotificationsToOption(notifications: ChatNotifications | null): string {
    return notifications ?? "default";
}

export function chatNotificationsFromOption(option: string): ChatNotifications | null {
    return option === "on" || option === "off" ? option : null;
}
