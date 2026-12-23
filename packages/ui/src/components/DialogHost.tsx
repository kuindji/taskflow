import { useCallback } from "react";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { useLastValue } from "@/hooks/useLastValue";
import { useDialogStore } from "@/stores/dialog-store";

export function DialogHost() {
    const dialog = useDialogStore();
    const { open, loading, onConfirm, resolve, setLoading, setError, dismiss } = dialog;
    // Dismissing clears the store while the dialog still has to fade out.
    const shown = useLastValue(open ? dialog : null) ?? dialog;

    const handleConfirm = useCallback(async () => {
        setError(null);

        if (!onConfirm) {
            resolve?.(true);
            dismiss();
            return;
        }

        try {
            const result = onConfirm();
            if (result && typeof result.then === "function") {
                setLoading(true);
                await result;
                setLoading(false);
            }
            resolve?.(true);
            dismiss();
        } catch (err) {
            setLoading(false);
            setError(err instanceof Error ? err.message : "Action failed. Please try again.");
        }
    }, [onConfirm, resolve, setLoading, setError, dismiss]);

    const handleCancel = useCallback(() => {
        resolve?.(false);
        dismiss();
    }, [resolve, dismiss]);

    const handleOpenChange = useCallback(
        (nextOpen: boolean) => {
            if (!nextOpen && !loading) handleCancel();
        },
        [loading, handleCancel],
    );

    return (
        <AlertDialog open={open} onOpenChange={handleOpenChange}>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>{shown.title}</AlertDialogTitle>
                    <AlertDialogDescription>{shown.description}</AlertDialogDescription>
                    {shown.error && <p className="text-destructive-text text-xs">{shown.error}</p>}
                </AlertDialogHeader>
                <AlertDialogFooter>
                    {shown.mode === "confirm" && (
                        <AlertDialogCancel disabled={shown.loading}>
                            {shown.cancelLabel}
                        </AlertDialogCancel>
                    )}
                    <AlertDialogAction
                        onClick={(e) => {
                            e.preventDefault();
                            void handleConfirm();
                        }}
                        disabled={shown.loading}
                        variant={shown.variant}>
                        {shown.loading && <PenIcon name="spinner" className="animate-spin" />}
                        {shown.confirmLabel}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    );
}
