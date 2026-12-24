import {
    BROADCAST_UNAVAILABLE_TEXT,
    broadcastResultLines,
    broadcastTargetText,
} from "@taskflow/shared";
import { useBroadcast } from "@taskflow/session-ui/core";
import { useEffect, useState } from "react";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { usePrimaryBackend } from "@/hooks/usePrimaryBackend";
import { hasSeveralMachines, machineName } from "@/lib/machines";
import { desktopSdkTransport } from "@/lib/sdk-transport";
import { useBackendStore } from "@/stores/backend-store";
import { useUIStore } from "@/stores/ui-store";

/** One message to every running chat on the machine the window works as. */
function BroadcastDialog() {
    const open = useUIStore((s) => s.broadcastOpen);
    const setOpen = useUIStore((s) => s.setBroadcastOpen);
    const [sending, setSending] = useState(false);

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (next || !sending) setOpen(next);
            }}>
            <DialogContent showCloseButton={!sending}>
                <BroadcastForm onSendingChange={setSending} onClose={() => setOpen(false)} />
            </DialogContent>
        </Dialog>
    );
}

function BroadcastForm({
    onSendingChange,
    onClose,
}: {
    onSendingChange: (sending: boolean) => void;
    onClose: () => void;
}) {
    const primaryId = usePrimaryBackend();
    const machines = useBackendStore((s) => s.machines);
    const several = hasSeveralMachines(machines);
    const { text, setText, count, unavailable, sending, error, result, canSend, send } =
        useBroadcast(primaryId !== null && !several ? desktopSdkTransport(primaryId) : null);

    useEffect(() => {
        onSendingChange(sending);
        return () => onSendingChange(false);
    }, [sending, onSendingChange]);

    const machine = machines.find(({ id }) => id === primaryId);
    const name =
        machine && !machine.isLocal
            ? machineName(machine.displayName, machine.instanceId)
            : "this machine";
    let description = `Loading the chats on ${name}…`;
    if (several) description = "Several machines are attached. Detach the others to broadcast.";
    else if (unavailable) description = BROADCAST_UNAVAILABLE_TEXT;
    else if (count !== null) description = broadcastTargetText(count, name);

    if (result) {
        return (
            <>
                <DialogHeader>
                    <DialogTitle>Broadcast</DialogTitle>
                    <DialogDescription asChild>
                        <div className="max-h-[50vh] overflow-y-auto">
                            {broadcastResultLines(result).map((line, index) => (
                                <p key={index}>{line}</p>
                            ))}
                        </div>
                    </DialogDescription>
                </DialogHeader>
                <DialogFooter>
                    <Button size="sm" autoFocus onClick={onClose}>
                        Done
                    </Button>
                </DialogFooter>
            </>
        );
    }

    return (
        <>
            <DialogHeader>
                <DialogTitle>Broadcast</DialogTitle>
                <DialogDescription>{description}</DialogDescription>
            </DialogHeader>
            <Textarea
                autoFocus
                aria-label="Message"
                placeholder="Message to every agent"
                className="max-h-[40vh] min-h-24"
                value={text}
                readOnly={sending}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
                    event.preventDefault();
                    send();
                }}
            />
            {error !== null && <p className="text-destructive-text text-xs">{error}</p>}
            <DialogFooter>
                <Button variant="secondary" size="sm" disabled={sending} onClick={onClose}>
                    Cancel
                </Button>
                <Button size="sm" disabled={!canSend} onClick={send}>
                    {sending && <PenIcon name="spinner" className="animate-spin" />}
                    Send
                </Button>
            </DialogFooter>
        </>
    );
}

export { BroadcastDialog };
