// First: it stops input for a restart before any other listener sees it.
import "@/lib/input-block";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { startDraftPersistence } from "@/lib/draft-persistence";
import { startDraftSync } from "@/lib/draft-sync";
import { startUnsavedInputs } from "@/lib/unsaved-inputs";
import { sendUnsavedWork } from "@/lib/unsaved-work";
import { startWindowFreeze } from "@/lib/window-freeze";
import { startRestartSync } from "@/stores/restart-store";
import "./styles/global.css";

const container = document.getElementById("root");
if (!container) throw new Error("Root element not found");
startDraftPersistence();
startDraftSync();
startUnsavedInputs();
sendUnsavedWork();
startWindowFreeze();
startRestartSync();
const root = createRoot(container);
root.render(
    <ErrorBoundary fallbackLabel="Taskflow" wholePage>
        <App />
    </ErrorBoundary>,
);
