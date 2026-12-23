import { describe, expect, it, vi } from 'vitest';
vi.mock('obsidian', async () => import('./support/obsidian'));
import { vaultHarness } from './support/obsidian';
import { TaskIndex } from '../src/data/index';
import { defaultInboxExclude, initialSettings, migrateSettings, SETTINGS_VERSION } from '../src/settings/defaults';
import { todayModel } from '../src/stores/today';
import type LexDaysPlugin from '../src/main';

describe('收集箱内存筛选', () => {
	it('从安装日零点起，按修改时间倒序，排除日期、状态、日记、路径、文件夹、标题和子待办', async () => {
		const h = vaultHarness(); const s = initialSettings('zh', false); s.skipHeadings = ['## 不看']; s.overdueSince = '2026-11-30';
		const add = (path: string, content: string, date: string) => { const f = h.add(path, content); f.stat.mtime = new Date(date).getTime(); return f; };
		add('旧会议.md', '- [ ] 老待办', '2026-11-29T23:59:59');
		add('最近会议.md', '- [ ] A\n  - [ ] 子待办\n- [x] 做完\n- [-] 不做\n- [ ] 有日期 📅 2026-12-01\n## 不看\n- [ ] 排除\n## 其它\n- [/] B', '2026-11-30T13:00:00');
		add('早些会议.md', '- [ ] C', '2026-11-30T00:00:00');
		add('日记/2026-11-30.md', '- [ ] 日记里', '2026-11-30T14:00:00');
		add('习惯/阅读.md', '- [ ] 习惯', '2026-11-30T14:00:00');
		add('模板/子文件夹/日记.md', '- [ ] 模板', '2026-11-30T14:00:00');
		add('模板其它/正文.md', '- [ ] D', '2026-11-30T15:00:00');
		add('隐藏.md', '- [ ] 隐藏', '2026-11-30T16:00:00');
		const index = new TaskIndex(h.app, () => s); await index.build(); const reads = h.cachedRead.mock.calls.length;
		const result = index.inbox({ since: s.overdueSince, exclude: ['习惯/', '模板'], hidden: ['隐藏.md'] });
		expect(result.items.map((t) => t.display)).toEqual(['D', 'A', 'B', 'C']); expect(result.total).toBe(4);
		expect(index.inbox({ since: '2026-12-01', exclude: [], hidden: [] }).total).toBe(0);
		expect(h.cachedRead.mock.calls).toHaveLength(reads);
		s.inboxExclude = ['习惯/', '模板']; s.inboxHidden = ['隐藏.md'];
		const model = todayModel({ settings: s, index, app: h.app, showLunar: () => false } as LexDaysPlugin);
		expect(model.inbox.total).toBe(4); expect(model.habits[0]?.path).toBe('习惯/阅读.md');
	});
	it('空库收集箱为空；改动旧笔记后其中未排期的条目才进入，不额外读正文', async () => {
		const h = vaultHarness(); const s = initialSettings('zh', false); const index = new TaskIndex(h.app, () => s);
		const args = { since: '2026-11-30', exclude: [], hidden: [] };
		await index.build(); expect(index.inbox(args)).toEqual({ items: [], total: 0 });
		const file = h.add('旧笔记.md', '- [ ] 旧待办\n- [ ] 新待办'); file.stat.mtime = new Date('2026-11-29T12:00:00').getTime();
		await index.onChanged(file as never, h.contents.get(file.path)!, h.cache(file)); expect(index.inbox(args).total).toBe(0);
		file.stat.mtime = new Date('2026-11-30T12:00:00').getTime(); expect(index.inbox(args).total).toBe(2);
	});
});

describe('收集箱默认值与第 7 版迁移', () => {
	it('习惯目录和模板父目录去重；模板文件位于根目录时不错误排除全库', () => {
		expect(defaultInboxExclude('习惯', '模板/日记.md')).toEqual(['习惯', '模板']);
		expect(defaultInboxExclude('模板', '模板/日记.md')).toEqual(['模板']);
		expect(defaultInboxExclude('', '日记模板.md')).toEqual([]);
		expect(initialSettings('en', false).inboxExclude).toEqual(['Habits']);
	});
	it('v6 保留存储、标题和旧开关，新增默认项；显式空数组和 inbox=false 保留', () => {
		const saved = { version: 6, dailyMode: 'independent', dailyFolder: '我的日记', habitFolder: '习惯集', dailyTemplate: '模板/日记',
			tasksHeading: '## 我的待办', blocks: { notes: false } };
		const before = structuredClone(saved); const out = migrateSettings(saved);
		expect(out).toMatchObject({ ...saved, version: SETTINGS_VERSION, inboxExclude: ['习惯集', '模板'], inboxHidden: [], blocks: { notes: false, inbox: true } });
		expect(saved).toEqual(before);
		const explicit = migrateSettings({ ...saved, inboxExclude: [], inboxHidden: ['隐藏.md'], blocks: { inbox: false } });
		expect(explicit.inboxExclude).toEqual([]); expect(explicit.inboxHidden).toEqual(['隐藏.md']); expect(explicit.blocks).toEqual({ inbox: false, stickers: true });
		expect(migrateSettings(explicit)).toEqual(explicit);
	});
});
