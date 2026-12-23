<script lang="ts">
	// 五年视图，照 Analogue Keeper 五年日记内页：一屏三天、最左栏英文月份装饰；
	// 往年非未来且日期存在的天可直接点击原地写（仅写了字才按模板建日记），空日占位用「这天没有日记」最淡字色，点年份打开该年当日日记。
	import type LexDaysPlugin from '../../main';
	import { fiveModel, type FiveDay, type FiveYear } from '../../stores/five';
	import type { SummaryDraft } from '../../data/actions';
	import { t, words } from '../../i18n';
	import SummaryLines from '../SummaryLines.svelte';
	import { PLANNER_VIEW } from '../PlannerView';
	import MoodSticker from '../MoodSticker.svelte';
	import { keepAboveKeyboard } from '../keyboard';

	/** 手机键盘弹起：正在写的那一格滚到键盘上面 */
	const avoidKeyboard = (node: HTMLElement) => ({ destroy: keepAboveKeyboard(node) });

	let { plugin, anchor, tick, picked = null }: { plugin: LexDaysPlugin; anchor: string; tick: number; picked?: string | null } = $props();

	const f = $derived.by(() => { void tick; return fiveModel(plugin, anchor); });

	/** 写了字的总结平时按 Markdown 显示，点一下才换成输入框改原文（存的是哪天） */
	let drafts = $state<Record<string, { opened: SummaryDraft; value: string; busy: boolean }>>({});

	function begin(y: FiveYear) {
		if (drafts[y.date]) return;
		const opened = plugin.actions.beginSummary(y.date, y.text);
		if (opened) drafts[y.date] = { opened, value: y.text, busy: false };
	}

	function focusIf(node: HTMLTextAreaElement, on: boolean) {
		if (!on) return;
		node.focus();
		node.setSelectionRange(node.value.length, node.value.length);
	}

	async function save(date: string) {
		const draft = drafts[date];
		if (!draft || draft.busy) return;
		const { value, opened } = draft;
		draft.busy = true;
		try {
			const ok = await plugin.actions.setSummary(date, value, opened);
			if (ok && draft === drafts[date] && draft.value === value) delete drafts[date];
		} finally { draft.busy = false; }
	}

</script>

{#snippet dayCol(d: FiveDay)}
	<div class="lp-fv-day" data-lp-tour={d.date === f.days[0]!.date ? 'five-day' : undefined} data-date={d.date}>
		<div class="lp-fv-head">
			<!-- 月份已经写在最左那栏装饰里；这一栏换了月（跨月那几天）才再写一次 -->
			<div class="m">{#if d.month !== f.days[0]!.month}<span class="lp-cnw">{words.month(d.month)}</span><span class="lp-sw">{words.monthEn(d.month)}</span>{:else}&nbsp;{/if}</div>
			<div class="d" role="link" tabindex="-1" onclick={(e) => void plugin.actions.openDaily(d.date, e.ctrlKey || e.metaKey)} onkeydown={() => {}}>{d.day}</div>
		</div>
		{#each d.years as y (y.year)}
			{@const edit = drafts[y.date]}
			{@const unavailable = plugin.index.dayUnreadable(y.date)}
			<div class="lp-fv-year" class:is-now={y.now} class:is-picked={picked === y.date}>
				{#if y.valid}
					<div class="lp-fv-yl is-link" role="link" tabindex="0"
						onclick={(e) => void plugin.actions.openDaily(y.date, e.ctrlKey || e.metaKey)}
						onkeydown={(e) => e.key === 'Enter' && void plugin.actions.openDaily(y.date)}>
						<b>{y.year}</b><span>{y.wd}</span>
					</div>
				{:else}
					<div class="lp-fv-yl"><b>{y.year}</b><span>{y.wd}</span></div>
				{/if}
				{#if y.mood}<MoodSticker kind={y.mood.kind} label={y.mood.label} date={y.date} />{/if}
				{#if !y.valid || y.future}
					<div class="lp-fv-text is-empty"></div>
				{:else if unavailable && !edit}
					<div class="lp-fv-text lp-ink-box is-error">{y.text} {t('无法读取这天的日记，暂时无法编辑')}</div>
				{:else if y.text.trim() && !edit}
					<div class="lp-fv-text lp-fv-list lp-ink-box" role="textbox" tabindex="0" aria-multiline="true"
						onclick={() => begin(y)} onkeydown={(e) => e.key === 'Enter' && begin(y)} onfocus={() => begin(y)}><SummaryLines {plugin} text={y.text} sourcePath={plugin.index.dailyPath(y.date) ?? ''} source={PLANNER_VIEW} /></div>
				{:else}
					<textarea class="lp-fv-text lp-ink-box" value={edit?.value ?? y.text} use:focusIf={!!edit}
						readonly={unavailable || plugin.index.dayPending(y.date)} onfocus={() => begin(y)}
						oninput={(e) => { const current = drafts[y.date]; if (current) current.value = e.currentTarget.value; }}
						placeholder={y.now || y.hasNote ? t('写一句今天的总结') : t('这天没有日记')}
						onkeydown={(e) => {
							if (e.isComposing) return;
							if (e.key === 'Escape') { e.preventDefault(); delete drafts[y.date]; e.currentTarget.blur(); }
							if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); e.currentTarget.blur(); }
						}}
						onblur={() => void save(y.date)}></textarea>
				{/if}
				{#if y.total}<div class="lp-fv-meta">{t('待办 {a} / {b}', { a: y.done, b: y.total })}</div>{/if}
			</div>
		{/each}
	</div>
{/snippet}

<div class="lp-spread lp-fv" use:avoidKeyboard>
	<div class="lp-page is-left">
		<div class="lp-fv-page">
			<div class="lp-fv-deco" aria-hidden="true">
				<span class="m">{words.monthEn(f.days[0]!.month)}</span>
				<span class="y">{f.days[0]!.date.slice(0, 4)}</span>
			</div>
			{@render dayCol(f.days[0]!)}
		</div>
	</div>
	<div class="lp-page is-right"><div class="lp-fv-page">{#each f.days.slice(1) as d (d.date)}{@render dayCol(d)}{/each}</div></div>
</div>
