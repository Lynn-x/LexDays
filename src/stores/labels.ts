// 待办右边那段灰字（项目、来源）：侧栏和周视图共用。
import type { Task } from '../data/index';
import { t } from '../i18n';

function baseName(path: string): string {
	return path.split('/').pop()?.replace(/\.md$/, '') ?? '';
}

/** 跨日清单沿用侧栏的月日写法，跨年时保留年份。 */
export function taskDateLabel(date: string | undefined, today: string): string {
	if (!date) return '';
	return date.slice(0, 4) === today.slice(0, 4) ? date.slice(5) : date;
}

/** 侧栏：项目；纪要；日记里的不写；别处写笔记名 */
export function sidebarMeta(task: Task): string {
	if (task.project) return task.project;
	if (task.fromMinutes) return t('纪要');
	if (task.isDaily) return '';
	return baseName(task.path);
}

/** 周视图：同上，日记里的写「日记」（界面稿 week_view） */
export function weekSource(task: Task): string {
	return sidebarMeta(task) || t('日记');
}
