// 「外观」页签的「色板与分类」：色板、分类列表，以及分类和外部日历共用的 8 色选色浮层。
import { setIcon, type SettingDefinitionItem, type SettingGroupItem } from 'obsidian';
import { displayCategoryName, t } from '../i18n';
import type { ColorPaletteId } from './defaults';
import { CHROMATIC_COLORS, cleanHex, COLORS, colorLabel, type ColorKey } from '../domain/colors';
import { categoryIdError, categoryTone, cleanCategories, type Category, type CategoryIdError } from '../domain/category';
import type LexDaysPlugin from '../main';
import type { SettingIO } from './look';

const PALETTES: [ColorPaletteId, string][] = [
	['theme', '跟随主题'],
	['watercolor', '纸本水彩'],
	['chinese', '中国传统色'],
	['mist', '晨雾柔彩'],
];

let activeSlotPicker: { anchor: HTMLElement; close: () => void } | null = null;

/** 关闭设置页当前展开的 8 色选槽浮层。 */
export function closeSlotPicker(): void {
	activeSlotPicker?.close();
}

function nextCategoryColor(existing: readonly { color: ColorKey }[]): ColorKey {
	const used = new Set(existing.map((c) => c.color));
	return CHROMATIC_COLORS.find((c) => !used.has(c)) ?? CHROMATIC_COLORS[existing.length % CHROMATIC_COLORS.length]!;
}

/** 选色的结果：选预设色槽时清掉自定义色，回到跟随色板。 */
export type ColorPick = { color: ColorKey; customColor?: undefined } | { customColor: string };

const ADD_ERRORS: Record<CategoryIdError, () => string> = {
	digits: () => t('分类名不能全是数字（Obsidian 标签不支持纯数字）'),
	duplicate: () => t('已经有同名分类了'),
	invalid: () => t('分类名只能包含文字、数字、下划线或短横线'),
};

/** 添加分类前的提示文字；能添加返回空。 */
export function addCategoryError(raw: string, existing: readonly Pick<Category, 'id'>[]): string | undefined {
	const code = categoryIdError(raw, existing);
	return code ? ADD_ERRORS[code]() : undefined;
}

/** 8 色选槽浮层；custom 为 false 时不带自定义取色（外部日历只存色槽） */
export function openSlotPicker(anchor: HTMLButtonElement, current: Pick<Category, 'color' | 'customColor'>, onPick: (pick: ColorPick) => void, custom = true): void {
	if (activeSlotPicker?.anchor === anchor) {
		closeSlotPicker();
		return;
	}
	closeSlotPicker();
	const doc = anchor.ownerDocument;
	const win = doc.defaultView ?? (typeof window !== 'undefined' ? window : undefined);
	const pop = doc.body.createDiv();
	pop.className = 'lp-slot-pop';
	pop.setAttribute('role', 'dialog');
	pop.setAttribute('aria-label', t('颜色'));

	const grid = pop.createDiv();
	grid.className = 'lp-slot-grid';

	let closed = false;
	const onDown = (e: Event) => {
		const target = e.target as Node | null;
		if (target && (pop.contains?.(target) || anchor.contains?.(target))) return;
		close();
	};
	const onKey = (e: KeyboardEvent) => {
		if (e.key !== 'Escape') return;
		e.preventDefault();
		e.stopPropagation();
		close();
		anchor.focus?.();
	};
	const onDismiss = () => close();
	const close = () => {
		if (closed) return;
		closed = true;
		if (activeSlotPicker?.close === close) activeSlotPicker = null;
		anchor.setAttribute('aria-expanded', 'false');
		doc.removeEventListener?.('pointerdown', onDown, true);
		doc.removeEventListener?.('keydown', onKey, true);
		doc.removeEventListener?.('scroll', onDismiss, true);
		win?.removeEventListener?.('resize', onDismiss);
		pop.remove?.();
	};
	activeSlotPicker = { anchor, close };
	anchor.setAttribute('aria-expanded', 'true');

	for (const [key, label] of COLORS) {
		const btn = grid.createEl('button');
		btn.type = 'button';
		const active = !current.customColor && key === current.color;
		btn.className = active ? `lp-slot-btn lp-pc-${key} is-active` : `lp-slot-btn lp-pc-${key}`;
		btn.setAttribute('aria-label', t(label));
		btn.setAttribute('aria-pressed', String(active));
		btn.title = t(label);
		btn.addEventListener('click', (e) => {
			e.stopPropagation?.();
			close();
			if (!active) onPick({ color: key, customColor: undefined });
		});
	}

	// 自定义颜色：系统取色器 + 色号输入，两者同步；取色器选定、色号回车或失焦即生效
	if (custom) addCustomColor(pop, current, close, () => closed, onPick);
	placePopover(anchor, pop, win);

	const bind = () => {
		if (closed || activeSlotPicker?.close !== close) return;
		doc.addEventListener?.('pointerdown', onDown, true);
		doc.addEventListener?.('keydown', onKey, true);
		doc.addEventListener?.('scroll', onDismiss, true);
		win?.addEventListener?.('resize', onDismiss);
	};
	if (typeof win?.setTimeout === 'function') win.setTimeout(bind, 0);
	else bind();
}

