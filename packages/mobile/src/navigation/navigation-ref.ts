import { createNavigationContainerRef } from "@react-navigation/native";

import type { RootStackParamList } from "./types";

/** The app's root stack, for code outside its screens. */
export const navigationRef = createNavigationContainerRef<RootStackParamList>();
