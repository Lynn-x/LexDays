import tseslint from 'typescript-eslint';
import { parse } from 'svelte/compiler';

// The parsers share ESTree expression nodes. Svelte additionally distinguishes text,
// attributes, control blocks and comments, all with offsets into the original file.
const fields = new Set(['text', 'textContent', 'innerText', 'title', 'label', 'heading', 'body', 'message',
	'desc', 'description', 'placeholder', 'alt', 'submitText', 'buttonText', 'tooltip', 'ariaLabel',
	'aria-label', 'aria-description', 'aria-valuetext', 'aria-roledescription']);
const firstArgument = new Set(['t', 'tr', 'translate', 'addLocalizedCommand', 'setText', 'setName', 'setDesc',
	'setPlaceholder', 'setTitle', 'setButtonText', 'setTooltipText', 'createTextNode', 'appendText', 'setAriaLabel']);
const secondArgument = new Set(['addOption', 'setTooltip', 'addRibbonIcon', 'setRowDesc']);
const displayFunctions = new Set(['t', 'displayCategoryName', 'categoryNames', 'todayMonth', 'dateRange', 'yearMonth', 'monthDay']);
const scopes = new Set(['Program', 'BlockStatement', 'FunctionDeclaration', 'FunctionExpression',
	'ArrowFunctionExpression', 'ForOfStatement', 'EachBlock', 'Fragment']);
const skipKeys = new Set(['loc', 'range', 'metadata', 'css', 'comments', 'tokens', 'leadingComments', 'trailingComments']);
const start = (node) => node.start ?? node.range[0];
const end = (node) => node.end ?? node.range[1];
const name = (node) => node?.name ?? node?.value;
const member = (node) => node?.computed ? node.property.value : name(node?.property);
const callName = (node) => member(node.callee) ?? name(node.callee);
const isFunction = node => node && ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node.type);
const isTextInput = node => {
	const attribute = node.attributes?.find(a => a.name === 'type')?.value;
	const part = Array.isArray(attribute) ? attribute[0] : attribute;
	const type = part?.data ?? part?.expression?.value;
	return node.name === 'input' && !['hidden', 'radio', 'checkbox', 'file', 'color', 'range', 'image'].includes(type);
};

function* children(node) {
	for (const [key, value] of Object.entries(node)) {
		if (skipKeys.has(key)) continue;
		for (const child of Array.isArray(value) ? value : [value]) {
			if (typeof child?.type === 'string') yield child;
		}
	}
}

