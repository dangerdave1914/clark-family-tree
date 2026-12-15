# How the Clark Family & Kin picture is drawn

A technical guide to the visual layer only: no server, sign-in or data code. Give it to an image or design
tool together with `visual-sandbox.html` so new artwork fits the real renderer.

## Try images in the real scene

Open `design/visual-sandbox.html` in any browser (no server needed). It is the real tree page with a made-up
family and a **Design simulator** panel:

- drop a PNG on any layer (sky, mountains, hills, meadow, oak, or the oak for one season);
- choose where it applies (every screen, phones only, computers only, day only, night only, or a pair);
- switch season (reloads; images are kept in the browser), day/night with the page's moon/sun button,
  phone vs computer by resizing the window;
- "Show guides" draws the title area (top 30%) and the line where the oak's roots sit (8% up);
- "Download scene PNG" saves what is on screen.

Rebuild it after any change to the app page: `node scripts/build-sandbox.mjs`.

## The stack, back to front

| # | Element | What it is |
| --- | --- | --- |
| 1 | `<canvas id="introScene">` | The welcome scene, painted once per theme/season/screen shape |
| 1 | `<canvas id="backdrop">` | The landscape behind the tree view (same painter, wider oaks at the edges) |
| 2 | `<svg id="svg">` › `<g id="world">` | The family tree: trunk, branches, person cards, generation labels; pans and zooms |
| 3 | `<canvas id="ambient">` | Moving particles: blossom petals, oak leaves in fall, snow in winter, fireflies at night |
| 4 | HTML | Title and buttons on the welcome scene, header/bottom bar, the person panel |

## The painted scene (`Paint` in `public/index.html`)

**Size.** The painter draws on a logical canvas set by the screen's shape (`dims()`): landscape screens are
1600 wide × 1600/aspect high; portrait screens are 1700 high × 1700·aspect wide (aspect clamped 0.42–2.4).
A phone is about 786 × 1700; a 16:9 computer about 1600 × 900.

**Layers, in order** (`steps()`): sky → mountains (the painted clouds are drawn here too) → hills → meadow →
oak(s) → finish (snowfall in winter, a faint canvas texture, and a dusk tint at night).

**The oak's place.**

| Scene | Where the roots sit (x, y) | Size unit `size` |
| --- | --- | --- |
| Welcome, any shape | 50% across, 93% down | 34% of width on phones, 25% of height on computers |
| Tree view, left edge oak | −2% (phone) / 2% (computer) across, 97% down | 22% of width / 17% of height |
| Tree view, right edge oak | 104% / 98.5% across, 96% down | 19% of width / 15% of height |

"Walk to the tree" zooms 2.5× into the welcome oak's crown (`heroFocus()`).

**Seasons.** Winter = Dec–Feb, spring = Mar–May, summer = Jun–Aug, fall = Sep–Nov; December adds a holiday
version (lights on the oak). Force one with `?season=spring|summer|fall|winter|holiday|christmas` or
`localStorage.clarkSeason`. Day/night is `html[data-theme="light"|"dark"]`.

## Putting finished images in place of painted layers

```js
await Paint.useImages({
  'sky-phone-day': 'img/scene-phone-day-sky.webp',
  'mountains-phone-day': 'img/scene-phone-day-mountains.webp',
  'meadow-phone-day': 'img/scene-phone-day-meadow.webp',
  'oak-summer': 'img/oak-summer.webp',
  'oak-winter-night': 'img/oak-winter-night.webp',
});
await repaintScenes(true);
```

- **Keys**, most specific first: `<layer>-<phone|desk>-<day|night>`, `<layer>-<phone|desk>`,
  `<layer>-<day|night>`, `<layer>`. Layers: `sky`, `mountains`, `hills`, `meadow`, `oak`. The oak also takes
  `oak-<spring|summer|fall|winter>` (with the same `-phone/-desk/-day/-night` endings).
- **Full-frame layers** (`sky`, `mountains`, `hills`, `meadow`) are drawn to *cover* the canvas, centered:
  keep important detail in the middle, because wide screens crop top and bottom and tall screens crop the
  sides. Cut all layers of one scene from the same picture, at the same size. Only `sky` is opaque.
- **The oak** is drawn with its roots at the positions above and a height of 2.7 × `size`; its width follows
  the image's proportions. Transparent background, nothing cropped, roots at the bottom edge.
- A **sky** image replaces the painted clouds and the painted snowfall (put them in the image).
- A layer chosen with a **night** key is treated as already lit for night, so the dusk tint is skipped.
- Any layer without an image is painted as before; with no images at all the app is unchanged.
- Saved paintings are keyed by the image set, so new images always repaint.

## The tree view (SVG classes)

| Class | Part |
| --- | --- |
| `.node` › `.card` | A person's card (rounded rectangle, 156 × 72) |
| `.ini`, `.initxt` | The initials circle and its letters |
| `.n1`, `.n2`, `.meta` | First name, last name, years/nickname |
| `.marry`, `.arc` | The link between a couple, and the curved branch to their children |
| `.trunk`, `.bark`, `.bark-dark`, `.knot` | The trunk the tree grows from |
| `.foliage`, `.tuft`, `.petal`, `.pistil` | Leaf clusters and blossoms on the branches |
| `.genlbl` | "Generation 1, 2…" labels |
| `.unk`, `.unkg`, `.unktxt`, `.unklabel` | Placeholder for a parent not yet known |
| `.vdot` | "Needs checking" dot |

Layout: cards 156 × 72, 18 between siblings, 150 between generations, oldest generation at the bottom.

## Colors and type (CSS variables)

| Token | Day | Night |
| --- | --- | --- |
| `--paper` (cards, panels) | `#fffdf6` | `#1c2032` |
| `--ink` (text) | `#2b2a22` | `#fbf4e6` |
| `--muted` | `#6f6a58` | `#d6ccb9` |
| `--accent` (buttons, selection) | `#9a5a35` | `#f2a86f` |
| `--accent2` (initials) | `#3f6f4f` | `#9fd3b8` |
| `--border` | `#e6dcc6` | `#3d4460` |
| `--bg` | `#dcecf1` | `#141726` |

Leaves and bark have their own tokens (`--leaf0…3`, `--leafhi`, `--blossom`, `--bark…`). Fonts: Fraunces
(titles, names on the welcome scene), Inter (everything else), both from Google Fonts.
