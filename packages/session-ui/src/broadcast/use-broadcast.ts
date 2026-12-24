import {
    MSG,
    type SdkBroadcastPayload,
    type SdkBroadcastResponse,
    type SdkBroadcastTargetsResponse,
} from "@taskflow/shared";
import { useCallback, useEffect, useRef, useState } from "react";
import type { SdkTransport } from "../types";

/** Right after a restart the number grows, as the chats come back. */
const COUNT_INTERVAL_MS = 3_000;

interface Broadcast {
    text: string;
    setText: (text: string) => void;
    /** How many chats would get it now; null until it is known. */
    count: number | null;
    /** The number can't be loaded. */
    unavailable: boolean;
    sending: boolean;
    error: string | null;
    result: SdkBroadcastResponse | null;
    canSend: boolean;
    send: () => void;
}

/** One message to every running chat of a machine. A mounted form is one broadcast. */
export function useBroadcast(transport: Pick<SdkTransport, "sendRequest"> | null): Broadcast {
    const [text, setTextState] = useState("");
    const [count, setCount] = useState<number | null>(null);
    const [unavailable, setUnavailable] = useState(false);
    const [sending, setSending] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [result, setResult] = useState<SdkBroadcastResponse | null>(null);
    /** Kept until the text changes: a retry must not reach a chat twice. */
    const idRef = useRef<string | null>(null);

    const counting = !sending && result === null;
    useEffect(() => {
        if (!transport || !counting) return;
        let stopped = false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const load = async () => {
            try {
                const response = await transport.sendRequest<SdkBroadcastTargetsResponse>(
                    MSG.SDK_BROADCAST_TARGETS,
                    {},
                );
                if (stopped) return;
                setCount(response.count);
                setUnavailable(false);
            } catch {
                if (stopped) return;
                setCount(null);
                setUnavailable(true);
            }
            timer = setTimeout(() => void load(), COUNT_INTERVAL_MS);
        };
        void load();
        return () => {
            stopped = true;
            clearTimeout(timer);
        };
    }, [transport, counting]);

    const setText = useCallback((next: string) => {
        idRef.current = null;
        setTextState(next);
        setError(null);
    }, []);

    const canSend =
        transport !== null && counting && count !== null && count > 0 && text.trim() !== "";

    const send = () => {
        if (!canSend) return;
        idRef.current ??= crypto.randomUUID();
        const payload: SdkBroadcastPayload = { broadcastId: idRef.current, text };
        setSending(true);
        setError(null);
        transport
            .sendRequest<SdkBroadcastResponse>(MSG.SDK_BROADCAST, payload)
            .then(setResult, (failure: unknown) => {
                setError(failure instanceof Error ? failure.message : String(failure));
            })
            .finally(() => setSending(false));
    };

    return { text, setText, count, unavailable, sending, error, result, canSend, send };
}
