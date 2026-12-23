import { Platform } from 'obsidian';
import type LexDaysPlugin from '../main';
import { todayYmd, weekDays } from '../domain/dates';
import { t } from '../i18n';
import { TODAY_VIEW, type TodayView } from '../views/TodayView';
import { PLANNER_VIEW, type PlannerView } from '../views/PlannerView';
import { demoNotes } from './demo';
import { composerPose, landed, liveItem, STILL, type LiveFrame } from './live';
import type { TourStep } from './steps';
import type { TourHost } from './runner';

/** Obsidian boundary; all state and timing rules live in TourRunner. */
export function createTourHost(plugin: LexDaysPlugin): TourHost {
	const workspace = plugin.app.workspace;
	const mainDocument = () => workspace.containerEl?.ownerDocument ?? activeDocument;
	const planner = () => workspace.getLeavesOfType(PLANNER_VIEW)[0]?.view as PlannerView | undefined;
	const today = () => workspace.getLeavesOfType(TODAY_VIEW)[0]?.view as TodayView | undefined;
	const marked = (root: HTMLElement | undefined, target: string) => (root ? [...root.querySelectorAll<HTMLElement>(`[data-lp-tour="${target}"]`)] : []);
	/** 周视图里今天那格：侧栏那几步的结果同时落在这里。只在电脑上、八格开着时有。 */
	const todayCell = () => (Platform.isMobile ? [] : marked(planner()?.contentEl, 'day-cell').filter((el) => el.dataset.date === todayYmd()).slice(0, 1));
	/** 内存里现在摆的是哪一份示例：'' 是完整的，否则是少了哪一条 */
	let shelf: string | null = null;
	const stock = (omit?: ReturnType<typeof liveItem>) => {
		if (shelf === (omit ?? '')) return;
		shelf = omit ?? '';
		plugin.index.enterSandbox(demoNotes(todayYmd(), plugin.settings, t, omit));
	};
	/** 侧栏那几步的一拍：结果落下前示例里先不带那一条，输入框摆成这一拍的样子。全在内存里。 */
	const pose = (step: TourStep, frame: LiveFrame) => {
		if (!step.compose) return;
		const compose = { ...step.compose, text: t(step.compose.text) };
		if (plugin.index.sandboxed) stock(landed(frame) ? undefined : liveItem(compose));
		today()?.previewComposer(composerPose(compose, frame));
	};
	const played = new WeakSet<HTMLElement>();
	return {
		document: mainDocument,
		isMobile: Platform.isMobile,
		isTouch: (doc) => Platform.isMobile || !!doc.defaultView?.matchMedia?.('(hover: none)').matches,
		clock: {
			now: () => Date.now(), frame: (cb) => (mainDocument().defaultView ?? window).requestAnimationFrame(cb),
			cancelFrame: (id) => (mainDocument().defaultView ?? window).cancelAnimationFrame(id),
			timeout: (cb, ms) => (mainDocument().defaultView ?? window).setTimeout(cb, ms),
			cancelTimeout: (id) => (mainDocument().defaultView ?? window).clearTimeout(id),
		},
		translate: t,
		enter: async (step, current) => {
			if (!current()) return;
			// 输入框只在侧栏那几步摆样子；进别的步骤先恢复
			if (step.entry === 'side') {
				// 结果同时落在周视图今天那格：电脑上把八格也摆出来（手机上侧栏是抽屉，只看侧栏）
				if (!Platform.isMobile) {
					await plugin.openPlanner();
					if (!current()) return;
					planner()?.show({ date: todayYmd(), mode: 'week', weekStyle: 'grid' });
				}
				await plugin.openToday(true);
				if (!current()) return;
				if (step.compose) pose(step, STILL); else today()?.previewComposer(null);
				return;
			}
			today()?.previewComposer(null);
			if (plugin.index.sandboxed) stock();
			if (Platform.isMobile) workspace.rightSplit.collapse();
			await plugin.openPlanner();
			if (!current()) return;
			const entry = step.entry;
			if (entry === 'grid' || entry === 'timeline') planner()?.show({ date: todayYmd(), mode: 'week', weekStyle: entry });
			else planner()?.show({ date: todayYmd(), mode: entry, weekStyle: null });
		},
		find: (step) => {
			const root = step.entry === 'side' ? today()?.contentEl : planner()?.contentEl;
			if (!root) return [];
			const marks = [...root.querySelectorAll<HTMLElement>(`[data-lp-tour="${step.target}"]`)];
			// 同一个目标宽窄屏各有一份（视图切换：宽屏是一排页签，窄栏是下拉按钮），只照看得见的那份
			const shown = marks.filter((el) => !el.getClientRects || el.getClientRects().length > 0);
			const all = shown.length ? shown : marks;
			// 窄栏（手机）周视图按天竖排，前三天连起来比一屏还高：只照今天那格
			const narrow = !!root.classList?.contains('lp-narrow');
			if (step.selection === 'today' || (step.selection === 'first-three' && narrow)) return all.filter((el) => el.dataset.date === todayYmd()).slice(0, 1);
			if (step.selection === 'first-three') {
				const dates = weekDays(todayYmd(), plugin.settings.weekStart).slice(0, 3);
				const selected = dates.map((date) => all.find((el) => el.dataset.date === date));
				return selected.every((el): el is HTMLElement => !!el) ? selected : [];
			}
			// 第二块可有可无（快速笔记能关掉）；target 找不到才算这一步没有。
			const also = step.also ? [...root.querySelectorAll<HTMLElement>(`[data-lp-tour="${step.also}"]`)].slice(0, 1) : [];
			return all.length ? also.concat(all.slice(0, 1)) : [];
		},
		extras: (step) => (step.entry === 'side' && step.compose ? todayCell() : []),
		spots: (step) => {
			if (step.target === 'share') return marked(planner()?.contentEl, 'share').slice(0, 1).flatMap((bar) => [...bar.querySelectorAll<HTMLElement>('.lp-wshare-seg')]);
			if (step.target === 'five-day') return marked(planner()?.contentEl, 'five-day').slice(0, 1).flatMap((day) => [...day.querySelectorAll<HTMLElement>('.lp-fv-year')].filter((year) => !!year.querySelector('.lp-sticker')));
			if (!step.compose || !step.also) return [];
			const text = t(step.compose.text);
			const found = [...marked(today()?.contentEl, step.also).slice(0, 1), ...todayCell()].flatMap((root) => {
				const row = [...root.querySelectorAll<HTMLElement>('.lp-tl-item, .lp-task, .lp-row, .lp-sum-li')].find((el) => el.textContent?.includes(text));
				// 心情那步点亮的是行首的表情
				const el = step.compose?.mood === undefined ? row : row?.querySelector<HTMLElement>('.lp-memo-mood') ?? row;
				return el ? [el] : [];
			});
			// 刚冒出来的那一条淡入一次；系统设了减少动态效果就不放
			for (const el of found) {
				if (played.has(el)) continue;
				played.add(el);
				if (!el.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches) el.animate?.([{ opacity: 0, transform: 'translateY(.35em)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'ease-out' });
			}
			return found;
		},
		live: pose,
		reducedMotion: (doc) => !!doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
		markSeen: async (version) => { plugin.settings.tourSeen = version; await plugin.saveSettings(); },
		sandbox: (on) => {
			if (on) { shelf = null; stock(); }
			else { shelf = null; today()?.previewComposer(null); plugin.index.leaveSandbox(); }
		},
		onLayout: (callback) => {
			const refs = [workspace.on('layout-change', callback), workspace.on('resize', callback)];
			return () => refs.forEach((ref) => workspace.offref(ref));
		},
		restore: () => planner()?.show({ date: todayYmd(), mode: plugin.settings.defaultView, weekStyle: null }),
	};
}
