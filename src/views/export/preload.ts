import { travelEnabled } from '../../domain/travel';
import type LexDaysPlugin from '../../main';
import type { ExportPage } from '../../domain/exportPages';
import type { SectionEntry } from '../../domain/note';
import type { WeeklyNoteState } from '../../data/periodicNotes';
import { loadWishes } from '../../data/my100';
import { loadMonthlyGoals } from '../../stores/month';
import { loadYearNotes, type YearMonthNote } from '../../stores/year';
import { loadWeeklyNote } from '../../stores/week';
import { loadTrips } from '../../data/travel';
import type { Trip } from '../../domain/travel';

export type PreloadedPage = { initialTrips?: Trip[]; initialWeekly?: WeeklyNoteState; initialGoals?: SectionEntry[]; initialNotes?: YearMonthNote[]; initialWishes?: Awaited<ReturnType<typeof loadWishes>> };

/** 导出舞台挂载前先读好这一页要的周记、月目标、年记、My 100 和旅行，挂上去就是完整内容。 */
export async function preloadPageData(plugin: LexDaysPlugin, page: ExportPage): Promise<PreloadedPage> {
	if (page.kind === 'week') {
		return { initialWeekly: await loadWeeklyNote(plugin, page.date, { weekStart: page.weekStart ?? plugin.settings.weekStart }) };
	}
	if (page.kind === 'month') {
		return { initialGoals: await loadMonthlyGoals(plugin, page.date) };
	}
	if (page.kind === 'my100') return { initialWishes: await loadWishes(plugin, page.date.slice(0, 4)) };
	if (page.kind === 'year') return { initialNotes: await loadYearNotes(plugin, Number(page.date.slice(0, 4))) };
	if (page.kind === 'travel' && travelEnabled(plugin.settings)) return { initialTrips: await loadTrips(plugin) };
	return {};
}
