// 心情五档：显示成 Obsidian 自带的 Lucide 单色表情，照 Daylio 的五档脸
// （11-27 用户：「有没有什么表示心情的可视化的好方法」→ 选了表情图标 + 月视图按心情深浅上色）。
// 11-27 用户：「心情不如放在输入框右上角，点击选中心情，然后速记里面会带心情的图标」——
// 快速笔记那一行时间后面带一个表情字符（- 12:58 🙂 内容），卸载插件、在 Thino 里也看得懂；插件里画成同样的单色图标。
// 那天日记属性「心情: 1–5」跟着最近一条带心情的快速笔记走，同步显示在五年与月视图的表情贴纸中。
export const MOODS: { n: number; icon: string; label: string; emoji: string }[] = [
	{ n: 1, icon: 'angry', label: '很差', emoji: '😠' },
	{ n: 2, icon: 'frown', label: '不太好', emoji: '🙁' },
	{ n: 3, icon: 'meh', label: '一般', emoji: '😐' },
	{ n: 4, icon: 'smile', label: '不错', emoji: '🙂' },
	{ n: 5, icon: 'laugh', label: '很好', emoji: '😄' },
];

/** 快速笔记开头的心情表情：拆出来；没有就 mood 为空、原文不动 */
export function moodOf(text: string): { mood?: number; text: string } {
	for (const m of MOODS) {
		if (text.startsWith(m.emoji)) return { mood: m.n, text: text.slice(m.emoji.length).replace(/^\s+/, '') };
	}
	return { text };
}

/** 存进笔记前：内容前面加上心情表情 */
export function withMood(text: string, mood?: number): string {
	const m = MOODS.find((x) => x.n === mood);
	return m ? `${m.emoji} ${text}` : text;
}

// ---------- 五年视图的心情简笔画（12-05 用户：「只有笔触：一个圆圈，加上眼睛和嘴」「纯色的，直接用主题色」；12-04 用户：「开心的话就是一个笑脸，作为一个贴纸贴在五年那里……不要用 Obsidian 默认的表情，
// 自己渲染点可爱一点的，比较有手绘风感觉的那种简易表情」）----------
// 数据还是那天日记属性「心情/mood」：插件自己写的是 1–5；用户手写的词（开心、tired）和表情字符也认。

/** 画哪张脸；plain 是认不出的词，画一张淡淡笑着的脸 */
export type StickerKind = 'happy' | 'calm' | 'flat' | 'bright' | 'love' | 'tired' | 'sad' | 'upset' | 'plain';

export interface MoodSticker { kind: StickerKind; label: string }

/** 五档各画哪张脸（下标 = 档位 - 1） */
const LEVEL_KINDS: StickerKind[] = ['upset', 'sad', 'flat', 'calm', 'happy'];

const ALIASES: Record<Exclude<StickerKind, 'plain'>, string[]> = {
	happy: ['开心', '高兴', '愉快', '快乐', '幸福', '满足', '很好', '😊', '😄', '😁', '😀', 'happy', 'glad', 'joyful', 'great', 'good'],
	calm: ['平静', '松弛', '惬意', '舒服', '安静', '放松', '不错', '😌', '🙂', '☺', 'calm', 'relaxed', 'peaceful', 'chill', 'fine'],
	flat: ['一般', '还行', '普通', '😐', '😶', 'meh', 'okay', 'ok', 'neutral', 'so-so'],
	bright: ['充实', '干劲', '专注', '成就感', '开心推进', '兴奋', '🤩', '✨', '💪', 'productive', 'focused', 'energetic', 'excited', 'proud'],
	love: ['期待', '心动', '浪漫', '小确幸', '甜', '🥰', '😍', '💕', 'love', 'loved', 'romantic', 'hopeful'],
	tired: ['疲惫', '累', '困', '放空', '疲倦', '😪', '😴', '🥱', 'tired', 'sleepy', 'exhausted', 'drained'],
	sad: ['难过', '低落', '失落', '委屈', '伤心', '不开心', '不高兴', '不太好', '😢', '😔', '🙁', '😞', '😭', 'sad', 'down', 'blue', 'unhappy'],
	upset: ['烦躁', '郁闷', '焦虑', '压力', '生气', '烦', '很差', '😤', '😣', '😠', '😡', 'upset', 'annoyed', 'anxious', 'stressed', 'angry', 'awful'],
};

const LATIN = /^[a-z-]+$/;
/** 词越长越先比：「不开心」先于「开心」，「开心推进」先于「开心」 */
const ALIAS_LIST = (Object.entries(ALIASES) as [StickerKind, string[]][])
	.flatMap(([kind, list]) => list.map((word) => ({ kind, word })))
	.sort((a, b) => b.word.length - a.word.length);

/** 属性「心情」里的值 → 贴哪枚贴纸、悬停显示什么；没写就不贴 */
export function moodSticker(value: unknown): MoodSticker | undefined {
	const v: unknown = Array.isArray(value) ? value[0] : value;
	if (typeof v !== 'string' && typeof v !== 'number') return undefined;
	const raw = String(v).trim();
	if (!raw) return undefined;
	const n = Number(raw);
	if (Number.isInteger(n) && n >= 1 && n <= 5) return { kind: LEVEL_KINDS[n - 1]!, label: MOODS[n - 1]!.label };
	// 表情字符后面可能带变体选择符（U+FE0F），比之前去掉
	const text = raw.toLowerCase().replace(/\uFE0F/g, '');
	const tokens = text.split(/[^a-z-]+/).filter(Boolean);
	for (const a of ALIAS_LIST) {
		// 英文按整词比（down 不该命中 downtown），中文和表情按包含比（「有点累」「很开心」）
		if (LATIN.test(a.word) ? tokens.includes(a.word) : text.includes(a.word)) return { kind: a.kind, label: raw };
	}
	return { kind: 'plain', label: raw };
}

/** 贴纸歪多少度（-5 到 5）：按日期算，同一天每次都一样，像随手贴上去的 */
export function stickerTilt(date: string): number {
	let h = 0;
	for (let i = 0; i < date.length; i++) h = (h * 31 + date.charCodeAt(i)) % 9973;
	return (h % 11) - 5;
}
