import { extractTags } from './category';
import { frontmatterEnd } from './note';
import { linkTargets } from './task';

export const WISH_COUNT = 100;
export interface Wish {
	raw: string;
	text: string;
	done: boolean;
	tags: string[];
	links: string[];
	offset: number;
	prefix: string;
}

const TASK = /^([-*+]\s+\[([ xX])\]\s*)(?:(\d+)\.(?:\s+|$))?(.*)$/;

function scan(content: string) {
	const lines = content.split(/\r?\n/);
	const start = frontmatterEnd(lines);
	let fence = '';
	let comment = false;
	let offset = 0;
	const slots = Array<Wish | null>(WISH_COUNT).fill(null);
	if (lines[0]?.trim() === '---' && !start) return { slots, appendable: false };
	const implicit: Wish[] = [];
	for (let i = 0; i < lines.length; i++) {
		const raw = lines[i]!;
		const at = offset;
		offset += raw.length + (content[at + raw.length] === '\r' ? 2 : 1);
		if (i < start) continue;
		const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(raw);
		if (!comment && marker) {
			if (!fence) fence = marker[1]!;
			else if (marker[1]!.startsWith(fence) && !marker[2]!.trim()) fence = '';
			continue;
		}
		if (fence) continue;
		const hidden = comment;
		for (const token of raw.matchAll(/<!--|-->/g)) comment = token[0] === '<!--';
		if (hidden) continue;
		const match = TASK.exec(raw);
		if (!match) continue;
		const text = match[4]!;
		const wish = { raw, text, done: match[2] !== ' ', tags: extractTags(text), links: linkTargets(text),
			offset: at, prefix: raw.slice(0, raw.length - text.length) };
		if (match[3] === undefined) implicit.push(wish);
		else {
			const n = Number(match[3]);
			if (n >= 1 && n <= WISH_COUNT && !slots[n - 1]) slots[n - 1] = wish;
		}
	}
	let next = 0;
	for (const wish of implicit) {
		while (next < slots.length && slots[next]) next++;
		if (next === slots.length) break;
		slots[next++] = wish;
	}
	return { slots, appendable: !comment && !fence };
}

export function wishSlots(content: string): (Wish | null)[] { return scan(content).slots; }

export type WishChange = { text: string } | { done: boolean };

/** Explicit numbers reserve their slot. Ordinary checklist rows fill the remaining slots in file order. */
export function changeWish(content: string, slot: number, expected: string | null, change: WishChange): string | null {
	const { slots, appendable } = scan(content);
	if (!Number.isInteger(slot) || slot < 1 || slot > WISH_COUNT) return null;
	const row = slots[slot - 1];
	if ((row?.raw ?? null) !== expected) return null;
	if ('text' in change && (!change.text.trim() || /[\r\n]/.test(change.text))) return null;
	if (row) {
		let prefix = /\s$/.test(row.prefix) ? row.prefix : row.prefix + ' ';
		if ('text' in change && /^\d+\.(?:\s|$)/.test(change.text.trim()) && !/\d+\.\s*$/.test(prefix)) {
			prefix += String(slot) + '. ';
		}
		const raw = 'text' in change ? prefix + change.text.trim() : row.raw.replace(/\[[ xX]\]/, change.done ? '[x]' : '[ ]');
		return content.slice(0, row.offset) + raw + content.slice(row.offset + row.raw.length);
	}
	if (!('text' in change) || !appendable) return null;
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const text = change.text.trim();
	const number = slots.findIndex((v) => !v) === slot - 1 && !/^\d+\.(?:\s|$)/.test(text) ? '' : String(slot) + '. ';
	const separator = !content || content.endsWith('\n') ? '' : eol;
	return content + separator + '- [ ] ' + number + text + eol;
}
