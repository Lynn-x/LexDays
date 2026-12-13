// Run after npm run build. No Node/Electron module may load while the mobile bundle initializes.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const source = readFileSync('main.js', 'utf8');
for (const isDesktopApp of [false, true]) {
  const requests = [];
  const obsidian = new Proxy({ Platform: { isDesktopApp, isMobile: !isDesktopApp }, getLanguage: () => 'en' }, {
    get: (target, key) => key in target ? target[key] : class {},
  });
  const module = { exports: {} };
  class DomNode {}
  Object.defineProperties(DomNode.prototype, { firstChild: { get: () => null }, nextSibling: { get: () => null } });
  class DomElement extends DomNode {}
  class DomText extends DomNode {}
  const context = {
    module, exports: module.exports, console,
    require: (name) => {
      requests.push(name);
      assert.equal(name, 'obsidian', `Unexpected top-level module load: ${name}`);
      return obsidian;
    },
    setTimeout, clearTimeout, setInterval, clearInterval, TextEncoder, TextDecoder, URL, URLSearchParams,
    navigator: { userAgent: 'LexDays mobile sandbox' },
    Node: DomNode, Element: DomElement, Text: DomText,
    document: { addEventListener() {}, removeEventListener() {} },
  };
  context.window = context;
  try { vm.runInNewContext(source, context, { timeout: 5000 }); }
  catch (error) { throw new Error(`CJS sandbox failed: ${error.message}`); }
  assert.equal(typeof module.exports.default, 'function');
  console.log(`CJS ${isDesktopApp ? 'desktop' : 'mobile'}: initialized; external loads: ${[...new Set(requests)].join(', ')}; Node/Electron loads: 0`);
}
