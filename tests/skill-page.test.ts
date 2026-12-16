import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { App } from 'obsidian';
vi.mock('obsidian', async () => import('./support/obsidian'));

import { setLang, t, translations } from '../src/i18n';
import { Notice, Setting } from './support/obsidian';
import { copyText, SKILL_COMMAND, SKILL_URL, SKILL_ZIP_URL, skillPage, skillPrompt } from '../src/settings/skillPage';
import { DEFAULT_SETTINGS } from '../src/settings/defaults';
import { LexDaysSettingTab } from '../src/settings/tab';

type El = { tag: string; textContent: string; className: string; children: El[]; click?: () => void | Promise<void>; ownerDocument: { defaultView?: unknown } };
type Row = { name: string; desc?: string; render: (s: Setting) => void };
type Page = { type: string; name: string; desc: string; items: { type: string; heading: string; items: Row[] }[] };
const CJK = /[㐀-鿿＀-￯]/;
const KEYS = ['AI 助手', '让 AI 工具把项目、日程和愿望写进手账', '安装 Skill',
	'帮我安装这个 LexDays Skill：{url}', '直接发给你的 AI 工具', '复制指令', '已复制', '已复制，发给你的 AI 工具即可安装',
	'用终端安装', '复制命令', '已复制终端命令', '手动下载', '解压后放进 AI 工具的 Skills 文件夹',
	'下载压缩包（zip）', '无法复制，请手动选中文字复制', '无法复制'];

function all(el: El): El[] { return [el, ...el.children.flatMap(all)]; }

/** 把子页面的每一行画进同一个容器（相当于 Obsidian 打开子页面），返回所有文字和按钮。 */
function renderPage(win: unknown) {
	const page = skillPage() as unknown as Page;
	const rows = page.items[0]!.items.map((row) => {
		const setting = new Setting().setName(row.name);
		if (row.desc) setting.setDesc(row.desc);
		row.render(setting);
		return setting.settingEl as unknown as El;
	});
	for (const row of rows) for (const el of all(row)) el.ownerDocument.defaultView = win;
	const els = rows.flatMap(all);
	const button = (label: string) => {
		const found = els.find((e) => e.tag === 'button' && e.textContent === label);
		if (!found) throw new Error(`no button ${label}`);
		return found;
	};
	return { page, els, texts: els.map((e) => e.textContent).filter(Boolean), button };
}

let writeText: ReturnType<typeof vi.fn>;
let open: ReturnType<typeof vi.fn>;
let timers: (() => void)[];
let settingsWindow: { navigator: { clipboard: { writeText: typeof writeText } }; open: typeof open; setTimeout: (fn: () => void) => number };
beforeEach(() => {
	setLang('zh'); Notice.messages = []; timers = [];
	writeText = vi.fn(() => Promise.resolve());
	open = vi.fn();
	settingsWindow = { navigator: { clipboard: { writeText } }, open, setTimeout: (fn) => timers.push(fn) };
	// 主窗口的剪贴板和 open 一旦被用到就会失败：设置开在独立窗口时，必须用按钮所在的窗口。
	vi.stubGlobal('window', { open: () => { throw new Error('main window'); } });
	vi.stubGlobal('navigator', { clipboard: { writeText: () => Promise.reject(new Error('main window not focused')) } });
});
afterEach(() => { vi.unstubAllGlobals(); setLang('zh'); });

