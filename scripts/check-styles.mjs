// 样式检查（npm run lint 的一部分）：字号、字重、行高、间距、圆角只许用变量，不许逐处手写。
// 原因：「字号比例」这一类被纠正过 5 次（11-26 两次、12-04 两次、12-05 一次），每次都是在出问题的那一处补一条覆盖规则，
// 没有回到变量层。变量定义在 src/styles.src.css 开头 lp-tokens:start … lp-tokens:end 之间。
//
// 用法
//   node scripts/check-styles.mjs                    检查；有新增的不合规就报错
//   node scripts/check-styles.mjs --list [检查名]     列出现存的全部不合规（清存量时用）
//   node scripts/check-styles.mjs --update-baseline  清掉一批存量后，把基线调低（只能调低，不能调高）
//
// 只减不增：现存的不合规记在 scripts/style-baseline.json 里。每一项的数量不许超过基线，
// 新出现的条目会被逐条列出；清掉一批以后提示把基线调低。基线归零的那一项就成了硬性检查。
//
// 破例：确实要破例的那一行，行尾写 /* lp-allow: 理由 */；一整段破例用
// /* lp-allow:start 理由 */ … /* lp-allow:end */ 包起来。每次运行都会报出破例的总数，--list 时逐条列出。
import { readFileSync, writeFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';

const FILE = 'src/styles.src.css';
const BASELINE = 'scripts/style-baseline.json';
// 类名是拼出来的（lp-pc-${color} 这类），在代码里搜不到完整的名字；lp-paper-*、lp-tex-* 由 Style Settings 挂到 body 上；
// lp-md-k-* / lp-md-stock-* 按书影音类别、lp-md-level-* 按热力格级别拼出（#189）
const DYNAMIC_CLASS = [/^lp-pc-/, /^lp-hv-/, /^lp-pj-lv/, /^lp-paper-/, /^lp-tex-/, /^lp-md-k-/, /^lp-md-stock-/, /^lp-md-level-/];

const SPACING = /^(padding|margin)(-(top|right|bottom|left|block|inline)(-(start|end))?)?$|^(gap|row-gap|column-gap)$/;
// 这些属性里的像素是线宽、光圈、投影，不是会裁字的尺寸
const NOT_SIZE = /^(box-shadow|text-shadow|filter|outline(-offset|-width)?|border(-(top|right|bottom|left))?(-width)?|text-underline-offset|stroke-width|background(-image|-size|-position)?|(-webkit-)?mask(-image|-size)?|transition|animation|transform)$/;
const RADIUS = /^border(-(top|bottom|start|end)-(left|right|start|end))?-radius$/;

/** 每项检查：名字、说明、判定一条声明是否不合规 */
const CHECKS = [
	{
		id: 'ladder', hint: '字号阶梯 --lp-fs-* 只许出现在变量定义块里，其它地方用角色变量 --lp-t-*',
		bad: (d) => /--lp-fs-/.test(d.value) || d.prop.startsWith('--lp-fs-'),
	},
	{
		id: 'font-size', hint: '字号只用 var(--lp-t-*)（可以乘 --lp-ink-k，可以和 cqi 取 min），或 inherit',
		bad: (d) => d.prop === 'font-size' && !clean(d.value, [/var\(--lp-t-[a-z-]+\)/g, /var\(--lp-ink-k\)/g, /var\(--lp-main-zoom, 1\)/g], /^(inherit|calc|min|1em|\d+cqi|[\s()*,])*$/),
	},
	{
		id: 'font-weight', hint: '字重只用 var(--lp-fw-regular | medium | strong)，或 inherit',
		bad: (d) => d.prop === 'font-weight' && !/^(var\(--lp-fw-(regular|medium|strong)\)|inherit)$/.test(d.value),
	},
	{
		id: 'line-height', hint: '行高只用 var(--lp-lh-*)、var(--lp-row*)、var(--lp-day)，或 inherit；不许裸数字、像素',
		bad: (d) => d.prop === 'line-height' && !/^(var\(--lp-(lh-(tight|heading|body)|row(-dense|-brush)?|day)\)|inherit)$/.test(d.value),
	},
	{
		id: 'spacing', hint: '内外边距和间隔只用 0、auto、var(--lp-sp-*) 及其算式；不许裸像素、裸 em、--size-4-*',
		bad: (d) => SPACING.test(d.prop) && (/--size-4-/.test(d.value) || !clean(d.value, [/var\(--lp-[a-z0-9-]+(, 0px)?\)/g], /^(0|auto|inherit|calc|1em|-1|2|[\d.]+%|[\s()*/+-])*$/)),
	},
	{
		id: 'radius', hint: '圆角只用 var(--lp-rd-0 | 1 | 2 | pill)、0、50%；荧光笔笔触用 var(--lp-rad)',
		bad: (d) => RADIUS.test(d.prop) && !clean(d.value, [/var\(--lp-rd-(0|1|2|pill)\)/g, /var\(--lp-rad\)/g], /^(0|50%|inherit|calc|2|[\s()/])*$/),
	},
	{
		id: 'letter-spacing', hint: '字距一律不写',
		bad: (d) => d.prop === 'letter-spacing',
	},
	{
		id: 'color', hint: '不写颜色值（#、rgb()、hsl()、black、white），只用主题变量和 color-mix',
		bad: (d) => /#[0-9a-fA-F]{3,8}\b|\b(rgba?|hsla?)\(|\b(black|white)\b/.test(d.value.replace(/url\([^)]*\)/g, '')),
	},
	{
		id: 'px', hint: '尺寸不写死像素（3px 及以上），用 em 或变量，才跟「大小」滑块走（描边、投影、光圈不算尺寸）',
		bad: (d) => !NOT_SIZE.test(d.prop) && [...d.value.replace(/url\([^)]*\)/g, '').matchAll(/(\d*\.?\d+)px/g)].some((m) => Number(m[1]) >= 3),
	},
];

