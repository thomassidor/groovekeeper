# Turns the word "Groovekeeper" into outlines, from the bundled Space Grotesk at
# weight 600, shaped with HarfBuzz so the font's own kerning is used.
# Run with fontTools, brotli and uharfbuzz installed; see scripts/brand/README in the repo.
import sys, json, hashlib, io
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
import uharfbuzz as hb

src, out, word, weight = sys.argv[1], sys.argv[2], sys.argv[3], int(sys.argv[4])
data = open(src, 'rb').read()
font = TTFont(io.BytesIO(data))
inst = instancer.instantiateVariableFont(font, {'wght': weight})
buf = io.BytesIO(); inst.flavor = None; inst.save(buf)
face = hb.Face(buf.getvalue()); hbfont = hb.Font(face)
b = hb.Buffer(); b.add_str(word); b.guess_segment_properties()
hb.shape(hbfont, b, {'kern': True, 'liga': False})
glyphs = inst.getGlyphSet(); order = inst.getGlyphOrder()
upm = inst['head'].unitsPerEm
x = 0; parts = []; ymin = 10**9; ymax = -10**9
from fontTools.pens.boundsPen import BoundsPen
for info, pos in zip(b.glyph_infos, b.glyph_positions):
    name = order[info.codepoint]
    pen = SVGPathPen(glyphs, ntos=lambda v: ('%.1f' % v).rstrip('0').rstrip('.'))
    # flip y: SVG runs downwards
    glyphs[name].draw(TransformPen(pen, (1, 0, 0, -1, x + pos.x_offset, 0)))
    parts.append(pen.getCommands())
    bp = BoundsPen(glyphs); glyphs[name].draw(bp)
    if bp.bounds: ymin = min(ymin, bp.bounds[1]); ymax = max(ymax, bp.bounds[3])
    x += pos.x_advance
os2 = inst['OS/2']
json.dump({
    'word': word, 'font': 'Space Grotesk', 'weight': weight,
    'sourceFile': src.replace('\\', '/').split('/')[-1], 'sourceSha256': hashlib.sha256(data).hexdigest(),
    'unitsPerEm': upm, 'advance': x, 'capHeight': os2.sCapHeight, 'xHeight': os2.sxHeight,
    'top': ymax, 'bottom': ymin, 'path': ''.join(parts),
}, open(out, 'w'), indent=1)
print(word, 'advance', x, 'upm', upm, 'cap', os2.sCapHeight, 'x', os2.sxHeight, 'bounds', ymin, ymax, 'path chars', sum(len(p) for p in parts))
