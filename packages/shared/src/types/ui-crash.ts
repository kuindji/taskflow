/** An error that took down the desktop window's page or a part of it. */
export interface UiErrorDetails {
    /** What crashed, as the owner knows it: "Terminal", "Taskflow". */
    where: string;
    message: string;
    stack?: string;
    componentStack?: string;
    /** Nothing is left of the page, so it has to be loaded again. */
    fatal: boolean;
}

export interface UiErrorOutcome {
    /** Text to copy and give to an agent. */
    report: string;
    /** The page is being loaded again. */
    reloading: boolean;
}
