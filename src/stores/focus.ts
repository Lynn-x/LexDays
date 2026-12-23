import { writable } from 'svelte/store';
import type { FocusDay, FocusRecord, FocusTarget } from '../data/actions';
import { ymd, hhmm } from '../domain/dates';
import { fromMinutes } from '../domain/timeline';
import { t } from '../i18n';

type Minutes = 15 | 25 | 45;
interface Interval { start: number; end: number }
interface FocusState {
	status: 'idle' | 'running' | 'paused';
	mode: 'pomodoro' | 'stopwatch';
	targetMinutes: Minutes;
	startedAtMs: number;
	accumulatedMs: number;
	elapsedMs: number;
	target: FocusTarget;
	title: string;
	saving: boolean;
}

const minute = 60_000;
const idle: FocusState = {
	status: 'idle', mode: 'pomodoro', targetMinutes: 25, startedAtMs: 0, accumulatedMs: 0, elapsedMs: 0,
	target: null, title: '', saving: false,
};

export function timerText(s: FocusState): string {
	const seconds = s.mode === 'pomodoro' ? Math.ceil(Math.max(0, s.targetMinutes * minute - s.elapsedMs) / 1000)
		: Math.floor(s.elapsedMs / 1000);
	return [Math.floor(seconds / 60), seconds % 60].map((n) => String(n).padStart(2, '0')).join(':');
}

// 每累计满一分钟，归入这一分钟开始时的本地钟点。跨暂停时结转零头，
// 只舍去整次专注最后不足一分钟的部分。按本地日期分组，午夜前的终点可为 24:00。
function recordedDays(intervals: Interval[], elapsed: number): FocusDay[] {
	const days: FocusDay[] = [];
	let remaining = Math.floor(elapsed / minute);
	let offset = 0;
	for (const part of intervals) {
		let cursor = part.start + offset;
		while (cursor < part.end && remaining > 0) {
			const at = new Date(cursor);
			const date = ymd(at);
			if (days.at(-1)?.date !== date) days.push({ date, ranges: [] });
			const ranges = days.at(-1)!.ranges;
			const last = ranges.at(-1);
			const start = hhmm(at);
			const to = at.getHours() * 60 + at.getMinutes() + 1;
			const end = to === 1440 ? '24:00' : fromMinutes(to);
			if (last && last.end === start) last.end = end;
			else ranges.push({ start, end });
			cursor += minute;
			remaining--;
		}
		if (!remaining) break;
		offset = cursor - part.end;
	}
	return days;
}

export function focusDisplayTitle(title: string): string {
	return title || t('自由专注');
}

/** 一份插件一个时钟。定时器只负责唤醒，即使所有视图都关闭也能到点结算。 */
export class FocusTimer {
	private state = idle;
	private readonly store = writable(idle);
	readonly subscribe = this.store.subscribe;
	private intervals: Interval[] = [];
	private timer?: number;

	constructor(private save: (record: FocusRecord, completedMinutes: number | null) => Promise<boolean>, private tooShort: () => void) {}

	private set(change: Partial<FocusState>): void {
		this.state = { ...this.state, ...change };
		this.store.set(this.state);
	}

	start(target: FocusTarget, title = ''): boolean {
		if (this.state.status !== 'idle') return false;
		// 菜单已在点击时读取来源。直接传入索引条目时也在启动瞬间固定该版本及所选行。
		if (target && !target.snapshotAtStart) {
			const row = target.kind === 'task' ? target.task : target.schedule;
			if (row.focusSource) {
				const snapshotAtStart = Promise.resolve(row.focusSource(row));
				target = target.kind === 'task' ? { kind: 'task', task: { ...target.task }, snapshotAtStart }
					: { kind: 'schedule', schedule: { ...target.schedule }, snapshotAtStart };
			}
		}
		this.set({ target, title, status: 'running', startedAtMs: Date.now() });
		this.watch();
		return true;
	}

	private watch(): void {
		this.timer = window.setInterval(() => this.tick(), 1000);
	}

	private stop(): void {
		if (this.timer !== undefined) window.clearInterval(this.timer);
		this.timer = undefined;
	}

	private elapsed(): number {
		const s = this.state;
		return s.accumulatedMs + (s.status === 'running' ? Math.max(0, Date.now() - s.startedAtMs) : 0);
	}

	private expired(ms: number): boolean {
		return this.state.mode === 'pomodoro' && ms >= this.state.targetMinutes * minute;
	}

	private tick(): void {
		const elapsedMs = this.elapsed();
		if (this.expired(elapsedMs)) void this.finish();
		else this.set({ elapsedMs });
	}

	select(minutes: Minutes | null): void {
		if (this.state.saving) return;
		const elapsedMs = this.elapsed();
		if (this.state.status === 'running' && this.expired(elapsedMs)) { void this.finish(); return; }
		// 切换模式保留已用时间，不能用更短的预设截掉已经做过的部分。
		if (minutes && elapsedMs >= minutes * minute) return;
		this.set({ mode: minutes ? 'pomodoro' : 'stopwatch', targetMinutes: minutes ?? this.state.targetMinutes, elapsedMs });
	}

	private freeze(ms: number): void {
		this.stop();
		const { startedAtMs, accumulatedMs } = this.state;
		if (ms > accumulatedMs) this.intervals.push({ start: startedAtMs, end: startedAtMs + ms - accumulatedMs });
		this.set({ status: 'paused', accumulatedMs: ms, elapsedMs: ms });
	}

	toggle(): void {
		if (this.state.saving || this.state.status === 'idle') return;
		const ms = this.elapsed();
		if (this.expired(ms)) { void this.finish(); return; }
		if (this.state.status === 'running') this.freeze(ms);
		else {
			this.set({ status: 'running', startedAtMs: Date.now() });
			this.watch();
		}
	}

	async finish(): Promise<void> {
		const s = this.state;
		if (s.status === 'idle' || s.saving) return;
		const ms = this.elapsed();
		const timedOut = this.expired(ms);
		if (s.status === 'running') this.freeze(timedOut ? s.targetMinutes * minute : ms);
		if (ms < minute) { this.discard(); this.tooShort(); return; }
		const [first, ...following] = recordedDays(this.intervals, this.state.accumulatedMs);
		if (!first) return;
		const record: FocusRecord = { ...first, title: focusDisplayTitle(s.title), target: s.target };
		if (following.length) record.following = following;
		this.set({ saving: true });
		// 失败保留暂停的读数和绑定，避免原行变化时静默丢失本次专注。
		try {
			if (await this.save(record, timedOut ? s.targetMinutes : null)) this.discard();
		} finally {
			if (this.state.saving) this.set({ saving: false });
		}
	}

	discard(): void {
		this.stop();
		this.intervals = [];
		this.set({ ...idle, mode: this.state.mode, targetMinutes: this.state.targetMinutes });
	}
}
