import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { inject, onTestFinished } from 'vitest';

declare module 'vitest' {
	export interface ProvidedContext {
		scratchRoot: string;
	}
}

export function fixtureDirectory(prefix: 'export-test-' | 'copy-audit-') {
	const dir = mkdtempSync(path.join(inject('scratchRoot'), prefix));
	onTestFinished(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));
	return dir;
}
