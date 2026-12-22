import { useSafeAreaInsets } from "react-native-safe-area-context";

const BAR_CLEARANCE = 62;

/** Bottom space content needs to scroll clear of the main tab bar. */
export function useTabBarClearance(): number {
    return useSafeAreaInsets().bottom + BAR_CLEARANCE;
}