/** 把允许的写法从值里拿掉，剩下的只能是 rest 认的那几样 */
function clean(value, allowed, rest) {
	let v = value;
	for (const re of allowed) v = v.replace(re, ' ');
	return rest.test(v.trim());
}

/** 拆出全部声明：{ line, selector, prop, value, zone, allow }。zone：tokens（变量定义块）、allow（破例段）、空 */
function parse(text) {
	const decls = [];
	const allows = [];
	const stack = [];
	let buf = '', bufLine = 1, line = 1, paren = 0, quote = '', zone = '', nextAllow = '';
	const flushDecl = () => {
		const s = buf.trim();
		const at = stack.length ? stack[stack.length - 1] : '';
		if (s && stack.length && !/^@(media|container|supports|layer)/.test(at) && !stack.some((p) => /^@(-webkit-)?keyframes/.test(p))) {
			const i = s.indexOf(':');
			if (i > 0) {
				const prop = s.slice(0, i).trim(), value = s.slice(i + 1).trim().replace(/\s+/g, ' ');
				const selector = stack.filter((p) => !p.startsWith('@')).join(' ').replace(/\s+/g, ' ');
				decls.push({ line: bufLine, endLine: line, selector, prop, value, zone, allow: nextAllow || undefined });
			}
		}
		buf = '';
		nextAllow = '';
	};
	for (let i = 0; i < text.length; i++) {
		const ch = text[i];
		if (!quote && ch === '/' && text[i + 1] === '*') {
			const end = text.indexOf('*/', i + 2);
			const body = text.slice(i + 2, end < 0 ? text.length : end);
			if (/lp-tokens:start/.test(body)) zone = 'tokens';
			else if (/lp-tokens:end/.test(body)) zone = '';
			else if (/lp-allow:start/.test(body)) { zone = 'allow'; allows.push({ line, why: body.replace(/.*lp-allow:start/s, '').trim().split('\n')[0], block: true }); }
			else if (/lp-allow:end/.test(body)) zone = '';
			else if (/lp-allow:/.test(body)) {
				// 破例注释写在哪条声明后面（同一行），就只管那一条；写在声明前面，管紧跟着的下一条
				const why = body.replace(/.*lp-allow:/s, '').trim();
				const last = decls[decls.length - 1];
				if (last && last.endLine === line && !buf.trim()) last.allow = why; else nextAllow = why;
			}
			for (const c of body) if (c === '\n') line++;
			i = (end < 0 ? text.length : end) + 1;
			continue;
		}
		if (ch === '\n') line++;
		if (quote) { buf += ch; if (ch === quote) quote = ''; continue; }
		if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue; }
		if (ch === '(') paren++;
		if (ch === ')') paren--;
		if (paren === 0 && ch === '{') { stack.push(buf.trim().replace(/\s+/g, ' ')); buf = ''; continue; }
		if (paren === 0 && ch === ';') { flushDecl(); continue; }
		if (paren === 0 && ch === '}') { flushDecl(); stack.pop(); continue; }
		if (!buf.trim()) bufLine = line;
		buf += ch;
	}
	for (const d of decls) if (d.allow) allows.push({ line: d.line, why: d.allow, decl: `${d.prop}: ${d.value}` });
	return { decls, allows };
}

