import { createRelay } from "./relay";

// `fetch` is wrapped, as Workers refuse to call it as another object's method.
export default createRelay({ fetch: (url, init) => fetch(url, init), now: Date.now });