export function extractCopy(file, source) {
	const svelte = file.endsWith('.svelte');
	const tree = svelte ? parse(source, { modern: true })
		: tseslint.parser.parseForESLint(source, { range: true, comment: true, sourceType: 'module' }).ast;
	const roots = svelte ? [tree.module?.content, tree.instance?.content, tree.fragment].filter(Boolean) : [tree];
	const comments = [...(tree.comments ?? [])];
	const parents = new Map();
	const bindings = new Map();
	const nodes = [];
	const pieces = new Map();
	const returns = new Map();
	const calls = new Map();
	const aliases = new Set();
	const isDictionary = file === 'src/i18n.ts';
	const isTour = file === 'src/tour/steps.ts';
	const uiModule = /^src\/(settings|views|tour)\//.test(file);
	const each = Symbol('each');

	function bind(scope, pattern, value, projection = [], param) {
		if (!pattern) return;
		if (pattern.type === 'ArrayPattern') {
			pattern.elements.forEach((part, index) => bind(scope, part, value, [...projection, index], param));
		} else if (pattern.type === 'ObjectPattern') {
			for (const prop of pattern.properties) bind(scope, prop.value, value, [...projection, name(prop.key)], param);
		} else if (pattern.type === 'Identifier') {
			if (!bindings.has(scope)) bindings.set(scope, new Map());
			bindings.get(scope).set(pattern.name, { value, projection, param, updates: [] });
		}
	}

	function collect(node, parent, scope) {
		parents.set(node, parent);
		if (node.type === 'Comment') { comments.push(node); return; }
		nodes.push(node);
		if (node.type === 'FunctionDeclaration') bind(scope, node.id, node);
		// Module and instance declarations are both accessible in the template.
		if (scopes.has(node.type) && !roots.includes(node)) scope = node;
		if (node.type === 'VariableDeclarator' && parents.get(parent)?.type !== 'ForOfStatement') {
			bind(scope, node.id, node.init);
		}
		if (node.type === 'ForOfStatement') bind(scope, node.left.declarations?.[0]?.id, node.right, [each]);
		if (node.type === 'EachBlock') bind(scope, node.context, node.expression, [each]);
		if (isFunction(node)) {
			node.params.forEach((p, index) => bind(scope, p, null, [], { fn: node, index }));
			returns.set(node, node.body.type === 'BlockStatement' ? [] : [node.body]);
		}
		if (node.type === 'ReturnStatement') {
			let fn = parent;
			while (fn && !isFunction(fn)) fn = parents.get(fn);
			returns.get(fn)?.push(node.argument);
		}
		if (node.type === 'ImportSpecifier' && name(node.imported) === 't' && /(?:^|\/)i18n$/.test(parent.source.value)) aliases.add(node.local.name);
		for (const child of children(node)) collect(child, node, scope);
	}
	for (const root of roots) collect(root, tree === root ? null : tree, tree);

	function lookup(node) {
		for (let scope = node; scope; scope = parents.get(scope)) {
			const found = bindings.get(scope)?.get(node.name);
			if (found) return found;
		}
	}
	for (const node of nodes) {
		if (node.type === 'CallExpression' && node.callee.type === 'Identifier') {
			const fn = lookup(node.callee)?.value;
			if (isFunction(fn)) {
				if (!calls.has(fn)) calls.set(fn, []);
				calls.get(fn).push(node);
			}
		}
		if (node.type === 'AssignmentExpression' && node.left.type === 'Identifier') lookup(node.left)?.updates.push(node.right);
	}

	let translated = false;
	function record(node) {
		let offset = start(node);
		let text;
		let raw;
		if (node.type === 'Text') {
			text = node.data;
			raw = source.slice(offset, end(node));
		} else if (node.type === 'TemplateElement') {
			// typescript-eslint includes the opening delimiter in the range. Svelte does not.
			if (!svelte) offset++;
			text = node.value.cooked;
			raw = source.slice(offset, end(node) - (svelte ? 0 : node.tail ? 1 : 2));
		} else if (typeof node.value === 'string') {
			text = node.value;
			raw = source.slice(++offset, end(node) - 1);
		}
		if (text?.trim()) {
			const entry = pieces.get(offset);
			// A literal used both directly and via t() must still pass the direct-text check.
			pieces.set(offset, { text, raw, offset, html: node.type === 'Text', translated: translated && entry?.translated !== false });
		}
	}

	// Follow only values that can become visible. Conditions, lookup keys, helper
	// arguments, CSS classes and event handlers are not part of the displayed value.
	const active = new Set();
	const activeCalls = new Map();
	function emit(node, projection = []) {
		if (!node || active.has(node)) return;
		active.add(node);
		const [key, ...rest] = projection;
		switch (node.type) {
			case 'Identifier': {
				const binding = lookup(node);
				if (!binding) break;
				const path = [...binding.projection, ...projection];
				emit(binding.value, path);
				for (const value of binding.updates) emit(value, path);
				if (binding.param) {
					const { fn, index } = binding.param;
					const sites = activeCalls.has(fn) ? [activeCalls.get(fn)] : calls.get(fn) ?? [];
					for (const site of sites) emit(site.arguments[index], path);
				}
				break;
			}
			case 'MemberExpression':
				emit(node.object, [member(node) ?? each, ...projection]);
				break;
			case 'ArrayExpression':
				if (key === each || key === undefined) {
					for (const item of node.elements) emit(item, rest);
				} else if (Object.hasOwn(node.elements, key) && key !== 'length') emit(node.elements[key], rest);
				break;
			case 'ObjectExpression':
				for (const p of node.properties) {
					if (key === each || key === name(p.key)) emit(p.value, rest);
				}
				break;
			case 'ConditionalExpression':
				emit(node.consequent, projection);
				emit(node.alternate, projection);
				break;
			case 'LogicalExpression':
				if (node.operator !== '&&') emit(node.left, projection);
				emit(node.right, projection);
				break;
			case 'BinaryExpression':
				if (node.operator === '+') { emit(node.left); emit(node.right); }
				break;
			case 'CallExpression': {
				if (['$state', '$derived', 'String'].includes(callName(node))) emit(node.arguments[0], projection);
				if (['trim', 'trimStart', 'trimEnd', 'join'].includes(callName(node))) emit(node.callee.object, projection);
				const fn = node.callee.type === 'Identifier' && lookup(node.callee)?.value;
				if (isFunction(fn) && !activeCalls.has(fn)) {
					activeCalls.set(fn, node);
					for (const result of returns.get(fn)) emit(result, projection);
					activeCalls.delete(fn);
				}
				break;
			}
			case 'TSAsExpression': case 'TSSatisfiesExpression': case 'TSNonNullExpression': case 'ChainExpression':
			case 'ExpressionTag': case 'HtmlTag':
				emit(node.expression, projection);
				break;
			case 'TemplateLiteral':
				for (const part of [...node.quasis, ...node.expressions]) emit(part);
				break;
			case 'Literal': case 'Text': case 'TemplateElement':
				if (!projection.length) record(node);
				break;
		}
		active.delete(node);
	}

	function dictionary(node) {
		if (['TSAsExpression', 'TSSatisfiesExpression'].includes(node?.type)) { dictionary(node.expression); return; }
		if (node?.type !== 'ObjectExpression') { emit(node); return; }
		for (const prop of node.properties) {
			if (prop.key?.type === 'Literal') record(prop.key);
			dictionary(prop.value);
		}
	}

	for (const node of nodes) {
		const parent = parents.get(node);
		translated = false;
		if (node.type === 'Text' && parent?.type === 'Fragment') emit(node);
		if (['ExpressionTag', 'HtmlTag'].includes(node.type) && parent?.type === 'Fragment') emit(node);
		if (node.type === 'Attribute' && (fields.has(node.name) || ['cn', 'en'].includes(node.name) ||
			(node.name === 'value' && isTextInput(parent)))) {
			for (const part of Array.isArray(node.value) ? node.value : [node.value]) emit(part);
		}
		if (node.type === 'Property' && parent?.type === 'ObjectExpression') {
			const key = name(node.key);
			if (isDictionary && /\p{Script=Han}/u.test(key) && node.key.type === 'Literal') {
				translated = true;
				record(node.key);
				dictionary(node.value);
			}
			const attributeMap = name(parents.get(parent)?.key) === 'attr';
			if (fields.has(key) || (key === 'name' && uiModule && !attributeMap)) emit(node.value);
			if ((key === 'options' && file.startsWith('src/settings/')) || (key === 'items' && isTour)) emit(node.value, [each]);
		}
		if (node.type === 'AssignmentExpression' && fields.has(member(node.left))) emit(node.right);
		if (node.type === 'VariableDeclarator') {
			if (isDictionary && ['EN', 'translations'].includes(node.id.name)) {
				translated = true;
				dictionary(node.init);
			}
			if (isDictionary && node.id.name === 'words') {
				for (const prop of node.init?.properties ?? []) {
					for (const result of returns.get(prop.value) ?? []) emit(result);
				}
			}
			if (file === 'src/domain/exportPages.ts' && node.id.name === 'EXPORT_VALIDATION') {
				emit(node.init, [each]);
			}
			if ((file === 'src/settings/defaults.ts' && node.id.name === 'SCRIPT_FONTS') ||
				(file === 'src/domain/colors.ts' && node.id.name === 'COLORS')) emit(node.init, [each, 1]);
		}
		if (node.type === 'ReturnStatement') {
			let fn = parent;
			while (fn && !isFunction(fn)) fn = parents.get(fn);
			const method = name(parents.get(fn)?.key) ?? name(fn?.id);
			translated = isDictionary && method === 't';
			if (['getDisplayText', 'getItemText'].includes(method) || (isDictionary && displayFunctions.has(method))) emit(node.argument);
			if (isDictionary && ['storageDefaults', 'folderDefaults'].includes(method)) emit(node.argument, [each]);
		}
		if (node.type === 'CallExpression' || node.type === 'NewExpression') {
			const method = callName(node);
			const args = node.arguments;
			translated = ['t', 'tr', 'translate', 'addLocalizedCommand'].includes(method) || aliases.has(method);
			if (firstArgument.has(method) || aliases.has(method) || method === 'Notice') emit(args[0]);
			if (translated && method !== 'addLocalizedCommand' && args[1] && typeof args[0]?.value === 'string') {
				translated = false;
				for (const slot of args[0].value.matchAll(/\{([\w$]+)\}/g)) emit(args[1], [slot[1]]);
			}
			if (secondArgument.has(method)) emit(args[1]);
			if (method === 'showToast') { emit(args[0]); emit(args[3]); }
			if (['setAttr', 'setAttribute'].includes(method) && fields.has(args[0]?.value)) emit(args[1]);
			if (method === 'addOptions') emit(args[0], [each]);
			if (method === 'addCommand') emit(args[0], ['name']);
			if (isTour && method === 'list') args.forEach(arg => emit(arg));
			if (file === 'src/tour/demo.ts' && method === 'task') emit(args[1]);
			if (file === 'src/tour/demo.ts' && method === 'schedule') emit(args[3]);
		}
	}
	return { pieces: [...pieces.values()], comments: comments.map(c => ({ text: c.value ?? c.data, start: start(c), end: end(c) })) };
}
