# Section 2: Strength and desktop

### Task 3: The strength

**Files:** Modify `packages/shared/src/themes/color-utils.ts`; test `packages/shared/tests/themes/color-utils.test.ts`.

**Interfaces:**
- Produces: `chatTileOpacity(ink: string, surface: string): number`, exported from `@taskflow/shared`.

- [ ] Failing tests:

```ts
test.each(bundledThemes)("$id: the chat tile is equally faint", ({ source }) => {
    const { css } = deriveTheme(source);
    const opacity = chatTileOpacity(css["--accent"], css["--card"]);
    expect(opacity).toBeGreaterThan(0.025);
    expect(opacity).toBeLessThan(0.07);
});
test("Baby Sleep is as previewed", () => {
    expect(chatTileOpacity("#ff9638", "#211b27")).toBeCloseTo(0.04, 2);
    expect(chatTileOpacity("#ff9638", "#100d14")).toBeCloseTo(0.051, 2);
});
test("an ink close to the surface stops at the cap", () => {
    expect(chatTileOpacity("#222222", "#202020")).toBe(0.08);
});
test("an unreadable colour gives no tile", () => {
    expect(chatTileOpacity("color-mix(in srgb, red, blue)", "#000000")).toBe(0);
    expect(chatTileOpacity("#ffffff", "var(--card)")).toBe(0);
});
```

- [ ] Implement: step the opacity up by 0.001 and return the first that reaches 1.065:1, or 0.08. Mix the channels without rounding them (`mixColors` rounds to 8 bits, which is coarser than the target).
- [ ] The tests pass.

### Task 4: The layer

**Files:**
- Modify: `packages/ui/src/lib/theme-colors.ts` and its test, `packages/ui/src/styles/global.css`, `packages/session-ui/src/components/SdkSessionView.tsx` and its test

The variable goes in `deriveUiColors`, where UI-only theme values already live, instead of `deriveTheme`: `CssVariables` is also what HTML pages and the phone read, and neither needs it.

- [ ] Failing tests. `deriveUiColors(css)["--chat-tile-opacity"]` equals `String(chatTileOpacity(css["--accent"], css["--card"]))` for every bundled theme, and is `"0"` with `--accent` set to `color-mix(in srgb, red, blue)`; the existing exact `toEqual` for unreadable colours gains the variable. In `SdkSessionView.test.tsx`, a ready chat has one `[data-sdk-chat-tile]` with `aria-hidden="true"`, as the first child of `[data-sdk-chat-pane]`.
- [ ] Add the variable, and this first child of the pane: `<div aria-hidden="true" data-sdk-chat-tile="" className="sdk-chat-tile" />`.
- [ ] Add the style. `?inline` is required (Review Focus 1). The URL sits in a variable because the build writes `mask` twice, prefixed and not, and would inline the image twice:

```css
.sdk-chat-tile {
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: var(--accent);
    opacity: var(--chat-tile-opacity, 0);
    --chat-tile: url("../assets/chat-tile.webp?inline");
    mask: var(--chat-tile) 0 0 / 384px;
}
```

- [ ] Tests, `bun run typecheck`, and `bunx oxlint` on the changed files. `bun run build:ui`, then check that the built CSS holds `data:image/webp` once, in the `.sdk-chat-tile` rule.
- [ ] See it: the built UI from `file://` in Electron, without taking focus. Baby Sleep, Journal Light and Kanagawa, wide and narrow; select text, click a tool row, scroll a long chat with the layer on and off. Compare with `previews/index.html`.
- [ ] Commit: `feat(chat): a very faint tile behind the messages (TSK-89)`.
