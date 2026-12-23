import { Component, type ErrorInfo, type ReactNode } from "react";
import type { UiErrorDetails } from "@taskflow/shared";
import { Button } from "@/components/ui/button";
import { CopyReportButton } from "@/components/CopyReportButton";

interface ErrorBoundaryProps {
    children: ReactNode;
    fallbackLabel?: string;
    /** It holds the whole page: a crash loads the page again instead of offering a retry. */
    wholePage?: boolean;
}

interface ErrorBoundaryState {
    error: Error | null;
    /** What to copy; null until the main process has logged it. */
    report: string | null;
    reloading: boolean;
}

const NO_ERROR: ErrorBoundaryState = { error: null, report: null, reloading: false };

function plainReport({ where, message, stack, componentStack }: UiErrorDetails): string {
    return [`${where} crashed: ${message}`, stack, componentStack].filter(Boolean).join("\n\n");
}

class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
    constructor(props: ErrorBoundaryProps) {
        super(props);
        this.state = NO_ERROR;
    }

    static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
        return { ...NO_ERROR, error: error instanceof Error ? error : new Error(String(error)) };
    }

    componentDidCatch(error: unknown, info: ErrorInfo): void {
        const { fallbackLabel, wholePage = false } = this.props;
        console.error(
            `ErrorBoundary caught error in ${fallbackLabel ?? "component"}:`,
            error,
            info.componentStack,
        );
        const isError = error instanceof Error;
        const details: UiErrorDetails = {
            where: fallbackLabel ?? "A pane",
            message: isError ? error.message : String(error),
            stack: isError ? error.stack : undefined,
            componentStack: info.componentStack ?? undefined,
            fatal: wholePage,
        };
        const show = (report: string, reloading: boolean) => this.setState({ report, reloading });
        const logged = window.taskflow?.reportUiError(details) ?? Promise.resolve(null);
        logged.then(
            (outcome) => show(outcome?.report ?? plainReport(details), outcome?.reloading ?? false),
            () => show(plainReport(details), false),
        );
    }

    render() {
        const { error, report, reloading } = this.state;
        if (!error) return this.props.children;
        const { fallbackLabel, wholePage } = this.props;
        return (
            <div
                role="alert"
                className={
                    wholePage
                        ? "bg-background text-foreground fixed inset-0 flex flex-col items-center justify-center gap-2 p-4 text-center"
                        : "flex flex-1 flex-col items-center justify-center gap-2 p-4 text-center"
                }>
                <div className="text-destructive text-sm font-medium">
                    {fallbackLabel ?? "This pane"} crashed
                </div>
                <div className="text-muted-foreground max-w-md text-xs break-words">
                    {error.message || "Unknown error"}
                </div>
                {reloading ? (
                    <div className="text-muted-foreground text-xs">Reloading…</div>
                ) : (
                    <div className="flex gap-2">
                        {report !== null && <CopyReportButton report={report} />}
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                                wholePage ? window.location.reload() : this.setState(NO_ERROR)
                            }>
                            {wholePage ? "Reload" : "Retry"}
                        </Button>
                    </div>
                )}
            </div>
        );
    }
}

export { ErrorBoundary };
