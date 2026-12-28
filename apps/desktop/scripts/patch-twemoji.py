"""Writes src/assets/fonts/twemoji.woff2 from the twemoji-colr-font package.

Chromium (WebView2) shapes emoji without their U+FE0F variation selector, but the
package's ligatures only match sequences that include it, so keycaps (1️⃣) draw blank
and sequences like 🏳️‍🌈 fall apart into their parts. This adds, for every ligature that
contains U+FE0F, a twin without it.

The package also gives its invisible characters (U+FE0F, the zero-width joiner and the
tag characters of the England, Scotland and Wales flags) the full width of an emoji.
Where no ligature takes them in, as in ☺️, Core Text on macOS keeps that width, so the
emoji is drawn half a cell to the left of where it should be, followed by an empty cell.
This gives them no width. Nothing else in the font changes.

Run from apps/desktop after updating the package:

    uv run --with fonttools --with brotli python scripts/patch-twemoji.py
"""
from pathlib import Path

from fontTools.ttLib import TTFont

desktop = Path(__file__).resolve().parent.parent
source = desktop / "node_modules" / "twemoji-colr-font" / "twemoji.woff2"
target = desktop / "src" / "assets" / "fonts" / "twemoji.woff2"

font = TTFont(source)
added = 0
for lookup in font["GSUB"].table.LookupList.Lookup:
    for subtable in lookup.SubTable:
        if lookup.LookupType == 7:
            subtable = subtable.ExtSubTable
        if getattr(subtable, "LookupType", lookup.LookupType) != 4:
            continue
        for ligatures in subtable.ligatures.values():
            known = {tuple(ligature.Component) for ligature in ligatures}
            twins = []
            for ligature in ligatures:
                stripped = tuple(glyph for glyph in ligature.Component if glyph != "ufe0f")
                if stripped not in known:
                    twin = type(ligature)()
                    twin.LigGlyph, twin.Component = ligature.LigGlyph, list(stripped)
                    twins.append(twin)
                    known.add(stripped)
            ligatures.extend(twins)
            # A longer sequence must be tried before a shorter one it starts with.
            ligatures.sort(key=lambda ligature: -len(ligature.Component))
            added += len(twins)

def invisible(code):
    """Default-ignorable code points: never drawn, so they take no room."""
    return code in (0x00AD, 0x034F, 0x061C, 0x115F, 0x1160, 0x17B4, 0x17B5, 0x3164, 0xFEFF, 0xFFA0) or any(
        start <= code <= end
        for start, end in ((0x180B, 0x180F), (0x200B, 0x200F), (0x202A, 0x202E), (0x2060, 0x206F), (0xFE00, 0xFE0F), (0x1BCA0, 0x1BCA3), (0x1D173, 0x1D17A), (0xE0000, 0xE0FFF))
    )


narrowed = 0
metrics = font["hmtx"].metrics
for code, glyph in font.getBestCmap().items():
    if invisible(code) and metrics[glyph][0] != 0:
        # These glyphs have no outline, so taking their width away cannot overlap anything.
        assert font["glyf"][glyph].numberOfContours == 0, glyph
        metrics[glyph] = (0, 0)
        narrowed += 1

font.flavor = "woff2"
target.parent.mkdir(parents=True, exist_ok=True)
font.save(target)
print(f"{added} ligatures added, {narrowed} invisible glyphs narrowed, written to {target}")
