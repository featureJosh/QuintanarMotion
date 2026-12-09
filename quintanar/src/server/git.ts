import {execFile} from 'node:child_process';
import {emailFor} from './auth';

const BASE = ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', '-c', 'core.quotepath=false'];

export const git = (cwd: string, args: string[], maxBuffer = 64 * 1024 * 1024): Promise<string> =>
	new Promise((resolve, reject) => {
		execFile('git', [...BASE, ...args], {cwd, maxBuffer, windowsHide: true, encoding: 'utf8'}, (err, stdout, stderr) => {
			if (err) reject(new Error(`git ${args[0]} failed: ${(stderr || err.message).trim()}`));
			else resolve(stdout);
		});
	});

export const gitInit = async (dir: string) => {
	await git(dir, ['init', '-q', '-b', 'main']);
};

// Stages everything and commits as `author`.
export const gitCommitAll = async (dir: string, author: string, message: string) => {
	await git(dir, ['add', '-A']);
	await git(dir, [
		'-c', `user.name=${author}`,
		'-c', `user.email=${emailFor(author)}`,
		'commit', '-q', '--allow-empty', '--no-verify', '-m', message || 'Edit',
	]);
};

export const isCommitId = (s: string) => /^[0-9a-f]{4,64}$/i.test(s);
