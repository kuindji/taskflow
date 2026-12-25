import { useEffect, useState, type ComponentProps } from "react";
import { Button } from "@/components/ui/button";

/** Copies a crash report, to give it to an agent. */
export function CopyReportButton({
    report,
    size = "sm",
}: {
    report: string;
    size?: ComponentProps<typeof Button>["size"];
}) {
    const [copied, setCopied] = useState(false);
    useEffect(() => {
        if (!copied) return undefined;
        const timer = setTimeout(() => setCopied(false), 1500);
        return () => clearTimeout(timer);
    }, [copied]);
    return (
        <Button
            variant="outline"
            size={size}
            onClick={() => void navigator.clipboard.writeText(report).then(() => setCopied(true))}>
            {copied ? "Copied" : "Copy Report"}
        </Button>
    );
}
