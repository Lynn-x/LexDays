// 合成插件的 styles.css：样式源 + 自带的 4 款 OFL 手写体（转 base64 写进去）。
// Obsidian 装插件只下 main.js、styles.css、manifest.json，字体只能这样带（日记模板设计第十四节）。
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const BUNDLED_FONTS = [
	['LP Mrs Saint Delafield', 'MrsSaintDelafield-Regular.ttf'],
	['LP Herr Von Muellerhoff', 'HerrVonMuellerhoff-Regular.ttf'],
	['LP Corinthia', 'Corinthia-Regular.ttf'],
	['LP Great Vibes', 'GreatVibes-Regular.ttf'],
];

export function buildStyles() {
	const src = readFileSync(path.join(root, 'src', 'styles.src.css'), 'utf8');
	const faces = BUNDLED_FONTS.map(([family, file]) => {
		const b64 = readFileSync(path.join(root, 'fonts', file)).toString('base64');
		return `@font-face { font-family: "${family}"; font-display: swap; src: url(data:font/ttf;base64,${b64}) format("truetype"); }`;
	}).join('\n');
	const head = '/* LexDays · 由 scripts/build-styles.mjs 生成，改样式请改 src/styles.src.css */\n'
		+ BUNDLED_FONTS.map(([, file]) => {
			const notice = readFileSync(path.join(root, 'licenses', file.replace('-Regular.ttf', '-OFL.txt')), 'utf8');
			return `/* ${file}\n${notice.replaceAll('*/', '* /')}\n*/\n`;
		}).join('');
	writeFileSync(path.join(root, 'styles.css'), head + faces + '\n' + src);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
	buildStyles();
}
