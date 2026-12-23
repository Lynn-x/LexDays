// 采集书影音：输入名字或粘贴链接 → 选一条 → 添加。键盘和 Obsidian 的快速切换一样：上下键选，回车添加。
// 没有结果或没有网时，列表最后一行手动新建。样式只用 Obsidian 原生的弹窗、建议列表和设置行。
import { modalKeyboard } from '../keyboard';
import { type App, type ButtonComponent, Modal, Setting, setIcon } from 'obsidian';
import { t } from '../../i18n';
import { MEDIA_KINDS, MEDIA_STATUSES, mediaStatusLabel, type MediaKind, type MediaStatus } from '../../domain/media';
import { firstUrl, manualCandidate, parseMediaLink, type CaptureKind, type MediaCandidate } from '../../domain/media-capture';
import type LexDaysPlugin from '../../main';

const kindLabel = (kind: CaptureKind) => (kind === 'all' ? t('全部') : kind === 'book' ? t('书') : kind === 'screen' ? t('影视') : t('音乐'));
const ICONS: Record<MediaKind, string> = { book: 'book', screen: 'clapperboard', music: 'disc-3' };
const FILTERS: readonly CaptureKind[] = ['all', ...MEDIA_KINDS];
/** 停下打字多久后开始搜 */
const PAUSE = 500;

interface Row { item: MediaCandidate; el: HTMLElement; note: HTMLElement }

export class MediaCaptureModal extends Modal {
	private input!: HTMLInputElement;
	private tabs!: HTMLElement;
	private message!: HTMLElement;
	private results!: HTMLElement;
	/** 选中那行下面展开的状态、星级和添加按钮 */
	private bar: HTMLElement | null = null;
	private filter: CaptureKind;
	private rows: Row[] = [];
	private picked: Row | null = null;
	private manualKind: MediaKind;
	private status: MediaStatus = 'doing';
	private rating = 0;
	private timer = 0;
	/** 每次搜索加一；晚回来的旧结果不再显示 */
	private run = 0;
	/** 列表对应的输入；和输入框不一致时回车是搜索，不是添加 */
	private shown = '';
	private saving = false;
	private closed = false;
	private urls: string[] = [];

	constructor(app: App, private plugin: LexDaysPlugin, opts: { kind?: MediaKind | null; onAdded?: (path: string) => void } = {}) {
		super(app);
		this.modalEl?.addClass('lp-modal');
		this.filter = opts.kind ?? 'all';
		this.manualKind = opts.kind ?? 'book';
		this.onAdded = opts.onAdded ?? ((path) => void plugin.openPlanner(undefined, { mode: 'media', todo: false, media: path }));
	}
	private onAdded: (path: string) => void;

	private offKeyboard: (() => void) | null = null;
	onOpen(): void {
		this.closed = false;
		this.offKeyboard = modalKeyboard(this.modalEl);
		this.setTitle(t('采集书影音'));
		const placeholder = t('书名、影视、专辑或链接');
		this.input = this.contentEl.createEl('input', { type: 'text', placeholder, cls: 'prompt-input' });
		this.input.setAttribute('aria-label', placeholder);
		this.input.addEventListener('input', () => this.queue());
		this.input.addEventListener('compositionend', () => this.queue());
		this.input.addEventListener('keydown', (e) => this.onKey(e));

		this.tabs = this.contentEl.createDiv({ cls: 'lp-md-brow' }).createDiv({ cls: 'lp-seg' });
		this.tabs.setAttribute('role', 'tablist');
		this.tabs.setAttribute('aria-label', t('分类'));
		this.drawTabs();
		this.message = this.contentEl.createDiv({ cls: 'lp-empty' });
		this.message.setAttribute('role', 'status');
		this.results = this.contentEl.createDiv();
		this.say('');
		window.setTimeout(() => this.input.focus(), 0);
	}

	onClose(): void {
		this.offKeyboard?.();
		this.offKeyboard = null;
		this.closed = true;
		this.run++;
		window.clearTimeout(this.timer);
		this.dropThumbs();
		this.rows = [];
		this.picked = null;
		this.contentEl.empty();
	}

