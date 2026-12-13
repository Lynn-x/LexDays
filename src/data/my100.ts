import { TFile } from 'obsidian';
import type LexDaysPlugin from '../main';
import { changeWish, wishSlots, type WishChange } from '../domain/my100';
import { t } from '../i18n';
import { LineChangedError } from './writer';

export async function loadWishes(plugin: LexDaysPlugin, year: string) {
	const path = plugin.index.wishPath(year);
	const file = plugin.index.sandboxed ? null : plugin.app.vault.getAbstractFileByPath(path);
	const content = file instanceof TFile ? await plugin.app.vault.cachedRead(file) : '';
	return { path, slots: wishSlots(content) };
}

export async function saveWish(plugin: LexDaysPlugin, year: string, path: string, slot: number, expected: string | null, change: WishChange) {
	if ('text' in change && (!change.text.trim() || /[\r\n]/.test(change.text))) return false;
	const message = 'text' in change ? t('已记下') : null;
	return plugin.actions.writer.run(message, async (tx) => {
		if (path !== plugin.index.wishPath(year)) throw new LineChangedError();
		const existing = plugin.app.vault.getAbstractFileByPath(path);
		if (existing instanceof TFile) {
			await tx.modify(existing, (content) => changeWish(content, slot, expected, change));
		} else {
			const content = changeWish('# ' + year + ' My 100\n\n', slot, expected, change);
			if (existing || !content) throw new LineChangedError();
			await tx.note(path, content, { createOnly: true });
		}
	});
}
