import { useEffect, useState } from "react";

const MINUTE_MS = 60_000;

/** The current time, moving every minute while mounted. */
export function useMinuteClock(): Date {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), MINUTE_MS);
        return () => clearInterval(timer);
    }, []);
    return now;
}
