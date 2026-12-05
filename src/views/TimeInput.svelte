<script lang="ts">
	// 24 小时钟点输入框（HH:mm）：代替 Chromium 原生 <input type="time">，不读取操作系统区域语言的「上午/下午」。
	import { normalizeTimeInput, stepTimeInput } from '../domain/timeline';

	let {
		value = $bindable(''),
		label,
		allowEnd24 = false,
		onkeydown,
	}: {
		value: string;
		label: string;
		allowEnd24?: boolean;
		onkeydown?: (e: KeyboardEvent) => void;
	} = $props();

	let lastValid = $state((() => value)());
	$effect(() => {
		const norm = normalizeTimeInput(value, allowEnd24);
		if (norm !== null) lastValid = norm;
	});

	function handleBlur() {
		const norm = normalizeTimeInput(value, allowEnd24);
		value = norm !== null ? norm : lastValid;
	}

	function handleKeydown(e: KeyboardEvent) {
		if (!e.isComposing && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
			e.preventDefault();
			const step = e.shiftKey ? 60 : 15;
			const next = stepTimeInput(value, e.key === 'ArrowUp' ? step : -step);
			value = next;
			lastValid = next;
			return;
		}
		if (!e.isComposing && e.key === 'Enter') {
			const norm = normalizeTimeInput(value, allowEnd24);
			value = norm !== null ? norm : lastValid;
		}
		onkeydown?.(e);
	}
</script>

<input
	type="text"
	inputmode="numeric"
	class="lp-time-input"
	placeholder="HH:mm"
	maxlength="5"
	aria-label={label}
	bind:value
	onblur={handleBlur}
	onkeydown={handleKeydown}
/>
