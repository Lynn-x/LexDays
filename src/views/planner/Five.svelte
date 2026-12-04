<script lang="ts">
	// 五年视图，照 Analogue Keeper 五年日记内页：一屏三天、最左栏英文月份装饰；
	// 往年非未来且日期存在的天可直接点击原地写（仅写了字才按模板建日记），空日占位用「这天没有日记」最淡字色，点年份打开该年当日日记。
	import type LexDaysPlugin from '../../main';
	import { fiveModel, type FiveDay } from '../../stores/five';
	import { getLang, t, words } from '../../i18n';
	import { isListSummary } from '../../domain/note';
	import SummaryLines from '../SummaryLines.svelte';
	import MoodSticker from '../MoodSticker.svelte';

	let { plugin, anchor, tick }: { plugin: LexDaysPlugin; anchor: string; tick: number } = $props();

	const f = $derived.by(() => { void tick; return fiveModel(plugin, anchor); });

	/** 分点写的总结平时一条一行显示，点一下才换成输入框改（存的是哪天） */
	let editing = $state<string | null>(null);

	function focusIf(node: HTMLTextAreaElement, on: boolean) {
		if (!on) return;
		node.focus();
		node.setSelectionRange(node.value.length, node.value.length);
	}

	async function save(date: string, value: string, original: string, hasNote: boolean) {
		if (value.trim() === original.trim()) return;
		if (!value.trim() && !hasNote) return;
		await plugin.actions.setSummary(date, value);
	}

	const monthName = (m: number) => (getLang() === 'zh' ? `${m} 月` : words.monthEn(m));
</script>

{#snippet dayCol(d: FiveDay)}
	<div class="lp-fv-day" data-lp-tour={d.date === f.days[0]!.date ? 'five-day' : undefined} data-date={d.date}>
		<div class="lp-fv-head">
			<!-- 月份已经写在最左那栏装饰里；这一栏换了月（跨月那几天）才再写一次 -->
			<div class="m">{#if d.month !== f.days[0]!.month}<span class="lp-cnw">{monthName(d.month)}</span><span class="lp-sw">{words.monthEn(d.month)}</span>{:else}&nbsp;{/if}</div>
			<div class="d" role="link" tabindex="-1" onclick={(e) => void plugin.actions.openDaily(d.date, e.ctrlKey || e.metaKey)} onkeydown={() => {}}>{d.day}</div>
		</div>
		{#each d.years as y (y.year)}
			<div class="lp-fv-year" class:is-now={y.now}>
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
				{:else if isListSummary(y.text) && editing !== y.date}
					<div class="lp-fv-text lp-fv-list lp-ink-box" role="textbox" tabindex="0" aria-multiline="true"
						onclick={() => (editing = y.date)} onkeydown={(e) => e.key === 'Enter' && (editing = y.date)} onfocus={() => (editing = y.date)}><SummaryLines text={y.text} /></div>
				{:else}
					<textarea class="lp-fv-text lp-ink-box" value={y.text} use:focusIf={editing === y.date}
						placeholder={y.now || y.hasNote ? t('写一句今天的总结') : t('这天没有日记')}
						onkeydown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); (e.currentTarget as HTMLTextAreaElement).blur(); } }}
						onblur={(e) => { editing = null; void save(y.date, (e.currentTarget as HTMLTextAreaElement).value, y.text, y.hasNote); }}></textarea>
				{/if}
				{#if y.total}<div class="lp-fv-meta">{t('待办 {a} / {b}', { a: y.done, b: y.total })}</div>{/if}
			</div>
		{/each}
	</div>
{/snippet}

<div class="lp-spread lp-fv">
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
