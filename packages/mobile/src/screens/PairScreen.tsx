import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import {
    exchangeMobilePairCode,
    extractPairCodeFromHash,
    type FetchLike,
    type PairExchangeResult,
} from "../lib/mobile-client";

export interface PairScreenProps {
    onPaired: (token: string) => void;
    fetchImpl?: FetchLike;
    initialHash?: string;
    replaceUrl?: (nextUrl: string) => void;
}

function defaultDeviceName(): string {
    if (typeof navigator === "undefined") return "Mobile device";
    const ua = navigator.userAgent;
    if (/iPhone/i.test(ua)) return "iPhone";
    if (/iPad/i.test(ua)) return "iPad";
    if (/Android/i.test(ua)) return "Android";
    return "Mobile browser";
}

export function PairScreen({ onPaired, fetchImpl, initialHash, replaceUrl }: PairScreenProps) {
    const [manualCode, setManualCode] = useState("");
    const [deviceName, setDeviceName] = useState(defaultDeviceName);
    const [submitting, setSubmitting] = useState(false);
    const [autoPairing, setAutoPairing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const autoPairPromiseRef = useRef<Promise<PairExchangeResult> | null>(null);
    const autoPairHandledRef = useRef(false);

    useEffect(() => {
        if (autoPairHandledRef.current) return;

        let exchangePromise = autoPairPromiseRef.current;
        if (!exchangePromise) {
            const hash = initialHash ?? (typeof window !== "undefined" ? window.location.hash : "");
            const extractedCode = extractPairCodeFromHash(hash);
            if (!extractedCode) return;

            // Immediately scrub the one-time pairing code from URL/history before exchanging it.
            if (replaceUrl) {
                replaceUrl("/mobile/");
            } else if (typeof window !== "undefined") {
                const cleanPath =
                    window.location.pathname === "/mobile/pair"
                        ? "/mobile/"
                        : `${window.location.pathname}${window.location.search}`;
                window.history.replaceState(null, "", cleanPath);
            }

            exchangePromise = exchangeMobilePairCode(extractedCode, defaultDeviceName(), fetchImpl);
            autoPairPromiseRef.current = exchangePromise;
        }

        let cancelled = false;
        setAutoPairing(true);
        setSubmitting(true);
        setError(null);

        void exchangePromise.then((result) => {
            if (cancelled) return;
            autoPairHandledRef.current = true;
            setAutoPairing(false);
            setSubmitting(false);
            if (result.ok) {
                onPaired(result.token);
            } else {
                setError(result.error);
            }
        });

        return () => {
            cancelled = true;
        };
    }, [fetchImpl, initialHash, onPaired, replaceUrl]);

    const handleSubmit = async (event: SyntheticEvent<HTMLFormElement>) => {
        event.preventDefault();
        const code = manualCode.trim();
        if (!code || submitting) return;
        setSubmitting(true);
        setError(null);
        const result = await exchangeMobilePairCode(code, deviceName.trim(), fetchImpl);
        setSubmitting(false);
        if (result.ok) {
            onPaired(result.token);
        } else {
            setError(result.error);
        }
    };

    return (
        <div className="bg-background text-foreground safe-top safe-bottom flex min-h-dvh flex-col justify-between px-5 py-8">
            <div className="mx-auto flex w-full max-w-sm flex-1 flex-col justify-center">
                <div className="mb-7 flex flex-col items-center text-center">
                    <div
                        aria-hidden="true"
                        className="border-border bg-card mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border shadow-sm">
                        <svg width="28" height="28" viewBox="0 0 24 24" fill="none">
                            <path
                                d="M1.59 13.57C2.3 12.1 3.5 10.6 4.8 10.32C6.2 10.05 7.4 13.0 9.93 17.16C11.9 14.5 14.8 11.1 18.22 8.73C19.8 7.6 21.4 6.5 22.33 5.94"
                                stroke="#F4F1EA"
                                strokeWidth="2.2"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                            />
                        </svg>
                    </div>
                    <h1 className="text-foreground text-xl font-semibold tracking-tight">
                        Connect to Taskflow
                    </h1>
                    <p className="text-muted-foreground mt-1.5 text-sm leading-relaxed">
                        Scan the QR code in Desktop Settings → Mobile Access, or paste a one-time
                        pairing code below.
                    </p>
                </div>

                {autoPairing ? (
                    <div
                        role="status"
                        data-testid="pair-auto-status"
                        className="border-border bg-card mb-4 flex items-center gap-3 rounded-xl border px-4 py-3.5 text-sm">
                        <span
                            aria-hidden="true"
                            className="border-accent h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-t-transparent"
                        />
                        <span>Pairing this device…</span>
                    </div>
                ) : null}

                {error ? (
                    <div
                        role="alert"
                        data-testid="pair-error"
                        className="border-destructive/40 bg-destructive/10 text-destructive mb-4 rounded-xl border px-4 py-3 text-sm leading-snug">
                        {error}
                    </div>
                ) : null}

                <form
                    onSubmit={(event) => void handleSubmit(event)}
                    className="border-border bg-card flex flex-col gap-4 rounded-2xl border p-4">
                    <label className="flex flex-col gap-1.5">
                        <span className="text-secondary-foreground text-xs font-medium">
                            Pairing code
                        </span>
                        <input
                            type="text"
                            name="code"
                            autoComplete="off"
                            autoCapitalize="none"
                            autoCorrect="off"
                            spellCheck={false}
                            value={manualCode}
                            disabled={submitting}
                            onChange={(event) => setManualCode(event.target.value)}
                            placeholder="Paste one-time code"
                            className="border-border bg-background text-foreground placeholder:text-muted-foreground focus-visible:ring-ring min-h-[44px] w-full rounded-xl border px-3.5 py-2.5 font-mono text-base focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50"
                        />
                    </label>

                    <label className="flex flex-col gap-1.5">
                        <span className="text-secondary-foreground text-xs font-medium">
                            Device name
                        </span>
                        <input
                            type="text"
                            name="deviceName"
                            value={deviceName}
                            disabled={submitting}
                            onChange={(event) => setDeviceName(event.target.value)}
                            placeholder="iPhone"
                            className="border-border bg-background text-foreground placeholder:text-muted-foreground focus-visible:ring-ring min-h-[44px] w-full rounded-xl border px-3.5 py-2.5 text-base focus-visible:ring-2 focus-visible:outline-none disabled:opacity-50"
                        />
                    </label>

                    <button
                        type="submit"
                        disabled={submitting || manualCode.trim().length === 0}
                        className="bg-accent text-accent-foreground hover:bg-accent/90 min-h-[46px] w-full rounded-xl px-4 py-2.5 text-sm font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-50">
                        {submitting ? "Pairing…" : "Pair Device"}
                    </button>
                </form>
            </div>

            <footer className="text-muted-foreground mx-auto mt-6 flex w-full max-w-sm items-center justify-between text-xs">
                <span>Tailscale origin-bound session</span>
                <a
                    href="/mobile/THIRD_PARTY_LICENSES.txt"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-accent underline-offset-2 hover:underline">
                    Licenses
                </a>
            </footer>
        </div>
    );
}
