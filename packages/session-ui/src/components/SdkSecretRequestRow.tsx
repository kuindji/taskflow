import { WorkLogRow } from "./WorkLog";
import { KeyIcon } from "./KeyIcon";

/** One quiet line: what was asked for, and how it ended. */
export function SdkSecretRequestRow({ label, outcome }: { label: string; outcome: string }) {
    return (
        <WorkLogRow
            data-secret-row=""
            wrapLabel
            icon={<KeyIcon className="text-muted-foreground/70 size-3.5" />}
            label={
                <span className="text-muted-foreground text-xs break-words">
                    {label} · {outcome}
                </span>
            }
        />
    );
}
