import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const scratch = path.resolve('scratch');

// The owner survives a killed runner. IPC closes even when the runner cannot
// execute finally/exit hooks. Never accept a deletion path from another process.
if (process.argv[2] === '--own-scratch' && process.send && pathToFileURL(process.argv[1]).href === import.meta.url) {
	mkdirSync(scratch, { recursive: true });
	if (lstatSync(scratch).isSymbolicLink()) throw new Error('Refusing linked scratch directory');
	const dir = mkdtempSync(path.join(scratch, 'test-run-'));
	const identity = lstatSync(dir, { bigint: true });
	process.once('disconnect', async () => {
		// Windows may keep browser/Git handles open after the parent has exited.
		const deadline = Date.now() + 45_000;
		while (existsSync(dir)) {
			const current = lstatSync(dir, { bigint: true });
			if (current.ino !== identity.ino || current.dev !== identity.dev || current.isSymbolicLink()) {
				throw new Error(`Refusing to remove replaced directory: ${dir}`);
			}
			try {
				await rm(dir, { recursive: true, force: true });
			} catch (error) {
				if (Date.now() >= deadline || !['EPERM', 'EBUSY', 'ENOTEMPTY', 'EACCES'].includes(error.code)) throw error;
				await delay(500);
			}
		}
	});
	process.send(dir, () => {});
}

export async function createRun() {
	const owner = fork(path.resolve('tests/scratch.mjs'), ['--own-scratch'], {
		detached: true, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
	});
	const exited = once(owner, 'exit').then(([code]) => {
		if (code !== 0) throw new Error(`Scratch cleanup failed (exit ${code})`);
	});
	const dir = await Promise.race([
		once(owner, 'message').then(([name]) => name),
		exited.then(() => { throw new Error('Scratch owner stopped before setup'); }),
	]);
	owner.unref();
	owner.channel.unref();
	return {
		dir,
		async dispose() {
			owner.ref();
			if (owner.connected) owner.disconnect();
			await exited;
			if (existsSync(dir)) throw new Error(`Scratch directory left behind: ${dir}`);
		},
	};
}

// Check new directories, including fixtures under the two legacy output paths.
// Do not descend into old export trees, vaults or links, or remove unknown data.
function directories() {
	const names = new Set();
	for (const base of ['', 'copy-audit-all', 'export-browser']) {
		const dir = path.join(scratch, base);
		if (!existsSync(dir) || lstatSync(dir).isSymbolicLink()) continue;
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (entry.isDirectory() || entry.isSymbolicLink()) names.add(path.join(base, entry.name));
		}
	}
	return names;
}

export default async function setup(project) {
	const before = directories();
	const run = await createRun();
	project.provide('scratchRoot', run.dir);
	return async () => {
		let leaked;
		try {
			leaked = readdirSync(run.dir).map(name => path.join(path.basename(run.dir), name));
		} finally {
			await run.dispose();
		}
		for (const name of directories()) if (!before.has(name)) leaked.push(name);
		if (leaked.length) throw new Error(`New entries in scratch/: ${leaked.join(', ')}`);
	};
}
