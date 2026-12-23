import { describe, expect, it } from 'vitest';
import { scalarProperty, setScalarProperty as writeScalar } from '../src/domain/properties';
import { parseYaml } from './support/obsidian';
import { frontmatterEnd } from '../src/domain/note';

const setScalarProperty = writeScalar.bind(null, parseYaml);

describe('YAML 分隔行必须顶格', () => {
	it.each(['---', '...'])('BOM 只在文件开头识别，保留混合换行与块标量，直到顶格 %s', (end) => {
		const head = '\uFEFF--- \t\r\n"type": project\nstatus: active\r\nabout: |\n  text\r\n  ---\n  ...\n';
		const body = head + end + '\r\nTail\n';
		expect(scalarProperty(body, 'type')?.value).toBe('project');
		expect(setScalarProperty(body, 'status', 'active', 'paused')).toBe(body.replace('active', 'paused'));
		expect(setScalarProperty(body, 'deadline', '', '2026-12-31')).toBe(head + 'deadline: 2026-12-31\n' + end + '\r\nTail\n');
		expect(setScalarProperty(head + '\uFEFF' + end, 'status', '', 'paused')).toBeNull();
		expect(frontmatterEnd(('\uFEFF' + body).split('\n'))).toBe(0);
	});
	it('只有 BOM 和正文时，补的属性区紧跟 BOM', () => {
		expect(setScalarProperty('\uFEFF正文\r\nTail\n', 'status', '', 'paused')).toBe('\uFEFF---\r\nstatus: paused\r\n---\r\n\r\n正文\r\nTail\n');
	});

	it.each(['  ---', '  ...', '  \t---', '  \t...'])('保留块标量里的 %s 和后续原文', (marker) => {
		const body = '--- \t\r\ntype: project\r\nabout: |\r\n  note\r\n' + marker + '\r\n  user text\r\n';
		const end = '... \t\r\n正文';
		expect(frontmatterEnd((body + end).split('\n'))).toBe(7);
		expect(setScalarProperty(body + end, 'status', '', 'paused')).toBe(body + 'status: paused\r\n' + end);
		expect(setScalarProperty(body, 'status', '', 'paused')).toBeNull();
	});
	it.each(['\t---', '\t...'])('Tab 直接用作缩进的 %j 不关闭属性区，宿主拒绝解析时不写入', (marker) => {
		const body = '--- \t\r\ntype: project\r\nabout: |\r\n  note\r\n' + marker + '\r\n  user text\r\n';
		const end = '... \t\r\n正文';
		expect(frontmatterEnd((body + end).split('\n'))).toBe(7);
		expect(() => parseYaml(body.slice(body.indexOf('\n') + 1))).toThrow();
		expect(setScalarProperty(body + end, 'status', '', 'paused')).toBeNull();
		expect(setScalarProperty(body, 'status', '', 'paused')).toBeNull();
	});
	it.each([' ---', '\t---', '--- # note'])('首行 %s 不开启属性区', (line) => {
		expect(frontmatterEnd([line, 'type: project', '---'])).toBe(0);
	});
});

