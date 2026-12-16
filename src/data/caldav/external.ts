// 拉取到的外部日历事件 → 视图用的只读条目。只在内存里，不写任何笔记。
import type { ColorKey } from '../../domain/colors';
import type { IcsEvent } from '../../domain/ics';
import { EXTERNAL_DEFAULT_COLOR } from '../../settings/defaults';
import type { CachedCalendar, ExternalSource } from './sync';

export { EXTERNAL_DEFAULT_COLOR };

/** 外部日历的一次事件（只读）：日期、钟点同 IcsEvent，另带来源日历的名字和颜色 */
export interface ExternalEvent {
	key: string;
	title: string;
	date: string;
	endDate?: string;
	start?: string;
	end?: string;
	allDay: boolean;
	calendar: string;
	color: ColorKey;
	location?: string;
	/** 来自哪个账号（acc-…）或订阅（sub-…） */
	sourceId: string;
	/** caldav：企微 / 飞书 / 钉钉 / iCloud / custom；ics：dida365 / custom */
	source: ExternalSource;
	/** 用户自定义的来源短标签；没填时界面按 source 给默认的 */
	sourceLabel?: string;
}

/** 列表里的 key 必须唯一（Svelte 的 each 遇到重复 key 会直接报错）：
 * 账号或订阅 + 日历 + UID + 哪一次（改过的那次用 RECURRENCE-ID，常规的用发生日期）+ 开始时刻；万一服务器给了重复数据，再按出现次序补序号。 */
export function toExternalEvents(pairs: readonly { calendar: CachedCalendar; event: IcsEvent }[]): ExternalEvent[] {
	const seen = new Map<string, number>();
	const uniqueKey = (base: string) => {
		const n = seen.get(base) ?? 0;
		seen.set(base, n + 1);
		return n ? `${base}#${n}` : base;
	};
	return pairs.map(({ calendar, event: e }) => ({
		key: uniqueKey(`${calendar.key}|${e.uid}|${e.recurrenceId ? `r${e.recurrenceId}` : e.occurrence ?? e.date}|${e.allDay ? '' : e.start ?? ''}`),
		title: e.title.trim() || calendar.name,
		date: e.date,
		...(e.endDate && e.endDate > e.date ? { endDate: e.endDate } : {}),
		...(!e.allDay && e.start ? { start: e.start } : {}),
		...(!e.allDay && e.end ? { end: e.end } : {}),
		allDay: e.allDay || !e.start,
		calendar: calendar.name,
		color: calendar.color ?? EXTERNAL_DEFAULT_COLOR,
		...(e.location ? { location: e.location } : {}),
		sourceId: calendar.sourceId,
		source: calendar.source,
		...(calendar.sourceLabel ? { sourceLabel: calendar.sourceLabel } : {}),
	}));
}

/** 这一天要显示的外部事件：全天的在前，其余按开始时间 */
export function externalOn(events: readonly ExternalEvent[], date: string): ExternalEvent[] {
	return events
		.filter((e) => e.date <= date && (e.endDate ?? e.date) >= date)
		.sort((a, b) => Number(b.allDay) - Number(a.allDay) || (a.start ?? '').localeCompare(b.start ?? '') || a.title.localeCompare(b.title));
}
