# Brand

Two personas joined by a private tie. A third is drawn as a dashed outline: present, not included.

## Palette

| Role | Light ground `#ffffff` | Dark ground `#0d1117` |
|---|---|---|
| Persona purple: personas and public ties | `#7C6BF0` (4.02:1) | `#7C6BF0` (4.70:1) |
| Private-tie amber | `#CD8418` (3.04:1) | `#E8A33D` (8.78:1) |
| Excluded slate: the dashed persona | `#6B7288` (4.79:1) | `#6B7288` (3.95:1) |

Flat fills and strokes only. The purple, the slate and the dark-ground amber are the values the first drawing used. That amber is 2.16:1 on white, so the light files carry a darker one. Nothing else differs between the themes except the hero labels. The README badges use the same two hues: `7C6BF0` and `E8A33D` on the label colour `0D1117`.

## Mark

`docs/assets/mark-light.svg`, `mark-dark.svg`. The geometry is that of `docs/assets/logo.svg`, the first drawing, which stays where it is. On its 96 grid:

- two filled circles of radius 15, centred on (26, 31) and (70, 31);
- the tie between the two centres, stroke 10, round caps, amber;
- a ring of radius 13 centred on (48, 65), stroke 6, dashes `6 4.2`, slate.

The mark files crop that grid to `viewBox="9.75 14.5 76.5 68"`, a 9:8 box, so the README shows the mark at 81 by 72. It carries no letters.

## Hero

`docs/assets/hero-light.svg`, `hero-dark.svg`. The same circles and ties at the scale of a room, in an 880 by 386 box with no ground of its own:

- four personas of radius 36;
- public ties of stroke 17, 12, 9 and 5, because attention is not evenly spread;
- one amber tie of stroke 14, the private alliance;
- a fifth persona as a dashed ring, and a dotted tie that never formed.

Four labels in the README's own words, lowercase Satoshi Medium outlined to paths at one size, sit beside what they name: `persona` and `attention` in muted `#666660` / `#9a9a90`, `private alliance` and `inferred exclusion` in loud `#111111` / `#fffff5` (light / dark). The labels were added later; the artwork was only moved as a whole, by the viewBox. It is an illustration of the thesis. It plots no run and no result.

## Other files

`docs/assets/readme-logo.png` is a raster symbol of three speech bubbles. The README header showed it before the SVG mark. The video renderer still copies it into each video project (`packages/eval/src/video/project.ts`), so it stays.

No build step. The SVGs are written by hand; edit the files to change them.
