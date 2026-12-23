// 属性读宽写窄：已有键优先；新增属性沿用文件语言，空文件按界面语言。
import type { Lang } from '../i18n';
import { bodyStart, frontmatterEnd, noteLines, splitBom, splitLines } from './note';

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

/** 习惯频率统一成中文写法：每天、工作日、每周N次（1–7）、每N天（N ≥ 2）；英文写法 daily / weekdays / 3 times a week / every 2 days 也认 */
export function frequencyValue(value: unknown): string {
	if (value === 'weekdays' || value === '工作日') return '工作日';
	if (typeof value === 'string') {
		const v = value.trim();
		const weekly = /^每周\s*(\d+)\s*次$/.exec(v) ?? /^(\d+)\s*(?:x|times?)\s*(?:a|per)\s*week$/i.exec(v);
		if (weekly) return `每周${Math.min(7, Math.max(1, Number(weekly[1])))}次`;
		const every = /^每\s*(\d+)\s*天$/.exec(v) ?? /^every\s*(\d+)\s*days?$/i.exec(v);
		if (every) return Number(every[1]) >= 2 ? `每${Number(every[1])}天` : '每天';
	}
	if (value === 'daily' || value === '每天' || typeof value !== 'string') return '每天';
	return value;
}

export function habitFrequencyKey(value: unknown): 'daily' | 'weekdays' {
	return frequencyValue(value) === '工作日' ? 'weekdays' : 'daily';
}

export function frequencyForLanguage(value: string, lang: Lang): string {
	const normalized = frequencyValue(value);
	if (lang !== 'en') return normalized;
	const weekly = /^每周(\d+)次$/.exec(normalized);
	if (weekly) return weekly[1] === '1' ? '1 time a week' : `${weekly[1]} times a week`;
	const every = /^每(\d+)天$/.exec(normalized);
	if (every) return `every ${every[1]} days`;
	return ({ '每天': 'daily', '工作日': 'weekdays' } as Record<string, string>)[normalized] ?? value;
}

// ---------- 只动属性区里的一行（状态、截止）：不让 Obsidian 重排整个属性区，注释不丢 ----------

const esc = (k: string) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// 顶格键支持配对引号。取原行快照时也使用同一条规则，避免漏掉别名和空值。
const scalarPrefix = (key: string) => new RegExp(`^(['"]?)${esc(key)}\\1[ \\t]*:`);

