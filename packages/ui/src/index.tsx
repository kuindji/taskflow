// First: it stops input for a restart before any other listener sees it.
import "@/lib/input-block";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { startRestartSync } from "@/stores/restart-store";
import "./styles/global.css";

const container = document.getElementById("root");
if (!container) throw new Error("Root element not found");
startRestartSync();
const root = createRoot(container);
root.render(<App />);
