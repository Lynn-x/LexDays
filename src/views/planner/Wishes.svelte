<script lang="ts">
	import type LexDaysPlugin from '../../main';
	import { loadWishes, saveWish } from '../../data/my100';
	import { categoryOf, displayTags, projectCategory, categoryTone } from '../../domain/category';
	import { wishSlots, WISH_COUNT, type Wish } from '../../domain/my100';
	import { plainLinks } from '../../data/projects';
	import { t } from '../../i18n';
	import TodoProgress from './TodoProgress.svelte';
	import TagPills from '../TagPills.svelte';

	let { plugin, year, tick = 0, initial }: { plugin: LexDaysPlugin; year: string; tick?: number; initial?: Awaited<ReturnType<typeof loadWishes>> } = $props();
	const blank = wishSlots('');
	let snapshot = $state.raw<Awaited<ReturnType<typeof loadWishes>> | null>(null);
	let failed = $state(false);
	let editing = $state(0);
	let draft = $state('');
	let original: Wish | null = null;
	let editPath = '';
	let readVersion = 0;
	let saving = $state.raw<Promise<boolean> | null>(null);
	let toggling = $state(false);
	const data = $derived(initial ?? snapshot);
	const slots = $derived(data?.slots ?? blank);
	async function reload() {
		const version = ++readVersion;
		try {
			const next = await loadWishes(plugin, year);
			if (version === readVersion) { snapshot = next; failed = false; }
		} catch {
			if (version === readVersion) { snapshot = null; failed = true; }
		}
	}
	$effect(() => {
		void tick;
		if (initial) return;
		void reload();
		return () => { readVersion++; };
	});

	async function edit(n: number) {
		if (initial || !data || toggling || n === editing) return;
		if (editing && !await finish()) return;
		if (!data) return;
		original = data.slots[n - 1] ?? null;
		editing = n;
		editPath = data.path;
		draft = original?.text ?? '';
	}

	async function finish(): Promise<boolean> {
		if (saving) return saving;
		if (!editing || !draft.trim() || draft === original?.text) {
			editing = 0;
			return true;
		}
		// 失焦和下一行的点击可能先后到达，共用同一次写回；失败时保留原输入。
		saving = saveWish(plugin, year, editPath, editing, original?.raw ?? null, { text: draft }).then(async (ok) => {
			if (ok) { await reload(); editing = 0; }
			return ok;
		});
		try { return await saving; } finally { saving = null; }
	}

	async function toggle(n: number, wish: Wish) {
		if (!data || toggling) return;
		toggling = true;
		try {
			if (editing && !await finish()) return;
			if (await saveWish(plugin, year, data.path, n, wish.raw, { done: !wish.done })) await reload();
		} finally { toggling = false; }
	}
	function focusInput(node: HTMLInputElement) { node.focus(); node.select(); }
</script>

<div class="lp-tdo lp-w100">
	<TodoProgress done={slots.filter((w) => w?.text && w.done).length} total={WISH_COUNT} />
	{#if failed}<span role="status">{t('读取愿望失败')}</span>{/if}
	<div class="lp-w100-grid">
		{#each slots as wish, i (i)}
			{@const owner = wish ? plugin.projects.ofLinks(wish.links)[0] : undefined}
			{@const project = owner?.shortName || wish?.links[0]}
			{@const ownerCategory = projectCategory(owner, plugin.settings.categories)}
			{@const category = wish && (categoryOf(wish.tags, plugin.settings.categories) ?? ownerCategory)}
			{@const parts = displayTags(wish?.text ?? '', plugin.settings.categories)}
			{@const title = plainLinks(parts.text.replace(/\s*\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]\s*$/, (link, target: string) =>
				(owner ? plugin.projects.resolve(target) === owner : target === project) ? '' : link).trim() || parts.text)}
			<div class="lp-w100-row lp-pc-{categoryTone(category)}" class:is-done={wish?.done} class:is-editing={editing === i + 1}>
				<span class="lp-w100-no">{String(i + 1).padStart(2, '0')}</span>
				{#if wish?.text && editing !== i + 1}
					<input type="checkbox" class="task-list-item-checkbox" checked={wish.done} aria-label={wish.done ? t('标为没做完') : t('做完')}
						disabled={toggling || !!initial} onchange={(e) => { e.currentTarget.checked = wish.done; void toggle(i + 1, wish); }} />
				{/if}
				{#if editing === i + 1}
					<input class="lp-w100-input" type="text" use:focusInput bind:value={draft} readonly={!!saving}
						aria-label={t('愿望 {n}', { n: i + 1 })} placeholder={t('添加愿望')} enterkeyhint="next"
						onblur={() => { if (editing === i + 1) void finish(); }}
						onkeydown={(e) => {
							if (e.isComposing || saving) return;
							if (e.key === 'Enter') {
								e.preventDefault();
								if (draft.trim()) void (i + 1 < WISH_COUNT ? edit(i + 2) : finish());
							}
							if (e.key === 'Escape') editing = 0;
						}} />
				{:else}
					{#snippet content()}
						<span class="lp-w100-t">{title}</span>
						{#if wish}<TagPills {plugin} tags={parts.tags} />{/if}
					{/snippet}
					{#if initial}
						<span class="lp-w100-text">{@render content()}</span>
					{:else}
						<button class="lp-w100-text" type="button" aria-label={t('愿望 {n}', { n: i + 1 })} title={wish?.text}
							disabled={toggling || !data} onclick={() => edit(i + 1)}>{@render content()}</button>
					{/if}
					{#if project}
						<span class="lp-tdo-pj lp-pc-{categoryTone(ownerCategory)}"><span>{project}</span></span>
					{:else if category}
						<span class="lp-pj-dot" title={category.name}></span>
					{/if}
				{/if}
			</div>
		{/each}
	</div>
</div>
