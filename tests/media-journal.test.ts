// #189 书影音手账：剪藏/微信读书/豆瓣笔记识别、日记提及聚合、记一句写回、剪藏模板导出、书架几何。
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
vi.mock('../src/data/toast', () => ({ showToast: vi.fn() }));

import type LexDaysPlugin from '../src/main';
import { Actions } from '../src/data/actions';
import { TaskIndex } from '../src/data/index';
import { MediaLibrary } from '../src/data/media';
import { Projects } from '../src/data/projects';
import { showToast } from '../src/data/toast';
import { mediaLookup, mediaMentions, mediaNoteText, parseMedia, statusWord } from '../src/domain/media';
import { clipperFiles, clipperTemplates } from '../src/domain/media-clipper';
import { setLang } from '../src/i18n';
import { cleanMediaShelfStyle, DEFAULT_SETTINGS, initialSettings, MEDIA_SHELF_STYLES, migrateSettings } from '../src/settings/defaults';
import { paperGroup } from '../src/settings/look';
import { vaultHarness } from './support/obsidian';

const TODAY = '2026-12-21';
const FOLDER = '书影音';

beforeEach(() => {
	vi.mocked(showToast).mockClear();
	vi.useFakeTimers({ toFake: ['Date'], now: new Date(TODAY + 'T09:30:00') });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('作品笔记的识别：剪藏、微信读书、豆瓣写法都认', () => {
	it('官方 Web Clipper 模板导出的属性', () => {
		const item = parseMedia(`${FOLDER}/书/云梯上的小镇.md`, {
			type: 'book', title: '云梯上的小镇', 作者: '闻枝舟', 封面: 'https://img.example/cloud-stairs.jpg', 状态: '在读',
			开始日期: '2026-12-01', 评分: 4, 短评: '好读', url: 'https://book.douban.com/subject/90900803/',
		}, FOLDER)!;
		expect(item).toMatchObject({ kind: 'book', title: '云梯上的小镇', creator: '闻枝舟', status: 'doing', start: '2026-12-01', rating: 4, review: '好读' });
		expect(item.keys).toMatchObject({ status: '状态', start: '开始日期', rating: '评分', review: '短评' });
	});

	it('微信读书插件：书架外的笔记靠 bookId 认出是书，读完日期推出状态', () => {
		const item = parseMedia('读书笔记/山谷寄来的蓝信封.md', { bookId: '90900801', author: '江棠叶', readingDate: '2026-10-01', finishedDate: '2026-11-11', cover: '![[山谷寄来的蓝信封.jpg]]' }, FOLDER)!;
		expect(item).toMatchObject({ kind: 'book', title: '山谷寄来的蓝信封', creator: '江棠叶', status: 'done', start: '2026-10-01', finish: '2026-11-11', cover: '山谷寄来的蓝信封.jpg' });
	});

	it('豆瓣同步：按网址分出影视和音乐，「看过」「想听」映射到状态', () => {
		const movie = parseMedia('豆瓣/鹭岛旧车站.md', { doubanUrl: 'https://movie.douban.com/subject/90900802/', director: ['蒲映林'], status: '看过', myRating: '5' }, FOLDER)!;
		expect(movie).toMatchObject({ kind: 'screen', status: 'done', creator: '蒲映林', rating: 5 });
		const album = parseMedia('豆瓣/萤火虫邮差.md', { douban_url: 'https://music.douban.com/subject/90900803/', 状态: '想听' }, FOLDER)!;
		expect(album).toMatchObject({ kind: 'music', status: 'want' });
		expect(statusWord('Reading')).toBe('doing');
	});

	it('书影音文件夹里按子文件夹分类；文件夹外又没有作品属性的普通笔记不算', () => {
		expect(parseMedia(`${FOLDER}/影视/一城梨雨.md`, {}, FOLDER)?.kind).toBe('screen');
		expect(parseMedia(`${FOLDER}/音乐/风住在钟楼.md`, {}, FOLDER)?.kind).toBe('music');
		expect(parseMedia('日记/2026-12-21.md', { tags: ['书'] }, FOLDER)).toBeNull();
		expect(parseMedia('笔记/随手.md', { title: '随手' }, FOLDER)).toBeNull();
	});
});

describe('日记里提到作品：[[作品名]] 和《作品名》', () => {
	const items = [
		parseMedia(`${FOLDER}/书/云梯上的小镇.md`, { title: '云梯上的小镇', aliases: ['云梯'] }, FOLDER)!,
		parseMedia(`${FOLDER}/影视/一城梨雨.md`, {}, FOLDER)!,
		parseMedia(`${FOLDER}/书/一城梨雨.md`, {}, FOLDER)!,
	];
	const lookup = mediaLookup(items);

	it('双链和书名号都认，按出现顺序去重；同名作品书名号有歧义不认，双链按路径认', () => {
		expect(mediaMentions('今天读《云梯上的小镇》，又翻了 [[云梯上的小镇]] 和《云梯》', lookup).map((i) => i.path)).toEqual([items[0]!.path]);
		expect(mediaMentions('看了《一城梨雨》', lookup)).toEqual([]);
		expect(mediaMentions(`看了 [[${FOLDER}/影视/一城梨雨|一城梨雨]]`, lookup)).toEqual([items[1]]);
		expect(mediaMentions('没有提到作品', lookup)).toEqual([]);
	});

	it('记一句：没写双链就在末尾补上，已写了不重复', () => {
		expect(mediaNoteText('第三章讲云梯的来历\n很清楚', items[0]!)).toBe('第三章讲云梯的来历 很清楚 [[云梯上的小镇]]');
		expect(mediaNoteText('读 [[云梯上的小镇]] 第三章', items[0]!)).toBe('读 [[云梯上的小镇]] 第三章');
		expect(mediaNoteText('看完了', items[1]!, `${FOLDER}/影视/一城梨雨`)).toBe(`看完了 [[${FOLDER}/影视/一城梨雨|一城梨雨]]`);
		expect(mediaNoteText('   ', items[0]!)).toBe('');
	});

	async function library(files: Record<string, string>) {
		const h = vaultHarness();
		for (const [path, content] of Object.entries(files)) h.add(path, content);
		const settings = initialSettings('zh', false);
		const index = new TaskIndex(h.app, () => settings);
		const projects = new Projects(h.app);
		const actions = new Actions(h.app, index, () => settings, projects);
		await index.build();
		const plugin = { app: h.app, index, settings, projects, actions } as unknown as LexDaysPlugin;
		const media = new MediaLibrary(h.app, plugin);
		return { ...h, index, media };
	}

	it('按日期聚合每篇日记里的快速笔记、待办和日程', async () => {
		const f = await library({
			[`${FOLDER}/书/云梯上的小镇.md`]: '---\ntitle: 云梯上的小镇\n---\n',
			'日记/2026-12-19.md': '## 快速笔记\n- 08:10 开始读《云梯上的小镇》\n',
			'日记/2026-12-20.md': '## 日程\n- 20:00 - 21:00 读书会 [[云梯上的小镇]]\n\n## 待办\n- [x] 读完 [[云梯上的小镇]] 第三章\n',
			'日记/2026-12-21.md': '## 快速笔记\n- 07:00 没提作品\n',
		});
		const item = f.media.list('book')[0]!;
		const entries = f.media.entries(item);
		expect(entries.map((e) => [e.date, e.kind])).toEqual([['2026-12-19', 'memo'], ['2026-12-20', 'task'], ['2026-12-20', 'schedule']]);
		expect(entries.find((e) => e.kind === 'task')?.done).toBe(true);
		expect(f.media.lastMention(item)).toBe('2026-12-20');
	});

	it('分层作废：日记变了只重算提及，不重扫全库；作品笔记作废后才重扫', async () => {
		const f = await library({
			[`${FOLDER}/书/云梯上的小镇.md`]: '---\ntitle: 云梯上的小镇\n---\n',
			'日记/2026-12-20.md': '## 待办\n- [ ] 买菜\n',
		});
		const scan = vi.spyOn(f.app.vault, 'getMarkdownFiles');
		const item = f.media.list('book')[0]!;
		expect(f.media.entries(item)).toEqual([]);
		expect(scan).toHaveBeenCalledTimes(1);
		// 没有新变化：直接用缓存
		f.media.list(); f.media.entries(item);
		expect(scan).toHaveBeenCalledTimes(1);
		// 日记里提到作品：索引版本变了，提及重算，作品列表不重扫
		f.contents.set('日记/2026-12-20.md', '## 待办\n- [ ] 买菜\n- [ ] 读 [[云梯上的小镇]]\n');
		await f.index.onCreated(f.app.vault.getAbstractFileByPath('日记/2026-12-20.md') as never, 'refresh');
		expect(f.media.entries(f.media.list('book')[0]!).map((e) => e.kind)).toEqual(['task']);
		expect(scan).toHaveBeenCalledTimes(1);
		// 作品笔记改了（main.ts 里 concerns → invalidate）：重扫
		expect(f.media.touches(`${FOLDER}/书/云梯上的小镇.md`)).toBe(true);
		expect(f.media.touches('日记/2026-12-20.md')).toBe(false);
		f.media.invalidate();
		f.media.list();
		expect(scan).toHaveBeenCalledTimes(2);
	});

	it('记一句写进今天日记的快速笔记，作品笔记正文不动，一次撤销', async () => {
		const work = '---\ntitle: 云梯上的小镇\n---\n正文不动\n';
		const daily = '## 快速笔记\n- 07:00 早\n\n## 待办\n';
		const f = await library({ [`${FOLDER}/书/云梯上的小镇.md`]: work, [`日记/${TODAY}.md`]: daily });
		const item = f.media.list()[0]!;
		expect(await f.media.addNote(item, '第三章讲云梯的来历')).toBe(true);
		expect(f.contents.get(`日记/${TODAY}.md`)).toBe(`## 快速笔记\n- 07:00 早\n- 09:30 第三章讲云梯的来历 [[${FOLDER}/书/云梯上的小镇|云梯上的小镇]]\n\n## 待办\n`);
		expect(f.contents.get(`${FOLDER}/书/云梯上的小镇.md`)).toBe(work);
		expect(vi.mocked(showToast).mock.calls).toHaveLength(1);
		await vi.mocked(showToast).mock.calls[0]![1]!();
		expect(f.contents.get(`日记/${TODAY}.md`)).toBe(daily);
		expect(await f.media.addNote(item, '  ')).toBe(true);
		expect(f.contents.get(`日记/${TODAY}.md`)).toBe(daily);
	});
});

describe('剪藏模板导出', () => {
	it('每个来源一个合法的 Web Clipper JSON，存到书影音对应的子文件夹', () => {
		const files = clipperFiles('读书/书影音/');
		expect(files.map((f) => f.name)).toEqual(['lexdays-clipper-douban-book.json', 'lexdays-clipper-douban-movie.json', 'lexdays-clipper-douban-music.json', 'lexdays-clipper-xiaoyuzhou.json']);
		for (const f of files) {
			const tpl = JSON.parse(f.json) as Record<string, unknown> & { properties: { name: string; value: string; type: string }[]; triggers: string[] };
			expect(tpl).toMatchObject({ schemaVersion: '0.1.0', behavior: 'create', noteNameFormat: '{{title|safe_name}}' });
			expect(tpl.path).toMatch(/^读书\/书影音\/(书|影视|音乐)$/);
			expect(tpl.triggers.length).toBeGreaterThan(0);
			expect(typeof tpl.noteContentFormat).toBe('string');
			const names = tpl.properties.map((p) => p.name);
			expect(new Set(names).size).toBe(names.length);
			expect(names).toEqual(expect.arrayContaining(['type', 'title', '状态', '开始日期', '完成日期', 'url']));
			for (const p of tpl.properties) expect(['text', 'multitext', 'number', 'date', 'datetime', 'checkbox']).toContain(p.type);
		}
	});

	it('导出的属性能被书影音识别回来', () => {
		for (const tpl of clipperTemplates(FOLDER)) {
			const fm = Object.fromEntries(tpl.properties.map((p) => [p.name, p.name === 'type' ? p.value : p.name === '状态' ? p.value : 'x']));
			const item = parseMedia(`${tpl.path}/样例.md`, fm, FOLDER)!;
			expect(item.status).toBe('want');
			expect(item.kind).toBe(tpl.path.endsWith('书') ? 'book' : tpl.path.endsWith('影视') ? 'screen' : 'music');
		}
		expect(clipperTemplates('')[0]!.path).toBe('书影音/书');
		// 没填文件夹时跟着界面语言取默认文件夹；模板名也跟着语言
		setLang('en');
		try {
			const en = clipperTemplates('');
			expect(en[0]!.path).toBe('Media/书');
			expect(en.map((tpl) => tpl.name)).toEqual(['LexDays · Douban Books', 'LexDays · Douban Movies', 'LexDays · Douban Music', 'LexDays · Xiaoyuzhou Episode']);
		} finally { setLang('zh'); }
		expect(clipperTemplates('')[0]!.name).toBe('LexDays · 豆瓣读书');
	});
});

describe('书架样式（设置 → 外观）', () => {
	it('默认半透硫酸纸插袋；旧设置没有这一项或值不认识时落回默认，四种合法值原样保留', () => {
		expect(DEFAULT_SETTINGS.mediaShelfStyle).toBe('vellum');
		expect(initialSettings('zh', true).mediaShelfStyle).toBe('vellum');
		expect(MEDIA_SHELF_STYLES).toEqual(['vellum', 'frosted', 'rail', 'acrylic']);
		for (const bad of [undefined, null, '', 'glass', 3, {}]) expect(cleanMediaShelfStyle(bad)).toBe('vellum');
		for (const style of MEDIA_SHELF_STYLES) {
			expect(cleanMediaShelfStyle(style)).toBe(style);
			expect(migrateSettings({ mediaShelfStyle: style } as Record<string, unknown>, 'zh').mediaShelfStyle).toBe(style);
		}
		expect(migrateSettings({ version: 12 } as Record<string, unknown>, 'zh').mediaShelfStyle).toBe('vellum');
		expect(migrateSettings({ mediaShelfStyle: 'bogus' } as Record<string, unknown>, 'zh').mediaShelfStyle).toBe('vellum');
	});

	it('外观页「纸本样式」里是一个四选一的下拉，关掉书影音手账时跟着隐藏', () => {
		const settings = structuredClone(DEFAULT_SETTINGS);
		const group = paperGroup(() => settings) as { items: { name: string; visible?: () => boolean; control?: { type: string; key: string; options: Record<string, string> } }[] };
		const row = group.items.find((i) => i.control?.key === 'mediaShelfStyle')!;
		expect(row.name).toBe('书影音书架样式');
		expect(row.control!.type).toBe('dropdown');
		expect(Object.keys(row.control!.options)).toEqual(['vellum', 'frosted', 'rail', 'acrylic']);
		expect(Object.values(row.control!.options)).toEqual(['半透硫酸纸插袋', '水彩雾面亚克力', '纸色细搁条', '立体亚克力陈列架']);
		expect(row.visible!()).toBe(true);
		settings.mediaEnabled = false;
		expect(row.visible!()).toBe(false);
		setLang('en');
		try {
			const en = (paperGroup(() => settings) as typeof group).items.find((i) => i.control?.key === 'mediaShelfStyle')!;
			expect(en.name).toBe('Media shelf style');
			expect(Object.values(en.control!.options)).toEqual(['Translucent vellum pocket', 'Frosted watercolor acrylic', 'Minimal paper ledge', '3D acrylic display shelf']);
		} finally { setLang('zh'); }
	});

	it('四套皮肤都在样式表里，只用主题变量；悬停只抬这一格，系统减少动态效果时不动', () => {
		const css = readFileSync('src/styles.src.css', 'utf8');
		for (const style of MEDIA_SHELF_STYLES) {
			expect(css).toContain(`.is-shelf-${style} .lp-md-front {`);
			expect(css).toContain(`.is-shelf-${style} .lp-md-slot {`);
		}
		const block = css.slice(css.indexOf('/* ---------- 书影音（Item 189 V5）'), css.indexOf('/* 右缘书口签'));
		expect(block.replace(/url\("[^"]*"\)/g, '')).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\b(white|black)\b(?!-)/);
		expect(block).toContain('.lp-md-item:hover .lp-md-cover { transform: translateY(-4px); }');
		expect(block).toContain('.lp-md-item:hover .lp-md-disc { transform: translateX(6px); }');
		expect(block).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^}]*\.lp-md-cover, \.lp-md-disc \{ transition: none; \}/);
		// 立体亚克力的微钉只在每组首尾两格
		expect(block).toMatch(/\.is-shelf-acrylic \.lp-md-item:first-child \.lp-md-back::before, \.is-shelf-acrylic \.lp-md-item:last-child \.lp-md-back::after/);
		// 旧的推开邻书、翻页弹簧整套去掉
		for (const gone of ['lp-md-ribbon', 'lp-md-caption', 'lp-md-nav', 'lp-md-pin', 'lp-md-trough']) expect(css).not.toContain(gone);
	});

	it('总览按设置挂上对应的皮肤类，一格 = 封面 + 托架 + 书名状态，点封面就进单页', () => {
		const view = readFileSync('src/views/MediaView.svelte', 'utf8');
		expect(view).toContain('class="lp-md is-shelf-{shelf}" data-shelf-style={shelf}');
		expect(view).toContain('cleanMediaShelfStyle(plugin.settings.mediaShelfStyle)');
		const tile = readFileSync('src/views/media/Tile.svelte', 'utf8');
		expect(tile).toMatch(/onclick=\{readonly \? undefined : \(\) => onOpen\(item\)\}/);
		expect(tile).toContain('lp-md-rail lp-md-back');
		expect(tile).toContain('lp-md-rail lp-md-front');
	});
});