function deadClasses(text) {
	const css = text.replace(/\/\*[\s\S]*?\*\//g, '');
	const classes = [...new Set([...css.matchAll(/\.(lp-[a-zA-Z0-9_-]+)/g)].map((m) => m[1]))];
	const walk = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
	const src = walk('src').filter((f) => /\.(svelte|ts)$/.test(f)).map((f) => readFileSync(f, 'utf8')).join('\n');
	return classes.filter((c) => !DYNAMIC_CLASS.some((re) => re.test(c)) && !new RegExp(`(?<![a-zA-Z0-9_-])${c}(?![a-zA-Z0-9_-])`).test(src));
}

const text = readFileSync(FILE, 'utf8');
const { decls, allows } = parse(text);
const found = {};
for (const c of CHECKS) found[c.id] = [];
for (const d of decls) {
	if (d.zone || d.allow) continue;
	for (const c of CHECKS) if (c.bad(d)) found[c.id].push({ line: d.line, key: `${d.selector} { ${d.prop}: ${d.value} }` });
}
found['dead-class'] = deadClasses(text).map((c) => ({ line: 0, key: `.${c}` }));
const HINT = Object.fromEntries(CHECKS.map((c) => [c.id, c.hint]));
HINT['dead-class'] = '样式表里的每个 .lp-* 类都要在 src/ 的组件或代码里出现；没人用的规则删掉';

const args = process.argv.slice(2);
const baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : {};
const baseOf = (id) => baseline[id] ?? [];

if (args.includes('--list')) {
	const only = args[args.indexOf('--list') + 1];
	for (const [id, list] of Object.entries(found)) {
		if (only && only !== id) continue;
		console.log(`\n[${id}] ${list.length} 处　${HINT[id]}`);
		for (const v of list) console.log(`  ${FILE}:${v.line}  ${v.key.slice(0, 200)}`);
	}
	console.log(`\n破例 ${allows.length} 处：`);
	for (const a of allows) console.log(`  ${FILE}:${a.line}  ${a.block ? '（整段）' : a.decl.slice(0, 80)}  —— ${a.why}`);
	process.exit(0);
}

if (args.includes('--update-baseline')) {
	const raised = Object.entries(found).filter(([id, list]) => existsSync(BASELINE) && list.length > baseOf(id).length);
	if (raised.length) {
		console.error(`基线只能调低。这几项比基线多了：${raised.map(([id, list]) => `${id} ${baseOf(id).length} → ${list.length}`).join('、')}。先把新增的改掉。`);
		process.exit(1);
	}
	const next = Object.fromEntries(Object.entries(found).map(([id, list]) => [id, list.map((v) => v.key).sort()]));
	writeFileSync(BASELINE, JSON.stringify(next, null, '\t') + '\n');
	console.log(`check-styles: 基线已更新（${Object.entries(next).map(([id, l]) => `${id} ${l.length}`).join('、')}）`);
	process.exit(0);
}

let failed = false;
const lower = [];
for (const [id, list] of Object.entries(found)) {
	const base = baseOf(id);
	// 新增的 = 基线里没有的条目（按「选择器 + 声明」对，行号变了不算新增）
	const pool = new Map();
	for (const k of base) pool.set(k, (pool.get(k) ?? 0) + 1);
	const fresh = [];
	for (const v of list) {
		const n = pool.get(v.key) ?? 0;
		if (n > 0) pool.set(v.key, n - 1); else fresh.push(v);
	}
	if (fresh.length) {
		failed = true;
		console.error(`\n[${id}] 新增 ${fresh.length} 处（基线 ${base.length}，现在 ${list.length}）　${HINT[id]}`);
		for (const v of fresh) console.error(`  ${FILE}:${v.line}  ${v.key.slice(0, 200)}`);
	} else if (list.length < base.length) lower.push(`${id} ${base.length} → ${list.length}`);
}
if (failed) {
	console.error('\n改用变量（见 src/styles.src.css 开头的变量定义块）。确实要破例：行尾写 /* lp-allow: 理由 */。');
	process.exit(1);
}
const left = Object.entries(found).filter(([, l]) => l.length).map(([id, l]) => `${id} ${l.length}`);
console.log(`check-styles: 没有新增。存量 ${left.length ? left.join('、') : '0'}；破例 ${allows.length} 处`);
if (lower.length) console.log(`  存量少了（${lower.join('、')}），可以把基线调低：node scripts/check-styles.mjs --update-baseline`);
