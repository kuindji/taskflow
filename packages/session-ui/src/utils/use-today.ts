import { useEffect, useState } from "react";

/** The current local day, also after midnight. */
export function useToday(): Date {
    const [today, setToday] = useState(() => new Date());
    useEffect(() => {
        const tomorrow = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
        const timer = setTimeout(() => setToday(new Date()), tomorrow.getTime() - today.getTime());
        return () => clearTimeout(timer);
    }, [today]);
    return today;
}
