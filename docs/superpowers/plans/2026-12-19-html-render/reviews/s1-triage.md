# Section 1 triage

## Round 1 — Task 1.1 (`c826c1d2`)

- Verdict: Clear with non-blocking follow-ups. No blockers or majors.
- Mixed-height fixtures: confirmed test coverage gap. `readMeasuredHeights` already
  compares retained entries with the input length and correctly drops the whole array.
  Added two mixed fixtures (valid + invalid width, valid + non-finite height) to verify
  the required whole-array rejection. No production behaviour changed.
- Parser gate: independently verified `parseCssColor` accepts hex/RGB only and the
  mobile theme test uses OKLCH as an unreadable fallback input. Gate remains unresolved;
  no parser dependency or shared-parser change was made.
- Stop after this round: the only minor follow-up is addressed; the chain allows
  stopping when review is clean or only minor findings remain.

Validation after the fixture change: shared HTML-render test, repository typecheck,
scoped lint with worktree ignore removed, format, and diff whitespace check.

## Round 2 — Section 1 completion (`be4fefab`, `991af0c9`)

- Colour fallback finding: confirmed by regression `rgb(255 0 0 / foo)`, which failed
  with `Unreadable colour: #NaNNaNNaN`. Also verified that Color.js accepts non-finite
  or non-number channels (`rgb(1e999 0 0)` and `rgb(foo 0 0)`). Fix validates the input
  colour and converted sRGB result before compositing; failures use the approved
  matching default token. Existing shared parser untouched.
- Quoted-attribute insertion finding: confirmed by an omitted head and a paragraph
  title containing `<head>`, producing injected markup in the title. Fix consumes
  complete tags including quoted attributes when finding head/html and when masking
  raw/template content. Viewport detection uses the same tag recognition. Fixtures
  cover both quotes and fake html/script tags within attributes.
- Both regression tests failed before the fix and pass after it. All 14 shared tests
  pass; repository typecheck, scoped lint, formatter, generator --check and whitespace
  checks pass. Fresh round 3 review required before starting Section 2.
