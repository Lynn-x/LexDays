import { describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import path from 'node:path';
// @ts-expect-error The Node lint script is plain ES modules.
import { auditRepository, auditSource } from '../scripts/copy-audit.mjs';

type Finding = { file: string; line: number; column: number; term: string; message: string; context: string };
function hits(file: string, ...lines: string[]): Finding[] {
	return auditSource(file, lines.join('\r\n')).findings;
}
const terms = (list: Finding[]) => list.map(({ line, term }) => [line, term]);

describe('bilingual user-visible copy', () => {
	it('checks settings, translated templates, runtime notices and accessible labels', () => {
		const file = 'src/settings/groups.ts';
		const actual = hits(file,
			"const setting = { name: '部署插件', desc: '全面掌控时间', control: { key: 'fallback' } };",
			"const msg = `Could not open ${folder}: pipeline unavailable`;",
			'new Notice(msg);',
			"el.setAttr('aria-label', 'Effortless editing');",
			"el.setAttribute('data-mode', 'pipeline');",
			"button.setButtonText(t('赋能团队'));");
		expect(terms(actual)).toEqual([[1, '部署'], [1, '全面掌控'], [2, 'pipeline'], [4, 'Effortless'], [6, '赋能']]);
		expect(actual[2]).toMatchObject({ file, context: expect.stringContaining('Could not open'), message: expect.stringContaining('保存笔记') });
		expect(actual[2]!.context.indexOf('pipeline') + 1).toBe(actual[2]!.column);
	});

	it('reads both dictionary columns, including an escaped word and a multiline English value', () => {
		const actual = hits('src/i18n.ts',
			'const EN: Record<string, string> = {',
			"  '同步计划': 'Sync', '今天': 'Seamlessly plan',",
			"  '沉淀': `Save your work.",
			'No METADATA needed.`,',
			"  '启动': '\\u0064eploy it',",
			"  '属性 {metadata}': 'Properties: {metadata}',",
			'};',
			"function internalKey() { return 'metadata'; }");
		expect(terms(actual)).toEqual([[2, '同步计划'], [2, 'Seamlessly'], [3, '沉淀'], [4, 'METADATA'], [5, 'deploy']]);
		expect(actual[3]!.column).toBe(4);
	});

	it('covers every required term in Chinese and English', () => {
		const wording = [
			'部署 宿主 引擎 回落 回退 渲染 管道 幂等 防抖 节流 序列化 元数据 同步计划 容错 降级 配置项键名',
			'沉淀 赋能 闭环 抓手 颗粒度 心智 无压力 一站式 丝滑体验 一眼就有 轻松搞定 全面掌控 深度洞察',
			'deploy fallback hydrate pipeline idempotent metadata debounce seamless effortless empower holistic frictionless',
		].flatMap(row => row.split(' ')).concat('unlock your');
		const source = wording.map(word => `  '词条 ${word}': '${word}',`);
		const actual = hits('src/i18n.ts', 'export const EN = {', ...source, '} as const;');
		expect(terms(actual)).toEqual(wording.flatMap((word, index) => [[index + 2, word], [index + 2, word]]));
	});

	it('locates words in Svelte script, markup, accessible attributes and interpolated labels', () => {
		const actual = hits('src/views/calendar/Day.svelte',
			'<script lang="ts">',
			"  const caption: string = '深度洞察';",
			"  const lookup = 'pipeline';",
			"  const hint = t('宿主设置');",
			'</script>',
			'<button class="fallback" data-mode="metadata" title={hint}>{caption}</button>',
			'<input placeholder="Unlock your week" aria-label={ok ? "Fallback name" : "名称"} />',
			'<p>First line',
			'  &amp; frictionless editing.</p>',
			'<p>{mode === "fallback" ? `请${when}部署插件` : "一站式"}</p>');
		expect(terms(actual)).toEqual([[2, '深度洞察'], [4, '宿主'], [7, 'Unlock your'], [7, 'Fallback'],
			[9, 'frictionless'], [10, '部署'], [10, '一站式']]);
		expect(actual[4]!.column).toBe(9);
	});

	it('reads tour groups and the display column of option tables, excluding ids and icons', () => {
		expect(terms(hits('src/tour/steps.ts',
			"const tips = '无压力';",
			"const step = { target: 'pipeline', title: '赋能', groups: list(tips, 'Use metadata') };",
			"const touch = { groups: [{ heading: '日程', items: ['配置项键名'] }] };")))
			.toEqual([[1, '无压力'], [2, '赋能'], [2, 'metadata'], [3, '配置项键名']]);
		expect(terms(hits('src/views/Picker.svelte',
			'<script lang="ts">',
			"const options = [['metadata', 'fallback', '无压力'], ['pipeline', 'hydrate', '日期']] as const;",
			'</script>',
			'{#each options as [id, icon, caption]}<button class={icon} data-id={id}>{caption}</button>{/each}')))
			.toEqual([[2, '无压力']]);
	});

	it('ignores comments, CSS, imports, code identifiers, conditional tests and machine attributes', () => {
		expect(hits('src/views/Day.svelte',
			'<script lang="ts">',
			"import { debounce as fallback } from 'pipeline'; // 部署，轻松搞定",
			"type Mode = 'fallback' | 'metadata';",
			"const keys = ['pipeline', 'fallback'];",
			"const mode: Mode = 'metadata'; const lookup = { pipeline: 'hydrate' };",
			"function internal() { const label = '赋能'; console.debug(label); }",
			"const label = '打开周记';",
			'</script>',
			'<!-- empower -->',
			'<button class:fallback={true} id="pipeline" title={label} onclick={() => log("引擎")}>Open note</button>',
			'<input type="hidden" value="metadata"><input type={"radio"} value="pipeline"><p>{keys.length}</p>',
			'{#if mode === "metadata"}<p aria-labelledby="pipeline" class="seamless">{lookup["fallback"] ?? "Today"}</p>{/if}',
			'<style>.fallback::after { color: var(--metadata); }</style>')).toEqual([]);
		expect(hits('src/settings/group.ts',
			"const def = { name: '更新', desc: 'Redeploymental and metadataCache', control: { key: 'pipeline' } };",
			"el.setAttr('class', 'lp-fallback'); console.debug('正在渲染');")).toEqual([]);
	});

	it('follows translated aliases, local UI helpers and later assignments without treating other arguments as copy', () => {
		expect(terms(hits('src/views/Modal.ts',
			"import { t as localize } from '../i18n';",
			"function row(id: string, caption: string) { el.addClass(id); el.setText(caption); }",
			"row('pipeline', 'Hydrate settings');",
			"const echo = (value: string) => value; el.addClass(echo('metadata'));",
			"el.setText(echo('seamless'));",
			"let message; message = '回落'; new Notice(message);",
			"localize('轻松搞定');",
			"localize('选择 {metadata}', { metadata: '降级', unused: 'fallback' });")))
			.toEqual([[3, 'Hydrate'], [5, 'seamless'], [6, '回落'], [7, '轻松搞定'], [8, '降级']]);
	});

	it('permits one explicitly justified occurrence on the next physical line', () => {
		expect(terms(hits('src/views/Day.svelte',
			'<!-- copy-allow: Metadata -- 第三方命令原名 -->',
			'<span>Metadata, Metadata pipeline</span>',
			'<script>/* copy-allow: fallback -- embedded comment */ const x = "ok";</script>')))
			.toEqual([[2, 'Metadata'], [2, 'pipeline'], [3, 'copy-allow']]);
		expect(terms(hits('src/settings/example.ts',
			'// copy-allow: pipeline -- 第三方命令原名',
			"el.setText('Save');",
			'// copy-allow: metadata',
			"el.setText('metadata');",
			"const pretend = '// copy-allow: deploy -- fake';",
			"el.setText('deploy');")))
			.toEqual([[1, 'pipeline'], [3, 'copy-allow'], [4, 'metadata'], [6, 'deploy']]);
	});
});

it('CLI fails on visible copy, skips tests and prints a location and source line', () => {
	const scratch = path.resolve('scratch/copy-audit-all');
	mkdirSync(scratch, { recursive: true });
	const root = mkdtempSync(path.join(scratch, 'fixture-'));
	const views = path.join(root, 'src/views');
	mkdirSync(path.join(views, '__tests__'), { recursive: true });
	const broken = '<p>Use the pipeline</p>';
	for (const file of ['Day.test.svelte', 'Day.spec.ts', '__tests__/Preview.svelte']) writeFileSync(path.join(views, file), broken);
	const ui = path.join(views, 'Day.svelte');
	const stdout = vi.spyOn(console, 'log').mockImplementation(() => {});
	const stderr = vi.spyOn(console, 'error').mockImplementation(() => {});
	try {
		writeFileSync(ui, '<p>Today</p>');
		expect(auditRepository(root)).toBe(0);
		expect(stdout).toHaveBeenCalledWith(expect.stringContaining('1 个文件'));
		writeFileSync(ui, '\n' + broken);
		expect(auditRepository(root)).toBe(1);
		expect(stderr).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/src\/views\/Day\.svelte:2:12 +「pipeline」[^\n]+\n +<p>Use the pipeline<\/p>/));
	} finally {
		stdout.mockRestore();
		stderr.mockRestore();
	}
});
