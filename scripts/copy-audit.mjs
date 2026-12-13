// node scripts/copy-audit.mjs [repository-root]
// A standalone comment on the preceding line can exempt one occurrence:
//   // copy-allow: <exact matched wording> -- <reason>
// The same directive works in /* ... */ and <!-- ... --> comments.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'svelte/compiler';
import { extractCopy } from './copy-source.mjs';
import { rules } from './copy-rules.mjs';

// Map a decoded match back to its physical line, even after an escape, entity or CRLF.
function sourceOffset({ raw, text, offset, html }, index) {
	if (raw === text) return offset + index;
	const escapes = html ? /&(?:#\d+|#x[\da-f]+|[a-z][a-z\d]*);|\r\n/gi
		: /\\(?:u\{[\da-f]+\}|u[\da-f]{4}|x[\da-f]{2}|\r\n|[\s\S])|\r\n/gi;
	let rawPos = 0, decodedPos = 0;
	for (const match of raw.matchAll(escapes)) {
		const before = match.index - rawPos;
		if (index < decodedPos + before) break;
		decodedPos += before;
		rawPos = match.index;
		const token = match[0];
		let length = token === '\r\n' && text[decodedPos] === '\r' ? 2 : 1;
		if (token[0] === '&') {
			length = parse(token, { modern: true }).fragment.nodes[0].data.length;
		} else if (token.startsWith('\\u{')) {
			length = String.fromCodePoint(parseInt(token.slice(3, -1), 16)).length;
		} else if (/^\\[\r\n]/.test(token)) length = 0;
		if (index < decodedPos + length) return offset + rawPos;
		rawPos += token.length;
		decodedPos += length;
	}
	return offset + rawPos + index - decodedPos;
}

export function auditSource(file, source) {
	const { pieces, comments } = extractCopy(file, source);
	const lines = source.split('\n');
	const starts = [0];
	for (const match of source.matchAll(/\n/g)) starts.push(match.index + 1);
	const lineAt = offset => starts.findLastIndex(n => n <= offset) + 1;
	const findings = [];
	function diagnostic(offset, term, message) {
		const line = lineAt(offset);
		return { file, line, column: offset - starts[line - 1] + 1, term, message, context: lines[line - 1].trim() };
	}
	const allows = new Map();
	for (const comment of comments) {
		const directive = comment.text.trim();
		if (!/^copy-allow\b/.test(directive)) continue;
		const match = /^copy-allow:\s*([^\r\n]+?)\s+--\s+(\S[^\r\n]*)$/u.exec(directive);
		const line = lineAt(comment.start);
		if (!match || lineAt(comment.end) !== line || lines[line - 1].trim() !== source.slice(comment.start, comment.end)) {
			findings.push(diagnostic(comment.start, 'copy-allow', '请在命中行的上一行单独注明 copy-allow: 原词 -- 具体原因。'));
		} else allows.set(line + 1, { term: match[1], start: comment.start });
	}
	let allowed = 0;
	for (const piece of pieces.sort((a, b) => a.offset - b.offset)) {
		// t() substitutes named slots. Preserve character offsets for the surrounding words.
		const visible = piece.translated ? piece.text.replace(/\{[a-z_$][\w$]*\}/gi, s => '\0'.repeat(s.length)) : piece.text;
		for (const rule of rules) for (const pattern of [rule.zh, rule.en]) {
			for (const match of visible.matchAll(pattern)) {
				const hit = diagnostic(sourceOffset(piece, match.index), match[0], `[${rule.category}] ${rule.why} ${rule.suggest}`);
				if (allows.get(hit.line)?.term === hit.term) {
					allows.delete(hit.line);
					allowed++;
				} else findings.push(hit);
			}
		}
	}
	for (const unused of allows.values()) findings.push(diagnostic(unused.start, unused.term, '下一行没有对应的命中，请删除或更正文案例外。'));
	return { findings: findings.sort((a, b) => a.line - b.line || a.column - b.column), allowed };
}

function sourceFiles(root, dir = 'src') {
	const files = [];
	for (const entry of readdirSync(path.join(root, dir), { withFileTypes: true })) {
		const file = path.posix.join(dir, entry.name);
		if (entry.isDirectory() && !['tests', 'test', '__tests__', '__fixtures__', 'node_modules'].includes(entry.name)) {
			files.push(...sourceFiles(root, file));
		} else if (entry.isFile() && /\.(?:svelte|ts)$/.test(file) && !/\.(?:d|test|spec)(?:\.svelte)?\.(?:ts|svelte)$/.test(file)) {
			files.push(file);
		}
	}
	return files.sort();
}

export function auditRepository(root) {
	const files = sourceFiles(root);
	if (!files.length) throw new Error('src/ 中没有可检查的源码。');
	let allowed = 0, errors = 0;
	for (const file of files) {
		try {
			const result = auditSource(file, readFileSync(path.join(root, file), 'utf8'));
			allowed += result.allowed;
			errors += result.findings.length;
			for (const hit of result.findings) {
				console.error(`${file}:${hit.line}:${hit.column}  「${hit.term}」 ${hit.message}\n    ${hit.context}`);
			}
		} catch (error) {
			errors++;
			console.error(`${file}: ${error.message}`);
		}
	}
	console.log(`check:copy  ${files.length} 个文件，${errors} 个问题，${allowed} 处文案例外。`);
	return errors ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	process.exitCode = auditRepository(process.argv[2] ?? fileURLToPath(new URL('../', import.meta.url)));
}
