// Runs inside the real browser used by export-browser.mjs.
export async function snapshotReflowRegression() {
  const reports = [];
  const queryCss = document.createElement('style');
  queryCss.textContent = '[data-query-grid]{display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:auto}'
    + '[data-query-ratio]{display:grid;grid-template-columns:1fr 1fr}[data-query-size]{display:block;width:40%}'
    + '@container lp-query (min-width:46em){[data-query-grid]{grid-template-columns:minmax(0,1.2fr) minmax(0,1fr);grid-template-rows:auto auto}'
    + '[data-query-ratio]{grid-template-columns:1.2fr 1fr}[data-query-size]{width:80%}}';
  document.head.append(queryCss);
  try {
  for (const font of ['Arial, sans-serif', '"Microsoft YaHei", sans-serif', 'SimSun, serif']) {
    const stage = await engine.createExportContainer(document, 'current');
    let clone;
    try {
      stage.element.dataset.lpExportKind = 'year';
      stage.element.style.fontFamily = font;
      stage.element.style.setProperty('--font-interface', font);
      stage.element.style.setProperty('--planner-cn-font', font);
      stage.element.innerHTML = '<div class="lp-view lp-export-stage"><div class="lp-yr">'
        + ['心情', '习惯', '期间', '月度总结'].map(text => '<div class="lp-sec"><span>' + text + '</span></div>').join('')
        + '<div class="lp-yr-spans">'
        + ['春节回家', '新版官网上线冲刺', '大理旅行', '青岛看海', '国庆回家', '半马备赛', '超长期间名称'.repeat(30), '最后一条'].map(text => '<div class="lp-yr-span"><span class="lp-lead">·</span><span class="lp-yr-sdate">2 月 14 日 – 2 月 22 日</span><span class="lp-ink">' + text + '</span></div>').join('')
        + '</div><div style="display:flex"><span data-flow>其他视图的自适应中文标题</span></div>'
        + '<div data-grid style="display:grid;grid-template-columns:1fr 2fr;grid-template-rows:auto"><span>网格文字</span><span>内容</span></div>'
        + '<div style="container:lp-query / inline-size;width:960px">'
        + ['typed', 'fallback'].map(mode => '<div data-query-grid="' + mode + '"><span>热力图</span><span>投入趋势</span><span>第二行</span><span>第二行</span></div>').join('')
        + '<div data-query-ratio><span>热力图</span><span>投入趋势</span></div><span data-query-size>容器内的宽度</span></div>'
        + ['typed', 'fallback'].map(mode => '<div data-margin-row="' + mode + '" style="display:flex;flex-wrap:wrap;width:960px;align-items:baseline"><span>待办 做完 10 · 没做完 0　日程 10 次 · 10 小时</span><span data-margin-date style="margin-left:auto">2026-10-05 → 2026-12-07</span></div>').join('')
        + '<svg width="24" height="24"><circle cx="12" cy="12" r="10"/></svg></div></div>';
      Object.defineProperty(stage.element.querySelector('[data-query-grid="fallback"]'), 'computedStyleMap', { value: undefined });
      Object.defineProperty(stage.element.querySelector('[data-margin-row="fallback"] [data-margin-date]'), 'computedStyleMap', { value: undefined });
      clone = await engine.snapshot(stage.element);
      // Emulate a fallback font with 5% wider advances AFTER the host measured it.
      for (const el of clone.querySelectorAll('.lp-sec > span,.lp-yr-span > .lp-ink,[data-flow],[data-margin-row] > span')) {
        el.style.letterSpacing = '.05em';
      }
      document.body.append(clone);
      const lines = el => {
        const range = document.createRange(); range.selectNodeContents(el);
        return [...new Set([...range.getClientRects()].filter(r => r.width > 0).map(r => Math.round(r.top)))].length;
      };
      const names = [...clone.querySelectorAll('.lp-yr-span > .lp-ink')];
      const long = names[6], next = names[7];
      const range = document.createRange(); range.selectNodeContents(long);
      const paired = mode => {
        const children = [...clone.querySelector('[data-query-grid="' + mode + '"]').children].map(el => el.getBoundingClientRect());
        return Math.abs(children[0].top - children[1].top) < 1 && children[1].left > children[0].right - 1
          && children[2].top >= children[0].bottom - 1 && Math.abs(children[2].top - children[3].top) < 1;
      };
      const autoMargin = mode => {
        const row = clone.querySelector('[data-margin-row="' + mode + '"]');
        const first = row.firstElementChild.getBoundingClientRect(), date = row.lastElementChild.getBoundingClientRect();
        return date.top < first.bottom - 1 && date.bottom > first.top + 1 && Math.abs(date.right - row.getBoundingClientRect().right) < 1
          && row.lastElementChild.style.marginLeft === 'auto';
      };
      reports.push({ font,
        autoMarginSameRowAndRightAligned: autoMargin('typed'),
        autoMarginWithoutTypedOM: autoMargin('fallback'),
        containerPair: paired('typed'),
        containerPairWithoutTypedOM: paired('fallback'),
        containerSameCountRatio: Math.abs(clone.querySelector('[data-query-ratio]').children[0].getBoundingClientRect().width / clone.querySelector('[data-query-ratio]').children[1].getBoundingClientRect().width - 1.2) < .01,
        containerPercentageSize: Math.abs(clone.querySelector('[data-query-size]').getBoundingClientRect().width - 768) < 1,
        fontInherited: getComputedStyle(clone.querySelector('.lp-yr-span > .lp-ink')).fontFamily.replaceAll('"', '').includes(font.split(',')[0].replaceAll('"', '')),
        headingsSingleLine: [...clone.querySelectorAll('.lp-sec > span')].every(el => lines(el) === 1),
        namesSingleLine: names.slice(0, 6).every(el => lines(el) === 1),
        genericSingleLine: lines(clone.querySelector('[data-flow]')) === 1,
        longWraps: lines(long) > 1,
        longContained: range.getBoundingClientRect().bottom <= long.closest('.lp-yr-span').getBoundingClientRect().bottom + 1,
        nextSeparate: next.closest('.lp-yr-span').getBoundingClientRect().top >= long.closest('.lp-yr-span').getBoundingClientRect().bottom - 1,
        naturalDimensions: clone.querySelector('[data-flow]').style.width === 'auto' && clone.querySelector('[data-flow]').style.height === 'auto',
        fluidGrid: clone.querySelector('[data-grid]').style.gridTemplateColumns.includes('fr'),
        fixedIcon: clone.querySelector('svg[width="24"]').getBoundingClientRect().width === 24,
        fixedPage: clone.getBoundingClientRect().width === 1131 && clone.getBoundingClientRect().height === 1600,
      });
    } finally { clone?.remove(); stage.dispose(); }
  }
  return reports;
  } finally { queryCss.remove(); }
}
