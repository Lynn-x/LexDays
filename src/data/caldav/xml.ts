// WebDAV / CalDAV 回应用的最小 XML 解析：认命名空间，不认前缀写法（D:、d:、C:、CS:、apple: 都一样）。
// 手机和测试环境都能跑，不依赖 DOMParser。

export const NS = {
	dav: 'DAV:',
	caldav: 'urn:ietf:params:xml:ns:caldav',
	cs: 'http://calendarserver.org/ns/',
	apple: 'http://apple.com/ns/ical/',
} as const;

/** 服务器忘了声明前缀时，按常见写法猜命名空间 */
const FALLBACK_PREFIX: Record<string, string> = {
	d: NS.dav, dav: NS.dav, c: NS.caldav, cal: NS.caldav, caldav: NS.caldav, cs: NS.cs, apple: NS.apple, ical: NS.apple, ic: NS.apple,
};

export interface XmlElement {
	ns: string;
	name: string;
	/** 属性，按本地名（去掉前缀），不含 xmlns 声明 */
	attrs: Record<string, string>;
	children: XmlElement[];
	text: string;
}

const ENTITIES: Record<string, string> = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };

function decode(text: string): string {
	return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
		if (e[0] === '#') {
			const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
			return Number.isFinite(code) ? String.fromCodePoint(code) : all;
		}
		return ENTITIES[e.toLowerCase()] ?? all;
	});
}

/** 解析出根元素；不是 XML 返回 null。 */
export function parseXml(src: string): XmlElement | null {
	const stack: { el: XmlElement; scope: Record<string, string> }[] = [];
	let root: XmlElement | null = null;
	let i = 0;
	const n = src.length;
	while (i < n) {
		const lt = src.indexOf('<', i);
		const text = src.slice(i, lt < 0 ? n : lt);
		if (text && stack.length) stack[stack.length - 1]!.el.text += decode(text);
		if (lt < 0) break;
		if (src.startsWith('<!--', lt)) { const e = src.indexOf('-->', lt + 4); i = e < 0 ? n : e + 3; continue; }
		if (src.startsWith('<![CDATA[', lt)) {
			const e = src.indexOf(']]>', lt + 9);
			if (stack.length) stack[stack.length - 1]!.el.text += src.slice(lt + 9, e < 0 ? n : e);
			i = e < 0 ? n : e + 3;
			continue;
		}
		if (src[lt + 1] === '?' || src[lt + 1] === '!') { const e = src.indexOf('>', lt); i = e < 0 ? n : e + 1; continue; }
		// 找标签结尾，跳过引号里的 >
		let j = lt + 1;
		let quote = '';
		for (; j < n; j++) {
			const c = src[j];
			if (quote) { if (c === quote) quote = ''; } else if (c === '"' || c === "'") quote = c; else if (c === '>') break;
		}
		if (j >= n) return root;
		const body = src.slice(lt + 1, j);
		i = j + 1;
		if (body.startsWith('/')) { stack.pop(); continue; }
		const selfClose = body.endsWith('/');
		const inner = selfClose ? body.slice(0, -1) : body;
		const qname = /^\s*([^\s/>]+)/.exec(inner)?.[1] ?? '';
		const parentScope = stack[stack.length - 1]?.scope ?? {};
		const scope = { ...parentScope };
		const attrs: Record<string, string> = {};
		for (const m of inner.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
			const attr = m[1]!;
			const value = decode(m[2] ?? m[3] ?? '');
			if (attr === 'xmlns') scope[''] = value;
			else if (attr.startsWith('xmlns:')) scope[attr.slice(6)] = value;
			else attrs[attr.slice(attr.indexOf(':') + 1)] = value;
		}
		const colon = qname.indexOf(':');
		const prefix = colon < 0 ? '' : qname.slice(0, colon);
		// WebDAV 的元素名都是小写；有的服务器写成 CALENDAR-DATA，统一转小写再比
		const local = (colon < 0 ? qname : qname.slice(colon + 1)).toLowerCase();
		const ns = scope[prefix] ?? FALLBACK_PREFIX[prefix.toLowerCase()] ?? '';
		const el: XmlElement = { ns, name: local, attrs, children: [], text: '' };
		const parent = stack[stack.length - 1];
		if (parent) parent.el.children.push(el);
		else if (!root) root = el;
		if (!selfClose) stack.push({ el, scope });
	}
	return root;
}

export function child(el: XmlElement | undefined, ns: string, name: string): XmlElement | undefined {
	return el?.children.find((c) => c.ns === ns && c.name === name);
}

export function children(el: XmlElement | undefined, ns: string, name: string): XmlElement[] {
	return el?.children.filter((c) => c.ns === ns && c.name === name) ?? [];
}

/** 元素里第一个 DAV:href 的文字 */
export function hrefIn(el: XmlElement | undefined): string | undefined {
	const h = child(el, NS.dav, 'href')?.text.trim();
	return h || undefined;
}

export interface DavResponse {
	href: string;
	/** 只收状态 200 的 propstat 里的属性 */
	props: XmlElement[];
}

/** 207 Multi-Status 回应 → 每个资源的 href 和取到的属性 */
export function parseMultistatus(xml: string): DavResponse[] | null {
	const root = parseXml(xml);
	if (!root || root.ns !== NS.dav || root.name !== 'multistatus') return null;
	return children(root, NS.dav, 'response').map((r) => {
		const props: XmlElement[] = [];
		for (const ps of children(r, NS.dav, 'propstat')) {
			const status = child(ps, NS.dav, 'status')?.text ?? '';
			if (status && !/\s2\d\d\s/.test(` ${status} `.replace(/HTTP\/[\d.]+/i, ''))) continue;
			props.push(...(child(ps, NS.dav, 'prop')?.children ?? []));
		}
		return { href: hrefIn(r) ?? '', props };
	}).filter((r) => r.href);
}

/** 取属性；服务器忘了声明命名空间（ns 为空）时按名字认 */
export function propOf(r: DavResponse, ns: string, name: string): XmlElement | undefined {
	return r.props.find((p) => p.ns === ns && p.name === name) ?? r.props.find((p) => p.ns === '' && p.name === name);
}