	private dropThumbs(): void {
		for (const url of this.urls) URL.revokeObjectURL(url);
		this.urls = [];
	}

	private say(text: string): void {
		this.message.setText(text);
		this.message.toggle(!!text);
	}

	private drawTabs(): void {
		this.tabs.empty();
		for (const kind of FILTERS) {
			const tab = this.tabs.createSpan({ text: kindLabel(kind), cls: this.filter === kind ? 'is-active' : '' });
			tab.setAttribute('role', 'tab');
			tab.setAttribute('tabindex', '0');
			tab.setAttribute('aria-selected', String(this.filter === kind));
			const choose = () => {
				if (this.saving || this.filter === kind) return;
				this.filter = kind;
				if (kind !== 'all') this.manualKind = kind;
				this.drawTabs();
				void this.search();
			};
			tab.addEventListener('click', choose);
			tab.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } });
		}
	}

	private queue(): void {
		window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => void this.search(), PAUSE);
	}

	private onKey(e: KeyboardEvent): void {
		// 输入法选字时的回车、上下键归输入法
		if (e.isComposing) return;
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			if (!this.rows.length || this.saving) return;
			e.preventDefault();
			const at = this.picked ? this.rows.indexOf(this.picked) : -1, n = this.rows.length;
			this.pick(this.rows[(at + (e.key === 'ArrowDown' ? 1 : -1) + n) % n]!);
			this.picked?.el.scrollIntoView?.({ block: 'nearest' });
		} else if (e.key === 'Enter') {
			e.preventDefault();
			if (this.shown && this.shown === this.input.value.trim() && this.picked) void this.add();
			else void this.search();
		}
	}

	private async search(): Promise<void> {
		window.clearTimeout(this.timer);
		if (this.saving || this.closed) return;
		const query = this.input.value.trim(), run = ++this.run;
		this.shown = '';
		if (!query) { this.show([], ''); this.say(''); return; }
		const address = firstUrl(query), link = parseMediaLink(query);
		this.show([], '');
		if (address && !link) { this.say(t('只支持豆瓣和小宇宙的链接')); return; }
		this.say(t('搜索中…'));
		if (link) {
			const item = await this.plugin.media.resolve(link);
			if (run !== this.run) return;
			this.say(item ? '' : t('无法读取这个链接，请稍后重试或输入名字搜索'));
			if (item) this.show([item], query);
			return;
		}
		const found = await this.plugin.media.search(query, this.filter);
		if (run !== this.run) return;
		this.say(found.items.length ? '' : found.failed ? t('无法连接，请检查网络后重试') : t('没有找到相关结果'));
		this.show([...found.items, manualCandidate(query, this.manualKind)], query);
	}

	private show(items: MediaCandidate[], query: string): void {
		this.dropThumbs();
		this.results.empty();
		this.picked = null;
		this.bar = null;
		this.shown = query;
		this.rows = items.map((item) => this.draw(item));
		if (this.rows[0]) this.pick(this.rows[0], !this.rows[0].item.creators.length);
	}

	private draw(item: MediaCandidate): Row {
		const manual = item.source === 'manual';
		const el = this.results.createDiv({ cls: 'suggestion-item mod-complex' });
		el.setAttribute('role', 'button');
		el.setAttribute('aria-pressed', 'false');
		this.thumb(el, item);
		const content = el.createDiv({ cls: 'suggestion-content' });
		content.createDiv({ cls: 'suggestion-title', text: manual ? t('手动新建《{title}》', { title: item.title }) : [item.title, item.year].filter(Boolean).join(' · ') });
		const note = content.createDiv({ cls: 'suggestion-note', text: summary(item) });
		if (!manual) el.createDiv({ cls: 'suggestion-aux' }).createSpan({ cls: 'suggestion-flair', text: item.type === 'podcast' ? t('播客') : kindLabel(item.kind) });
		const row: Row = { item, el, note };
		el.addEventListener('click', () => { if (!this.saving) { this.pick(row); this.input.focus(); } });
		return row;
	}

	/** 小封面；没有封面、还没取到时是分类图标 */
	private thumb(parent: HTMLElement, item: MediaCandidate): void {
		const box = parent.createDiv({ cls: 'suggestion-icon' });
		box.setAttribute('aria-hidden', 'true');
		const flair = box.createSpan({ cls: 'suggestion-flair' });
		setIcon(flair, item.source === 'manual' ? 'plus' : ICONS[item.kind]);
		const run = this.run;
		void this.plugin.media.thumb(item).then((got) => {
			if (!got || run !== this.run || this.closed) return;
			const url = URL.createObjectURL(new Blob([got.data], got.type ? { type: got.type } : {}));
			this.urls.push(url);
			flair.empty();
			const img = flair.createEl('img');
			img.height = 48;
			img.alt = '';
			img.src = url;
		});
	}

	/** detail：用户主动点选时顺手取完整资料，行里补上作者和简介；自动选中的第一条已有作者就等添加时再取 */
	private pick(row: Row, detail = true): void {
		if (this.picked !== row) {
			this.picked?.el.removeClass('is-selected');
			this.picked?.el.setAttribute('aria-pressed', 'false');
			this.picked = row;
			row.el.addClass('is-selected');
			row.el.setAttribute('aria-pressed', 'true');
			this.drawBar();
		}
		if (detail && !row.item.complete) void this.plugin.media.complete(row.item).then((full) => {
			row.item = full;
			row.note.setText(summary(full));
		});
	}

	private drawBar(): void {
		this.bar?.remove();
		const row = this.picked;
		if (!row) return;
		this.bar = this.results.createDiv();
		row.el.after(this.bar);
		const kind = row.item.kind;
		if (row.item.source === 'manual' && this.filter === 'all') new Setting(this.bar).setName(t('分类', undefined, 'one')).addDropdown((d) => {
			for (const k of MEDIA_KINDS) d.addOption(k, kindLabel(k));
			d.selectEl.setAttribute('aria-label', t('分类'));
			d.setValue(kind).onChange((v) => {
				this.manualKind = v as MediaKind;
				row.item = manualCandidate(row.item.title, this.manualKind);
				this.drawBar();
			});
		});
		const setting = new Setting(this.bar);
		setting.addDropdown((d) => {
			for (const s of MEDIA_STATUSES) d.addOption(s, t(mediaStatusLabel(kind, s)));
			d.selectEl.setAttribute('aria-label', t('状态'));
			d.setValue(this.status);
			d.onChange((v) => { this.status = v as MediaStatus; });
		});
		setting.addDropdown((d) => {
			d.addOption('0', t('未评分'));
			for (let n = 5; n > 0; n--) d.addOption(String(n), '★'.repeat(n));
			d.selectEl.setAttribute('aria-label', t('评分'));
			d.setValue(String(this.rating));
			d.onChange((v) => { this.rating = Number(v); });
		});
		setting.addButton((b) => {
			b.setButtonText(t('添加到书影音')).setCta().onClick(() => void this.add(b));
			this.button = b;
		});
	}
	private button: ButtonComponent | null = null;

	private async add(button = this.button): Promise<void> {
		const row = this.picked;
		if (!row || this.saving) return;
		this.saving = true;
		button?.setDisabled(true).setButtonText(t('正在添加…'));
		this.input.disabled = true;
		try {
			const result = await this.plugin.media.add(row.item, { status: this.status, rating: this.rating });
			if (!result) return;
			const visible = !this.closed;
			this.close();
			// 等的时候已经关掉弹窗：笔记照样建好，不再把人带走
			if (visible) this.onAdded(result.path);
		} finally {
			this.saving = false;
			if (!this.closed) {
				this.input.disabled = false;
				button?.setDisabled(false).setButtonText(t('添加到书影音'));
			}
		}
	}
}

/** 行里第二行：作者（导演 / 主演）和简介 */
function summary(item: MediaCandidate): string {
	return [[...item.creators, ...item.cast.slice(0, 3)].join(' / '), item.intro.replace(/\n/g, ' ').slice(0, 60)].filter(Boolean).join(' · ');
}
