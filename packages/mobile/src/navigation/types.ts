import type { NativeStackScreenProps } from "@react-navigation/native-stack";
import type { SessionRef } from "@taskflow/shared";

export type RootStackParamList = {
    Home: undefined;
    Session: {
        workspaceId: string;
        sessionId: string;
        label: string;
        type: SessionRef["type"];
        mode: "sdk" | "cli";
        workspaceTitle: string;
    };
    Machines: undefined;
    /** Filled from a `taskflow://pair` link, or the revoked machine's address. */
    Pair: { origin?: string; code?: string; manual?: boolean } | undefined;
    Archived: undefined;
};

export type RootScreenProps<Name extends keyof RootStackParamList> = NativeStackScreenProps<
    RootStackParamList,
    Name
>;
