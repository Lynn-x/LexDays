"""Inspect real Chromium PDFs after export-browser.mjs (requires PyMuPDF for QA only)."""
import sys
from pathlib import Path
import fitz

root = Path(sys.argv[1])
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
