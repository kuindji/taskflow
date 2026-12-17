import type { NativeStackScreenProps } from "@react-navigation/native-stack";

export type RootStackParamList = {
    Home: undefined;
    Machines: undefined;
    /** Filled from a `taskflow://pair` link, or the revoked machine's address. */
    Pair: { origin?: string; code?: string; manual?: boolean } | undefined;
};

export type RootScreenProps<Name extends keyof RootStackParamList> = NativeStackScreenProps<
    RootStackParamList,
    Name
>;
