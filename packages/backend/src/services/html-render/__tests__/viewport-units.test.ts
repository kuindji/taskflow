import { test, expect } from "bun:test";
import { rejectViewportHeight } from "../viewport-units";
test("rejects viewport height in styles and script assignments only", () => {
    for (const s of [
        "<style>a{height:100vh}</style>",
        '<div style="min-height:50dvh">',
        '<script>el.style.height = "100svh"</script>',
    ])
        expect(() => rejectViewportHeight(s)).toThrow();
    for (const s of [
        "<style>a{width:100vw}</style>",
        "<p>vh 100vh</p>",
        '<script>const label = "100vh";</script>',
    ])
        expect(() => rejectViewportHeight(s)).not.toThrow();
});
