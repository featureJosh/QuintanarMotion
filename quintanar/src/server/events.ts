import type {ServerResponse} from 'node:http';
import type {AnyServerEvent as ServerEvent} from '../shared/types';

type Client = {res: ServerResponse; name: string};

// SSE fan-out per composition. Wire format: unnamed events, `data: <ServerEvent JSON>\n\n`.
export class EventHub {
	private clients = new Map<string, Set<Client>>();
	private heartbeat: NodeJS.Timeout;

	constructor() {
		this.heartbeat = setInterval(() => {
			for (const set of this.clients.values()) {
				for (const c of set) c.res.write(': ping\n\n');
			}
		}, 20000);
		this.heartbeat.unref();
	}

	// Opens the stream, sends `initial` events, then keeps the client until it disconnects.
	open(slug: string, res: ServerResponse, name: string, initial: ServerEvent[]) {
		res.writeHead(200, {
			'Content-Type': 'text/event-stream; charset=utf-8',
			'Cache-Control': 'no-cache, no-transform',
			Connection: 'keep-alive',
			'X-Accel-Buffering': 'no',
		});
		res.flushHeaders();
		res.write('retry: 3000\n\n');
		const client: Client = {res, name};
		let set = this.clients.get(slug);
		if (!set) {
			set = new Set();
			this.clients.set(slug, set);
		}
		set.add(client);
		for (const ev of initial) this.send(client, ev);
		this.broadcast(slug, {type: 'presence', users: this.presence(slug)});
		res.on('close', () => {
			const s = this.clients.get(slug);
			if (!s) return;
			s.delete(client);
			if (s.size === 0) this.clients.delete(slug);
			else this.broadcast(slug, {type: 'presence', users: this.presence(slug)});
		});
	}

	presence(slug: string): string[] {
		const set = this.clients.get(slug);
		if (!set) return [];
		return [...new Set([...set].map((c) => c.name))].sort((a, b) => a.localeCompare(b));
	}

	broadcast(slug: string, ev: ServerEvent) {
		const set = this.clients.get(slug);
		if (!set) return;
		for (const c of set) this.send(c, ev);
	}

	// Ends every stream of a composition (e.g. after delete).
	closeAll(slug: string) {
		const set = this.clients.get(slug);
		if (!set) return;
		this.clients.delete(slug);
		for (const c of set) c.res.end();
	}

	shutdown() {
		clearInterval(this.heartbeat);
		for (const slug of [...this.clients.keys()]) this.closeAll(slug);
	}

	private send(c: Client, ev: ServerEvent) {
		c.res.write(`data: ${JSON.stringify(ev)}\n\n`);
	}
}
