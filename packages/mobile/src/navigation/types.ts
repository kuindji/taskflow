import type { ClosedChatOwner } from "@taskflow/mobile-core";
import type { NativeStackScreenProps } from "@react-navigation/native-stack";

export type RootStackParamList = {
    Home: undefined;
    /** `requestId` focuses a pending request card (from an alert). */
    Session: { sessionId: string; requestId?: string };
    /** Filled from a `taskflow://pair` link, or the revoked machine's address. */
    Pair: { origin?: string; code?: string; manual?: boolean } | undefined;
    Archived: undefined;
    /** The closed chats of a task or project, and its name. */
    Chats: { owner: ClosedChatOwner; title: string };
    Licenses: undefined;
    /** `entryKey` is the package's `name@version`. */
    License: { entryKey: string };
};

export type RootScreenProps<Name extends keyof RootStackParamList> = NativeStackScreenProps<
    RootStackParamList,
    Name
>;
