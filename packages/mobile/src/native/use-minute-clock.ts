import { useEffect, useState } from "react";

const MINUTE_MS = 60_000;

/** The current time, brought up to date when `running` starts and every minute after that. */
export function useMinuteClock(running: boolean): Date {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        if (!running) return undefined;
        setNow(new Date());
        const timer = setInterval(() => setNow(new Date()), MINUTE_MS);
        return () => clearInterval(timer);
    }, [running]);
    return now;
}
