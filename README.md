# Prism logo lab

This branch keeps the design tooling for the Prism mark, apart from `main` so that plugin installs never include it.

Open `prism-logo-lab.html` in a browser to tune the mark: corner angle θ, gap, optical lift, rotation, and aperture animation.
The lab has its own copy of the geometry.
When it disagrees with `scripts/brand/prism-mark.mjs` on `main`, the script wins, because it generates the shipped icons.

## Shipped settings

The review app uses θ = 21°, gap 9, and optical lift 55%.

## Geometry

A line leaves each outer corner at angle θ to its edge.
Each piece has angles θ, 60° − θ, and 120°, and the hole is turned by θ.
θ and 60° − θ are mirror images, and θ = 30° closes the hole.
In an exact equilateral triangle at most one outer edge and one cut line can step evenly in pixels, because √3 is irrational.

## Rotation and motion

The mark repeats every 120°, so the rotation slider runs from −60° to 60°.
It snaps to stops where an outer side (every 30°) or a cut line, which carries a side of the hole (every 30° offset by −θ), is horizontal or vertical.
A turned or spinning mark is framed by its circumscribed circle, so optical lift does not apply to it.
The aperture animation can swing back and forth, make a full turn of θ in either direction, breathe, or hold the hole still while the pieces move.
Spin turns the whole mark 120° per loop, clockwise or counterclockwise.
"Hold the hole's angle while animating" turns the mark against θ so the hole keeps its angle while the pieces open and close.
A piece is left out when its inset no longer fits inside it, which keeps slivers from showing near θ = 0° and 60°.

## End frame

Open `end-frame-lab.html` to lay out the lockup that ends the launch video and serves as the GitHub banner: the mark turned 39°, so its right edge stands nearly upright, "Prism" beside that edge, and "by unhumankind" below it.
With "Follow the edge's lean" on, the house line starts where the edge is at its height, so it sits slightly left of the name.
Drag either caption or use the sliders, then Copy settings gives the `logo` block that the video project reads.
The unhumankind mark and wordmark come from the unhumankind website repository, and the fonts are Geist and Outfit, both under the SIL Open Font License.
`references/end-frame.png` is the frame with the settings chosen on 9 December 2026.

## References

- `references/draft-concept.png` is the first concept image, with the right idea and broken geometry.
- `references/color-concept.png` is the spectrum coloring that the shipped color mark follows.
- `references/16px-grid.txt` is the candidate hand-tuned 16px layout for 1x screens, not shipped; the lab no longer has a pixel grid.
- `references/rotation-stops-21.png` shows the rotation stops at θ = 21°.
- `references/hole-still-frames.png`, `references/hole-up-21.png`, and `references/hold-hole-angle.png` show the hole-still animation and the hole held at a fixed angle.
- The other images record the angle, lift, aperture, and background comparisons.
