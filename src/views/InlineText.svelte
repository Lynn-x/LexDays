<script lang="ts">
	// 一行文字里的 #标签、[[内链]]、[文字](网址)：标签是色签，链接是一枚引用签（内链带一页纸、外链带一支箭头），能点、能悬停预览。
	// 粗体、斜体、删除线、高亮、行内代码照 Markdown 画（可嵌套）；只用文本节点，不用 innerHTML。
	import { Keymap, type HoverParent } from 'obsidian';
	import type LexDaysPlugin from '../main';
	import { splitInline, type InlineToken } from '../domain/inline';
	import { tagTone } from './shared';

	let { plugin, text, sourcePath, source, hoverParent, readonly = false }: {
		plugin: LexDaysPlugin; text: string;
		/** 这行文字所在的笔记：相对链接从它算起 */
		sourcePath: string;
		/** 悬停预览的来源（视图类型）和承载预览的视图 */
		source: string; hoverParent?: HoverParent;
		readonly?: boolean;
	} = $props();

	const tokens = $derived(splitInline(text));

	const linkpath = (target: string) => target.split('#')[0]!.trim();
	/** 目标笔记还不存在：画成更淡的虚线签，点了会新建 */
	function unresolved(target: string): boolean {
		const path = linkpath(target);
		return !!path && !plugin.app.metadataCache.getFirstLinkpathDest(path, sourcePath);
	}

	function open(e: MouseEvent | KeyboardEvent, target: string) {
		e.preventDefault();
		e.stopPropagation();
		void plugin.app.workspace.openLinkText(target, sourcePath, Keymap.isModEvent(e));
	}

	function hover(e: MouseEvent, target: string) {
		if (!hoverParent) return;
		plugin.app.workspace.trigger('hover-link', {
			event: e, source, hoverParent, targetEl: e.currentTarget, linktext: target, sourcePath,
		});
	}

	const stop = (e: Event) => e.stopPropagation();
</script>

{#snippet nodes(list: InlineToken[])}{#each list as tok, i (i)}{#if tok.kind === 'tag'}<span class="lp-tag {tagTone(plugin, tok.tag)}">{tok.text}</span>{:else if tok.kind === 'wikilink'}{#if readonly}<span class="lp-link" class:is-unresolved={unresolved(tok.target)}><svg class="lp-link-ic is-note" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5h5l3 3v8H4z" /><path d="M9 2.5v3h3M6.2 8.6h3.6M6.2 11h2.2" /></svg>{tok.text}</span>{:else}<span class="lp-link" class:is-unresolved={unresolved(tok.target)} role="link" tabindex="0" data-href={tok.target}
	onclick={(e) => open(e, tok.target)}
	onauxclick={(e) => { if (e.button === 1) open(e, tok.target); }}
	ondblclick={stop}
	onkeydown={(e) => { if (e.key === 'Enter') open(e, tok.target); }}
	onmouseover={(e) => hover(e, tok.target)} onfocus={() => {}}><svg class="lp-link-ic is-note" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5h5l3 3v8H4z" /><path d="M9 2.5v3h3M6.2 8.6h3.6M6.2 11h2.2" /></svg>{tok.text}</span>{/if}{:else if tok.kind === 'mdlink'}{#if readonly}<span class="lp-link">{tok.text}<svg class="lp-link-ic is-out" viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 3.5h7v7M12.5 3.5l-9 9" /></svg></span>{:else}<a class="lp-link" href={tok.href} target="_blank" rel="noopener noreferrer"
	onclick={stop} onauxclick={stop} ondblclick={stop} onkeydown={stop}>{tok.text}<svg class="lp-link-ic is-out" viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 3.5h7v7M12.5 3.5l-9 9" /></svg></a>{/if}{:else if tok.kind === 'code'}<code class="lp-md-code">{tok.text}</code>{:else if tok.kind === 'strong'}<strong class="lp-md-strong">{@render nodes(tok.children)}</strong>{:else if tok.kind === 'em'}<em class="lp-md-em">{@render nodes(tok.children)}</em>{:else if tok.kind === 'del'}<del class="lp-md-del">{@render nodes(tok.children)}</del>{:else if tok.kind === 'mark'}<mark class="lp-md-mark">{@render nodes(tok.children)}</mark>{:else}{tok.text}{/if}{/each}{/snippet}{@render nodes(tokens)}
