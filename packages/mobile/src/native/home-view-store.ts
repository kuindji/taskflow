import { createHomeView } from "../lib/home-view";
import { loadHomeView, saveHomeView } from "./preferences";

/** This device's view of the main screen; `App` loads it at start. */
export const homeView = createHomeView({ load: loadHomeView, save: saveHomeView });
