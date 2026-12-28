"""Writes packages/design/fonts/glyphs.json: the characters that every bundled
font file can draw. scripts/check-identity.mjs uses the list, so a character
that would fall back to another typeface is caught without a browser.

Run only when a font file changes. Needs Python with fontTools and brotli:

    pip install fonttools brotli
    python scripts/fonts/glyphs.py
"""

import json
from pathlib import Path

from fontTools.ttLib import TTFont

FONTS = Path(__file__).resolve().parents[2] / "packages" / "design" / "fonts"

files = sorted(FONTS.glob("*/*.woff2"))
common = None
for file in files:
    points = set(TTFont(file).getBestCmap())
    common = points if common is None else common & points

out = {
    "about": "Characters that both bundled typefaces can draw (all three font files). Made with fontTools from the files in packages/design/fonts; see THIRD_PARTY.md.",
    "codepoints": sorted(common),
}
(FONTS / "glyphs.json").write_text(json.dumps(out) + "\n", encoding="utf-8", newline="\n")
print(f"{len(files)} font files, {len(common)} characters in common")