describe('带引号的 YAML 属性键', () => {
	it.each(['语法错误', '目标值不符', '邻项变化'])('拟写的属性区出现%s时撤回候选', (reason) => {
		const before = '---\nabout: [a, b]\nstatus: active\n---\n正文';
		const parse = (yaml: string) => {
			if (!yaml.includes('paused')) return parseYaml(yaml);
			if (reason === '语法错误') throw new Error('invalid');
			return parseYaml(reason === '目标值不符' ? yaml.replace('paused', 'done') : yaml.replace('[a, b]', '[b]'));
		};
		expect(writeScalar(parse, before, 'status', 'active', 'paused')).toBeNull();
	});

	it.each(['"sta\\u0074us": active', '? status\n: active', '  status: active', '{status: active}',
		'other: [broken', 'other: a\nother: b', '- list', 'status: active\n"sta\\u0074us": active',
	])('属性区有歧义或不合法时不改写 %j', (field) => {
		expect(setScalarProperty('---\n' + field + '\n---\nbody', 'status', undefined, 'paused')).toBeNull();
	});

	it.each([
		['"active # owner"', 'active # owner', '"paused"'],
		["'it''s #1'", "it's #1", "'paused'"],
		['"say \\"hi\\" \\\\ #1"', 'say "hi" \\ #1', '"paused"'],
		['active#1', 'active#1', 'paused'],
	])('只在 %s 外识别行尾注释，清空与替换保留原换行', (token, value, next) => {
		const note = '---\n"status" :  ' + token + '  # end\r\n---\nTail';
		expect(scalarProperty(note, 'status')?.value).toBe(value);
		expect(setScalarProperty(note, 'status', value, 'paused')).toBe(note.replace(token, next));
		expect(setScalarProperty(note, 'status', value, '')).toBe(note.replace('  ' + token, ''));
	});
	it.each(['"missing', "'missing # note", '"closed" extra', "'escaped''", '"trailing\\"'])('拒绝不完整的 %s', (token) => {
		const note = '---\nstatus: ' + token + '\n---\n';
		expect(setScalarProperty(note, 'status', undefined, 'paused')).toBeNull();
	});
	it.each(['#owner', 'a # b', '  spaced ', '*alias', 'a: b', 'say "hi" #1'])('新增或替换时保护特殊值 %s', (value) => {
		for (const token of ['', 'raw', '"raw"', "'raw'"]) {
			const note = '---\n' + (token ? 'status: ' + token + ' # keep\n' : '') + '---\n';
			const next = setScalarProperty(note, 'status', undefined, value)!;
			expect(scalarProperty(next, 'status')?.value).toBe(value);
			if (token) expect(next).toContain(' # keep\n');
		}
	});
	it.each(['', '"', "'"])('单行修改、清空和新增保留异构换行与注释（%s）', (q) => {
		const note = '---\ntype: project\r\n"status" : ' + q + 'active' + q + '  # note\n---\r\nHead\nTail\r\n';
		expect(setScalarProperty(note, 'status', 'active', 'paused')).toBe(note.replace('active', 'paused'));
		expect(setScalarProperty(note, 'status', 'active', null)).toBe(note.replace(' ' + q + 'active' + q, ''));
		expect(setScalarProperty(note, 'deadline', '', '2026-12-28')).toBe(note.replace('---\r\nHead', 'deadline: 2026-12-28\n---\r\nHead'));
		expect(setScalarProperty('A\nB\r\n', 'status', '', 'paused')).toBe('---\nstatus: paused\n---\n\nA\nB\r\n');
	});
	it.each(['', '"', "'"])('读写顶格属性，保留键的引号、注释和换行（%s）', (quote) => {
		const note = `---\r\n${quote}type${quote}: "项目"\r\n${quote}状态${quote} : 进行中  # 备注\r\n---\r\n正文`;
		expect(scalarProperty(note, 'type')?.value).toBe('项目');
		expect(setScalarProperty(note, '状态', '进行中', '暂停')).toBe(note.replace('进行中', '暂停'));
		expect(setScalarProperty(note, '状态', '已完成', '暂停')).toBeNull();
	});

	it.each(['"type\'', "'type\"", '"type', "type'", '  "type"', '"type2"'])('不把 %s 当作顶格 type 键', (key) => {
		expect(scalarProperty(`---\n${key}: project\n---\n"type": 项目\n`, 'type')).toBeNull();
	});

	it('带引号的列表或多行属性同样拒绝覆盖', () => {
		expect(setScalarProperty('---\n"状态":\n  - 进行中\n---\n', '状态', undefined, '暂停')).toBeNull();
		expect(setScalarProperty("---\n'deadline': |\n  2026-12-20\n---\n", 'deadline', undefined, null)).toBeNull();
	});
});