function addCustomColor(pop: HTMLElement, current: Pick<Category, 'customColor'>, close: () => void, closed: () => boolean, onPick: (pick: ColorPick) => void): void {
	const custom = pop.createDiv();
	custom.className = 'lp-slot-custom';
	const currentHex = cleanHex(current.customColor);
	const picker = custom.createEl('input');
	picker.type = 'color';
	picker.className = 'lp-slot-color';
	picker.value = currentHex ?? '#888888';
	picker.setAttribute('aria-label', t('自定义颜色'));
	picker.title = t('自定义颜色');
	const hexInput = custom.createEl('input');
	hexInput.type = 'text';
	hexInput.className = 'lp-slot-hex';
	hexInput.value = currentHex ?? '';
	hexInput.placeholder = '#RRGGBB';
	hexInput.maxLength = 7;
	hexInput.spellcheck = false;
	hexInput.setAttribute('aria-label', t('色号'));
	const apply = (value: string): boolean => {
		const hex = cleanHex(value);
		if (!hex) return false;
		close();
		if (hex !== currentHex) onPick({ customColor: hex });
		return true;
	};
	picker.addEventListener('input', () => {
		hexInput.value = picker.value;
		hexInput.removeAttribute('aria-invalid');
	});
	picker.addEventListener('change', () => apply(picker.value));
	hexInput.addEventListener('input', () => {
		hexInput.removeAttribute('aria-invalid');
		const hex = cleanHex(hexInput.value);
		if (hex) picker.value = hex;
	});
	const commitHex = () => {
		if (closed() || !hexInput.value.trim() || hexInput.value.trim() === currentHex) return;
		if (!apply(hexInput.value)) hexInput.setAttribute('aria-invalid', 'true');
	};
	hexInput.addEventListener('keydown', (e) => {
		if (e.isComposing || e.key !== 'Enter') return;
		e.preventDefault();
		commitHex();
	});
	hexInput.addEventListener('blur', commitHex);
}

function placePopover(anchor: HTMLElement, pop: HTMLElement, win: Window | undefined): void {
	if (typeof anchor.getBoundingClientRect === 'function' && typeof pop.getBoundingClientRect === 'function') {
		const ar = anchor.getBoundingClientRect();
		const pr = pop.getBoundingClientRect();
		const vw = win?.innerWidth ?? 1024;
		const vh = win?.innerHeight ?? 768;
		const left = Math.max(8, Math.min(ar.left, vw - pr.width - 8));
		const below = ar.bottom + 6;
		const top = below + pr.height <= vh - 8 ? below : Math.max(8, ar.top - pr.height - 6);
		pop.setCssStyles({ left: `${left}px`, top: `${top}px` });
	}
}

