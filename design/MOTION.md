# Motion and effects — technical spec

Every moving thing in the Clark Family & Kin app, what it does now, and the exact settings behind it.
Written so a designer (or another AI) can propose better motion, and hand it back in a form that drops straight in.

**Style rule for all motion:** it should feel like light moving across an oil painting — slow, warm, rare.
Nothing bouncy, nothing cartoon, no confetti, no glitter, no video-game particles. When in doubt, fewer and slower.

**Always respected:**
- A phone set to *reduce motion* gets none of the particles, shimmer or arrival effects, and no zoom.
- Settings → *Moving effects: Off* hides snow, wind, fireflies and arrival effects for anyone who prefers that.
- Budget: the whole ambient layer must stay smooth on a five-year-old phone. Keep particle counts in the tens, not hundreds.

## How to hand changes back

All numbers live in one table, `MOTION`, near the top of the script in `public/index.html`.

1. Open `design/visual-sandbox.html` (the working app with a made-up family), open the **Design simulator** panel, then **Motion**.
2. Change values, press **Apply and replay** to watch them, and **Copy settings** when it looks right.
3. Send back that JSON. Only changed values need to be included; anything left out keeps its current value.

New artwork for effects (sprites, a lights layer) is described under each effect: send the files with the JSON.

## The table, with today's values

Times are milliseconds. A pair like `[9,14]` means "a random value between 9 and 14" per particle.

### welcome — "Walk to the tree"
| key | now | meaning |
|---|---|---|
| zoom | 2.5 | how far the painting zooms into the oak's crown |
| zoomMs | 1800 | when the tree view takes over (the zoom itself eases over zoomMs + 800) |
| zoomEase | cubic-bezier(.6,0,.3,1) | slow start, glide, slow landing |
| zoomBlurPx | 2 | soft focus as the zoom travels |
| fadeMs | 1000 | the welcome page fading away |

The zoom aims at the painted crown (hero point 59.8% across, 55.3% down on computers; 49.9% / 55.3% on phones).

### carousel — the plates on the welcome page
| key | now | meaning |
|---|---|---|
| turnMs | 550 | time for a plate to slide to the centre |
| turnEase | cubic-bezier(.22,.8,.24,1) | quick start, long soft settle |
| sideOffset | 74 | how far (in % of a plate's width) the side plates sit from the centre, computers |
| sideScale | .2 | side plates shrink by this much |
| sideFade | .55 | side plates fade by this much |
| phoneSideOffset / phoneSideFade | 104 / .8 | the same on phones (sides only peek in) |

Plates are 330 × 118 px (300 px wide on phones), ivory with a 1 px antique-brass edge (#B08D57), deep oak green (#1F3A2E) for the Heritage Map plate. The centred plate gets a soft gold halo.

### dots — the chain under the plates
| key | now | meaning |
|---|---|---|
| size | 7 | dot diameter in px |
| activeWidth | 20 | the current plate's dot stretches into a bar this wide |
| periodMs | 3200 | one shimmer cycle (the active dot runs at 69% of this) |
| stagger | .55 | seconds between neighbouring dots' shimmer, so light ripples along the chain |
| dim | .55 | the faintest a dot gets mid-cycle |
| color / glow / activeGlow | #f1dcae, rgba(241,206,140,.55), rgba(255,214,140,.85) | warm candle-gold |

### arrival — the moment a plate reaches the centre
| plate | effect now |
|---|---|
| Heritage Map | `leaves` small leaves (size `leafSize`) rise `leafRise` px over `leafMs`, drifting right and turning |
| Heartifacts | no particles on purpose: the name carries the heart. Only the plate's warm halo (`heartifacts: "glow"`) |
| Document Vault | a pale-gold gleam sweeps across the plate once, over `sweepMs` |
| Assets, Wishes & Will | `glints` tiny gold glints (size `glintSize`) twinkle and lift around the plate over `glintMs` |

Today's values: leaves 7, leafSize [9,14], leafRise 110, leafMs [2000,3000], glints 10, glintSize [3,6], glintMs [1200,2000], sweepMs 1400.

### wind — a gust across the screen
One gust when the welcome page opens (`onOpen` 10 pieces) and one when you walk to the tree (`onWalk` 14). What blows follows the season: blossom in spring, pale petals in summer, oak leaves in fall, snow in winter. `size` [5,12] px, `speed` [1.6,4], `opacity` [.75,1]. Colours per season are in `Ambient` (DAY and NIGHT palettes).

### snow — winter only, falls continuously
`count` 10 flakes (`christmasCount` 16 on Christmas Eve and Day), `size` [1,3.2] px radius, `fall` [.25,.8] px per frame, `sway` .3, `opacity` .85. Today they are plain soft white dots.

### fireflies — night, spring to fall
`count` 12, `size` [1,1.9], `speed` [.08,.28], `glowScale` 3.4 (glow radius = size × this), `rhythm` [.4,1.2] (how often each one glows), `color` "255,236,180" (warm), `band` [.64,.96] (they stay in the lower meadow, as a share of screen height). Each is dark most of the time and glows briefly.

### tree — the family tree view
`nodeBloomMs` 700: each person's card blooms in on arrival; `branchGrowMs` 1100: the branches draw themselves; `searchFlashMs` 1400: a found person's card flashes twice in brass.

## Gaps worth designing

1. **Holiday lights on the painted oak.** The old drawn oak strung lights in December and put a star on top; the paintings have none. Wanted: a transparent layer (PNG or WebP with alpha) painted to match the master painting at its full size, 1672 × 941, with the bulbs where they'd really hang. Plus a list of bulb positions in that same pixel grid (`[{x, y, r, color}]`) so each bulb can twinkle on its own. Warm, sparse, old-fashioned — candlelight more than LED.
2. **Snow that looks painted**, not like dots: 3 to 5 flake sprites, transparent PNG, 64 × 64, soft-edged.
3. **Painterly leaves and petals** for the wind: 3 to 5 sprites per season (spring blossom, summer petal, fall oak leaf), transparent PNG, 96 × 96, lit from the upper left like the painting.
4. **Firefly colour and rhythm** that sits right in the night painting.
5. **Any arrival effect** you'd change, with the reason. Heartifacts stays particle-free.

Sprites and the lights layer need a small loader that isn't built yet; send them and they'll be wired in, the same way the paintings were.

## Where it lives in the code

- `MOTION_DEFAULTS` and `applyMotionCss()`: top of the main script in `public/index.html`.
- Wind, snow, fireflies: `const Ambient` (canvas `#ambient`, redrawn each frame, stops when nothing moves).
- Carousel, dots, arrival effects: `const Carousel` plus the `#intro .launch`, `.dots`, `.fx` styles.
- Welcome zoom: `walk()` and the `#intro .scene` transition.
- Tree reveal: the `.reveal` styles.
