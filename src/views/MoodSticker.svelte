<script lang="ts">
	// 心情简笔画：一支主题色的笔在纸上画的一个圈、两只眼睛、一张嘴，别的什么都没有。
	// 全部是不填色的线；同一条线叠几遍、越往中段越粗，起笔收笔就细、行笔处就重，看着像笔画的而不是机器描的。
	import { stickerTilt, type StickerKind } from '../domain/mood';

	let { kind, label, date = '', compact = false }: { kind: StickerKind; label: string; date?: string; compact?: boolean } = $props();

	/** 一遍笔：线宽、从这条线的百分之几画到百分之几 */
	type Pass = [width: number, from: number, to: number];

	// 圈：从顶上起笔逆时针一笔带过，画得不太圆，收笔压进起笔里面一截，不闭合；左下行笔最重
	const RING = 'M19.4 4.3C12 2.2 4.6 7.4 3.8 15.2 3 23 8.6 28.9 16 28.6 23.6 28.3 29 23 28.4 15.4 27.9 8.6 22 3.2 13.2 5.6';
	const RING_PASSES: Pass[] = [[.85, 0, 100], [1.25, 3, 92], [1.6, 9, 76], [1.9, 18, 56]];
	// 眼睛和嘴：两头细、中间重
	const FACE_PASSES: Pass[] = [[1.05, 0, 100], [1.6, 15, 85]];

	// 五官舒展放开（整体放大约 30%–33%），两边略不对称，留出圈内均匀呼吸边距，小尺寸月视图也能一眼看清喜怒哀乐
	const SMILE_EYES = ['M9.3 13.3q2-3.1 4-.2', 'M18.6 12.7q2-3 4 .2'];
	const DOT_EYES = ['M11.1 12.5q.2 1.1-.1 2.1', 'M20.9 12.1q.2 1.1 0 2.1'];

	const FACES: Record<StickerKind, string[]> = {
		happy: [...SMILE_EYES, 'M8.7 16.6c1.9 6.8 11.4 7.7 14.8-1'],
		calm: ['M9.3 12.9q2 2.3 4-.1', 'M18.7 12.5q2 2.2 4-.2', 'M11.9 18.2c.9 3.6 7.2 3.6 8.3-.3'],
		flat: [...DOT_EYES, 'M11.1 19.8q4.8-.2 9.8-.7'],
		bright: ['M11.2 10.6q.4 2.1-.1 4.2', 'M20.7 10.2q.5 2.1 0 4.2', 'M9.4 17.6c2.8 6 10.5 5.7 13.4-2.1'],
		love: [...SMILE_EYES, 'M11.1 18.4q2.4 3.3 4.9.3 2.4 3.2 5-.3'],
		tired: ['M9.1 13.8q2.3 1.2 4.5.3', 'M18.5 13.7q2.3.9 4.5-.5', 'M16.4 18.1c-2 .1-2 3.8.2 3.8 2 0 1.8-3.8-.4-3.7'],
		sad: ['M9.2 14.9q1.7-2.5 4.2-2.9', 'M22.8 14.5q-1.8-2.4-4.2-2.7', 'M11.3 21.8q4.7-4.4 9.5-.5'],
		upset: ['M9.2 11.5q2.5.9 4.2 3', 'M22.8 11q-2.5 1-4.1 3.2', 'M10.6 21l2.1-2 2.2 2.1 2.1-2.1 2.2 2.1 2-1.9'],
		plain: [...DOT_EYES, 'M12.7 18.4c.6 2.8 5.9 2.8 6.7-.2'],
	};
</script>

{#snippet ink(d: string, passes: Pass[])}
	{#each passes as [w, from, to] (w)}
		<path {d} pathLength="100" stroke-width={compact ? +(w * 1.1).toFixed(2) : w} stroke-dasharray="{to - from} 200" stroke-dashoffset={-from} />
	{/each}
{/snippet}

<span class="lp-sticker is-{kind}" class:is-compact={compact} role="img" title={label} style:--lp-stk-tilt="{stickerTilt(date)}deg">
	<svg viewBox="0 0 32 32" aria-hidden="true" fill="none">
		{@render ink(RING, RING_PASSES)}
		{#each FACES[kind] as d (d)}{@render ink(d, FACE_PASSES)}{/each}
	</svg>
</span>
