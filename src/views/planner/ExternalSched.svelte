<script lang="ts">
	// 外部日历的一条日程（只读，不在笔记里）：八格、月历共用。和本地日程同一种淡彩条，名字后一枚来源胶囊（在 .t 外面，名字长了只省略名字），
	// 行尾日历图标（日历色）占本地日程项目圆点的位置；右键只有信息，没有编辑、拖动。
	import type { ExternalEvent } from '../../data/caldav/external';
	import { externalMenu, externalSource, externalTip, icon, longpress } from '../shared';

	let { ev, date, readonly = false }: { ev: ExternalEvent; date: string; readonly?: boolean } = $props();
</script>

<div class="lp-sched lp-sbar lp-pc-{ev.color} is-ext" role="listitem" title={readonly ? undefined : externalTip(ev)}
	oncontextmenu={readonly ? undefined : (e) => externalMenu(ev, e)}
	use:longpress={readonly ? null : (pos) => externalMenu(ev, pos)}>
	{#if ev.start && ev.date === date}<b>{ev.start}</b>{/if}<span class="t">{ev.title}</span><span class="lp-tag is-mini lp-pc-gray lp-ext-src">{externalSource(ev)}</span><span class="lp-ext-ic" use:icon={'calendar'} aria-hidden="true"></span>
</div>
