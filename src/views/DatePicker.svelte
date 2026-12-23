<script lang="ts">
	// 日历选择器（代替浏览器自带的日期弹窗）：点按钮展开一页月历，点哪天选哪天。
	// 普通视图内画在按钮下面；弹窗（.modal）内挂到 body 按视口定位，不被弹窗 overflow 裁切。
	import { onMount, tick, untrack } from 'svelte';
	import { addDays, addMonths, monthGrid } from '../domain/dates';
	import { t, words, yearMonth } from '../i18n';
	import { icon } from './shared';

	let {
		value,
		today,
		firstDay,
		label,
		text = undefined,
		placeholder = '',
		variant = '',
		showIcon = false,
		clearable = true,
		fixed = false,
		initialOpen = false,
		onPick,
	}: {
		/** 当前日期 'YYYY-MM-DD'，没有就是空串 */
		value: string;
		today: string;
		firstDay: 0 | 1;
		/** 读屏用的名字，也是浮层的名字 */
		label: string;
		/** 按钮上显示的字；省略时显示当前日期（空值显示 placeholder）；显式传空串则只显示图标 */
		text?: string;
		placeholder?: string;
		variant?: string;
		showIcon?: boolean;
		/** 是否允许清除日期（必选日期传 false） */
		clearable?: boolean;
		/** 弹窗内使用：浮层挂到 body 按视口定位，避免被 .modal 裁切 */
		fixed?: boolean;
		/** 测试直出展开态使用 */
		initialOpen?: boolean;
		/** 选了哪天；清除时给空串 */
		onPick: (date: string) => void;
	} = $props();

	let override = $state<string | null>(null);
	/** 命令式挂载（Modal / Setting）更新当前日期 */
	export function setValue(next: string): void {
		override = next;
	}
	/** 命令式挂载聚焦触发按钮 */
	export function focus(): void {
		trigger?.focus();
	}

	const current = $derived(override ?? value);
	const shownText = $derived(text !== undefined ? text : (current || placeholder));

	let open = $state(untrack(() => initialOpen));
	/** 键盘停在哪天，月历翻到它所在的月 */
	let cursor = $state(untrack(() => (initialOpen ? (value || today) : '')));
	let shift = $state(0);
	let up = $state(false);
	let fixedLeft = $state(0);
	let fixedTop = $state(0);
	let root = $state<HTMLElement | null>(null);
	let trigger = $state<HTMLButtonElement | null>(null);
	let pop = $state<HTMLElement | null>(null);

	const useFixed = $derived(fixed || !!root?.closest('.modal'));
	const ym = $derived((cursor || current || today).slice(0, 7));
	const weeks = $derived(open ? monthGrid(ym, firstDay) : []);
	const heads = $derived(Array.from({ length: 7 }, (_, i) => (firstDay + i) % 7));

	function portal(node: HTMLElement, enabled: boolean) {
		if (enabled && node.ownerDocument?.body) {
			// A portalled calendar no longer inherits its sticker modal's type scale.
			const host = root?.closest('.lp-stk-modal');
			const zoom = host && node.ownerDocument.defaultView?.getComputedStyle(host).getPropertyValue('--lp-k').trim();
			if (zoom) {
				node.addClass('lp-stk-calendar');
				node.setCssProps({ '--lp-k': zoom });
			}
			node.ownerDocument.body.appendChild(node);
		}
		return {
			destroy() {
				if (enabled) node.remove();
			},
		};
	}

	/** 浮层不出可视边界；下面放不下、上面放得下时翻到上面 */
	function place() {
		if (!root || !pop) return;
		const anchor = (trigger ?? root).getBoundingClientRect();
		const box = pop.getBoundingClientRect();
		const gap = 8;
		if (useFixed) {
			const doc = root.ownerDocument;
			const win = doc.defaultView;
			const vw = doc.documentElement?.clientWidth || win?.innerWidth || 1024;
			const vh = doc.documentElement?.clientHeight || win?.innerHeight || 768;
			const offset = 6;
			const flipUp = anchor.bottom + offset + box.height > vh - gap && anchor.top - offset - box.height >= gap;
			up = flipUp;
			fixedLeft = Math.round(Math.max(gap, Math.min(vw - gap - box.width, anchor.left)));
			fixedTop = Math.round(
				flipUp
					? anchor.top - offset - box.height
					: Math.max(gap, Math.min(vh - gap - box.height, anchor.bottom + offset)),
			);
			return;
		}
		const bound = (root.closest('.lp-pj, .lp-view, .lp-today') ?? root.ownerDocument.body).getBoundingClientRect();
		const left = box.left - shift;
		let next = Math.min(0, bound.right - gap - (left + box.width));
		if (left + next < bound.left + gap) next = bound.left + gap - left;
		shift = next;
		up = anchor.bottom + box.height + gap > bound.bottom && anchor.top - box.height - gap > bound.top;
	}

	onMount(() => { if (initialOpen) void show(); });

	async function focusCursor() {
		await tick();
		pop?.querySelector<HTMLElement>(`[data-date="${cursor}"]`)?.focus();
	}

	async function show() {
		cursor = current || today;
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
		if (date !== current) onPick(date);
	}

	function stepMonth(delta: number) {
		cursor = addMonths(cursor, delta);
		void tick().then(place);
	}

	function move(next: string) {
		cursor = next;
		void tick().then(() => {
			place();
			void focusCursor();
		});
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

	// 点到外面或按 Esc 就收起（捕获阶段：在弹窗里按 Esc 只收日历，不关掉整张弹窗）
	$effect(() => {
		if (!open || !root) return;
		const doc = root.ownerDocument;
		const win = doc.defaultView;
		const node = root;
		const away = (e: PointerEvent) => {
			const target = e.target as Node | null;
			if (target && (node.contains(target) || pop?.contains(target))) return;
			close();
		};
		const onEsc = (e: KeyboardEvent) => {
			if (e.key !== 'Escape') return;
			e.preventDefault();
			e.stopPropagation();
			close(true);
		};
		const reposition = () => place();
		doc.addEventListener('pointerdown', away, true);
		doc.addEventListener('keydown', onEsc, true);
		if (useFixed) {
			doc.addEventListener('scroll', reposition, true);
			win?.addEventListener('resize', reposition);
		}
		return () => {
			doc.removeEventListener('pointerdown', away, true);
			doc.removeEventListener('keydown', onEsc, true);
			if (useFixed) {
				doc.removeEventListener('scroll', reposition, true);
				win?.removeEventListener('resize', reposition);
			}
		};
	});
</script>

<span class="lp-dp" class:is-open={open} bind:this={root} onkeydown={onKey} role="presentation">
	<button type="button" class="lp-dp-trigger {variant}" class:is-empty={!current} bind:this={trigger}
		aria-label={label} aria-haspopup="dialog" aria-expanded={open}
		onclick={() => (open ? close() : void show())}>
		{#if showIcon}<span class="lp-dp-ic" use:icon={'calendar'} aria-hidden="true"></span>{/if}
		{#if shownText}<span>{shownText}</span>{/if}
	</button>
	{#if open}
		<div class="lp-dp-pop" class:is-up={up} class:is-fixed={useFixed} use:portal={useFixed}
			role="dialog" aria-label={label} tabindex="-1" bind:this={pop} onkeydown={onKey}
			style:--lp-dp-shift={useFixed ? undefined : `${shift}px`}
			style:--lp-dp-left={useFixed ? `${fixedLeft}px` : undefined}
			style:--lp-dp-top={useFixed ? `${fixedTop}px` : undefined}>
			<div class="lp-dp-head">
				<span class="lp-dp-title">{yearMonth(ym)}</span>
				<button type="button" class="lp-dp-nav" aria-label={t('上个月')} onclick={() => stepMonth(-1)}>
					<span use:icon={'chevron-left'} aria-hidden="true"></span>
				</button>
				<button type="button" class="lp-dp-nav" aria-label={t('下个月')} onclick={() => stepMonth(1)}>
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
								class:is-out={date.slice(0, 7) !== ym} class:is-today={date === today} class:is-selected={date === current}
								aria-pressed={date === current} aria-current={date === today ? 'date' : undefined}
								aria-label={date} tabindex={date === cursor ? 0 : -1}
								onclick={() => pick(date)}>{Number(date.slice(8))}</button>
						{/each}
					</div>
				{/each}
			</div>
			<div class="lp-dp-foot">
				<button type="button" class="lp-dp-act" onclick={() => pick(today)}>{t('今天')}</button>
				{#if clearable && current}
					<button type="button" class="lp-dp-act is-clear" onclick={() => pick('')}>{t('清除日期')}</button>
				{/if}
			</div>
		</div>
	{/if}
</span>