/** 色板与分类：色板、分类列表，加一个「新建期间时色点后跟不跟分类名」的开关；所有对象共用这一份分类设置。 */
export function colorsGroup(plugin: LexDaysPlugin, io?: SettingIO): SettingDefinitionItem {
	const items: SettingGroupItem[] = [];
	const setVal = async (key: string, value: unknown) => {
		if (io) {
			await io.set(key, value);
			return;
		}
		if (key === 'colorPalette') {
			plugin.settings.colorPalette = value as ColorPaletteId;
		} else if (key === 'categories') {
			plugin.settings.categories = cleanCategories(value);
		}
		await plugin.saveSettings();
	};

	// 第 1 块：色板（4 张一键换肤卡片：跟随主题 / 纸本水彩 / 中国传统色 / 晨雾柔彩）
	items.push({
		name: t('色板'),
		render: (setting) => {
			setting.settingEl.addClass('lp-palette-item');
			const grid = setting.controlEl.createDiv();
			grid.className = 'lp-palette-grid';
			grid.setAttribute('role', 'radiogroup');
			grid.setAttribute('aria-label', t('色板'));
			let activeId: ColorPaletteId = plugin.settings.colorPalette;
			const cards = new Map<ColorPaletteId, HTMLButtonElement>();
			const sync = () => {
				for (const [id, btn] of cards) {
					const on = id === activeId;
					btn.classList.toggle('is-active', on);
					btn.setAttribute('aria-checked', String(on));
				}
			};
			for (const [id, label] of PALETTES) {
				const btn = grid.createEl('button');
				btn.type = 'button';
				btn.className = 'lp-palette-card';
				btn.setAttribute('data-lp-palette', id);
				btn.setAttribute('role', 'radio');
				const nameEl = btn.createSpan();
				nameEl.className = 'lp-palette-name';
				nameEl.textContent = t(label);
				const dotsEl = btn.createSpan();
				dotsEl.className = 'lp-palette-dots';
				dotsEl.setAttribute('aria-hidden', 'true');
				for (const color of CHROMATIC_COLORS) {
					const dot = dotsEl.createSpan();
					dot.className = `lp-palette-dot lp-pc-${color}`;

				}

				btn.addEventListener('click', () => {
					if (activeId === id) return;
					activeId = id;
					sync();
					void setVal('colorPalette', id);
				});

				cards.set(id, btn);
			}
			sync();

		},
	});


	// 第 2 块：分类列表（[色点 → 8 色浮层] + [显示名输入] + [name !== id 时浅灰 #id] + [删除] + 底部添加分类）
	items.push({
		name: t('分类'),
		render: (setting) => {
			setting.settingEl.addClass('lp-cat-block');
			const wrap = setting.controlEl.createDiv();
			wrap.className = 'lp-cat-wrap';
			const list = wrap.createDiv();
			list.className = 'lp-cat-list';

			const updateCategory = (id: string, patch: { name?: string } | ColorPick) =>
				setVal('categories', plugin.settings.categories.map((c) => {
					if (c.id !== id) return c;
					const next: Category = { ...c, ...patch };
					if (!next.customColor) delete next.customColor;
					return next;
				}));

			for (const category of plugin.settings.categories) {
				const row = list.createDiv();
				row.className = 'lp-cat-item';

				const shownName = displayCategoryName(category.name);
				const dotBtn = row.createEl('button');
				dotBtn.type = 'button';
				const tone = categoryTone(category);
				dotBtn.className = `lp-cat-dot-btn lp-pc-${tone}`;
				// 设置窗口可能是独立窗口：主色直接带在色点上，不等外观样式落到那个窗口
				if (category.customColor) dotBtn.setCssProps({ '--lp-pc': tone });
				const colorName = category.customColor ? tone : t(colorLabel(category.color));
				dotBtn.setAttribute('aria-label', `${shownName} · ${colorName}`);
				dotBtn.setAttribute('aria-haspopup', 'dialog');
				dotBtn.setAttribute('aria-expanded', 'false');
				dotBtn.title = colorName;
				dotBtn.addEventListener('click', (e) => {
					e.stopPropagation?.();
					openSlotPicker(dotBtn, category, (pick) => void updateCategory(category.id, pick));
				});

				const main = row.createDiv();
				main.className = 'lp-cat-main';

				const input = main.createEl('input');
				input.type = 'text';
				input.className = 'lp-cat-name-input';
				input.value = shownName;
				input.setAttribute('aria-label', shownName);
				const commit = () => {
					const next = input.value.trim();
					if (!next) {
						input.value = shownName;
						return;
					}
					input.value = next;
					if (next !== shownName && next !== category.name) void updateCategory(category.id, { name: next });
				};
				input.addEventListener('blur', commit);
				input.addEventListener('keydown', (e) => {
					if (e.isComposing) return;
					if (e.key === 'Escape') {
						input.value = shownName;
						e.preventDefault();
						input.blur();
					} else if (e.key === 'Enter') {
						e.preventDefault();
						input.blur();
					}
				});


				if (category.name !== category.id) {
					const idEl = main.createSpan();
					idEl.className = 'lp-cat-id';
					idEl.textContent = `#${category.id}`;

				}

				const delBtn = row.createEl('button');
				delBtn.type = 'button';
				delBtn.className = 'clickable-icon lp-cat-del';
				delBtn.setAttribute('aria-label', t('删除'));
				delBtn.title = t('删除');
				setIcon(delBtn, 'trash-2');
				delBtn.addEventListener('click', () => {
					closeSlotPicker();
					void setVal('categories', plugin.settings.categories.filter((c) => c.id !== category.id));
				});


			}

			const addRow = wrap.createDiv();
			addRow.className = 'lp-cat-add';
			const addIcon = addRow.createSpan();
			addIcon.className = 'lp-cat-add-ic';
			addIcon.setAttribute('aria-hidden', 'true');
			setIcon(addIcon, 'plus');

			const addInput = addRow.createEl('input');
			addInput.type = 'text';
			addInput.className = 'lp-cat-add-input';
			addInput.placeholder = t('添加分类');
			addInput.setAttribute('aria-label', t('添加分类'));

			const addBtn = addRow.createEl('button');
			addBtn.type = 'button';
			addBtn.className = 'lp-cat-add-btn';
			addBtn.textContent = t('添加');

			// 添加不成时就在输入框下面说原因（设置可能开在独立窗口，主窗口的通知会被挡住）
			const addMsg = wrap.createDiv();
			addMsg.className = 'lp-cat-add-msg';
			addMsg.setAttribute('aria-live', 'polite');
			const showAddError = (msg: string) => {
				addMsg.textContent = msg;
				addInput.setAttribute('aria-invalid', 'true');
			};
			const clearAddError = () => {
				if (!addMsg.textContent) return;
				addMsg.textContent = '';
				addInput.removeAttribute('aria-invalid');
			};
			addInput.addEventListener('input', clearAddError);

			const submitAdd = () => {
				const raw = addInput.value.trim().replace(/^#/, '');
				if (!raw) {
					addInput.focus?.();
					return;
				}
				const error = addCategoryError(raw, plugin.settings.categories);
				if (error) {
					showAddError(error);
					addInput.focus?.();
					return;
				}
				const next = cleanCategories([
					...plugin.settings.categories,
					{ id: raw, name: raw, color: nextCategoryColor(plugin.settings.categories) },
				]);
				addInput.value = '';
				clearAddError();
				closeSlotPicker();
				void setVal('categories', next);
			};
			addInput.addEventListener('keydown', (e) => {
				if (e.isComposing) return;
				if (e.key === 'Enter') {
					e.preventDefault();
					submitAdd();
				} else if (e.key === 'Escape') {
					addInput.value = '';
					e.preventDefault();
					addInput.blur();
				}
			});
			addBtn.addEventListener('click', submitAdd);



		},
	});

	items.push({ name: t('新建期间时显示分类名'), control: { type: 'toggle', key: 'showCategoryDotLabel' } });

	return { type: 'group', heading: t('色板与分类'), items };
}