describe('AI 助手：设置子页面', () => {
	it('是原生声明式子页面，不再开 Modal（设置在独立窗口里时 Modal 会被挡住）', () => {
		const page = skillPage() as unknown as Page;
		expect(page.type).toBe('page');
		expect(page.name).toBe('AI 助手');
		expect(page.desc).toBe('让 AI 工具把项目、日程和愿望写进手账');
		expect(page.items[0]!.heading).toBe('安装 Skill');
		const source = readFileSync(new URL('../src/settings/skillPage.ts', import.meta.url), 'utf8');
		expect(source).not.toMatch(/\bModal\b.*from 'obsidian'|import \{[^}]*\bModal\b/);
		expect(source).not.toMatch(/\.open\(\)\s*;/);
	});

	it('按从简单到进阶的顺序显示三种装法，只有第一段是主按钮', () => {
		const { texts, button } = renderPage(settingsWindow);
		const order = ['直接发给你的 AI 工具', '用终端安装', '手动下载'].map((s) => texts.indexOf(s));
		expect(order.every((i) => i >= 0)).toBe(true);
		expect([...order].sort((a, b) => a - b)).toEqual(order);
		expect(texts).toContain(`帮我安装这个 LexDays Skill：${SKILL_URL}`);
		expect(texts).toContain(SKILL_COMMAND);
		expect(button('复制指令').className).toContain('mod-cta');
		expect(button('复制命令').className).not.toContain('mod-cta');
	});

	it('复制指令：写进按钮所在窗口的剪贴板，按钮原地显示「已复制」并弹提示，稍后复原', async () => {
		const { button } = renderPage(settingsWindow);
		const el = button('复制指令');
		await el.click?.();
		expect(writeText).toHaveBeenCalledWith(`帮我安装这个 LexDays Skill：${SKILL_URL}`);
		expect(Notice.messages).toEqual(['已复制，发给你的 AI 工具即可安装']);
		expect(el.textContent).toBe('已复制');
		timers.forEach((fn) => fn());
		expect(el.textContent).toBe('复制指令');
	});

	it('复制命令：写入终端命令并弹提示', async () => {
		const { button } = renderPage(settingsWindow);
		await button('复制命令').click?.();
		expect(writeText).toHaveBeenCalledWith(SKILL_COMMAND);
		expect(Notice.messages).toEqual(['已复制终端命令']);
	});

	it('下载压缩包：从按钮所在窗口打开最新版本的 zip 链接', async () => {
		const { button } = renderPage(settingsWindow);
		await button('下载压缩包（zip）').click?.();
		expect(open).toHaveBeenCalledWith(SKILL_ZIP_URL);
	});

	it('剪贴板不可用时按钮原地显示「无法复制」，稍后复原', async () => {
		writeText.mockImplementation(() => Promise.reject(new Error('denied')));
		const { button } = renderPage(settingsWindow);
		const el = button('复制命令');
		await el.click?.();
		expect(Notice.messages).toEqual(['无法复制，请手动选中文字复制']);
		expect(el.textContent).toBe('无法复制');
		timers.forEach((fn) => fn());
		expect(el.textContent).toBe('复制命令');
		expect(await copyText(settingsWindow as unknown as Window, 'x', '已复制')).toBe(false);
	});

	it('挂在连接页签「其他连接」的第一行；切到别的页签就隐藏；页签是五个，旧名 planner 打开常规', () => {
		const tab = new LexDaysSettingTab({} as App, { settings: structuredClone(DEFAULT_SETTINGS) } as never);
		const defs = tab.getSettingDefinitions() as unknown as { type?: string; heading?: string; items?: { type?: string; name?: string }[]; visible?: () => boolean }[];
		const others = defs.find((d) => d.heading === '其他连接')!;
		expect(others.items?.[0]).toMatchObject({ type: 'page', name: 'AI 助手' });
		expect(others.visible?.()).toBe(false);
		tab.selectTab('connect');
		expect(others.visible?.()).toBe(true);
		tab.selectTab('planner');
		expect(others.visible?.()).toBe(false);
		expect(defs.find((d) => d.items?.some((i) => i.name === '每周从哪天开始'))?.visible?.()).toBe(true);
		const tabs = new Setting();
		(defs[1] as unknown as { render: (s: Setting) => void }).render(tabs);
		expect(all(tabs.settingEl as unknown as El).filter((e) => e.tag === 'button').map((b) => b.textContent)).toEqual(['常规', '外观', '连接', '项目', '存储']);
	});
});

describe('AI Skill page in English', () => {
	it('has every string translated and no Chinese left', async () => {
		for (const key of KEYS) expect(translations.en[key], key).toBeTruthy();
		setLang('en');
		expect(skillPrompt()).toBe(`Install this LexDays Skill for me: ${SKILL_URL}`);
		const { page, texts, button } = renderPage(settingsWindow);
		expect([page.name, page.desc, page.items[0]!.heading]).toEqual(['AI assistant', 'Let your AI tool add projects, events, and wishes to your planner.', 'Install Skill']);
		for (const text of texts) expect(text, text).not.toMatch(CJK);
		const el = button(t('复制指令'));
		await el.click?.();
		expect(writeText).toHaveBeenCalledWith(`Install this LexDays Skill for me: ${SKILL_URL}`);
		expect(Notice.messages).toEqual(['Copied. Send it to your AI tool to install.']);
		expect(el.textContent).toBe('Copied');
	});
});
