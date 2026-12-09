/** Normalize equivalent descriptors without matching a different unloaded font face. */
export function fontWeightsMatch(loaded: string, declared: string): boolean {
	const normalize = (weight: string) => (weight.trim() || 'normal').toLowerCase().split(/\s+/).map((part) => part === 'normal' ? '400' : part === 'bold' ? '700' : part).join(' ');
	return normalize(loaded) === normalize(declared);
}

/** Computed snapshots only need inline assets and local SVG references. */
export function stripExternalCssUrls(text: string): string {
	return text.replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*?))\s*\)/gi, (_match, quoted: string | undefined, single: string | undefined, bare: string | undefined) => {
		const url = (quoted ?? single ?? bare ?? '').trim();
		return url.startsWith('data:') || url.startsWith('#') ? `url("${url}")` : 'none';
	});
}

/** Reuse readable CSSOM rules without reloading links, imports or fonts. */
export function exportThemeCss(rules: CSSRuleList): string {
	return [...rules].filter((rule) => !/^@(?:import|font-face)\b/i.test(rule.cssText)).map((rule) => stripExternalCssUrls(rule.cssText)).join('\n');
}
