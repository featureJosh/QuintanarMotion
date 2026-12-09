import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

export type Config = {
	port: number;
	host: string;
	password: string;
	dataDir: string;
	renderConcurrency: number;
	// ComfyUI HTTP API (AI images/clips). Default http://127.0.0.1:8188.
	comfyUrl: string;
	// blender-mcp addon socket on localhost. Default 9876.
	blenderPort: number;
	configPath: string;
};

export const DEFAULT_PASSWORD = 'change-me';

// quintanar/ folder (this file is quintanar/src/server/config.ts).
export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const APP_VERSION: string = (() => {
	try {
		return JSON.parse(fs.readFileSync(path.join(APP_ROOT, 'package.json'), 'utf8')).version ?? '0.0.0';
	} catch {
		return '0.0.0';
	}
})();

// Loads %USERPROFILE%\QuintanarMotion\config.json (or QM_CONFIG), creating it on first start.
// Env QM_PASSWORD, QM_PORT, QM_DATA_DIR, QM_HOST override the file.
export const loadConfig = (): Config => {
	const home = process.env.USERPROFILE || os.homedir();
	const baseDir = path.join(home, 'QuintanarMotion');
	const configPath = process.env.QM_CONFIG ? path.resolve(process.env.QM_CONFIG) : path.join(baseDir, 'config.json');
	const defaults = {port: 4319, host: '0.0.0.0', password: DEFAULT_PASSWORD, dataDir: path.join(baseDir, 'cloud'), renderConcurrency: 1};
	let file: Partial<Config> = {};
	if (fs.existsSync(configPath)) {
		try {
			file = JSON.parse(fs.readFileSync(configPath, 'utf8'));
		} catch (e) {
			throw new Error(`Cannot read ${configPath}: ${(e as Error).message}`);
		}
	} else {
		fs.mkdirSync(path.dirname(configPath), {recursive: true});
		const initial = {port: defaults.port, password: DEFAULT_PASSWORD, dataDir: defaults.dataDir};
		fs.writeFileSync(configPath, JSON.stringify(initial, null, 2) + '\n');
		console.warn(`[quintanar] Created ${configPath} with the password "${DEFAULT_PASSWORD}". Edit it and restart.`);
		file = initial;
	}
	const envPort = process.env.QM_PORT ? Number(process.env.QM_PORT) : undefined;
	const cfg: Config = {
		port: envPort ?? (typeof file.port === 'number' ? file.port : defaults.port),
		host: process.env.QM_HOST || (typeof file.host === 'string' ? file.host : defaults.host),
		password: process.env.QM_PASSWORD || (typeof file.password === 'string' ? file.password : defaults.password),
		dataDir: path.resolve(process.env.QM_DATA_DIR || (typeof file.dataDir === 'string' ? file.dataDir : defaults.dataDir)),
		renderConcurrency: Math.max(1, Math.min(4, Number(file.renderConcurrency) || defaults.renderConcurrency)),
		comfyUrl: (process.env.QM_COMFY_URL || (typeof file.comfyUrl === 'string' && file.comfyUrl ? file.comfyUrl : 'http://127.0.0.1:8188')).replace(/\/+$/, ''),
		blenderPort: Number(process.env.QM_BLENDER_PORT) || (typeof file.blenderPort === 'number' ? file.blenderPort : 9876),
		configPath,
	};
	if (!Number.isInteger(cfg.port) || cfg.port <= 0 || cfg.port > 65535) throw new Error(`Invalid port ${cfg.port}`);
	if (!cfg.password) throw new Error('password must not be empty');
	if (cfg.password === DEFAULT_PASSWORD) {
		console.warn(`[quintanar] WARNING: the password is still "${DEFAULT_PASSWORD}". Anyone who can reach this PC can edit. Set "password" in ${configPath}.`);
	}
	fs.mkdirSync(cfg.dataDir, {recursive: true});
	return cfg;
};
