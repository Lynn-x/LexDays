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
