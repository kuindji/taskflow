import { useEffect, useState } from "react";
import { CopyReportButton } from "@/components/CopyReportButton";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { isCovered, useRestartStore } from "@/stores/restart-store";

/** Says why the window was loaded again after a crash. */
export function CrashReportDialog() {
    const [report, setReport] = useState<string | null>(null);
    const [open, setOpen] = useState(false);
    // Open under the cover of a restart, it would take the cover away from a screen reader.
    const covered = useRestartStore(isCovered);

    useEffect(() => {
        window.taskflow
            ?.takeUiCrashReport()
            .then((taken) => {
                if (taken === null) return;
                setReport(taken);
                setOpen(true);
            })
            .catch((error: unknown) => console.error("Couldn't read the crash report:", error));
    }, []);

    if (report === null) return null;
    return (
        <Dialog open={open && !covered} onOpenChange={setOpen}>
            <DialogContent message className="sm:max-w-2xl">
                <DialogHeader>
                    <DialogTitle>Taskflow's window crashed and was reloaded</DialogTitle>
                    <DialogDescription>
                        Your agents kept running. Copy the report and give it to an agent to find
                        the cause.
                    </DialogDescription>
                </DialogHeader>
                <pre className="bg-foreground/5 text-foreground/85 m-0 max-h-[50vh] overflow-auto rounded-md p-3 font-mono text-[11px] leading-4 break-words whitespace-pre-wrap select-text">
                    {report}
                </pre>
                <DialogFooter>
                    <CopyReportButton report={report} size="lg" />
                    <Button size="lg" onClick={() => setOpen(false)}>
                        Close
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
