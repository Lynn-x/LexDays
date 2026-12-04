// 侧栏「今天」要显示的东西。界面只画这份结果，不自己查索引、不碰文件。
import type LexDaysPlugin from '../main';
import type { Task } from '../data/index';
import { checkedHabits, listHabits } from '../data/habits';
import { habitsForDay } from '../domain/habit';
import { isOpen } from '../domain/task';
import { lunarFull, todayYmd, weekDays, weekday } from '../domain/dates';
import { words } from '../i18n';

export interface StripDay { day: string; w: string; n: number; cls: string; dot: boolean }

export function todayModel(plugin: LexDaysPlugin) {
	const s = plugin.settings;
	const idx = plugin.index;
	const today = todayYmd();
	const [, m, d] = today.split('-').map(Number);
	const strip: StripDay[] = weekDays(today, s.weekStart).map((day) => {
		const w = weekday(day);
		return {
			day,
			w: words.weekdayShort(w),
			n: Number(day.slice(8)),
			cls: day === today ? 'is-today' : w === 6 ? 'is-sat' : w === 0 ? 'is-sun' : '',
			dot: !!idx.dailyPath(day),
		};
	});
	// 今天的：没做完的在前，做完和不做的沉到下面
	const order = (x: Task) => (isOpen(x.status) ? 0 : 1);
	const todays = idx.tasksOn(today).sort((a, b) => order(a) - order(b));
	const checked = checkedHabits(plugin.app, idx.dailyPath(today));
	// 新手引导的示例里不混进用户自己的习惯
	const habits = habitsForDay(idx.sandboxed ? [] : listHabits(plugin.app, s.habitFolder), today).map((h) => ({ ...h, on: checked.includes(h.name) }));
	return {
		today, m: m ?? 1, d: d ?? 1, wd: weekday(today), strip, todays, habits,
		overdue: idx.overdue(today, s.overdueSince),
		inbox: idx.inbox({ since: s.overdueSince, exclude: s.inboxExclude, hidden: s.inboxHidden }),
		memos: idx.memosOn(today),
		blocks: s.blocks,
		lunar: plugin.showLunar() ? lunarFull(today) : '',
		ready: idx.ready,
		error: idx.error,
		mood: idx.dayInfo(today)?.mood,
		summary: idx.dayInfo(today)?.ownSummary ?? '',
	};
}

