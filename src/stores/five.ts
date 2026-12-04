// 五年视图，照用户 11-27 发的 Analogue Keeper 五年日记内页：摊开两页、一页两天，一次看四天；
// 每天一栏：栏头月份和日期加粗、下面一道线；往下五段，一段一年（从早到晚，今年在最后一段）：
// 段首一道细线、小字年份加粗、下面星期小字，再下面是那年这天的「今日总结」；今年那段可以直接写。
import type LexDaysPlugin from '../main';
import { addDays, todayYmd, weekday } from '../domain/dates';
import { moodSticker, type MoodSticker } from '../domain/mood';
import { isDone } from '../domain/task';
import { t, words } from '../i18n';

/** 五年视图一屏几天：一个跨页四栏，最左一栏只写英文月份作装饰，所以是三天（11-27 用户：「改成展示三列，最左边原来那列留空，展示月份英文作为装饰」） */
export const FIVE_DAYS = 3;

export interface FiveYear {
	year: number; date: string; wd: string; text: string; hasNote: boolean;
	done: number; total: number; now: boolean; future: boolean; valid: boolean;
	/** 那天记了心情才有：贴哪枚贴纸、悬停显示的心情名 */
	mood?: MoodSticker;
}

export interface FiveDay { date: string; month: number; day: number; years: FiveYear[] }

function isLeap(y: number): boolean {
	return y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
}

export function fiveModel(plugin: LexDaysPlugin, anchor: string): { days: FiveDay[] } {
	const idx = plugin.index;
	const today = todayYmd();
	const days: FiveDay[] = Array.from({ length: FIVE_DAYS }, (_, k) => {
		const date = addDays(anchor, k);
		const md = date.slice(5);
		const yNow = Number(date.slice(0, 4));
		const years: FiveYear[] = [];
		for (let y = yNow - 4; y <= yNow; y++) {
			const d = `${y}-${md}`;
			// 2 月 29 日在平年不存在：这一段留空
			const valid = md !== '02-29' || isLeap(y);
			const ts = valid ? idx.tasksOn(d) : [];
			const info = valid ? idx.dayInfo(d) : undefined;
			// 1–5 是插件自己写的五档，名字跟界面语言走；手写的词原样显示
			const sticker = moodSticker(info?.mood ?? info?.moodWord);
			years.push({
				year: y, date: d, valid,
				wd: valid ? words.weekdayShort(weekday(d)) : '',
				text: (y === yNow ? info?.ownSummary : info?.summary) ?? '',
				hasNote: valid && !!idx.dailyPath(d),
				done: ts.filter((t) => isDone(t.status)).length,
				total: ts.length,
				now: y === yNow,
				future: d > today,
				mood: sticker && info?.mood ? { ...sticker, label: t(sticker.label) } : sticker,
			});
		}
		return { date, month: Number(md.slice(0, 2)), day: Number(md.slice(3)), years };
	});
	return { days };
}
