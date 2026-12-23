// Optional real Chromium/Edge acceptance: node tests/export-browser.mjs <browser executable>
// Append --pagination to run the vector page-break and PDF content checks separately.
// PDFs, screenshots, bundle and browser profile live only for this run.
import { build } from 'esbuild';
import svelte from 'esbuild-svelte';
import { readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn, execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { snapshotReflowRegression } from './export-snapshot-browser.mjs';
import { createRun } from './scratch.mjs';
import { renderStyles } from '../scripts/build-styles.mjs';

const baseline = await readFile(new URL('./export-baseline.css', import.meta.url), 'utf8');
const workspace = await createRun();
const dir = workspace.dir;
const profile = path.join(dir, 'profile');
let browser, socket, command, closed, browserError;
let stderr = '';
const interrupt = () => {
  browser?.kill();
  process.exit(1); // IPC closes and the owner removes this run's directory.
};
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
try {
  await prepare();
  await run();
} finally {
  try {
    if (command) await Promise.race([command('Browser.close').catch(() => {}), closed, delay(1500, null, { ref: false })]);
    socket?.close();
    if (browser && !browserError) {
      await Promise.race([closed, delay(1500, null, { ref: false })]);
      if (browser.exitCode === null && browser.signalCode === null) browser.kill();
      await closed;
      browser.stderr.destroy(); // Edge's crash reporter can keep the inherited pipe open.
    }
  } finally {
    await workspace.dispose();
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}

async function prepare() {
  await build({
    stdin: { contents: `
import { createExportContainer } from './src/data/export/stage';
import { toPng } from './src/data/export/raster';
import { toPdf } from './src/data/export/pdf';
import { snapshot } from './src/data/export/snapshot';
import { applyAppearance } from './src/appearance';
import { DEFAULT_SETTINGS } from './src/settings/defaults';
import { mount } from 'svelte';
import MoodSticker from './src/views/MoodSticker.svelte';
import { Platform } from 'obsidian';
import { waitForExportFrame } from './src/data/export/runtime';
Object.assign(window, { engine: { createExportContainer, toPng, toPdf, snapshot, applyAppearance, DEFAULT_SETTINGS, mount, MoodSticker, Platform, waitForExportFrame } });
`, resolveDir: process.cwd(), loader: 'ts' },
    bundle: true, format: 'iife', platform: 'browser', conditions: ['browser'], mainFields: ['svelte', 'browser', 'module', 'main'],
    outfile: path.join(dir, 'engine.js'),
    plugins: [svelte({ compilerOptions: { css: 'external' } }), {
      name: 'host-stub', setup(b) {
        b.onResolve({ filter: /^obsidian$/ }, () => ({ path: 'obsidian', namespace: 'stub' }));
        b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const Platform = { isDesktopApp: false };' }));
      },
    }],
  });
  const styles = await readFile('styles.css', 'utf8').catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return renderStyles(); // A clean checkout needs no persistent build output.
  });
  const appCss = process.env.EXPORT_APP_CSS ? await readFile(process.env.EXPORT_APP_CSS, 'utf8') : '';
  await writeFile(path.join(dir, 'index.html'), `<!doctype html><meta charset="utf-8"><style>${appCss}</style><style>
body { --font-ui-medium:16px; --font-interface:Arial,sans-serif; --font-text:Arial; --font-text-size:16px; --interactive-accent:#4260a0;
--color-red:#bf6060; --color-orange:#b08050; --color-yellow:#a09040; --color-green:#509060; --color-cyan:#508090; --color-blue:#5060a0; --color-purple:#8060a0;
--border-width:1px; --background-modifier-border:#aaaaaa; font-family:Arial,sans-serif; background:var(--background-primary); }
.theme-light { --color-base-00:#ffffff; --background-primary:#ffffff; --text-normal:#222222; --text-muted:#666666; --text-faint:#aaaaaa; --background-secondary:#eeeeee; }
.theme-dark { --color-base-00:#111111; --background-primary:#222222; --text-normal:#eeeeee; --text-muted:#aaaaaa; --text-faint:#777777; --background-secondary:#333333; }
/* Obsidian app.css hides every direct body child except its native .print root. */
@media print { body > :not(.print) { display: none !important; } }
</style><style id="plugin-css">${styles}</style><body class="theme-dark"><script src="engine.js"></script>`);

  browser = spawn(process.argv[2] ?? process.env.EXPORT_BROWSER ?? 'msedge', [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0',
    `--user-data-dir=${profile}`, 'about:blank',
  ], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  closed = new Promise(resolve => browser.once('exit', resolve));
  browser.stderr.on('data', (data) => { stderr += data; });
  browser.on('error', (error) => { browserError = error; });
}

async function run() {
  let port;
  for (let i = 0; i < 200 && !port; i++) {
    if (browserError) throw browserError;
    try { port = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); } catch {}
    if (!port) await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.ok(port, stderr);
  const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
  socket = new WebSocket(targets.find((target) => target.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  let id = 0;
  const pending = new Map();
  socket.onclose = () => {
    for (const request of pending.values()) request.reject(new Error('Browser disconnected'));
    pending.clear();
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const number = ++id; pending.set(number, { resolve, reject }); socket.send(JSON.stringify({ id: number, method, params }));
  });
  command = send;
  socket.onmessage = async (event) => {
    const result = JSON.parse(event.data);
    if (result.id) {
      const request = pending.get(result.id); pending.delete(result.id);
      if (result.error) request.reject(new Error(JSON.stringify(result.error))); else request.resolve(result.result);
    } else if (result.method === 'Runtime.bindingCalled' && result.params.name === 'nativePrint') {
      try {
        const debug = await send('Runtime.evaluate', { expression: `JSON.stringify([...document.querySelectorAll('.lp-export-print,.lp-export-sheet,.lp-export-print .lp-export')].map(e=>({cls:e.className,text:e.innerText,style:e.getAttribute('style'),rect:e.getBoundingClientRect().toJSON()})))`, returnByValue: true });
        await writeFile(path.join(dir, 'print-debug.json'), debug.result.value);
        const printed = await send('Page.printToPDF', JSON.parse(result.params.payload));
        await send('Runtime.evaluate', { expression: `window.printResolve(Uint8Array.from(atob(${JSON.stringify(printed.data)}),c=>c.charCodeAt(0)))` });
      } catch (error) { await send('Runtime.evaluate', { expression: `window.printReject(new Error(${JSON.stringify(error.message)}))` }); }
    }
  };
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
    return result.result.value;
  };
  await send('Page.enable');
  await send('Runtime.enable');
  await send('Page.navigate', { url: pathToFileURL(path.join(dir, 'index.html')).href });
  for (let i = 0; i < 100 && !await evaluate('Boolean(window.engine)'); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  await send('Runtime.addBinding', { name: 'nativePrint' });
  const snapshotLayout = await evaluate(`(${snapshotReflowRegression.toString()})()`);
  await writeFile(path.join(dir, 'snapshot-reflow.json'), JSON.stringify(snapshotLayout, null, 2));
  for (const result of snapshotLayout) for (const [key, value] of Object.entries(result)) {
    if (key !== 'font') assert.equal(value, true, result.font + ': ' + key);
  }
  // A tall portrait must retain selectable text when Chromium scales it onto one sheet.
  const portraitPages = await evaluate(`(async () => {
    const stage = await engine.createExportContainer(document, 'light');
    const wasDesktop = engine.Platform.isDesktopApp;
    try {
      engine.Platform.isDesktopApp = true;
      stage.element.dataset.lpExportKind = 'year';
      stage.element.innerHTML = '<div class="lp-view lp-export-stage" style="min-height:1800px">January<footer style="margin-top:auto">December</footer></div>';
      const bytes = await engine.toPdf([stage.element], {
        getPrinter: () => ({ printToPDF: options => new Promise((resolve, reject) => {
          window.printResolve = resolve; window.printReject = reject; nativePrint(JSON.stringify(options));
        }) }),
        onVectorFailure: error => { throw error; },
      });
      const pdf = new TextDecoder().decode(bytes);
      return { pages: (pdf.match(/\\/Type\\s*\\/Page\\b/g) || []).length, fonts: pdf.includes('/Font') };
    } finally { engine.Platform.isDesktopApp = wasDesktop; stage.dispose(); }
  })()`);
  assert.deepEqual(portraitPages, { pages: 1, fonts: true });
  // R10-4. Pin competing text boxes at the original A4 cut and forbid fallback.
  const sliced = await evaluate(`(async () => {
    const stage = await engine.createExportContainer(document, 'light');
    const wasDesktop = engine.Platform.isDesktopApp;
    try {
      engine.Platform.isDesktopApp = true;
      const page = stage.element;
      page.dataset.lpExportKind = 'week';
      page.style.minHeight = '2178px';
      const add = (text, left, top, cls) => {
        const line = document.createElement('div');
        line.className = cls;
        line.style.cssText = 'position:absolute;white-space:nowrap;font:16px/24px Arial;left:'+left+'px;top:'+top+'px';
        line.textContent = text;
        page.append(line);
      };
      add('First sheet',32,40,'');
      add('Before break',32,1080,'');
      add('22:10 Plain',32,1123,'lp-tl2-b');
      add('22:15 Actual',350,1119,'lp-actual');
      add('21:00 Tick',650,1125,'');
      add('All day 42',950,1126,'lp-tl2-chip');
      add('Line above\\nLine below',1280,1094,'');
      page.lastElementChild.style.whiteSpace = 'pre';
      for (let i=1; i<=35; i++) add('Detail '+i,32,1170+i*26,'lp-focus-detail');
      const before = page.outerHTML;
      let sheets;
      const bytes = await engine.toPdf([page], {
        getPrinter: () => ({ printToPDF: options => new Promise((resolve, reject) => {
          sheets = [...document.querySelectorAll('.lp-export-sheet')].map(sheet => ({
            text: sheet.innerText, height: sheet.getBoundingClientRect().height,
            offset: parseFloat(sheet.style.getPropertyValue('--lp-export-offset')),
          }));
          window.printResolve = resolve; window.printReject = reject; nativePrint(JSON.stringify(options));
        }) }),
        onVectorFailure: error => { throw error; },
      });
      const clean = !document.querySelector('.lp-export-print') && !document.documentElement.classList.contains('lp-export-printing') && before === page.outerHTML;
      let data = '';
      for (let i=0; i<bytes.length; i+=8192) data += String.fromCharCode(...bytes.subarray(i,i+8192));
      return { sheets, clean, data:btoa(data) };
    } finally { engine.Platform.isDesktopApp = wasDesktop; stage.dispose(); }
  })()`);
  assert.equal(sliced.clean, true);
  assert.equal(sliced.sheets.length, 2);
  const [first, second] = sliced.sheets;
  assert.ok(first.height > 1100 && first.height < 1125 && first.height === -second.offset);
  assert.ok(first.text.includes('Before break') && !first.text.includes('22:10 Plain'));
  assert.ok(second.text.includes('22:10 Plain') && !second.text.includes('Before break'));
  await writeFile(path.join(dir, 'slicedVectorPdf.pdf'), Buffer.from(sliced.data, 'base64'));
  if (process.argv.includes('--pagination')) {
    execFileSync('python', ['tests/export-pdf-artifacts.py', dir, '--pagination'], { stdio: 'inherit' });
    return;
  }
  const themeRegression = await evaluate(`(async () => {
    const style = document.getElementById('plugin-css'), current = style.textContent;
    const baseline = ${JSON.stringify(baseline)};
    const fixture = document.createElement('div'); fixture.className='lp-view';
    // Match the real toolbar: its flexible title consumes the space before actions.
    fixture.innerHTML='<div class="lp-top"><div class="lp-top-title">2026</div><div class="lp-actions"><div class="lp-wstyle"><button class="lp-wstyle-btn is-active">Week</button></div></div></div><div class="lp-wspan lp-pc-blue has-fold"></div><div class="lp-span lp-hl lp-pc-green"></div><div class="lp-tl2-b lp-sbar is-picked"></div><input type="checkbox" class="task-list-item-checkbox" data-task="-" checked><div class="lp-tour-mask"></div><div class="lp-tour"><button class="lp-tour-btn lp-tour-primary">Next</button></div><div class="lp-ptip"></div>';
    document.body.append(fixture);
    const read=()=>[fixture,...fixture.querySelectorAll('*')].flatMap(el=>['','::before','::after'].map(p=>{
      const computed=getComputedStyle(el,p||null);return [...computed].filter(k=>!k.startsWith('--lp-export')).sort().map(k=>k+':'+computed.getPropertyValue(k)).join(';');
    }));
    let checks=0;
    for(const theme of ['theme-light','theme-dark'])for(const palette of ['theme','watercolor','chinese','mist']){
      document.body.className=theme;document.body.dataset.lpPalette=palette;
      style.textContent=baseline;const before=read();style.textContent=current;const after=read();
      if(JSON.stringify(before)!==JSON.stringify(after))throw new Error('Theme changed: '+theme+'/'+palette);
      checks+=before.length;
    }
    fixture.remove();document.body.className='theme-dark';return checks;
  })()`);
  // #89 goal rows use a fixed single-line height on screen; #92 exports must
  // expand long paragraph goals instead of overflowing into the following row.
  const periodicLayout = await evaluate(`(async () => {
    const stage = await engine.createExportContainer(document, 'light');
    try {
      stage.element.innerHTML = '<div class="lp-view lp-export-stage"><div class="lp-mfoot"><div><div class="lp-goal"><input type="checkbox" disabled><span class="lp-goal-tx lp-ink"></span><div class="bar"><i></i></div><span class="c">1 / 2</span></div><div class="lp-goal no-progress"><input type="checkbox" disabled><span class="lp-goal-tx lp-ink"></span></div><div class="lp-goal no-progress"><input type="checkbox" disabled><span class="lp-goal-tx lp-ink">Following goal</span></div></div><div></div></div></div>';
      const texts = [...stage.element.querySelectorAll('.lp-goal-tx')];
      texts[0].textContent = 'Long paragraph goal with project progress '.repeat(24);
      texts[1].textContent = '手写普通段落月目标'.repeat(50);
      const rows = [...stage.element.querySelectorAll('.lp-goal')].map(el => el.getBoundingClientRect());
      return {
        wrapped: texts.slice(0, 2).every(el => getComputedStyle(el).whiteSpace === 'normal' && el.getBoundingClientRect().height > parseFloat(getComputedStyle(el).fontSize) * 2),
        bounded: texts.every(el => el.scrollWidth <= el.clientWidth + 1),
        separate: rows.every((row, i) => !i || row.top >= rows[i - 1].bottom - 1),
      };
    } finally { stage.dispose(); }
  })()`);
  const summaryLayout = await evaluate(`(async () => {
    const stage = await engine.createExportContainer(document, 'light');
    try {
      stage.element.innerHTML = '<div class="lp-view lp-export-stage"><div class="lp-grid2"><div class="lp-cell"><div class="lp-dh">Wednesday</div><div class="lp-wsum"><span class="lp-wsum-tx"></span></div></div><div class="lp-cell">Thursday</div><div class="lp-cell" id="following-day">Friday</div><div class="lp-cell">Saturday</div></div></div>';
      const text = stage.element.querySelector('.lp-wsum-tx');
      text.textContent = 'Long daily summary must remain inside its own day cell. '.repeat(90);
      const glyphs = document.createRange(); glyphs.selectNodeContents(text);
      const bounds = glyphs.getBoundingClientRect();
      const box = text.getBoundingClientRect(), cell = text.closest('.lp-cell').getBoundingClientRect();
      return { textInsideBox: bounds.bottom <= box.bottom + 1, textInsideCell: bounds.bottom <= cell.bottom + 1,
        separateFromNextDay: bounds.bottom <= stage.element.querySelector('#following-day').getBoundingClientRect().top + 1 };
    } finally { stage.dispose(); }
  })()`);
  const results = await evaluate(`(async () => {
    const { createExportContainer, toPng, toPdf, snapshot, applyAppearance, DEFAULT_SETTINGS, mount, MoodSticker, Platform } = engine;
    document.body.removeClasses = a => document.body.classList.remove(...a);
    document.body.addClasses = a => document.body.classList.add(...a);
    document.body.setCssProps = props => Object.entries(props).forEach(([key,value]) => document.body.style.setProperty(key,value));
    applyAppearance(document, {...DEFAULT_SETTINGS,cnFont:'Courier New',inkScale:140}, false);
    const data = bytes => new Promise(resolve => { const reader = new FileReader(); reader.onload=()=>resolve(reader.result.split(',')[1]); reader.readAsDataURL(new Blob([bytes])); });
    const build = async theme => {
      const stage = await createExportContainer(document, theme);
      stage.element.innerHTML = '<div class="lp-view"><h1 class="lp-ink">LexDays export 92 · 导出测试</h1><div style="font-family:var(--lp-script);font-size:48px">December 2026</div><div class="lp-wspan lp-pc-blue is-one is-start is-end" style="position:relative;width:500px;height:48px;--lp-seed:0"><span>项目期间</span></div><svg width="240" height="90"><path d="M5 80L80 35L155 55L235 5" fill="none" stroke="currentColor" stroke-width="4"/></svg><div id="mood"></div></div>';
      mount(MoodSticker,{target:stage.element.querySelector('#mood'),props:{kind:'happy',label:'心情',date:'2026-12-09'}});
      const blob = URL.createObjectURL(new Blob(['<svg xmlns="http://www.w3.org/2000/svg" width="30" height="30"><rect width="30" height="30" fill="blue"/></svg>'], {type:'image/svg+xml'}));
      const img = document.createElement('img'); img.src = blob; stage.element.append(img); await img.decode();
      return stage;
    };
    const dark = await build('current');
    // Item 96: a theme ships one valid embedded face plus a missing italic face
    // of the same family. An unused theme variable must not trigger a fetch either.
    const thirdParty = document.createElement('style');
    thirdParty.textContent = '@font-face{font-family:"LP Great Vibes";font-style:italic;src:url("app://obsidian.md/public/fonts/missing.woff2")}';
    document.head.append(thirdParty);
    dark.element.style.setProperty('--third-party-image', 'url("app://obsidian.md/missing.png")');
    const rawStyle=document.createElement('style');
    rawStyle.textContent='@import "https://example.invalid/export.css";';dark.element.append(rawStyle);
    const originalFetch=window.fetch;
    const exportFetches=[];
    window.fetch=(...args)=>{exportFetches.push(String(args[0]));return originalFetch(...args)};
    const darkBytes = await toPng(dark.element);
    const isolatedSnapshot=new XMLSerializer().serializeToString(await snapshot(dark.element));
    const thirdPartySafe=!exportFetches.some(url=>url.includes('missing.')) && !isolatedSnapshot.includes('@import') && !isolatedSnapshot.includes('app://');
    window.fetch=originalFetch;thirdParty.remove();rawStyle.remove();
    const raf=window.requestAnimationFrame;const cancelRaf=window.cancelAnimationFrame;
    window.requestAnimationFrame=()=>1;window.cancelAnimationFrame=()=>{};
    const frameStart=performance.now();await engine.waitForExportFrame(window);const backgroundFrameMs=performance.now()-frameStart;
    window.requestAnimationFrame=raf;window.cancelAnimationFrame=cancelRaf;
    const serialize=XMLSerializer.prototype.serializeToString;
    let decodeFailure;
    try {XMLSerializer.prototype.serializeToString=()=>'<svg><invalid>';await toPng(dark.element);}catch(error){decodeFailure=error.reason;}
    finally{XMLSerializer.prototype.serializeToString=serialize;}
    const light = await build('light');
    const lightBytes = await toPng(light.element);
    const snap = await snapshot(light.element);
    const xml = new XMLSerializer().serializeToString(snap);
    const bg = el => getComputedStyle(el).backgroundColor;
    const inspect = async bytes => {const image=await createImageBitmap(new Blob([bytes]));const c=document.createElement('canvas');c.width=image.width;c.height=image.height;const ctx=c.getContext('2d');ctx.drawImage(image,0,0);return {width:c.width,height:c.height,pixel:[...ctx.getImageData(0,0,1,1).data]};};
    const mobilePdf = await toPdf([light.element,light.element]);
    Platform.isDesktopApp = true;
    const before = document.body.className;
    let vectorFailure = '';
    const vectorPdf = await toPdf([light.element], {onVectorFailure:error=>{vectorFailure=String(error.stack||error)},getPrinter:()=>({printToPDF:options=>new Promise((resolve,reject)=>{window.printResolve=resolve;window.printReject=reject;nativePrint(JSON.stringify(options));})})});
    const screenStable = document.body.className === before && !document.querySelector('.lp-export-print');
    Platform.isDesktopApp = false;
    light.element.dataset.lpExportKind='week';light.element.style.minHeight='1377px';
    const tail=document.createElement('div');tail.textContent='TAIL 23:00';tail.style.cssText='position:absolute;top:1320px;left:200px;width:600px;height:40px;background:blue;color:white';light.element.append(tail);
    const fitMobilePdf=await toPdf([light.element]);
    Platform.isDesktopApp=true;
    const fitVectorPdf=await toPdf([light.element],{onVectorFailure:error=>{vectorFailure=String(error.stack||error)},getPrinter:()=>({printToPDF:options=>new Promise((resolve,reject)=>{window.printResolve=resolve;window.printReject=reject;nativePrint(JSON.stringify(options));})})});
    Platform.isDesktopApp=false;
    light.element.dataset.lpExportKind='project';
    light.element.style.minHeight = '9000px';
    const last = document.createElement('div');last.textContent='LAST SLICE 92';
    last.style.cssText='position:absolute;top:8900px;left:40px;background:red;color:black;width:400px;height:40px';light.element.append(last);
    let longPng;
    try {await toPng(light.element);} catch(error) {longPng=error.code;}
    const longPdf = await toPdf([light.element]);
    const fontChoicePreserved=getComputedStyle(dark.element.querySelector('h1')).fontFamily===getComputedStyle(light.element.querySelector('h1')).fontFamily && getComputedStyle(dark.element.querySelector('h1')).fontSize===getComputedStyle(light.element.querySelector('h1')).fontSize;
    const out = {backgroundFrameMs,decodeFailure,thirdPartySafe,vectorFailure,fontChoicePreserved,dark:await inspect(darkBytes),light:await inspect(lightBytes),darkBackground:bg(dark.element),lightBackground:bg(light.element),
      inlineFont:xml.includes('data:font/ttf'),inlineBlob:!xml.includes('blob:'),hasMarkerDef:xml.includes('id="lp-marker-'),screenStable,longPng,
      mobilePdfPages:(new TextDecoder().decode(mobilePdf).match(/\\/Type \\/Page\\b/g)||[]).length,
      longPdfPages:(new TextDecoder().decode(longPdf).match(/\\/Type \\/Page\\b/g)||[]).length,
      darkPng:await data(darkBytes),lightPng:await data(lightBytes),mobilePdf:await data(mobilePdf),vectorPdf:await data(vectorPdf),fitMobilePdf:await data(fitMobilePdf),fitVectorPdf:await data(fitVectorPdf),longPdf:await data(longPdf)};
    dark.dispose();light.dispose();return out;
  })()`);
  for (const [key, extension] of [['darkPng', 'png'], ['lightPng', 'png'], ['mobilePdf', 'pdf'], ['vectorPdf', 'pdf'], ['fitMobilePdf', 'pdf'], ['fitVectorPdf', 'pdf'], ['longPdf', 'pdf']]) {
    await writeFile(path.join(dir, `${key}.${extension}`), Buffer.from(results[key], 'base64')); delete results[key];
  }
  execFileSync('python', ['tests/export-pdf-artifacts.py', dir], { stdio: 'inherit' });
  results.portraitPages = portraitPages;
  results.themeRegressionChecks = themeRegression;
  results.snapshotLayout = snapshotLayout;
  results.periodicLayout = periodicLayout;
  results.summaryLayout = summaryLayout;
  await writeFile(path.join(dir, 'results.json'), JSON.stringify(results, null, 2));
  assert.deepEqual(results.light.pixel, [255, 255, 255, 255]);
  assert.equal(results.vectorFailure, '');
  assert.deepEqual(results.dark.pixel, [34, 34, 34, 255]);
  assert.equal(results.light.width, 3200); assert.equal(results.light.height, 2262);
  for (const key of ['thirdPartySafe', 'inlineFont', 'inlineBlob', 'hasMarkerDef', 'screenStable', 'fontChoicePreserved']) assert.equal(results[key], true, key);
  assert.equal(results.mobilePdfPages, 2); assert.equal(results.longPdfPages, 8);
  assert.equal(results.longPng, 'TOO_TALL_FOR_PNG');
  assert.ok(results.backgroundFrameMs >= 25 && results.backgroundFrameMs < 200, 'suspended rAF uses the 32 ms fallback');
  assert.equal(results.decodeFailure, 'IMAGE_RENDER');
  assert.deepEqual(results.periodicLayout, { wrapped: true, bounded: true, separate: true });
  assert.deepEqual(results.summaryLayout, { textInsideBox: true, textInsideCell: true, separateFromNextDay: true });
  console.log(JSON.stringify(results, null, 2));
}
