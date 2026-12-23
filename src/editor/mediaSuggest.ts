// 编辑器里输入「《」联想书影音作品：在读 / 在看 / 在听、最近在日记里提过的排前面，选中补成「《作品名》」。
// 「[[」由 Obsidian 自带的链接联想负责（作品就是普通笔记），这里不再叠一层。
import { EditorSuggest, type App, type Editor, type EditorPosition, type EditorSuggestContext, type EditorSuggestTriggerInfo, type TFile } from 'obsidian';
import { mediaStatusLabel, suggestOrder, type MediaItem } from '../domain/media';
import { t } from '../i18n';
import type LexDaysPlugin from '../main';

export class MediaTitleSuggest extends EditorSuggest<MediaItem> {
	constructor(app: App, private plugin: LexDaysPlugin) {
		super(app);
		this.limit = 12;
	}

	onTrigger(cursor: EditorPosition, editor: Editor, _file: TFile | null): EditorSuggestTriggerInfo | null {
		if (this.plugin.settings.mediaEnabled === false) return null;
		const before = editor.getLine(cursor.line).slice(0, cursor.ch);
		const m = /《([^《》\n]{0,40})$/.exec(before);
		if (!m) return null;
		if (!this.plugin.media.list().length) return null;
		return { start: { line: cursor.line, ch: cursor.ch - m[0].length }, end: cursor, query: m[1] ?? '' };
	}

	getSuggestions(context: EditorSuggestContext): MediaItem[] {
		const media = this.plugin.media;
		return suggestOrder(media.list(), context.query, (i) => media.lastMention(i)).slice(0, this.limit);
	}

	renderSuggestion(item: MediaItem, el: HTMLElement): void {
		el.addClass('lp-md-suggest');
		el.createSpan({ cls: 'lp-md-suggest-title', text: item.title });
		const meta = [t(mediaStatusLabel(item.kind, item.status)), item.creator].filter(Boolean).join(' · ');
		if (meta) el.createSpan({ cls: 'lp-md-suggest-meta', text: meta });
	}

	selectSuggestion(item: MediaItem, _evt: MouseEvent | KeyboardEvent): void {
		const ctx = this.context;
		if (!ctx) return;
		const { editor, start, end } = ctx;
		// 输入法或自动配对已经补了「》」时一并收口
		const after = editor.getLine(end.line).slice(end.ch, end.ch + 1);
		const to = after === '》' ? { line: end.line, ch: end.ch + 1 } : end;
		const inserted = `《${item.title}》`;
		editor.replaceRange(inserted, start, to);
		editor.setCursor({ line: start.line, ch: start.ch + inserted.length });
	}
}
