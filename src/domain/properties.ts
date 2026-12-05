// 属性读宽写窄：已有键优先；新增属性沿用文件语言，空文件按界面语言。
import type { Lang } from '../i18n';
import { frontmatterEnd, joinLines, splitLines } from './note';

const KEYS = {
	'习惯': 'habits', '频率': 'frequency', '开始': 'start', '结束': 'end',
	'显示在侧栏': 'showInSidebar', '心情': 'mood', '状态': 'status', '截止': 'deadline',
} as const;
export type Property = keyof typeof KEYS;
const owns = (object: object, key: string) => Object.prototype.hasOwnProperty.call(object, key);

export function propertyValue(fm: Record<string, unknown>, name: Property): unknown {
	return owns(fm, name) ? fm[name] : fm[KEYS[name]];
}

export function propertyKey(fm: Record<string, unknown>, name: Property, fallback: Lang): string {
	if (owns(fm, name)) return name;
	if (owns(fm, KEYS[name])) return KEYS[name];
	for (const key of Object.keys(fm)) {
		if (owns(KEYS, key)) return name;
		if (Object.values(KEYS).some((v) => v === key)) return KEYS[name];
	}
	if (fm.type === '项目') return name;
	if (fm.type === 'project') return KEYS[name];
	return fallback === 'zh' ? name : KEYS[name];
}

export function frequencyValue(value: unknown): string {
	if (value === 'weekdays' || value === '工作日') return '工作日';
	if (value === 'daily' || value === '每天' || typeof value !== 'string') return '每天';
	return value;
}

export function habitFrequencyKey(value: unknown): 'daily' | 'weekdays' {
	return frequencyValue(value) === '工作日' ? 'weekdays' : 'daily';
}

export function frequencyForLanguage(value: string, lang: Lang): string {
	const normalized = frequencyValue(value);
	return lang === 'en' ? ({ '每天': 'daily', '工作日': 'weekdays' }[normalized] ?? value) : normalized;
}

// ---------- 只动属性区里的一行（状态、截止）：不让 Obsidian 重排整个属性区，注释不丢 ----------

const esc = (k: string) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const unwrap = (v: string) => v.replace(/^(['"])(.*)\1$/, '$2');

/** 属性区里顶格的 `键: 值`：返回行号和值；值跨多行、是列表或对象时 simple 为 false */
export function scalarProperty(content: string, key: string): { line: number; value: string; simple: boolean } | null {
	const { lines } = splitLines(content);
	const end = frontmatterEnd(lines);
	const re = new RegExp(`^${esc(key)}\\s*:(.*)$`);
	for (let i = 1; i < end - 1; i++) {
		const m = re.exec(lines[i] ?? '');
		if (!m) continue;
		const rest = m[1]!.replace(/\s+#.*$/, '').trim();
		const nested = i + 1 < end - 1 && /^(\s+\S|-\s)/.test(lines[i + 1] ?? '');
		return { line: i, value: unwrap(rest), simple: !/^[[{|>&*!]/.test(rest) && !(rest === '' && nested) };
	}
	return null;
}

/**
 * 只换属性区里 `键:` 那一行；没有这个键就在属性区末尾加一行（没有属性区就在文首补一个）。
 * expected：页面读到的旧值（undefined＝不核对，''＝原来是空的或没有这个键）；对不上、或现值是多行 / 列表，返回 null 不写。
 * value 为 null＝清掉值，键留着。行尾的注释原样保留。
 */
export function setScalarProperty(content: string, key: string, expected: string | undefined, value: string | null): string | null {
	const { lines, eol } = splitLines(content);
	const end = frontmatterEnd(lines);
	const cur = scalarProperty(content, key);
	if (cur && !cur.simple) return null;
	if (expected !== undefined && (cur?.value ?? '') !== expected) return null;
	const next = value === null || value === '' ? `${key}:` : `${key}: ${value.replace(/[\r\n]+/g, ' ').trim()}`;
	if (cur) {
		const comment = /\s+#.*$/.exec(lines[cur.line]!.slice(lines[cur.line]!.indexOf(':') + 1))?.[0] ?? '';
		lines[cur.line] = next + comment;
	} else if (end > 0) lines.splice(end - 1, 0, next);
	else lines.unshift('---', next, '---', ...(lines[0] === '' ? [] : ['']));
	return joinLines(lines, eol);
}
