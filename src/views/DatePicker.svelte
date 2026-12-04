<script lang="ts">
	// 日历选择器（代替浏览器自带的日期弹窗）：点按钮在原地展开一页月历，点哪天选哪天。
	// 浮层画在按钮自己下面（不挪到 body），所以跟着所在视图的主题变量、字号阶梯和项目分类色走。
	import { tick } from 'svelte';
	import { addDays, addMonths, monthGrid } from '../domain/dates';
	import { t, words, yearMonth } from '../i18n';
	import { icon } from './shared';

	let { value, today, firstDay, label, text = '', variant = '', showIcon = false, onPick }: {
		/** 当前日期 'YYYY-MM-DD'，没有就是空串 */
		value: string;
		today: string;
		firstDay: 0 | 1;
		/** 读屏用的名字，也是浮层的名字 */
		label: string;
		/** 按钮上显示的字；不给就只显示图标 */
		text?: string;
		variant?: string;
		showIcon?: boolean;
		/** 选了哪天；清除时给空串 */
		onPick: (date: string) => void;
	} = $props();

	let open = $state(false);
	/** 键盘停在哪天，月历翻到它所在的月 */
	let cursor = $state('');
	let shift = $state(0);
	let up = $state(false);
	let root = $state<HTMLElement | null>(null);
	let trigger = $state<HTMLButtonElement | null>(null);
	let pop = $state<HTMLElement | null>(null);

	const ym = $derived(cursor.slice(0, 7));
	const weeks = $derived(open ? monthGrid(ym, firstDay) : []);
	const heads = $derived(Array.from({ length: 7 }, (_, i) => (firstDay + i) % 7));

	/** 浮层不出所在视图的左右边；下面放不下、上面放得下时翻到上面 */
	function place() {
		if (!root || !pop) return;
		const bound = (root.closest('.lp-pj, .lp-view, .lp-today') ?? root.ownerDocument.body).getBoundingClientRect();
		const box = pop.getBoundingClientRect();
		const anchor = root.getBoundingClientRect();
		const gap = 8;
		const left = box.left - shift;
		let next = Math.min(0, bound.right - gap - (left + box.width));
		if (left + next < bound.left + gap) next = bound.left + gap - left;
		shift = next;
		up = anchor.bottom + box.height + gap > bound.bottom && anchor.top - box.height - gap > bound.top;
	}

	async function focusCursor() {
		await tick();
		pop?.querySelector<HTMLElement>(`[data-date="${cursor}"]`)?.focus();
	}

	async function show() {
		cursor = value || today;
		shift = 0;
		up = false;
		open = true;
		await tick();
		place();
		await focusCursor();
	}

	function close(refocus = false) {
		if (!open) return;
		open = false;
		if (refocus) trigger?.focus();
	}

	function pick(date: string) {
		close(true);
		if (date !== value) onPick(date);
	}

	function move(next: string) {
		cursor = next;
		void focusCursor();
	}

	function onKey(e: KeyboardEvent) {
		if (!open) return;
		if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(true); return; }
		const step: Record<string, () => string> = {
			ArrowLeft: () => addDays(cursor, -1), ArrowRight: () => addDays(cursor, 1),
			ArrowUp: () => addDays(cursor, -7), ArrowDown: () => addDays(cursor, 7),
			PageUp: () => addMonths(cursor, -1), PageDown: () => addMonths(cursor, 1),
		};
		const next = step[e.key];
		if (!next) return;
		e.preventDefault();
		move(next());
	}

	// 点到外面就收起（捕获阶段，别的控件拦了冒泡也收得到）
	$effect(() => {
		if (!open || !root) return;
		const doc = root.ownerDocument;
		const node = root;
		const away = (e: PointerEvent) => { if (!node.contains(e.target as Node)) close(); };
		doc.addEventListener('pointerdown', away, true);
		return () => doc.removeEventListener('pointerdown', away, true);
	});
</script>

<span class="lp-dp" class:is-open={open} bind:this={root} onkeydown={onKey} role="presentation">
	<button type="button" class="lp-dp-trigger {variant}" class:is-empty={!value} bind:this={trigger}
		aria-label={label} aria-haspopup="dialog" aria-expanded={open}
		onclick={() => (open ? close() : void show())}>
		{#if showIcon}<span class="lp-dp-ic" use:icon={'calendar'} aria-hidden="true"></span>{/if}
		{#if text}<span>{text}</span>{/if}
	</button>
	{#if open}
		<div class="lp-dp-pop" class:is-up={up} role="dialog" aria-label={label} bind:this={pop} style:--lp-dp-shift={`${shift}px`}>
			<div class="lp-dp-head">
				<span class="lp-dp-title">{yearMonth(ym)}</span>
				<button type="button" class="lp-dp-nav" aria-label={t('上个月')} onclick={() => { cursor = addMonths(cursor, -1); }}>
					<span use:icon={'chevron-left'} aria-hidden="true"></span>
				</button>
				<button type="button" class="lp-dp-nav" aria-label={t('下个月')} onclick={() => { cursor = addMonths(cursor, 1); }}>
					<span use:icon={'chevron-right'} aria-hidden="true"></span>
				</button>
			</div>
			<div class="lp-dp-week" aria-hidden="true">
				{#each heads as d (d)}<span>{words.weekdayNarrow(d)}</span>{/each}
			</div>
			<div class="lp-dp-grid">
				{#each weeks as week (week[0])}
					<div class="lp-dp-row">
						{#each week as date (date)}
							<button type="button" class="lp-dp-day" data-date={date}
								class:is-out={date.slice(0, 7) !== ym} class:is-today={date === today} class:is-selected={date === value}
								aria-pressed={date === value} aria-current={date === today ? 'date' : undefined}
								aria-label={date} tabindex={date === cursor ? 0 : -1}
								onclick={() => pick(date)}>{Number(date.slice(8))}</button>
						{/each}
					</div>
				{/each}
			</div>
			<div class="lp-dp-foot">
				<button type="button" class="lp-dp-act" onclick={() => pick(today)}>{t('今天')}</button>
				{#if value}
					<button type="button" class="lp-dp-act is-clear" onclick={() => pick('')}>{t('清除日期')}</button>
				{/if}
			</div>
		</div>
	{/if}
</span>
