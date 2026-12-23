# Third-party notices

LexDays is MIT-licensed. Third-party components retain their own copyright and license terms. Full notices are included in `licenses/` in both source and artifact distributions. Runtime MIT notices also appear in `main.js`, and the font notices appear in `styles.css`, so they travel with the three installation files.

## Bundled runtime code

| Component | Locked version | Use | License text |
| --- | --- | --- | --- |
| [Svelte](https://github.com/sveltejs/svelte) | 5.59.2 | Compiled UI runtime in `main.js` | [MIT](licenses/SVELTE-MIT.txt) |
| [clsx](https://github.com/lukeed/clsx) | 2.1.1 | Svelte class-name helper in `main.js` | [MIT](licenses/CLSX-MIT.txt) |
| [esm-env](https://github.com/benmccann/esm-env) | 1.2.2 | Svelte environment constants, resolved during bundling | [MIT](licenses/ESM-ENV-MIT.txt) |

Obsidian and its provided Moment and icon APIs are host dependencies, not redistributed as part of LexDays. Compiler, bundler, lint and test dependencies are development tools; their exact dependency tree is recorded in `package-lock.json` in source distributions. They are not included as an installed `node_modules` tree in a release.

## Bundled fonts

All four font files are distributed unmodified under SIL Open Font License 1.1 and embedded locally in `styles.css`. Their upstream copyright and reserved font names are preserved in the linked notices. The source distribution also includes the original font files and notices in `fonts/`.

| Font | Upstream | License text |
| --- | --- | --- |
| Mrs Saint Delafield | [Google Fonts](https://github.com/google/fonts/tree/main/ofl/mrssaintdelafield) | [SIL OFL 1.1](licenses/MrsSaintDelafield-OFL.txt) |
| Herr Von Muellerhoff | [Google Fonts](https://github.com/google/fonts/tree/main/ofl/herrvonmuellerhoff) | [SIL OFL 1.1](licenses/HerrVonMuellerhoff-OFL.txt) |
| Corinthia | [Google Fonts](https://github.com/google/fonts/tree/main/ofl/corinthia) | [SIL OFL 1.1](licenses/Corinthia-OFL.txt) |
| Great Vibes | [Google Fonts](https://github.com/google/fonts/tree/main/ofl/greatvibes) | [SIL OFL 1.1](licenses/GreatVibes-OFL.txt) |

## Build configuration

Build and configuration files derive from the [Obsidian sample plugin](https://github.com/obsidianmd/obsidian-sample-plugin). Its [0BSD notice](licenses/OBSIDIAN-SAMPLE-0BSD.txt) is preserved.

## Optional downloads

These files are installed separately. The graph runs in a dedicated TypeScript and WebGL2 implementation.

| Resource | Origin and changes | Files | License |
| --- | --- | --- | --- |
| U2NETP | [U²-Net, Xuebin Qin et al.](https://github.com/xuebinqin/U-2-Net) and [ONNX distribution](https://github.com/danielgatis/rembg/releases/tag/v0.0.0). LexDays converts the first saliency output to TensorFlow.js GraphModel and stores floating weights as float16 without retraining | `model.json`, `weights.bin`, `LICENSE-u2netp.txt` | [Apache-2.0, full notice and modifications](licenses/LICENSE-u2netp.txt) |
| LexDays Kai | [LXGW WenKai v1.530 Regular](https://github.com/lxgw/LxgwWenKai/releases/tag/v1.530). LexDays subsets TGH 2013 (8,105) union GB2312 (6,763), Latin and punctuation, converts to WOFF2 and renames the internal family to LexDays Kai. Original outlines unchanged | `lexdays-kai.woff2`, `OFL-lxgw-wenkai.txt` | [SIL OFL 1.1, complete original notice and modifications](licenses/OFL-lxgw-wenkai.txt) |
