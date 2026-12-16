// 周、月视图叠加的外部日历日程（只读）。没开同步或在新手引导的示例里时不取，零开销。
import type LexDaysPlugin from '../main';
import type { ExternalEvent } from '../data/caldav/external';

export function externalEvents(plugin: LexDaysPlugin, from: string, to: string): ExternalEvent[] {
	if (!plugin.settings.caldav.enabled || plugin.index.sandboxed) return [];
	return plugin.externalEvents(from, to);
}