export function propertySnapshot(lines: string[], keys: readonly string[]): string {
	const patterns = keys.map(scalarPrefix);
	const rows: string[] = [];
	let selected = false;
	for (let i = 1, end = frontmatterEnd(lines) - 1; i < end; i++) {
		const line = lines[i]!;
		if (/^\s*(?:#|$)/.test(line)) continue;
		if (!/^(?:\s|-\s)/.test(line)) selected = patterns.some((re) => re.test(line));
		if (selected) rows.push(line);
	}
	return rows.join('\n');
}

/** 先确定标量边界，再处理注释。非单行标量仍报告键存在，不能按缺失键追加。 */
function scalarField(lines: string[], key: string) {
	const re = scalarPrefix(key);
	const end = frontmatterEnd(lines) - 1;
	for (let i = 1; i < end; i++) {
		const line = lines[i]!;
		const prefix = re.exec(line)?.[0];
		if (!prefix) continue;
		const rest = line.slice(prefix.length);
		const field = rest.trimStart();
		const space = rest.slice(0, rest.length - field.length);
		const quote = /^['"]/.exec(field)?.[0];
		let value = '', suffix = '', simple = true;
		if (quote) {
			let j = 1;
			for (; j < field.length; j++) {
				const ch = field[j]!;
				if (quote === '"' && ch === '\\') { j++; continue; }
				if (ch !== quote) continue;
				if (quote === "'" && field[j + 1] === "'") { j++; continue; }
				break;
			}
			suffix = field.slice(j + 1);
			simple = j < field.length && /^(?:[ \t]+#.*|[ \t]*)$/.test(suffix);
			if (simple) {
				const token = field.slice(0, j + 1);
				if (quote === "'") value = token.slice(1, -1).replace(/''/g, "'");
				else {
					try { value = JSON.parse(token) as string; }
					catch { simple = false; }
				}
			}
		} else {
			const comment = /[ \t]+#/.exec(rest);
			const token = rest.slice(0, comment?.index).trimEnd();
			value = token.trimStart();
			suffix = rest.slice(token.length);
			simple = !/^[[{|>&*!]/.test(value) && !/:\s/.test(value);
		}
		let adjacent = true;
		for (let j = i + 1; j < end; j++) {
			const next = lines[j]!;
			if (/^\s*(?:#|$)/.test(next)) continue;
			if (re.test(next) || (adjacent && /^(?:\s+\S|-\s)/.test(next))) {
				simple = false;
				break;
			}
			adjacent = false;
		}
		return { line: i, value, simple, prefix, space, quote, suffix };
	}
	return null;
}

export function scalarProperty(content: string | string[], key: string): { line: number; value: string; simple: boolean } | null {
	const field = scalarField(typeof content === 'string' ? splitLines(content).lines : content, key);
	if (!field) return null;
	const { line, value, simple } = field;
	return { line, value, simple };
}

function scalarToken(value: string | null, quote?: string): string {
	if (!value) return '';
	const text = value.replace(/[\r\n]+/g, ' ');
	if (quote === "'") return "'" + text.replace(/'/g, "''") + "'";
	if (quote || /^[\s[{\]}\-?:,&*!|>'"%@\x60]|[\s:]$|#|:\s/.test(text)) return JSON.stringify(text);
	return text;
}

/**
 * 只换属性区里 `键:` 那一行；没有这个键就在属性区末尾加一行（没有属性区就在文首补一个）。
 * expected：页面读到的旧值（undefined＝不核对，''＝原来是空的或没有这个键）；对不上、或现值是多行 / 列表，返回 null 不写。
 * value 为 null＝清掉值，键留着。行尾的注释原样保留。
 */
export function setScalarProperty(parseYaml: (yaml: string) => unknown, content: string, key: string,
	expected: string | undefined, value: string | null, aliases: readonly string[] = [key]): string | null {
	const { lines, splice, slice } = noteLines(content);
	const end = bodyStart(lines);
	if (end === null) return null;
	const cur = scalarField(lines, key);
	if (cur && !cur.simple) return null;
	if (expected !== undefined && (cur?.value ?? '') !== expected) return null;
	// 转义键、显式键等在解析后才可见。不能据此认作缺失，再补同名键或它的语言别名。
	const parse = (yaml: string) => {
		try {
			const fm = parseYaml(yaml) ?? {};
			return typeof fm === 'object' && !Array.isArray(fm) ? fm as Record<string, unknown> : null;
		} catch { return null; }
	};
	const before = parse(end ? slice(1, end - 1) : '');
	if (!before || owns(before, key) !== !!cur) return null;
	if (aliases.some((k) => k !== key && owns(before, k) && !scalarField(lines, k)?.simple)) return null;
	const token = scalarToken(value, cur?.quote);
	let next: string;
	if (cur) {
		const updated = token && (cur.space || ' ') + token;
		next = splice(cur.line, 1, [cur.prefix + updated + cur.suffix]);
	} else {
		const row = key + ':' + (token && ' ' + token);
		if (end) next = splice(end - 1, 0, [row]);
		else {
			const { bom, body } = splitBom(content);
			const note = noteLines(body);
			next = bom + note.splice(0, 0, ['---', row, '---', ...(note.lines[0] === '' ? [] : [''])]);
		}
	}
	const result = noteLines(next);
	const after = parse(result.slice(1, frontmatterEnd(result.lines) - 1));
	const intended = value?.replace(/[\r\n]+/g, ' ') || null;
	if (!after || !owns(after, key) || after[key] !== intended) return null;
	try {
		return JSON.stringify(after) === JSON.stringify({ ...before, [key]: intended }) ? next : null;
	} catch { return null; }
}
