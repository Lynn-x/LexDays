import { AbstractInputSuggest, Setting } from 'obsidian';
import type LexDaysPlugin from '../main';
import { displayCategoryName, t } from '../i18n';
import { noteTagNames, tagName, type Category } from '../domain/category';

/** 可手填多个标签，也可按分类显示名搜索，保存时使用分类原有的标签。 */
class NoteTagSuggest extends AbstractInputSuggest<Category> {
	constructor(private plugin: LexDaysPlugin, private field: HTMLInputElement) {
		super(plugin.app, field);
	}

	private currentTag(value: string) {
		const caret = this.field.selectionStart ?? value.length;
		const left = value.slice(0, caret), right = value.slice(this.field.selectionEnd ?? caret);
		const token = /[^\s,，、]*$/u.exec(left)![0];
		return { prefix: left.slice(0, left.length - token.length), query: tagName(token).toLowerCase(),
			suffix: right.replace(/^[^\s,，、]*/u, '') };
	}

	protected getSuggestions(value: string): Category[] {
		const { prefix, query, suffix } = this.currentTag(value);
		const used = noteTagNames(prefix + ' ' + suffix).map((name) => name.toLowerCase());
		return this.plugin.settings.categories.filter(({ id, name }) => !used.includes(id.toLowerCase())
			&& [id, displayCategoryName(name)].some((v) => v.toLowerCase().includes(query)));
	}

	renderSuggestion(category: Category, el: HTMLElement): void {
		el.setText(displayCategoryName(category.name));
	}

	selectSuggestion(category: Category): void {
		const { prefix, suffix } = this.currentTag(this.field.value);
		const caret = prefix.length + category.id.length;
		this.setValue(prefix + category.id + suffix);
		this.field.setSelectionRange(caret, caret);
		this.field.dispatchEvent(new Event('input', { bubbles: true }));
		this.close();
	}
}

export function suggestNoteTags(input: HTMLInputElement, plugin: LexDaysPlugin) {
	const suggest = new NoteTagSuggest(plugin, input);
	return { destroy: () => suggest.close() };
}

export function addNoteTagField(container: HTMLElement, plugin: LexDaysPlugin, value: string): HTMLInputElement {
	const row = new Setting(container).setName(t('标签'));
	let input!: HTMLInputElement;
	row.addText((text) => {
		text.setValue(value).setPlaceholder(t('多个标签用逗号分隔'));
		input = text.inputEl;
		input.setAttribute('aria-label', t('标签'));
		suggestNoteTags(input, plugin);
	});
	return input;
}
