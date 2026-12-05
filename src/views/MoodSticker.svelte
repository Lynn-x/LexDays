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
	const FACE_PASSES: Pass[] = [[1, 0, 100], [1.5, 16, 84]];

	// 五官画得小、随手、两边不对称（照用户 12-05 发的三张手绘圆脸参考图：潦草，几笔带过）
	const SMILE_EYES = ['M10.5 13.7q1.5-2.3 3-.2', 'M18.5 13.2q1.5-2.2 3 .1'];
	const DOT_EYES = ['M12 13.9v.9', 'M20.1 13.5v.9'];

	const FACES: Record<StickerKind, string[]> = {
		happy: [...SMILE_EYES, 'M9 16.7c1.5 5.6 10.6 6.5 13.9-1'],
		calm: ['M10.2 13.8q1.5 1.5 3 0', 'M18.6 13.5q1.5 1.5 3-.1', 'M14.3 18.2c.2 2.5 3.5 2.5 3.6-.2'],
		flat: [...DOT_EYES, 'M13.4 19.7q2.4-.1 4.9-.5'],
		bright: ['M12 11.6q.3 1.5-.1 3', 'M20 11.2q.4 1.5 0 3', 'M10.8 17.9c2.2 4.7 8.4 4.4 10.9-1.9'],
		love: [...SMILE_EYES, 'M12.9 18.3q1.6 2.3 3.2.2 1.6 2.2 3.3-.2'],
		tired: ['M9.9 14.2q1.7.7 3.4.2', 'M18.5 14.1q1.7.5 3.4-.4', 'M16.5 18.7c-1.4.1-1.4 2.7.1 2.7 1.4 0 1.3-2.7-.3-2.6'],
		sad: ['M10.1 15q1.2-1.8 3.1-2.2', 'M22 14.7q-1.3-1.7-3.2-2', 'M13.6 20.9q2.8-2.9 5.7-.4'],
		upset: ['M10.1 12.3q1.9.5 3.1 2.1', 'M21.9 11.9q-1.9.6-3 2.3', 'M12.4 20.2l1.5-1.3 1.6 1.4 1.5-1.4 1.6 1.4 1.4-1.2'],
		plain: [...DOT_EYES, 'M14.6 14.6c.1 2.1 2.9 2.1 3-.1'],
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
