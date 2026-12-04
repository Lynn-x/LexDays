// Obsidian's element extensions for the small DOM fixtures used in Node tests.
export function withDomHelpers<T extends object, C extends object>(el: T, create: (tag: string) => C) {
	const createEl = (tag: string, options?: { cls?: string; text?: string }) => {
		const child = create(tag);
		if (options?.cls) Object.assign(child, { className: options.cls });
		if (options?.text) Object.assign(child, { textContent: options.text });
		(el as unknown as { appendChild: (node: C) => unknown }).appendChild(child);
		return child;
	};
	return Object.assign(el, {
		createEl,
		createDiv: (options?: { cls?: string; text?: string }) => createEl('div', options),
		createSpan: (options?: { cls?: string; text?: string }) => createEl('span', options),
	});
}
