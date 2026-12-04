/** 仅供纯文本展示；不用于写回，代码内容与转义符号保留字面意义。 */
export function stripInlineMarkdown(text: string): string {
	const literals: string[] = [];
	let marker = '\uE000';
	while (text.includes(marker)) marker += '\uE000';
	const keep = (value: string) => { literals.push(value); return `${marker}${literals.length - 1}${marker}`; };
	let plain = text.replace(/(`+)([\s\S]*?)\1(?!`)|\\([\\`*_[\]~])/g, (_all, ticks: string | undefined, code: string | undefined, char: string | undefined) => keep(ticks ? code! : char!));
	plain = plain.replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_all, target: string, alias?: string) => alias ?? target)
		.replace(/\[([^\]]+)\]\([^\n)]*\)/g, '$1');
	// 先去双符号，再去单符号；重复处理兼容 ***粗斜体*** 和嵌套格式。
	for (let i = 0; i < 3; i++) plain = plain.replace(/(\*\*|__|~~)(\S(?:[\s\S]*?\S)?)\1/g, '$2')
		.replace(/\*(\S(?:[^\n]*?\S)?)\*/g, '$1')
		.replace(/(^|[^\p{L}\p{N}])_(\S(?:[^\n]*?\S)?)_(?![\p{L}\p{N}])/gu, '$1$2');
	return plain.replace(new RegExp(`${marker}(\\d+)${marker}`, 'g'), (_all, i: string) => literals[Number(i)] ?? '');
}
