# Keyframe-only styling vanishes when motion is reduced

**Rule:** in an animated SVG or CSS component, every animated property must also
have its idle value in a normal rule — never only inside `@keyframes`.

**What happened.** The pipeline diagram set each box's `fill` and `stroke`
exclusively in its `@keyframes` block, with the base rule carrying only
`stroke-width`. It looked correct in every animated frame. Under
`prefers-reduced-motion: reduce` — which the same stylesheet honours with
`animation: none !important` — the declarations disappeared with the animation
and every box fell back to the SVG default fill, rendering solid black with
unreadable labels. Caught with `chromium --force-prefers-reduced-motion`, not by
looking at the markup.

**Why it hides.** Animations override static declarations while they run, so
duplicating the idle value in a base rule changes nothing visually and gives no
signal that it is missing. The gap only surfaces where animation is switched off:
the reduced-motion media query, renderers that ignore CSS animation, and any
still export of the asset.

**How to apply.** Put idle colours, offsets, and transforms in the base rules;
let keyframes express only the change over time. Then verify the degraded path
explicitly — render once with `--force-prefers-reduced-motion` and confirm the
result is a readable static state, not an empty or default-styled one.

Related: [[2026-08-06-gitignored-docs-swallow-shipped-examples]] — the generated
SVGs live in `assets/`, outside the gitignored `/docs`.
