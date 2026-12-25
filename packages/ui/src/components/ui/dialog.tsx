"use client";

import { useOverlayRef } from "@/lib/overlay-registry";

import * as React from "react";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import { Dialog as DialogPrimitive } from "radix-ui";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import {
    dialogBackdrop,
    dialogDescription,
    dialogSurface,
    dialogTitle,
    messageDescription,
    messageTitle,
} from "./overlay-styles";

const MessageContext = React.createContext(false);

function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
    return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
    return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
    return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
    return <DialogPrimitive.Close data-slot="dialog-close" {...props} />;
}

function DialogOverlay({
    className,
    ref,
    ...props
}: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
    const overlayRef = useOverlayRef(ref);
    return (
        <DialogPrimitive.Overlay
            ref={overlayRef}
            data-slot="dialog-overlay"
            className={cn(dialogBackdrop, className)}
            {...props}
        />
    );
}

function DialogContent({
    className,
    children,
    showCloseButton = true,
    message = false,
    ref,
    ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
    showCloseButton?: boolean;
    /** For a dialog that is there to be read, like an alert: larger text. Give its buttons `lg`. */
    message?: boolean;
}) {
    const overlayRef = useOverlayRef(ref);
    return (
        <DialogPortal data-slot="dialog-portal">
            <DialogOverlay />
            <DialogPrimitive.Content
                ref={overlayRef}
                data-slot="dialog-content"
                className={cn(dialogSurface, "fixed inset-0 m-auto h-fit sm:max-w-lg", className)}
                {...props}>
                <MessageContext value={message}>{children}</MessageContext>
                {showCloseButton && (
                    <DialogPrimitive.Close
                        data-slot="dialog-close"
                        className="ring-offset-card focus:ring-ring text-ansi-comment hover:text-foreground absolute top-[17px] right-[15px] rounded-xs transition-colors duration-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-[13px]">
                        <PenIcon name="close" />
                        <span className="sr-only">Close</span>
                    </DialogPrimitive.Close>
                )}
            </DialogPrimitive.Content>
        </DialogPortal>
    );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
    return (
        <div
            data-slot="dialog-header"
            className={cn("flex flex-col gap-1 text-center sm:text-left", className)}
            {...props}
        />
    );
}

function DialogFooter({
    className,
    showCloseButton = false,
    children,
    ...props
}: React.ComponentProps<"div"> & {
    showCloseButton?: boolean;
}) {
    const message = React.use(MessageContext);
    return (
        <div
            data-slot="dialog-footer"
            className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
            {...props}>
            {children}
            {showCloseButton && (
                <DialogPrimitive.Close asChild>
                    <Button variant="secondary" size={message ? "lg" : "sm"}>
                        Close
                    </Button>
                </DialogPrimitive.Close>
            )}
        </div>
    );
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
    const message = React.use(MessageContext);
    return (
        <DialogPrimitive.Title
            data-slot="dialog-title"
            className={cn(message ? messageTitle : dialogTitle, className)}
            {...props}
        />
    );
}

function DialogDescription({
    className,
    ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
    const message = React.use(MessageContext);
    return (
        <DialogPrimitive.Description
            data-slot="dialog-description"
            className={cn(message ? messageDescription : dialogDescription, className)}
            {...props}
        />
    );
}

export {
    Dialog,
    DialogClose,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogOverlay,
    DialogPortal,
    DialogTitle,
    DialogTrigger,
};
