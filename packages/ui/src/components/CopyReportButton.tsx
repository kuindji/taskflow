import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";

/** Copies a crash report, to give it to an agent. */
export function CopyReportButton({ report }: { report: string }) {
    const [copied, setCopied] = useState(false);
    useEffect(() => {
        if (!copied) return undefined;
        const timer = setTimeout(() => setCopied(false), 1500);
        return () => clearTimeout(timer);
    }, [copied]);
    return (
        <Button
            variant="outline"
            size="sm"
            onClick={() => void navigator.clipboard.writeText(report).then(() => setCopied(true))}>
            {copied ? "Copied" : "Copy Report"}
        </Button>
    );
}
