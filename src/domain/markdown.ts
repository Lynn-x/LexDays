import { inlinePlain, splitInline } from './inline';

/** 仅供纯文本展示（提示框、截取第一句）；和界面共用 splitInline，不写回。代码内容与转义符号保留字面意义。 */
export function stripInlineMarkdown(text: string): string {
	return inlinePlain(splitInline(text));
}
