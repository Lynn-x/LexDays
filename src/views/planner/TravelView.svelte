<script lang="ts">
	import ReadError from '../ReadError.svelte';
	// 旅行：总览（航线图 / 集章册）和单篇（左栏按天的游记，右栏刀模贴纸拼贴）。
	// 地图只画海岸线（含台湾岛、海南岛与南海诸岛附图），不画国界省界；同一趟的多个城市之间才连线。
	// 拼贴的位置存在插件设置里，正文只有 ![[图|标签]]。
	import { onMount, untrack } from 'svelte';
	import type LexDaysPlugin from '../../main';
	import { getLang, t, words } from '../../i18n';
	import { todayYmd } from '../../domain/dates';
	import { BASEMAP } from '../../domain/travel-basemap';
	import { clusterPlaces, project as geoProject, projectedBounds, type PlaceCluster } from '../../domain/travel-geo';
	import { COLLAGE_SLOTS, COMPACT_SLOTS, pickCollage, plainText, tripDays, tripRange, type Trip, type TripDay, type TripSlot } from '../../domain/travel';
	import { appendTripDay, createTrip, loadTrips, saveTripLayout, setTripDates, tripPhotos, type TripPhoto } from '../../data/travel';
	import { categoryTone, parseSpanName } from '../../domain/category';
	import { icon } from '../shared';
	import DatePicker from '../DatePicker.svelte';
	import StickerStamp from '../stickers/StickerStamp.svelte';
	import { openStickerViewer } from '../stickers/popovers';
	import { tagSuggest } from '../today/tagSuggest';

	let { plugin, tick, year, path = null, readonly = false, initialTrips, onOpen }:
		{ plugin: LexDaysPlugin; tick: number; year: string; path?: string | null; readonly?: boolean; initialTrips?: Trip[]; onOpen: (path: string | null) => void } = $props();

	const zh = getLang() === 'zh';
	let trips = $state<Trip[]>(untrack(() => initialTrips ?? []));
	let loaded = $state(untrack(() => !!initialTrips));
	let missing = $state<string[]>([]);
	let reload = $state(0);
	$effect(() => {
		void tick;
		void reload;
		if (initialTrips) return;
		let live = true;
		const failed: string[] = [];
		void loadTrips(plugin, failed).then((list) => {
			if (!live) return;
			trips = list;
			missing = failed;
			loaded = !failed.length;
		});
		return () => { live = false; };
	});

	let album = $state(false);
	let root = $state<HTMLElement | null>(null);
	let pane = $state(1200);
	onMount(() => {
		const host = root?.closest('.lp-planner-host') as HTMLElement | null ?? root;
		if (!host) return;
		const ro = new ResizeObserver(() => { pane = host.clientWidth; });
		ro.observe(host);
		pane = host.clientWidth;
		return () => ro.disconnect();
	});

	const yearTrips = $derived(trips.filter((it) => (it.start || '').slice(0, 4) === year || (it.end || '').slice(0, 4) === year));
	const trip = $derived(path ? trips.find((it) => it.path === path) ?? null : null);

	/** 旅行的颜色：关联期间的分类色；没关联期间时用属性里的颜色 */
	function tone(it: Trip): string {
		if (it.period) return categoryTone(plugin.projects.spanCategory(parseSpanName(it.period), plugin.settings.categories));
		return it.color || 'gray';
	}
	function hash(s: string, limit: number): number {
		let h = 2166136261;
		for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
		return ((h >>> 0) % (limit * 20 + 1) - 10 * limit) / 10;
	}

	// ---------- 照片 ----------
	const photosByTrip = $derived.by(() => {
		void tick;
		return new Map(yearTrips.concat(trip ? [trip] : []).map((it) => [it.path, tripPhotos(plugin, it)]));
	});
	function coverOf(it: Trip): TripPhoto | undefined {
		const list = (photosByTrip.get(it.path) ?? []).filter((p) => p.source === 'trip');
		const cover = it.cover && list.find((p) => p.photoPath === it.cover || p.photoPath.split('/').pop() === it.cover.split('/').pop());
		return cover || list[0] || photosByTrip.get(it.path)?.[0];
	}
	/** 封面按等效面积 sqrt(宽×高) 缩放，窄树叶和宽单车看着一样大 */
	function areaFit(node: HTMLElement, size: number) {
		const fit = () => {
			const img = node.querySelector('img');
			if (img?.naturalWidth && img.naturalHeight) node.style.width = (size * Math.sqrt(img.naturalWidth / img.naturalHeight)).toFixed(3) + 'em';
		};
		node.addEventListener('load', fit, true);
		const mo = new MutationObserver(fit);
		mo.observe(node, { subtree: true, childList: true, attributes: true, attributeFilter: ['src'] });
		fit();
		return { update(next: number) { size = next; fit(); }, destroy() { node.removeEventListener('load', fit, true); mo.disconnect(); } };
	}

	// ---------- 航线图 ----------
	let mw = $state(0), mh = $state(0);
	const located = $derived(yearTrips.filter((it) => it.places.some((p) => p.lat !== undefined)));
	const bounds = $derived(projectedBounds(located.flatMap((it) => it.places.filter((p) => p.lat !== undefined).map((p) => [p.lat!, p.lon!] as [number, number]))));
	const ratio = $derived((bounds[2] - bounds[0]) / (bounds[3] - bounds[1]));
	const PAD = .07;
	const scale = $derived(mw && mh ? Math.min(mw / (bounds[2] - bounds[0]), mh / (bounds[3] - bounds[1])) / (1 + 2 * PAD) : 0);
	const mx = $derived(mw / 2 - scale * (bounds[2] + bounds[0]) / 2), my = $derived(mh / 2 - scale * (bounds[3] + bounds[1]) / 2);
	const land = $derived(BASEMAP.main.filter((p) => p.area * scale * scale >= 3));
	const pins = $derived(pane < 720 || located.length > 8);
	function xy(lat: number, lon: number): [number, number] {
		const [x, y] = geoProject(lat, lon);
		return [mx + x * scale, my + y * scale];
	}
	const shores = BASEMAP.main.map((g) => new Path2D(g.path));
	const atlas = activeDocument.createElement('canvas').getContext('2d');
	function ocean(x: number, y: number): boolean {
		return !atlas || !shores.some((p) => atlas.isPointInPath(p, (x - mx) / scale, (y - my) / scale));
	}
	/** 同一趟里屏幕距离不到 14px 的相邻城市合成一个点 */
	function clusters(it: Trip): PlaceCluster[] {
		return clusterPlaces(it.places.flatMap((p) => {
			if (p.lat === undefined) return [];
			const [x, y] = xy(p.lat, p.lon!);
			return [{ name: p.name, x, y }];
		}));
	}
	// 照片钉的外框（px）：宽 2.25em 圆 + 下面的三角尖
	const PIN_W = 40, PIN_H = 48;
	/** 照片钉底尖落在 (u, v) 时，整个钉在图内、离底边留出半个钉，且不压右下角的南海诸岛附图 */
	function pinFree(u: number, v: number): boolean {
		if (u - PIN_W / 2 < 0 || u + PIN_W / 2 > mw || v - PIN_H < 0 || v > mh - PIN_H / 2) return false;
		const insetW = mw * (pane < 720 ? .15 : .116);
		const insetLeft = mw - insetW - 8, insetTop = mh - insetW * 11 / 8 - 28;
		return !(u + PIN_W / 2 > insetLeft && v > insetTop);
	}
	/** 真实坐标不动，贴纸往空白海面或外侧挪，引线连回圆点 */
	function offsets(it: Trip, x: number, y: number): [number, number] {
		const others = located.filter((o) => o !== it).map((o) => { const p = o.places.find((q) => q.lat !== undefined)!; return xy(p.lat!, p.lon!); });
		const near = others.filter(([a, b]) => Math.hypot(a - x, b - y) < (pins ? 48 : 108));
		if (pins) {
			const first: [number, number][] = !near.length ? [[0, 0]] : near.some(([, b]) => b > y) ? [[-36, -13], [38, 20]] : [[38, 20], [-36, -13]];
			const rest: [number, number][] = [[-36, -13], [38, -13], [-38, 20], [38, 20], [0, -24], [-44, 0]];
			return [...first, ...rest].find(([dx, dy]) => pinFree(x + dx, y + dy)) ?? first[0]!;
		}
		if (!near.length) return [0, 0];
		const score = ([dx, dy]: [number, number]) => {
			const u = x + dx, v = y + dy;
			if (u < 56 || u > mw - 56 || v < 90 || v > mh - 10) return -Infinity;
			if (others.some(([a, b]) => Math.abs(a - u) < 93 && Math.abs(b - v + 42) < 94)) return -Infinity;
			let water = 0;
			for (const s of [-28, 0, 28]) for (const tt of [-15, -40, -65]) water += +ocean(u + s, v + tt);
			return water;
		};
		const cands: [number, number][] = [[101, 43], [98, 57], [109, 41], [-101, 43], [-98, 57], [0, -11]];
		return cands.map((c) => [c, score(c)] as const).sort((a, b) => b[1] - a[1])[0]![0];
	}
	const marks = $derived.by(() => {
		if (!scale) return [];
		const months = new Map<string, number>();
		return located.map((it) => {
			const route = clusters(it), first = route[0]!;
			const [dx, dy] = offsets(it, first.x, first.y);
			const m = Number(it.start.slice(5, 7)) || 0, key = `${m}`;
			months.set(key, (months.get(key) ?? 0) + 1);
			return { it, route, x: first.x, y: first.y, dx, dy, month: m, angle: hash(it.path, 4) };
		});
	});
	// 窄屏地图小，挨得近的两趟（上海、杭州）月份字会叠在一起：后一个往下让一行（审查 C1）。宽屏不动
	const labelShift = $derived.by(() => {
		const out = new Map<string, number>();
		if (pane >= 720) return out;
		const row = 18, wide = 44;
		const placed: { x: number; y: number }[] = [];
		for (const m of marks) {
			const x = m.dx > 0 ? m.x - wide : m.x;
			let y = m.y, shift = 0;
			while (placed.some((p) => Math.abs(p.x - x) < wide && Math.abs(p.y - y) < row) && shift < row * 4) { shift += row; y = m.y + shift; }
			placed.push({ x, y });
			out.set(m.it.path, shift);
		}
		return out;
	});

	// ---------- 单篇 ----------
	// 窄于 720px（和航线图换照片钉同一个断点）改上下单栏，不挤成每行几个字的窄双栏
	const wide = $derived(pane >= 900), single = $derived(pane < 720), tiny = $derived(pane <= 360);
	const photos = $derived(trip ? photosByTrip.get(trip.path) ?? [] : []);
	const tripOwn = $derived(photos.filter((p) => p.source === 'trip'));
	let gallery = $state(false);
	let arranging = $state(false);
	let hoverDay = $state(-2);
	let draft = $state<Record<string, TripSlot> | null>(null);
	const limit = $derived(tiny ? 1 : wide ? 5 : 3);
	const saved = $derived(trip ? plugin.settings.travelLayouts[trip.path] ?? null : null);
	const picks = $derived.by(() => {
		if (!trip) return [];
		const layout = draft ?? saved;
		const manual = layout ? photos.filter((p) => layout[p.photoPath]) : [];
		const base = manual.length ? manual : pickCollage(tripOwn.length ? tripOwn : photos, (x) => x === coverOf(trip!), limit);
		const slots = wide ? COLLAGE_SLOTS : COMPACT_SLOTS;
		return base.slice(0, limit).map((p, i) => ({ p, slot: layout?.[p.photoPath] ?? slots[i] ?? slots[slots.length - 1]!, major: i < (single ? 1 : 2) }));
	});
	const groups = $derived.by(() => {
		if (!trip) return [];
		const out: { name: string; list: TripPhoto[] }[] = [];
		trip.days.forEach((d, i) => {
			const list = photos.filter((p) => p.source === 'trip' && p.day === i);
			if (list.length) out.push({ name: dayLine(i, d, false), list });
		});
		const loose = photos.filter((p) => p.source === 'trip' && p.day < 0);
		if (loose.length) out.push({ name: t('其他照片'), list: loose });
		const daily = photos.filter((p) => p.source === 'daily');
		if (daily.length) out.push({ name: t('当天日记里的照片'), list: daily });
		return out;
	});
	function dayLine(i: number, d: TripDay, city = true): string {
		const md = d.date ? tripRange(d.date, d.date, zh) : '';
		return [t('第 {n} 天', { n: i + 1 }), md, city ? d.city : ''].filter(Boolean).join(' · ');
	}
	function view(p: TripPhoto, e: MouseEvent) {
		if (arranging) return;
		const day = p.day;
		if (day >= 0) {
			root?.querySelector(`[data-day="${day}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
			hoverDay = day;
			window.setTimeout(() => { if (hoverDay === day) hoverDay = -2; }, 1000);
		}
		openStickerViewer(plugin, photos.map((x) => x.item), p.item, e.currentTarget as HTMLElement);
	}
	function dailyExists(date: string) { return !!date && !!plugin.index.dailyPath(date); }

	// 排版：拖动挪位置，滚轮或三档按钮改大小；完成时存一次、带撤销
	function startArrange() {
		draft = Object.fromEntries(picks.map(({ p, slot }) => [p.photoPath, { ...slot }]));
		arranging = true; gallery = false;
	}
	async function finishArrange() {
		if (trip && draft) await saveTripLayout(plugin, trip.path, draft);
		draft = null; arranging = false;
	}
	function drag(node: HTMLElement, photo: string) {
		let key = photo;
		const down = (e: PointerEvent) => {
			if (!arranging || !draft) return;
			e.preventDefault();
			const board = node.parentElement!.getBoundingClientRect(), s = draft[key]!;
			const ox = e.clientX - s.x * board.width, oy = e.clientY - s.y * board.height;
			node.setPointerCapture(e.pointerId);
			const move = (ev: PointerEvent) => {
				if (!draft?.[key]) return;
				draft[key] = { ...draft[key]!, x: Math.min(1, Math.max(0, (ev.clientX - ox) / board.width)), y: Math.min(1, Math.max(0, (ev.clientY - oy) / board.height)) };
			};
			const up = () => { node.removeEventListener('pointermove', move); node.removeEventListener('pointerup', up); };
			node.addEventListener('pointermove', move);
			node.addEventListener('pointerup', up);
		};
		const wheel = (e: WheelEvent) => {
			if (!arranging || !draft?.[key]) return;
			e.preventDefault();
			const s = draft[key]!;
			draft[key] = { ...s, w: Math.min(.9, Math.max(.08, s.w * (e.deltaY < 0 ? 1.08 : 1 / 1.08))) };
		};
		node.addEventListener('pointerdown', down);
		node.addEventListener('wheel', wheel, { passive: false });
		return { update(next: string) { key = next; }, destroy() { node.removeEventListener('pointerdown', down); node.removeEventListener('wheel', wheel); } };
	}
	function resize(photo: string, w: number) {
		if (draft?.[photo]) draft[photo] = { ...draft[photo]!, w };
	}
	function removeFromCollage(photo: string) {
		if (!draft) return;
		const next = { ...draft };
		delete next[photo];
		draft = next;
	}
	function togglePin(photo: string) {
		if (!trip) return;
		const cur = draft ?? Object.fromEntries(picks.map(({ p, slot }) => [p.photoPath, { ...slot }]));
		const next = { ...cur };
		if (next[photo]) delete next[photo];
		else {
			const keys = Object.keys(next);
			if (keys.length >= limit) delete next[keys[keys.length - 1]!];
			const used = new Set(Object.values(next).map((v: TripSlot) => `${v.x},${v.y}`));
			const slots = wide ? COLLAGE_SLOTS : COMPACT_SLOTS;
			next[photo] = { ...(slots.find((s) => !used.has(`${s.x},${s.y}`)) ?? slots[slots.length - 1]!) };
		}
		void saveTripLayout(plugin, trip.path, next);
	}

	// 快速补充：写在那一天的末尾
	let adding = $state<number | null>(null);
	let addText = $state('');
	async function commitAdd(d: TripDay) {
		const text = addText.trim();
		adding = null; addText = '';
		if (!trip || !text) return;
		await appendTripDay(plugin, trip, d, text);
	}
	function focusEl(node: HTMLInputElement) { node.focus(); }

	export async function newTrip() {
		const today = todayYmd();
		const created = await createTrip(plugin, { name: t('新旅行'), start: today, end: today });
		if (created) onOpen(created);
	}
	function monthLabel(m: number) {
		return zh ? words.month(m) : words.monthEnShort(m);
	}
	const total = $derived(yearTrips.reduce((n, it) => n + tripDays(it.start, it.end), 0));
	const firstDay = $derived(plugin.settings.weekStart);
</script>

<svelte:window onkeydown={(e) => { if (e.key === 'Escape') { if (arranging) void finishArrange(); else gallery = false; } }} />

{#snippet curve(text: string, id: string)}
	<svg class="lp-tr-curve" viewBox="0 0 120 28" width="120" height="28" aria-hidden="true">
		<defs><path id={id} d="M 0 23 Q 60 -1 120 23" /></defs>
		<text text-anchor="middle"><textPath href={'#' + id} startOffset="50%">{text}</textPath></text>
	</svg>
{/snippet}

{#snippet cover(it: Trip, size: number, id: string)}
	{@const c = coverOf(it)}
	<div class="lp-tr-cover" style:--lp-tr-angle={hash(it.path, 4) + 'deg'}>
		{#if c}
			<div class="lp-tr-fit" use:areaFit={size}>
				<StickerStamp {plugin} item={c.item} size={256} tilt={false} readonly />
			</div>
		{/if}
		{@render curve(it.name, id)}
	</div>
{/snippet}

{#snippet stamp(it: Trip, i: number)}
	{@const many = it.places.length > 1}
	<svg viewBox="-50 -50 100 100" class="lp-tr-stamp" style:transform={'rotate(' + hash(it.path, 6) + 'deg)'} aria-hidden="true">
		<circle r="48.8" stroke-width="1.85" /><circle r="45.6" stroke-width=".75" />
		<defs><path id={'lp-tr-st-' + i} d="M-31 3 A31 31 0 0 1 31 3" /></defs>
		<text text-anchor="middle"><textPath href={'#lp-tr-st-' + i} startOffset="50%">{it.places[0]?.name ?? it.name}</textPath></text>
		<path d={many ? 'M-41 -11 H41 M-40 18 H40' : 'M-41 -12 H41 M-41 12 H41'} stroke-width=".9" />
		{#if many}<text class="lp-tr-stamp-date" text-anchor="middle" y="0">{t('等 {n} 地', { n: it.places.length })}</text>{/if}
		<text class="lp-tr-stamp-date" text-anchor="middle" y={many ? 14 : 4}>{tripRange(it.start, it.end, zh)}</text>
		<path d="M-21 27 Q-15 22 -8 26 T6 26 T21 26 M-21 32 Q-15 27 -8 31 T6 31 T21 31" stroke-width="1.2" />
	</svg>
{/snippet}

{#snippet sticker(p: TripPhoto, showLabel: boolean, tier: 'lg' | 'md' | 'sm')}
	<StickerStamp {plugin} item={p.item} size={tier === 'lg' ? 512 : 256} {tier} {showLabel} tilt={false} readonly />
{/snippet}

{#if !initialTrips}<ReadError {missing} retry={() => { reload++; }} />{/if}
<div class="lp-spread lp-tr-root" class:is-narrow={pane < 720} bind:this={root}>
{#if path && trip}
	<div class="lp-tr-trip lp-pc-{tone(trip)}" class:is-single={single} class:is-mid={!wide && !single}>
		{#snippet title()}
			<div class="lp-tr-title">
				<h1>{trip!.name}</h1>
				<div class="lp-tr-meta">
					<span class="lp-tr-dot" aria-hidden="true"></span>
					{#if readonly}
						<span>{tripRange(trip!.start, trip!.end, zh)}</span>
					{:else}
						<DatePicker value={trip!.start} today={todayYmd()} {firstDay} label={t('开始日期')} variant="lp-tr-date" clearable={false}
							text={trip!.start ? tripRange(trip!.start, trip!.start, zh) : t('开始日期')}
							onPick={(d) => { if (d) void setTripDates(plugin, trip!, d, trip!.end && trip!.end >= d ? trip!.end : d); }} />
						<span>—</span>
						<DatePicker value={trip!.end} today={todayYmd()} {firstDay} label={t('结束日期')} variant="lp-tr-date" clearable={false}
							text={trip!.end ? tripRange(trip!.end, trip!.end, zh) : t('结束日期')}
							onPick={(d) => { if (d) void setTripDates(plugin, trip!, trip!.start && trip!.start <= d ? trip!.start : d, d); }} />
					{/if}
					<span>· {t('{n} 天', { n: tripDays(trip!.start, trip!.end) })}</span>
				</div>
				{#if trip!.places.length}
					<div class="lp-tr-places">{#each trip!.places as p (p.name)}<span class="lp-tr-place-tag">{p.name}</span>{/each}</div>
				{/if}
			</div>
		{/snippet}
		{#snippet stories()}
			<div class="lp-tr-stories">
				{#each trip!.days as d, i (d.line)}
					<section class="lp-tr-story" role="group" class:is-current={hoverDay === i} data-day={i}
						onpointerenter={() => { hoverDay = i; }} onpointerleave={() => { hoverDay = -2; }}>
						<div class="lp-tr-meta">
							{t('第 {n} 天', { n: i + 1 })}{#if d.date}{' · '}{#if dailyExists(d.date) && !readonly}<a href={'#'} onclick={(e) => { e.preventDefault(); void plugin.actions.openDaily(d.date); }}>{tripRange(d.date, d.date, zh)}</a>{:else}{tripRange(d.date, d.date, zh)}{/if}{/if}{d.city ? ' · ' + d.city : ''}
						</div>
						{#if d.title}<h2>{plainText(d.title)}</h2>{/if}
						{#each d.text as para, k (k)}<p>{plainText(para)}</p>{/each}
						{#if !readonly}
							{#if adding === i}
								<input class="lp-tr-add-input" type="text" bind:value={addText} use:focusEl placeholder={t('写点什么')}
									use:tagSuggest={{ plugin, onApply: (next) => { addText = next; } }}
									onkeydown={(e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); void commitAdd(d); } if (e.key === 'Escape') { adding = null; addText = ''; } }}
									onblur={() => void commitAdd(d)} />
							{:else}
								<button type="button" class="lp-tr-text lp-tr-add" onclick={() => { adding = i; addText = ''; }}>
									<span use:icon={'plus'} aria-hidden="true"></span>{t('补充')}
								</button>
							{/if}
						{/if}
					</section>
				{/each}
			</div>
		{/snippet}
		{#snippet board()}
			<div class="lp-tr-board" class:is-arranging={arranging}>
				{#if gallery}
					<div class="lp-tr-gallery">
						<button type="button" class="lp-tr-text" onclick={() => { gallery = false; }}><span use:icon={'chevron-left'} aria-hidden="true"></span>{t('拼贴')}</button>
						{#each groups as g (g.name)}
							<section class="lp-tr-group">
								<div class="lp-tr-meta">{g.name}</div>
								<div class="lp-tr-pics">
									{#each g.list as p (p.photoPath)}
										{@const pinned = picks.some((x) => x.p.photoPath === p.photoPath)}
										<div class="lp-tr-pic">
											<button type="button" class="lp-tr-pic-btn" onclick={(e) => view(p, e)}>{@render sticker(p, false, 'sm')}</button>
											{#if !readonly}
												<button type="button" class="clickable-icon lp-tr-pin-btn" class:is-active={pinned} aria-label={pinned ? t('移出拼贴') : t('放进拼贴')}
													use:icon={pinned ? 'pin-off' : 'pin'} onclick={() => togglePin(p.photoPath)}></button>
											{/if}
										</div>
									{/each}
								</div>
							</section>
						{/each}
					</div>
				{:else}
					{#if !readonly && photos.length}
						<div class="lp-tr-tools">
							{#if arranging}
								<button type="button" class="lp-tr-text" onclick={() => { if (trip) void saveTripLayout(plugin, trip.path, null); draft = null; arranging = false; }}>{t('还原')}</button>
								<button type="button" class="lp-tr-text is-strong" onclick={() => void finishArrange()}>{t('完成')}</button>
							{:else}
								<button type="button" class="lp-tr-text" onclick={startArrange}>{t('排版')}</button>
							{/if}
						</div>
					{/if}
					{#each picks as { p, slot, major }, i (p.photoPath)}
						<div class="lp-tr-sticker" class:is-dim={hoverDay >= 0 && hoverDay !== p.day} class:is-major={major}
							style:left={slot.x * 100 + '%'} style:top={slot.y * 100 + '%'} style:width={slot.w * 100 + '%'}
							style:--lp-tr-angle={hash(p.photoPath, 3.5) + 'deg'} use:drag={p.photoPath}>
							<button type="button" class="lp-tr-pic-btn" onclick={(e) => view(p, e)} aria-label={p.label || p.photoPath.split('/').pop()}>
								{@render sticker(p, major, i === 0 ? 'lg' : 'md')}
							</button>
							{#if arranging}
								<div class="lp-seg lp-tr-size">
									{#each [[t('小'), .185], [t('中'), .31], [t('大'), .46]] as [label, w] (label)}
										<span role="button" tabindex="0" class:is-active={Math.abs(slot.w - (w as number)) < .02}
											onclick={() => resize(p.photoPath, w as number)} onkeydown={(e) => e.key === 'Enter' && resize(p.photoPath, w as number)}>{label}</span>
									{/each}
									<span role="button" tabindex="0" aria-label={t('移出拼贴')} use:icon={'x'}
										onclick={() => removeFromCollage(p.photoPath)} onkeydown={(e) => e.key === 'Enter' && removeFromCollage(p.photoPath)}></span>
								</div>
							{/if}
						</div>
					{/each}
					{#if !photos.length}
						<div class="lp-tr-empty lp-tr-meta">{t('没有照片')}</div>
					{/if}
					{#if photos.length > picks.length || (photos.length && !arranging)}
						<button type="button" class="lp-tr-text lp-tr-all" onclick={() => { gallery = true; arranging = false; draft = null; }}>
							{t('全部 {n} 张', { n: photos.length })}<span use:icon={'arrow-right'} aria-hidden="true"></span>
						</button>
					{/if}
				{/if}
			</div>
		{/snippet}
		{#if single}
			{@render title()}{@render board()}{@render stories()}
		{:else}
			<div class="lp-tr-book">{@render title()}{@render stories()}</div>
			{@render board()}
		{/if}
	</div>
{:else if path && loaded}
	<div class="lp-empty is-page">{t('这篇笔记已经不在了')}</div>
{:else if !path}
	<div class="lp-tr-brow">
		<div class="lp-tr-meta">{t('{n} 趟 · {d} 天', { n: yearTrips.length, d: total })}</div>
		<div class="lp-tr-brow-right">
			<div class="lp-seg" role="tablist">
				<span class:is-active={!album} role="tab" tabindex="0" aria-selected={!album} onclick={() => { album = false; }} onkeydown={(e) => e.key === 'Enter' && (album = false)}>{t('航线图')}</span>
				<span class:is-active={album} role="tab" tabindex="0" aria-selected={album} onclick={() => { album = true; }} onkeydown={(e) => e.key === 'Enter' && (album = true)}>{t('集章册')}</span>
			</div>
		</div>

	</div>
	{#if album}
		<div class="lp-tr-album">
			{#each [...yearTrips].reverse() as it, i (it.path)}
				<div class="lp-tr-row lp-pc-{tone(it)}" role="button" tabindex="0" onclick={() => onOpen(it.path)} onkeydown={(e) => e.key === 'Enter' && onOpen(it.path)}>
					<div class="lp-tr-row-stamp">{@render stamp(it, i)}</div>
					<div class="lp-tr-row-cover">{@render cover(it, 4.6, 'lp-tr-ac-' + i)}</div>
					<div class="lp-tr-row-text">
						<div class="lp-tr-row-name">{it.name}<span class="lp-tr-meta"> · {t('{n} 天', { n: tripDays(it.start, it.end) })}</span></div>
						{#if it.quote}<p>{it.quote}</p>{/if}
					</div>
				</div>
			{/each}
			{#if loaded && !yearTrips.length}<div class="lp-tr-empty lp-tr-meta">{t('今年还没有旅行')}</div>{/if}
		</div>
	{:else}
		<div class="lp-tr-mapwrap">
			<div class="lp-tr-map" style:aspect-ratio={ratio.toFixed(4)} bind:clientWidth={mw} bind:clientHeight={mh}>
				{#if scale}
					<svg class="lp-tr-geo" width={mw} height={mh} aria-hidden="true">
						<g transform={`translate(${mx} ${my}) scale(${scale})`}>
							{#each land as p, i (i)}<path data-region={p.region} vector-effect="non-scaling-stroke" d={p.path} />{/each}
						</g>
					</svg>
					<div class="lp-tr-inset">
						<svg viewBox={BASEMAP.frame.join(' ')} aria-hidden="true">
							{#each Object.entries(BASEMAP.inset) as [region, d] (region)}<path data-region={region} vector-effect="non-scaling-stroke" d={d} />{/each}
							<path class="lp-tr-reefs" vector-effect="non-scaling-stroke" d={BASEMAP.reefs} />
						</svg>
						<span>{t('南海诸岛')}</span>
					</div>
					{#each marks as m, i (m.it.path)}
						<div class="lp-tr-place lp-pc-{tone(m.it)}" style:left={m.x + 'px'} style:top={m.y + 'px'}>
							{#if m.route.length > 1}
								<svg class="lp-tr-course" aria-hidden="true"><polyline points={m.route.map((p) => `${p.x - m.x},${p.y - m.y}`).join(' ')} /></svg>
							{/if}
							{#if m.dx || m.dy}
								<svg class="lp-tr-lead" aria-hidden="true">
									{#if pins}<line x1={m.dx} y1={m.dy} x2="0" y2="0" />
									{:else}<path d={`M${m.dx},${m.dy} Q${m.dx * .63},${m.dy + 10} 0,0`} />{/if}
								</svg>
							{/if}
							{#if pins}
								{@const c = coverOf(m.it)}
								<button type="button" class="lp-tr-pin" style:left={m.dx + 'px'} style:bottom={-m.dy + 'px'} title={m.it.name} aria-label={m.it.name} onclick={() => onOpen(m.it.path)}>
									<span class="lp-tr-pin-face">{#if c}<StickerStamp {plugin} item={c.item} size={160} tier="xs" tilt={false} readonly />{/if}</span><i></i>
								</button>
							{:else}
								<button type="button" class="lp-tr-anchor" style:left={m.dx + 'px'} style:top={m.dy + 'px'} aria-label={m.it.name} onclick={() => onOpen(m.it.path)}>
									{@render cover(m.it, 4.2, 'lp-tr-mc-' + i)}
								</button>
							{/if}
							{#each m.route as p (p.name)}
								<i class="lp-tr-spot" title={p.members.join(' · ')} style:left={p.x - m.x + 'px'} style:top={p.y - m.y + 'px'}></i>
							{/each}
							<span class="lp-tr-month" class:is-left={m.dx > 0} style:top={labelShift.get(m.it.path) ? `${labelShift.get(m.it.path)}px` : null}>{monthLabel(m.month)}</span>
						</div>
					{/each}
				{/if}
				{#if loaded && !yearTrips.length}
					<div class="lp-tr-empty lp-tr-meta">{t('今年还没有旅行')}</div>
				{/if}
			</div>
		</div>
	{/if}
{/if}
</div>
