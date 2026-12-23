"""Inspect real Chromium PDFs after export-browser.mjs (requires PyMuPDF for QA only)."""
import sys
import re
from pathlib import Path
import fitz

root = Path(sys.argv[1])
with fitz.open(root / 'slicedVectorPdf.pdf') as doc:
    assert len(doc) == 2, ('unexpected sliced vector page count', len(doc))
    for i, page in enumerate(doc):
        assert page.get_fonts() and any(doc.extract_font(f[0])[3] for f in page.get_fonts())
        # Include off-page glyphs, even when a PDF clipping path hides them.
        text = page.get_text(clip=fitz.INFINITE_RECT())
        for token in ['First sheet', 'Before break', '22:10 Plain', '22:15 Actual', '21:00 Tick', 'All day 42', 'Line above', 'Line below']:
            expected = 0 if token in ['First sheet', 'Before break', 'Line above'] else 1
            assert text.count(token) == int(i == expected), (i, token, text)
        assert re.findall(r'Detail (\d+)', text) == ([str(j) for j in range(1, 36)] if i else [])
        for block in page.get_text('dict', clip=fitz.INFINITE_RECT())['blocks']:
            for line in block.get('lines', []):
                for span in line.get('spans', []):
                    assert 0 <= span['bbox'][1] < span['bbox'][3] <= page.rect.height, (i, span)
        assert all(0 <= glyph[3][1] < glyph[3][3] <= page.rect.height
                   for run in page.get_texttrace() for glyph in run['chars'] if chr(glyph[0]).strip())
    print('slicedVectorPdf: 2 pages, embedded fonts, all labels and 35 details in bounds exactly once')
if '--pagination' in sys.argv:
    sys.exit(0)
for name, count in [('vectorPdf', 1), ('mobilePdf', 2), ('fitVectorPdf', 1), ('fitMobilePdf', 1), ('longPdf', 8)]:
    doc = fitz.open(root / (name + '.pdf'))
    assert len(doc) == count, (name, 'unexpected page count', len(doc))
    if 'Vector' in name or name == 'vectorPdf':
        text = ''.join(page.get_text() for page in doc)
        assert 'LexDays export 92' in text and '导出测试' in text, (name, 'target text lost under native print CSS')
        if name == 'fitVectorPdf':
            assert 'TAIL 23:00' in text, 'The final timeline row was clipped while fitting'
    for index, page in enumerate(doc):
        pix = page.get_pixmap()
        for x, y in [(1, 1), (pix.width - 2, 1), (1, pix.height - 2), (pix.width - 2, pix.height - 2)]:
            assert min(pix.pixel(x, y)[:3]) >= 250, (name, index, 'dark paper corner', pix.pixel(x, y))
    if name == 'fitMobilePdf':
        pix = doc[0].get_pixmap()
        raw = pix.samples
        blue = sum(raw[i] < 80 and raw[i + 1] < 80 and raw[i + 2] > 180 for i in range(0, len(raw), pix.n))
        assert blue > 100, 'The raster PDF lost the final timeline row while fitting'
    print(f'{name}: {len(doc)} pages, content and light paper verified')
