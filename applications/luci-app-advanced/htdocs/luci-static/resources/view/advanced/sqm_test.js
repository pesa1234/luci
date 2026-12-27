'use strict';
'require view';
'require dom';
'require fs';
'require request';
'require rpc';
'require uci';
'require ui';

/* The browser loads the line and measures it. The router (advanced_setup
 * sqm_test) suspends SQM meanwhile and sends the connections of the test out
 * of the chosen interface, whatever this PC uses otherwise.
 *
 * The servers are ones that answer to any page (CORS), and that speak only
 * HTTP/1.1: with HTTP/2 all the requests would share one connection. The
 * first is the one of Cloudflare's own speed test, close to everyone, which
 * refuses many addresses of VPN providers, and too many tests in an hour. The
 * others are public ones of LibreSpeed: the first to answer gets used.
 */
const servers = [
	{
		name: 'Cloudflare',
		host: 'speed.cloudflare.com',
		up: '/__up',
		ping: '/__down?bytes=0',
		down: function(size) { return '/__down?bytes=' + size; }
	}
].concat([
	[ 'Amsterdam', 'ams.speedtest.clouvider.net' ],
	[ 'Atlanta', 'atl.speedtest.clouvider.net' ],
	[ 'Chicago', 'chispeed.sharktech.net' ],
	[ 'Frankfurt', 'fra.speedtest.clouvider.net' ],
	[ 'London', 'lon.speedtest.clouvider.net' ],
	[ 'Los Angeles', 'la.speedtest.clouvider.net' ],
	[ 'New York', 'nyc.speedtest.clouvider.net' ],
	[ 'Prague', 'speedtest.cesnet.cz' ]
].map(function(s) {
	return {
		name: 'LibreSpeed, ' + s[0],
		host: s[1],
		up: '/backend/empty.php?cors=true',
		ping: '/backend/empty.php?cors=true',
		down: function(size) { return '/backend/garbage.php?cors=true&ckSize=' + Math.ceil(size / 1048576); }
	};
}));

/* Browsers open six connections to a host: five carry the load, and one is
 * left for the latency.
 */
const connections = 6;

/* Milliseconds: latency at rest, then for each direction the time left to
 * the connections to speed up, and the time measured.
 */
const idleTime = 3000;
const rampTime = 3000;
const loadTime = 8000;

/* The three parts of a run, on the time axis of the charts. */
const phases = [
	{ key: 'idle', from: 0, ramp: 0, time: idleTime },
	{ key: 'download', from: idleTime, ramp: rampTime, time: rampTime + loadTime },
	{ key: 'upload', from: idleTime + rampTime + loadTime, ramp: rampTime, time: rampTime + loadTime }
];
const totalTime = idleTime + 2 * (rampTime + loadTime);

/* Of the lines in the charts: for a light and for a dark theme. */
const colors = {
	suspend: [ '#f47230', '#e76624' ],
	shape: [ '#257de0', '#338ced' ]
};

/* What a line is good for, roughly: the rise of the latency (ms) and the
 * speeds (Mbit/s) up to which it is good, and up to which it is fair.
 */
const uses = [
	{ title: _('Web browsing'), rise: [ 100, 200 ], download: [ 10, 3 ], upload: [ 1, 0.3 ] },
	{ title: _('Video calls'), rise: [ 50, 150 ], download: [ 4, 1.5 ], upload: [ 4, 1.5 ] },
	{ title: _('Online games'), rise: [ 20, 60 ], download: [ 3, 1 ], upload: [ 1, 0.5 ] },
	{ title: _('4K streaming'), rise: [ 300, 1000 ], download: [ 25, 15 ], upload: [ 0.5, 0.2 ] }
];
const levels = [
	[ '✓', '#0aac23', _('good') ],
	[ '~', '#fbb315', _('fair') ],
	[ '✕', '#dc3c3d', _('poor') ]
];

/* How much of the measured line SQM gets. */
const margin = 0.95;

/* A tunnel's queue stays below the one of the WAN that carries the tunnel:
 * it has to be the one that drops, as it sees the hosts and the connections,
 * where the WAN's queue sees a single encrypted flow.
 */
const tunnelMargin = { download: 0.93, upload: 0.97 };

/* A rise of the latency under load, in ms, not worth caring about. */
const smallRise = 15;

/* The share of dropped packets from which it is worth a word. */
const manyDropped = 0.02;

const callNetworkDevices = rpc.declare({
	object: 'luci-rpc',
	method: 'getNetworkDevices',
	expect: { '': {} }
});

const callInterfaceDump = rpc.declare({
	object: 'network.interface',
	method: 'dump',
	expect: { 'interface': [] }
});

function backend(args) {
	return fs.exec('/etc/init.d/advanced_setup', [ 'sqm_test' ].concat(args)).then(function(res) {
		const text = (res.stdout || '').trim();
		const words = text.split(/\s+/);

		return { text: text || (res.stderr || '').trim(), state: words[0], count: +words[1] || 0, wifi: words[2] == 'wifi' };
	});
}

function sleep(ms, signal) {
	return new Promise(function(resolve, reject) {
		if (signal.aborted)
			return reject(signal.reason);

		const abort = function() {
			window.clearTimeout(timer);
			reject(signal.reason);
		};
		const timer = window.setTimeout(function() {
			signal.removeEventListener('abort', abort);
			resolve();
		}, ms);

		signal.addEventListener('abort', abort, { once: true });
	});
}

/* A request that no cache answers. A server that fails is left out from then
 * on: without CORS in its reply, as in Cloudflare's to a VPN, there is no
 * telling why.
 */
function ask(server, path, signal, options) {
	const url = 'https://' + server.host + path + (path.includes('?') ? '&' : '?') + 'r=' + Math.random();

	return fetch(url, Object.assign({ cache: 'no-store', credentials: 'omit', signal: signal }, options)).then(function(res) {
		if (!res.ok)
			throw new Error(_('the test server (%s) answered with error %d. Start it again to use another one.').format(server.name, res.status));

		return res;
	}).catch(function(err) {
		if (signal.aborted)
			throw err;

		server.failed = true;

		throw (err instanceof TypeError) ? new Error(_('the test server (%s) does not answer. Start it again to use another one.').format(server.name)) : err;
	});
}

function percentile(list, p) {
	const sorted = list.slice().sort(function(a, b) { return a - b; });

	return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : 0;
}

/* Begin the given number of downloads, wait for the server to answer to all,
 * and give them up, which over HTTP/1.1 closes the connections. Fails when the
 * server does not answer, or refuses.
 */
function touch(server, count, signal, timeout) {
	const cancel = new AbortController();
	const stop = function() { cancel.abort(new Error('closed')); };
	const tasks = [];

	signal.addEventListener('abort', stop, { once: true });

	for (let i = 0; i < count; i++)
		tasks.push(ask(server, server.down(10000000), cancel.signal));

	return Promise.race([
		Promise.all(tasks),
		sleep(timeout, signal).then(function() { throw new Error('timeout'); })
	]).finally(function() {
		signal.removeEventListener('abort', stop);
		stop();
	});
}

/* Close the connections the browser keeps open to the server, as they stay on
 * the interface they were opened on: take them all, and give them up.
 */
function closeConnections(server, signal) {
	return touch(server, connections, signal, 5000).catch(function(err) {
		if (signal.aborted)
			throw err;
	});
}

/* The preferred server, or else the quickest to answer of the other ones. */
function findServer(preferred, signal) {
	const cancel = new AbortController();
	const stop = function() { cancel.abort(signal.reason || new Error('found')); };
	const reach = function(server) {
		return (server.failed ? Promise.reject() : touch(server, 1, cancel.signal, 5000)).then(function() { return server; });
	};

	signal.addEventListener('abort', stop, { once: true });

	return reach(preferred).catch(function() {
		return Promise.any(servers.filter(function(s) { return s != preferred; }).map(reach));
	}).catch(function() {
		if (signal.aborted)
			throw signal.reason;

		/* None: whatever stops them now may not last. */
		servers.forEach(function(s) { delete s.failed; });

		return null;
	}).finally(function() {
		signal.removeEventListener('abort', stop);
		stop();
	});
}

/* The time from the request to the first byte of the reply, without the one
 * the server says it took. Connecting and waiting for a free connection are
 * left out, as the browser tells them apart.
 */
function probeLatency(server, signal) {
	const start = performance.now();

	return ask(server, server.ping, signal).then(function(res) {
		const headers = performance.now() - start;
		const timing = res.headers.get('server-timing') || '';
		let busy = 0;

		for (const m of timing.matchAll(/;\s*dur=([0-9.]+)/g))
			busy += +m[1];

		return res.arrayBuffer().then(function() {
			return sleep(0, signal);
		}).then(function() {
			const entry = performance.getEntriesByName(res.url).pop();
			const total = (entry && entry.requestStart > 0 && entry.responseStart > entry.requestStart)
				? entry.responseStart - entry.requestStart : headers;

			performance.clearResourceTimings();

			return Math.max(total - busy, 0);
		});
	});
}

/* Adds samples to the list, as pairs of time and latency. */
function measureLatency(server, until, samples, signal) {
	const next = function() {
		const start = performance.now();

		if (start >= until)
			return;

		return probeLatency(server, signal).then(function(ms) {
			samples.push([ start, ms ]);

			return sleep(100, signal).then(next);
		});
	};

	return Promise.resolve(next());
}

/* One connection that downloads, over and over, until the signal. */
function download(load, signal) {
	let size = 1000000;

	const next = function() {
		const start = performance.now();

		return ask(load.server, load.server.down(size), signal).then(function(res) {
			const reader = res.body.getReader();

			const read = function() {
				return reader.read().then(function(part) {
					if (part.done)
						return;

					load.bytes += part.value.length;

					return read();
				});
			};

			return read();
		}).then(function() {
			if (performance.now() - start < 1000)
				size = Math.min(size * 4, 50000000);

			return next();
		});
	};

	return next();
}

/* One connection that uploads, over and over, until the signal. The load is
 * complete once each connection has finished a piece after load.end: the ones
 * that finish first go on, or the last ones would get faster. What counts is what the server has replied
 * to: the router's counters have what is sent again, and what still waits in
 * the modem, too.
 */
function upload(load, signal, index) {
	let size = 256 * 1024;

	const next = function() {
		const start = performance.now();

		return ask(load.server, load.server.up, signal, { method: 'POST', body: load.data.slice(0, size) }).then(function(res) {
			return res.arrayBuffer();
		}).then(function() {
			const end = performance.now();

			load.pieces.push([ start, end, size, index ]);

			if (end >= load.end && load.late.add(index).size == connections - 1)
				load.complete();

			/* Long ones, as each waits for the reply in the end. */
			if (end - start < 1500)
				size = Math.min(size * 2, load.data.size);
			else if (end - start > 5000)
				size = Math.max(size / 2, 64 * 1024);

			return next();
		});
	};

	return next();
}

/* The upload over time, as samples: a browser does not tell how much of a
 * piece has left, so each counts evenly over the time it took, and the ones
 * under way are taken to go like the last of their connection.
 */
function uploadSamples(pieces, from, to) {
	const samples = [];

	for (let time = from; time <= to; time += 250) {
		let rate = 0;

		for (let i = 0; i < connections - 1; i++) {
			const own = pieces.filter(function(p) { return p[3] == i; });
			const piece = own.filter(function(p) { return p[1] >= time; })[0] || own[own.length - 1];

			if (piece)
				rate += piece[2] * 8 / (piece[1] - piece[0]);
		}

		samples.push([ time, rate ]);
	}

	return samples;
}

function svg(tag, attrs, text) {
	const node = document.createElementNS('http://www.w3.org/2000/svg', tag);

	for (const name in attrs)
		node.setAttribute(name, attrs[name]);

	if (text != null)
		node.textContent = text;

	return node;
}

/* A round step that needs four lines at most to get to the given value. */
function axisStep(most) {
	const unit = Math.pow(10, Math.floor(Math.log10(most / 4)));

	return [ 1, 2, 5, 10 ].map(function(n) { return n * unit; }).filter(function(s) { return s * 4 >= most; })[0];
}

/* The usual grades of bufferbloat, from the rise of the latency in ms. */
function grade(rise) {
	return [ [ 5, 'A+' ], [ 30, 'A' ], [ 60, 'B' ], [ 200, 'C' ], [ 400, 'D' ], [ Infinity, 'F' ] ].filter(function(g) {
		return rise < g[0];
	})[0][1];
}

function isEthernet(device) {
	return !!(device && device.flags && device.flags.broadcast);
}

function isTunnel(name, device) {
	return !!name.match(/^(tap|l2tp-|pptp-|sstp-|vpn-)/) ||
		!!(device && device.flags && !device.flags.broadcast && device.devtype != 'ppp');
}

/* The rate CAKE sees for the given rate of data: with a link layer set it
 * counts the IP packet and the overhead, in cells on ATM, and without it the
 * packet as the interface has it.
 */
function lineRate(rate, queue, device) {
	const mtu = (device && device.mtu) || 1500;
	let size = mtu;

	if (queue.linklayer && queue.linklayer != 'none')
		size += +queue.overhead || 0;
	else if (isEthernet(device))
		size += 14;

	if ((queue.linklayer || '').match(/atm|adsl/))
		size = Math.ceil(size / 48) * 53;

	/* TLS, and TCP over IPv4 with timestamps. */
	return rate * 1.002 * size / (mtu - 52);
}

function hasRoute(iface, mask) {
	return (iface.route || []).some(function(r) { return r.target == '0.0.0.0' && r.mask <= mask; });
}

return view.extend({
	handleSaveApply: null,
	handleSave: null,
	handleReset: null,

	load: function() {
		return Promise.all([
			uci.load('sqm'),
			L.resolveDefault(uci.load('firewall'), null),
			L.resolveDefault(callInterfaceDump(), []),
			L.resolveDefault(callNetworkDevices(), {}),
			L.resolveDefault(request.get(L.url('admin/advanced/sqm_test_client')).then(function(res) { return res.json(); }), {})
		]);
	},

	/* The SQM queue on an interface, or undefined. */
	queue: function(name) {
		return uci.sections('sqm', 'queue').filter(function(s) { return s.interface == name; })[0];
	},

	/* How packets leave from a queue's interface: the device, which is
	 * another one for a queue on eth1 with PPPoE over it, and the gateways as
	 * advanced_setup wants them. Null when there is no way out.
	 */
	findExit: function(name) {
		const devices = this.devices;
		const over = this.interfaces.filter(function(i) {
			return i.up && i.l3_device && (i.l3_device == name || i.device == name);
		}).sort(function(a, b) {
			return (hasRoute(b, 0) - hasRoute(a, 0)) || ((b.l3_device == name) - (a.l3_device == name));
		})[0];
		const device = over ? over.l3_device : name;
		const routes = [], addresses = [];

		if (!devices[device] || !devices[device].up)
			return null;

		/* wan and wan6 share the device. */
		this.interfaces.forEach(function(i) {
			if (!i.up || i.l3_device != device)
				return;

			routes.push.apply(routes, (i.route || []).concat((i.inactive || {}).route || []));
			addresses.push.apply(addresses, i['ipv6-address'] || []);
		});

		const gateway = function(any) {
			return (routes.filter(function(r) { return r.target == any && r.mask == 0 && r.nexthop && r.nexthop != any; })[0] || {}).nexthop;
		};

		if (isEthernet(devices[device]))
			return gateway('0.0.0.0') ? { device: device, gateway4: gateway('0.0.0.0'), gateway6: gateway('::') || '-' } : null;

		return { device: device, gateway4: 'dev', gateway6: (gateway('::') || addresses.length) ? 'dev' : '-' };
	},

	/* The interfaces to choose from: the ones of the queues, and the ones to
	 * the Internet without a queue, which gets added with the values. Not
	 * pppoe-wan when the queue on the eth1 below it is on, as two of them
	 * would shape the same packets.
	 */
	findTargets: function() {
		const self = this;
		const names = uci.sections('sqm', 'queue').map(function(s) { return s.interface; }).filter(function(n) { return n; });

		this.interfaces.forEach(function(i) {
			const below = (i.device != i.l3_device) ? self.queue(i.device) : null;

			if (i.up && i.l3_device && !(below && below.enabled == '1') &&
			    (hasRoute(i, 0) || (hasRoute(i, 1) && isTunnel(i.l3_device, self.devices[i.l3_device]))))
				names.push(i.l3_device);
		});

		return names.filter(function(n, i) { return names.indexOf(n) == i; });
	},

	setStatus: function(text) {
		dom.content(this.statusNode, text);
	},

	setRunning: function(running) {
		this.startButton.disabled = running;
		this.checkButton.disabled = running || (this.queue(this.targetSelect.value) || {}).enabled != '1';
		this.targetSelect.disabled = running;
		this.stopButton.style.display = running ? '' : 'none';

		this.valuesNode.querySelectorAll('button, input').forEach(function(node) {
			node.disabled = running;
		});
	},

	/* Load the line in one direction and measure it, together with the
	 * latency. The rate is in kbit/s, as SQM wants it. The trace gets the
	 * samples for the charts.
	 */
	runDirection: function(server, direction, trace, signal) {
		const self = this;
		const down = (direction == 'download');
		const load = { server: server, bytes: 0, pieces: [], late: new Set(), data: null, end: trace.start + rampTime + loadTime };
		const cancel = new AbortController();
		const stop = function() { cancel.abort(signal.reason || new Error('done')); };
		const marks = [ [ trace.start, 0 ] ];
		const tasks = [];
		let received, passed, before, begin;

		signal.addEventListener('abort', stop, { once: true });

		const complete = new Promise(function(resolve) { load.complete = resolve; });

		if (!down)
			load.data = new Blob([ new Uint8Array(16 * 1024 * 1024) ]);

		for (let i = 0; i < connections - 1; i++)
			tasks.push((down ? download : upload)(load, cancel.signal, i));

		trace.sample = function(now) {
			if (!down) {
				trace.speed = uploadSamples(load.pieces, trace.start, Math.min(now, load.end));

				return;
			}

			/* Over the last second. */
			while (marks.length > 1 && now - marks[0][0] > 1000)
				marks.shift();

			trace.speed.push([ now, (load.bytes - marks[0][1]) * 8 / Math.max(now - marks[0][0], 1) ]);
			marks.push([ now, load.bytes ]);
		};

		const latency = measureLatency(server, load.end, trace.latency, cancel.signal);

		/* A connection that fails ends the test, one that is told to does not. */
		const failed = new Promise(function(resolve, reject) {
			tasks.concat(latency).forEach(function(task) {
				task.catch(function(err) {
					if (!cancel.signal.aborted)
						reject(err);
				});
			});
		});

		const measured = sleep(rampTime, cancel.signal).then(function() {
			return down ? Promise.all([ self.receivedBytes(), self.queuePackets() ]) : [];
		}).then(function(counters) {
			received = counters[0];
			passed = counters[1];
			before = load.bytes;
			begin = performance.now();

			return latency;
		}).then(function() {
			const end = performance.now();
			const rate = (load.bytes - before) * 8 / (end - begin);
			const res = {
				latency: trace.latency.filter(function(s) { return s[0] >= begin; }).map(function(s) { return s[1]; })
			};

			if (down)
				return Promise.all([ self.receivedBytes(), self.queuePackets() ]).then(function(counters) {
					const dropped = self.droppedShare(passed, counters[1]);

					return Object.assign(res, {
						rate: rate,
						dropped: dropped,
						arrived: rate / (1 - (dropped || 0)),
						others: self.othersRate(received, counters[0], rate, dropped)
					});
				});

			/* The last pieces began before the end: they count in part. */
			return Promise.race([ complete, sleep(8000, cancel.signal) ]).then(function() {
				let bytes = 0;

				load.pieces.forEach(function(piece) {
					const time = Math.min(piece[1], end) - Math.max(piece[0], begin);

					if (time > 0)
						bytes += piece[2] * time / (piece[1] - piece[0]);
				});

				trace.sample(end);

				return Object.assign(res, { rate: bytes * 8 / (end - begin) });
			});
		});

		return Promise.race([ measured, failed ]).finally(function() {
			signal.removeEventListener('abort', stop);
			stop();
		});
	},

	/* The bytes received so far from the line, by the device that counts the
	 * offloaded connections too: the port, and not the PPPoE over it.
	 */
	receivedBytes: function() {
		const self = this;

		return callNetworkDevices().then(function(devices) {
			const exit = self.target.exit.device;
			const tunnel = isTunnel(exit, devices[exit]);
			const below = tunnel ? self.wan : (self.interfaces.filter(function(i) { return i.up && i.l3_device == exit && i.device != exit; })[0] || {});
			const port = devices[below.device] || devices[exit];

			return { time: performance.now(), bytes: port.stats.rx_bytes, tunnel: tunnel, mtu: devices[exit].mtu || 1500 };
		});
	},

	/* How many packets SQM has let through and dropped so far in the download
	 * of the interface, or null when it does not shape it.
	 */
	queuePackets: function() {
		return backend([ 'queue', this.target.name ]).then(function(res) {
			const counts = res.text.match(/^(\d+) (\d+)$/);

			return counts ? { sent: +counts[1], dropped: +counts[2] } : null;
		}).catch(function() { return null; });
	},

	/* The part of the packets that SQM has dropped in between, or null. */
	droppedShare: function(before, after) {
		if (!before || !after)
			return null;

		const sent = after.sent - before.sent, dropped = after.dropped - before.dropped;

		return (sent > 0 && dropped >= 0) ? dropped / (sent + dropped) : null;
	},

	/* What other devices, or other programs, have downloaded meanwhile, in
	 * kbit/s of data like the given rate of this browser. On the port each
	 * packet has the Ethernet and PPPoE headers, and the ones of the tunnel,
	 * and the ones that SQM drops afterwards are counted.
	 */
	othersRate: function(before, after, rate, dropped) {
		const size = (after.mtu + 22 + (after.tunnel ? 80 : 0)) / (after.mtu - 52);
		const port = (after.bytes - before.bytes) * 8 / (after.time - before.time) / size;

		return Math.max(port * (1 - (dropped || 0)) - rate, 0);
	},

	/* A whole run: at rest, download, upload, drawn as it goes. */
	runLine: function(server, mode, label, signal) {
		const self = this;
		const runs = this.runs[this.target.name] = this.runs[this.target.name] || {};
		const run = { server: server, mode: mode, trace: {} };
		const previous = runs[mode];

		const begin = function(key, text) {
			run.phase = key;
			run.trace[key] = { start: performance.now(), latency: [], speed: [] };
			self.setStatus(text.format(label));

			return run.trace[key];
		};

		const timer = window.setInterval(function() {
			const trace = run.trace[run.phase];

			if (trace.sample && !run[run.phase] && performance.now() < trace.start + rampTime + loadTime + 250)
				trace.sample(performance.now());

			self.renderRun();
		}, 250);

		runs[mode] = this.shown = run;

		const idle = begin('idle', _('%s: latency at rest…'));

		return measureLatency(server, idle.start + idleTime, idle.latency, signal).then(function() {
			run.idle = idle.latency.map(function(s) { return s[1]; });

			return self.runDirection(server, 'download', begin('download', _('%s: download…')), signal);
		}).then(function(down) {
			run.download = down;

			return self.runDirection(server, 'upload', begin('upload', _('%s: upload…')), signal);
		}).then(function(up) {
			run.upload = up;

			return run;
		}).catch(function(err) {
			runs[mode] = previous;
			self.shown = previous || runs[mode == 'suspend' ? 'shape' : 'suspend'];

			throw err;
		}).finally(function() {
			window.clearInterval(timer);
			delete run.phase;
			self.renderRun();
		});
	},

	/* A server that new connections reach out of the chosen interface, which
	 * the router tells from how many it has counted there.
	 */
	reachServer: function(signal) {
		const self = this;
		const device = this.target.exit.device;
		let server, count;

		return findServer(this.target.server || servers[0], signal).then(function(found) {
			if (!found)
				throw new Error(_('no test server answers from %s. Check that the firewall lets the LAN out of it, and that no ad blocker stops %s.').format(device, servers[0].host));

			self.target.server = server = found;

			return backend([ 'keep' ]);
		}).then(function(res) {
			count = res.count;

			return closeConnections(server, signal);
		}).then(function() {
			return sleep(1000, signal);
		}).then(function() {
			/* Refused in the meantime: there are others. */
			return server.failed ? null : probeLatency(server, signal);
		}).then(function(ms) {
			if (ms == null)
				return self.reachServer(signal);

			return backend([ 'keep' ]).then(function(res) {
				if (res.count <= count && res.state != 'gone')
					throw new Error(_('its connections do not leave from %s. This PC has to reach the Internet through this router, without a VPN or a proxy of its own.').format(device));

				return server;
			});
		});
	},

	/* Have the router prepare the line, run, and have it undo all. */
	session: function(mode, label, signal) {
		const self = this;
		const exit = this.target.exit;
		let timer, wifi, server;

		return backend([ 'start', mode, this.client, exit.device, exit.gateway4, exit.gateway6 ].concat(servers.map(function(s) { return s.host; }))).then(function(res) {
			if (res.state != 'suspended' && res.state != 'active')
				throw new Error(res.text || _('the router did not start it.'));

			wifi = res.wifi;
			timer = window.setInterval(function() {
				backend([ 'keep' ]).then(function(res) {
					if (res.state == 'gone')
						self.cancel.abort(new Error(_('the router ended it, as it lasted too long.')));
					else if (mode == 'suspend' && res.state == 'active')
						self.cancel.abort(new Error(_('something started SQM again meanwhile.')));
				}).catch(function() {});
			}, 4000);

			return self.reachServer(signal);
		}).then(function(found) {
			server = found;

			return self.runLine(server, mode, label, signal);
		}).then(function(run) {
			run.wifi = wifi;

			return run;
		}).finally(function() {
			window.clearInterval(timer);

			/* The connections left would lose their way: close them before. */
			return (server ? closeConnections(server, new AbortController().signal) : Promise.resolve()).then(function() {
				return backend([ 'stop' ]);
			}).catch(function() {});
		});
	},

	/* Whether others took a share of the line that counts. */
	busy: function(run) {
		return run.download.others > run.download.rate * 0.1;
	},

	/* The rise of the median latency under load, in ms. */
	rise: function(run, direction) {
		return Math.max(percentile(run[direction].latency, 0.5) - percentile(run.idle, 0.5), 0);
	},

	/* The worst of the two directions. */
	worstRise: function(run) {
		return Math.max(this.rise(run, 'download'), this.rise(run, 'upload'));
	},

	/* An index of levels. */
	useLevel: function(use, run) {
		const level = function(ok, fair) { return ok ? 0 : (fair ? 1 : 2); };
		const rise = this.worstRise(run), down = run.download.rate / 1000, up = run.upload.rate / 1000;

		return Math.max(
			level(rise < use.rise[0], rise < use.rise[1]),
			level(down >= use.download[0], down >= use.download[1]),
			level(up >= use.upload[0], up >= use.upload[1]));
	},

	/* A ring that fills up as the run goes, around what it is measuring, and
	 * then around the grade.
	 */
	renderRing: function(run, other, now) {
		const size = 170, radius = 76, length = 2 * Math.PI * radius;
		const root = svg('svg', { width: size, height: size, style: 'display:block;margin:0 auto' });
		const ring = { cx: size / 2, cy: size / 2, r: radius, fill: 'none', 'stroke-width': 8 };
		const text = function(y, px, content, attrs) {
			root.appendChild(svg('text', Object.assign({ x: size / 2, y: y, 'text-anchor': 'middle', 'font-size': px, fill: 'currentColor' }, attrs), content));
		};
		const phase = phases.filter(function(p) { return p.key == run.phase; })[0];
		const done = phase ? (phase.from + Math.min(performance.now() - run.trace[run.phase].start, phase.time)) / totalTime : 1;

		root.appendChild(svg('circle', Object.assign({ stroke: 'currentColor', 'stroke-opacity': 0.15 }, ring)));
		root.appendChild(svg('circle', Object.assign({
			stroke: colors[run.mode][this.isDark() ? 1 : 0], 'stroke-dasharray': length * done + ' ' + length,
			transform: 'rotate(-90 ' + size / 2 + ' ' + size / 2 + ')'
		}, ring)));

		if (phase) {
			text(58, 13, { idle: _('Latency at rest'), download: _('Download'), upload: _('Upload') }[run.phase], { 'fill-opacity': 0.75 });
			text(98, 34, now[0], { 'font-weight': 600 });
			text(120, 13, now[1], { 'fill-opacity': 0.75 });
		}
		else {
			text(48, 13, _('Bufferbloat'), { 'fill-opacity': 0.75 });
			text(104, 54, grade(this.worstRise(run)), { 'font-weight': 600 });
			text(128, 12, run.mode == 'suspend' ? _('without SQM') : _('with SQM'), { 'fill-opacity': 0.75 });
		}

		dom.content(this.ringNode, [ root, E('div', { 'style': 'text-align:center;font-size:12px;opacity:.75;min-height:1.5em;margin-top:.3em' },
			other ? (run.mode == 'suspend' ? _('%s with SQM') : _('%s without SQM')).format(grade(this.worstRise(other))) : '') ]);
	},

	renderUses: function(run, other) {
		const self = this;

		if (run.phase)
			return dom.content(this.usesNode, '');

		dom.content(this.usesNode, uses.map(function(use) {
			const now = self.useLevel(use, run), then = other ? self.useLevel(use, other) : now;

			return E('span', { 'style': 'white-space:nowrap;margin-right:1.6em;line-height:2' }, [
				E('span', {
					'style': 'display:inline-block;width:18px;height:18px;line-height:18px;border-radius:50%;text-align:center;font-size:11px;font-weight:bold;margin-right:.5em;color:'
						+ (now == 1 ? '#191919' : '#ffffff') + ';background:' + levels[now][1]
				}, levels[now][0]),
				use.title + ': ', E('strong', levels[now][2]),
				then != now ? E('small', { 'style': 'opacity:.75' }, ' (' + (run.mode == 'suspend' ? _('%s with SQM') : _('%s without SQM')).format(levels[then][2]) + ')') : ''
			]);
		}));
	},

	/* One of the figures over the charts. */
	renderTile: function(title, value, unit, note, active) {
		return E('div', {
			'style': 'flex:1 1 150px;padding:.6em .9em;border-radius:4px;border:1px solid rgba(128,128,128,%s)'.format(active ? '.9' : '.35')
		}, [
			E('div', title),
			E('div', { 'style': 'font-size:26px;line-height:1.4;white-space:nowrap' }, [
				E('strong', { 'style': 'font-weight:600' }, value), ' ', E('small', { 'style': 'font-size:13px' }, unit)
			]),
			E('div', { 'style': 'font-size:12px;opacity:.75;min-height:1.5em' }, note)
		]);
	},

	/* The run under way, or the last one, next to the one of the other kind. */
	renderRun: function() {
		const self = this;
		const run = this.shown;

		if (!run) {
			this.runNode.style.display = 'none';

			return;
		}

		const runs = this.runs[this.target.name];
		const other = runs[run.mode == 'suspend' ? 'shape' : 'suspend'];
		const last = function(list) { return list.length ? list[list.length - 1][1] : null; };
		const text = function(value, digits) { return (value == null) ? '–' : value.toFixed(digits); };
		const compared = (run.mode == 'suspend') ? _('%s with SQM') : _('%s without SQM');

		const speed = function(direction, title) {
			const rate = run[direction] ? run[direction].rate : (run.phase == direction ? last(run.trace[direction].speed) : null);
			const notes = other ? [ compared.format('%.1f'.format(other[direction].rate / 1000)) ] : [];

			if (run[direction] && run[direction].dropped != null)
				notes.push(_('%.1f on the line, SQM dropped %.1f%%').format(run[direction].arrived / 1000, run[direction].dropped * 100));

			return self.renderTile(title, text(rate == null ? null : rate / 1000, 1), 'Mbit/s',
				notes.map(function(n) { return E('div', n); }), run.phase == direction);
		};

		const rises = [ 'download', 'upload' ].filter(function(d) { return run[d]; }).map(function(d) { return self.rise(run, d); });

		/* Of the last samples, while it goes. */
		if (run.phase && run.phase != 'idle' && !run[run.phase]) {
			const recent = run.trace[run.phase].latency.slice(-5).map(function(s) { return s[1]; });

			rises.push(Math.max(percentile(recent, 0.5) - percentile(run.idle, 0.5), 0));
		}

		const rise = rises.length ? Math.max.apply(null, rises) : null;
		const idle = run.idle ? percentile(run.idle, 0.5) : last(run.trace.idle.latency);
		const live = (run.phase && run.phase != 'idle') ? (run[run.phase] ? run[run.phase].rate : last(run.trace[run.phase].speed)) : null;

		this.renderRing(run, other, run.phase == 'idle' ? [ text(idle, 0), 'ms' ] : [ text(live == null ? null : live / 1000, 1), 'Mbit/s' ]);
		this.renderUses(run, other);

		dom.content(this.tilesNode, [
			speed('download', _('Download')),
			speed('upload', _('Upload')),
			this.renderTile(_('Latency at rest'), text(idle, 0), 'ms', other ? compared.format('%d ms'.format(Math.round(percentile(other.idle, 0.5)))) : '', run.phase == 'idle'),
			this.renderTile(_('Added when the line is busy'), rise == null ? '–' : '+' + rise.toFixed(0), 'ms',
				other ? compared.format('+%d ms'.format(Math.round(this.worstRise(other)))) : '', false)
		]);

		this.runNode.style.display = '';
		this.renderCharts();
	},

	/* Whatever the theme: from its text, light on a dark page. */
	isDark: function() {
		const rgb = (window.getComputedStyle(this.runNode).color.match(/[0-9.]+/g) || []).map(Number);

		return (rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) / 1000 > 128;
	},

	renderCharts: function() {
		const self = this;
		const run = this.shown;

		if (!run || !this.speedNode.clientWidth)
			return;

		const runs = this.runs[this.target.name];
		const lines = [ 'suspend', 'shape' ].filter(function(mode) { return runs[mode]; }).map(function(mode) {
			return {
				run: runs[mode],
				name: (mode == 'suspend') ? _('Without SQM') : _('With SQM'),
				color: colors[mode][self.isDark() ? 1 : 0]
			};
		});

		dom.content(this.legendNode, lines.map(function(line) {
			return E('span', { 'style': 'margin-right:1.5em;white-space:nowrap' }, [
				E('span', { 'style': 'display:inline-block;width:18px;height:3px;margin-right:.5em;vertical-align:middle;background:' + line.color }),
				line.name
			]);
		}));

		this.renderChart(this.speedNode, lines, 'speed', 0.001, 5, 'Mbit/s');
		this.renderChart(this.latencyNode, lines, 'latency', 1, 40, 'ms');
	},

	renderChart: function(node, lines, kind, scale, least, unit) {
		const self = this;
		const width = node.clientWidth, height = 180;
		const left = 40, right = 6, top = 20, bottom = 20;
		const root = svg('svg', { width: width, height: height, style: 'display:block' });
		const add = function(tag, attrs, text) { root.appendChild(svg(tag, attrs, text)); };
		const muted = { 'font-size': 11, 'fill': 'currentColor', 'fill-opacity': 0.7 };
		let most = least;

		/* Each line as a list of points, in ms and in the unit, per phase. */
		const points = lines.map(function(line) {
			return phases.map(function(phase) {
				const trace = line.run.trace[phase.key];

				return (trace ? trace[kind] : []).map(function(s) {
					most = Math.max(most, s[1] * scale);

					return [ phase.from + Math.min(s[0] - trace.start, phase.time), s[1] * scale ];
				});
			});
		});

		const step = axisStep(most);
		const limit = Math.ceil(most / step) * step;
		const x = function(ms) { return left + (width - left - right) * ms / totalTime; };
		const y = function(value) { return height - bottom - (height - top - bottom) * value / limit; };

		/* The seconds that do not count, the phases and the axes. */
		phases.forEach(function(phase) {
			const active = (self.shown.phase == phase.key);

			if (phase.ramp)
				add('rect', { x: x(phase.from), y: top, width: x(phase.ramp) - left, height: height - top - bottom, fill: 'currentColor', 'fill-opacity': 0.05 });

			if (phase.from)
				add('line', { x1: x(phase.from), x2: x(phase.from), y1: 4, y2: height - bottom, stroke: 'currentColor', 'stroke-opacity': 0.3 });

			if (x(phase.time) - left > 55)
				add('text', Object.assign({}, muted, { x: x(phase.from) + 5, y: 13, 'fill-opacity': active ? 1 : 0.7, 'font-weight': active ? 'bold' : 'normal' }),
					{ idle: _('At rest'), download: _('Download'), upload: _('Upload') }[phase.key]);
		});

		for (let i = 0; i * step <= limit * 1.001; i++) {
			const at = Math.round(y(i * step)) + 0.5;

			add('line', { x1: left, x2: width - right, y1: at, y2: at, stroke: 'currentColor', 'stroke-opacity': i ? 0.12 : 0.4 });
			add('text', Object.assign({}, muted, { x: left - 6, y: at + 4, 'text-anchor': 'end' }), String(+(i * step).toPrecision(3)));
		}

		for (let s = 0; s <= totalTime / 1000; s += 5)
			add('text', Object.assign({}, muted, { x: x(s * 1000), y: height - 5, 'text-anchor': s ? (s * 1000 < totalTime ? 'middle' : 'end') : 'start' }), s + ' s');

		lines.forEach(function(line, i) {
			points[i].forEach(function(list) {
				if (!list.length)
					return;

				const path = list.map(function(p, n) { return (n ? 'L' : 'M') + x(p[0]).toFixed(1) + ' ' + y(p[1]).toFixed(1); }).join('');

				if (kind == 'speed')
					add('path', { d: path + 'L' + x(list[list.length - 1][0]).toFixed(1) + ' ' + y(0) + 'L' + x(list[0][0]).toFixed(1) + ' ' + y(0) + 'Z', fill: line.color, 'fill-opacity': 0.1 });

				add('path', { d: path, fill: 'none', stroke: line.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' });
			});
		});

		node.replaceChildren(root);

		if (this.hover == null)
			return;

		/* The values under the pointer, in both charts. */
		const rows = [];

		lines.forEach(function(line, i) {
			const near = [].concat.apply([], points[i]).sort(function(a, b) {
				return Math.abs(a[0] - self.hover) - Math.abs(b[0] - self.hover);
			})[0];

			if (!near || Math.abs(near[0] - self.hover) > 700)
				return;

			add('circle', { cx: x(near[0]), cy: y(near[1]), r: 4, fill: line.color });
			rows.push(E('div', { 'style': 'white-space:nowrap' }, [
				E('span', { 'style': 'display:inline-block;width:12px;height:3px;margin-right:.5em;vertical-align:middle;background:' + line.color }),
				E('strong', '%s %s'.format(near[1].toFixed(kind == 'speed' ? 1 : 0), unit)), ' ', line.name
			]));
		});

		add('line', { x1: x(this.hover), x2: x(this.hover), y1: top, y2: height - bottom, stroke: 'currentColor', 'stroke-opacity': 0.5 });

		if (rows.length)
			node.appendChild(E('div', {
				'style': 'position:absolute;top:%dpx;%s:%dpx;pointer-events:none;padding:.3em .6em;font-size:12px;border-radius:4px;border:1px solid rgba(128,128,128,.5);background:%s'.format(
					top + 4, this.hover > totalTime / 2 ? 'right' : 'left',
					Math.round(this.hover > totalTime / 2 ? width - x(this.hover) + 10 : x(this.hover) + 10), this.isDark() ? '#191919' : '#ffffff')
			}, rows));
	},

	/* A chart with its title, that follows the pointer. */
	chartNode: function(title, key) {
		const self = this;
		const node = this[key] = E('div', { 'style': 'position:relative' });

		node.addEventListener('pointermove', function(ev) {
			const box = node.getBoundingClientRect();
			const at = (ev.clientX - box.left - 40) / (box.width - 46) * totalTime;

			self.hover = (at >= 0 && at <= totalTime) ? at : null;
			self.renderCharts();
		});
		node.addEventListener('pointerleave', function() {
			self.hover = null;
			self.renderCharts();
		});

		return E('div', { 'style': 'margin-top:1em' }, [ E('strong', title), node ]);
	},

	addResult: function(label, run) {
		const name = this.target.name;

		this.results = this.results.filter(function(r) { return r.name != name || r.label != label; });
		this.results.push({ name: name, label: label, run: run });
	},

	renderResults: function(run) {
		const latency = function(samples) {
			return samples.length ? '%d ms'.format(Math.round(percentile(samples, 0.5))) : '-';
		};
		const rate = function(res) { return '%.1f Mbit/s'.format(res.rate / 1000); };
		const titles = [ _('Interface'), '', _('Test server'), _('Download'), _('Dropped by SQM'), _('Upload'), _('Latency at rest'), _('During the download'), _('During the upload') ];
		const warnings = [];

		if (run.wifi)
			warnings.push(_('This device is on the Wi-Fi of the router: the result may be the speed of the Wi-Fi, not of the line. Run the test again from a PC connected by cable to a LAN port.'));

		if (this.busy(run))
			warnings.push(_('Something else was downloading at about %.1f Mbit/s during the test: another device, or another program of this PC. It is better to run it again with the line at rest.').format(run.download.others / 1000));

		dom.content(this.resultsNode, [
			E('h3', _('Results')),
			E('table', { 'class': 'table' }, [
				E('tr', { 'class': 'tr table-titles' }, titles.map(function(t) {
					return E('th', { 'class': 'th' }, t);
				}))
			].concat(this.results.map(function(r) {
				return E('tr', { 'class': 'tr' }, [
					r.name, r.label, r.run.server.name, rate(r.run.download),
					r.run.download.dropped == null ? '-' : '%.1f%%'.format(r.run.download.dropped * 100), rate(r.run.upload),
					latency(r.run.idle), latency(r.run.download.latency), latency(r.run.upload.latency)
				].map(function(t, i) {
					return E('td', { 'class': 'td', 'data-title': titles[i] || null }, t);
				}));
			}))),
			E('p', _('The speeds are of the data the browser received and the server confirmed. The latency is the median, from this PC to the test server.'))
		]);

		dom.content(this.warningsNode, warnings.map(function(w) {
			return E('div', { 'class': 'alert-message warning' }, w);
		}));
	},

	renderValues: function(note, values) {
		const queue = this.queue(this.target.name);
		const now = queue ? '%s / %s kbit/s'.format(queue.download || '-', queue.upload || '-') : '';
		const row = function(title, input) {
			return E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, title),
				E('div', { 'class': 'cbi-value-field' }, input)
			]);
		};

		this.downloadInput = E('input', { 'type': 'number', 'min': 100, 'class': 'cbi-input-text', 'value': values.download });
		this.uploadInput = E('input', { 'type': 'number', 'min': 100, 'class': 'cbi-input-text', 'value': values.upload });

		dom.content(this.valuesNode, [
			E('h3', _('SQM on %s').format(this.target.name)),
			E('p', note),
			E('p', !queue ? _('It has no queue yet: saving adds one.')
				: (queue.enabled == '1' ? _('In use now: %s.').format(now) : _('Its queue is off now, set to %s.').format(now))),
			row(_('Download (kbit/s)'), this.downloadInput),
			row(_('Upload (kbit/s)'), this.uploadInput),
			E('div', { 'class': 'right' }, [
				this.previous ? E('button', {
					'class': 'btn cbi-button cbi-button-reset',
					'click': ui.createHandlerFn(this, 'handleRestore')
				}, _('Restore the previous values')) : '',
				' ',
				E('button', {
					'class': 'btn cbi-button cbi-button-apply',
					'click': ui.createHandlerFn(this, 'handleApply')
				}, _('Save these values and test them'))
			])
		]);
	},

	/* Run something with the Stop button on, and leave the page ready. */
	guarded: function(run) {
		const self = this;

		this.cancel = new AbortController();
		this.setRunning(true);

		return run(this.cancel.signal).catch(function(err) {
			if (err && err.stopped)
				return;

			ui.addNotification(null, E('p', _('The test failed: %s').format((err && err.message) || err)), 'error');
		}).finally(function() {
			self.setStatus('');
			self.setRunning(false);
		});
	},

	/* Measure the line without SQM, or test the values SQM has now. */
	handleStart: function(mode) {
		const self = this;
		const name = this.targetSelect.value;
		const queue = this.queue(name);
		const label = (mode == 'suspend') ? _('Without SQM') : _('With SQM at %s / %s').format(queue.download, queue.upload);

		if (!this.target || this.target.name != name) {
			/* A server may refuse a VPN, and not the WAN. */
			servers.forEach(function(s) { delete s.failed; });

			this.target = { name: name };
			this.previous = null;
			this.shown = null;
			this.renderRun();
		}

		this.target.exit = this.findExit(name);
		dom.content(this.valuesNode, '');
		dom.content(this.warningsNode, '');

		return this.guarded(function(signal) {
			if (!self.client)
				return Promise.reject(new Error(_('the router did not tell the address of this browser. Log out of LuCI and in again, and reload the page.')));

			if (self.client.match(/^(::ffff:)?127\.|^::1$/))
				return Promise.reject(new Error(_('open this page from the LAN, at the address of the router, and not through a tunnel or a proxy.')));

			if (!self.target.exit)
				return Promise.reject(new Error(_('%s is down, or has no gateway to the Internet.').format(name)));

			self.setStatus(mode == 'suspend' ? _('Suspending SQM…') : _('Looking for a test server…'));

			return self.session(mode, label, signal).then(function(run) {
				self.addResult(label, run);
				self.renderResults(run);

				if (mode == 'suspend')
					self.propose(run);
				else
					self.judge(run, queue, '');
			});
		});
	},

	/* What a run with SQM on says about its values. */
	judge: function(run, values, note) {
		const self = this;
		const next = { download: values.download, upload: values.upload };
		const measured = (this.runs[this.target.name] || {}).suspend;
		const lower = [], higher = [];

		[ 'download', 'upload' ].forEach(function(direction) {
			const title = (direction == 'download') ? _('download') : _('upload');
			const line = measured ? self.findValues(measured).values[direction] : 0;

			if (self.rise(run, direction) >= 2 * smallRise) {
				lower.push(title);
				next[direction] = Math.min(Math.floor(values[direction] * 0.95 / 100) * 100, line || Infinity);
			}
			else if (values[direction] < line * 0.85) {
				higher.push(title);
				next[direction] = line;
			}
		});

		note += lower.length
			? _('With these values the latency still rises (%s). A lower value is ready below: save it to test it.').format(lower.join(', '))
			: _('With these values SQM keeps the latency low.');

		if (higher.length)
			note += ' ' + _('The line can give more, though (%s): the value below is the measured one.').format(higher.join(', '));
		else if (!measured)
			note += ' ' + _('Measure the line without SQM too, to see whether it can give more.');
		else if (!lower.length)
			note += ' ' + _('Nothing else is needed.');

		if (run.download.dropped >= manyDropped)
			note = [ note, E('br'), _('Of the %.1f Mbit/s that came from the line in the download, %.1f reached this browser: SQM dropped %.1f%% of the packets to keep the latency low, and the server had to send them again. It depends on the server, as some, like the ones of Cloudflare, hardly slow down when packets get lost. This is no reason to raise the value.').format(run.download.arrived / 1000, run.download.rate / 1000, run.download.dropped * 100) ];

		this.renderValues(note, next);
	},

	/* The values for SQM from a run without it. */
	findValues: function(run) {
		const self = this;
		const device = this.devices[this.target.exit.device];
		const queue = this.queue(this.target.name) || this.newQueue();
		const wan = this.wanQueue();
		const tunnel = isTunnel(this.target.exit.device, device);
		const values = {};
		let held = false;

		[ 'download', 'upload' ].forEach(function(direction) {
			let rate = run[direction].rate;

			if (direction == 'download' && !tunnel && self.busy(run))
				rate += run.download.others;

			values[direction] = lineRate(rate, queue, device) * margin;

			if (tunnel && wan && wan.enabled == '1' && +wan[direction] > 0 && values[direction] > wan[direction] * tunnelMargin[direction]) {
				values[direction] = wan[direction] * tunnelMargin[direction];
				held = true;
			}

			values[direction] = Math.floor(values[direction] / 100) * 100;
		});

		return { values: values, held: held };
	},

	propose: function(run) {
		const wan = this.wanQueue();
		const tunnel = isTunnel(this.target.exit.device, this.devices[this.target.exit.device]);
		const worst = Math.round(this.worstRise(run));
		const found = this.findValues(run);
		const note = [ _('Without SQM the latency rises by %d ms under load.').format(worst) ];

		if (worst < smallRise)
			note.push(_('This line may not need SQM, which costs some speed and CPU. If you want it anyway, these are its values.'));

		if (found.held)
			note.push(_('The values below are a bit under the ones of %s, which carries this tunnel: this way the packets are dropped here, where SQM still tells the devices apart.').format(wan.interface));
		else
			note.push(_('The values below are %d%% of the line as SQM counts it.').format(margin * 100));

		if (!tunnel && this.busy(run))
			note.push(_('What the other downloads took is counted in.'));

		if (!tunnel)
			note.push(_('On DSL, 95%% of the rate the modem has synchronized at is more exact than any test.').format());
		else if (!wan || wan.enabled != '1')
			note.push(_('Test the interface that carries the tunnel first, as its queue is off.'));

		this.renderValues(note.join(' '), found.values);
	},

	/* The queue of the interface that carries the tunnels, if any. */
	wanQueue: function() {
		return this.queue(this.wan.l3_device) || this.queue(this.wan.device);
	},

	/* A queue for an interface without one: like the one of the WAN, with
	 * what the tunnel adds to each packet (over IPv4).
	 */
	newQueue: function() {
		const like = this.wanQueue() || uci.sections('sqm', 'queue')[0] || { qdisc: 'cake', script: 'piece_of_cake.qos', linklayer: 'none' };
		const device = this.devices[this.target.exit.device];
		const tunnel = isTunnel(this.target.exit.device, device);
		const queue = {};

		for (const option in like)
			if (option.charAt(0) != '.')
				queue[option] = like[option];

		queue.interface = this.target.name;

		if (tunnel) {
			delete queue.use_mq;

			if (queue.linklayer && queue.linklayer != 'none')
				queue.overhead = String((+queue.overhead || 0) + (device.devtype == 'wireguard' ? 60 : 52));
		}

		return queue;
	},

	/* Write the changes and wait for the new config. */
	commit: function() {
		return uci.save().then(function() {
			return uci.apply();
		}).then(function() {
			uci.unload('sqm');

			return uci.load('sqm');
		});
	},

	/* SQM restarts when its config changes: wait until the queue is up. */
	waitQueue: function(signal) {
		const state = this.target.name + '.state';
		const until = performance.now() + 20000;

		const next = function() {
			return L.resolveDefault(fs.list('/var/run/sqm'), []).then(function(files) {
				if (files.some(function(f) { return f.name == state; }))
					return sleep(1000, signal);

				if (performance.now() > until)
					throw new Error(_('SQM did not start on %s, see the system log.').format(state.slice(0, -6)));

				return sleep(1000, signal).then(next);
			});
		};

		return sleep(3000, signal).then(next);
	},

	handleApply: function() {
		const self = this;
		const name = this.target.name;
		const values = {
			enabled: '1',
			download: String(Math.round(+this.downloadInput.value)),
			upload: String(Math.round(+this.uploadInput.value))
		};
		const label = _('With SQM at %s / %s').format(values.download, values.upload);

		if (!(+values.download >= 100 && +values.upload >= 100)) {
			ui.addNotification(null, E('p', _('Set a download and an upload speed of 100 kbit/s at least.')), 'error');

			return;
		}

		return this.guarded(function(signal) {
			const queue = self.queue(name);
			const section = queue ? queue['.name'] : uci.add('sqm', 'queue');
			const options = Object.assign(queue ? {} : self.newQueue(), values);

			if (!self.previous)
				self.previous = queue ? {
					enabled: queue.enabled || '0', download: queue.download || '0', upload: queue.upload || '0'
				} : { added: true };

			for (const option in options)
				uci.set('sqm', section, option, options[option]);

			self.setStatus(_('Saving the values and starting SQM…'));

			return self.commit().then(function() {
				self.updateTargets();

				return self.waitQueue(signal);
			}).then(function() {
				return self.session('shape', label, signal);
			}).then(function(run) {
				self.addResult(label, run);
				self.renderResults(run);
				self.judge(run, values, _('The values are saved.') + ' ');
			}).catch(function(err) {
				self.renderValues(_('The values are saved, but were not tested.'), values);

				throw err;
			});
		});
	},

	handleRestore: function() {
		const self = this;
		const values = this.previous;
		const section = this.queue(this.target.name)['.name'];

		return this.guarded(function() {
			if (values.added)
				uci.remove('sqm', section);

			for (const option in values)
				if (option != 'added')
					uci.set('sqm', section, option, values[option]);

			self.setStatus(_('Restoring the previous values…'));

			return self.commit().then(function() {
				self.previous = null;
				self.updateTargets();
				dom.content(self.valuesNode, E('p', _('The previous values of %s are back.').format(self.target.name)));
			});
		});
	},

	handleStop: function() {
		const reason = new Error('stopped');

		reason.stopped = true;
		this.cancel.abort(reason);
	},

	updateTargets: function() {
		const self = this;
		const targets = this.findTargets();
		const chosen = this.targetSelect.value ||
			[ this.wan.l3_device, this.wan.device ].filter(function(n) { return targets.includes(n); })[0] || targets[0];

		dom.content(this.targetSelect, targets.map(function(name) {
			const queue = self.queue(name);

			return E('option', { 'value': name, 'selected': (name == chosen) ? '' : null }, '%s (%s)'.format(name,
				!queue ? _('no queue yet')
					: (queue.enabled == '1' ? '%s / %s kbit/s'.format(queue.download, queue.upload) : _('queue off'))));
		}));
	},

	render: function(data) {
		const fwDefaults = uci.sections('firewall', 'defaults')[0] || {};

		this.interfaces = data[2];
		this.devices = data[3];
		this.client = data[4].address;
		this.results = [];
		this.wan = this.interfaces.filter(function(i) { return i.up && i.l3_device && hasRoute(i, 0); }).sort(L.bind(function(a, b) {
			return isTunnel(a.l3_device, this.devices[a.l3_device]) - isTunnel(b.l3_device, this.devices[b.l3_device]);
		}, this))[0] || {};

		this.targetSelect = E('select', { 'class': 'cbi-input-select', 'style': 'width:auto' });
		this.startButton = E('button', {
			'class': 'btn cbi-button cbi-button-action important',
			'click': ui.createHandlerFn(this, 'handleStart', 'suspend')
		}, _('Measure the line without SQM'));
		this.checkButton = E('button', {
			'class': 'btn cbi-button cbi-button-neutral',
			'click': ui.createHandlerFn(this, 'handleStart', 'shape')
		}, _('Test the values in use'));
		this.stopButton = E('button', {
			'class': 'btn cbi-button cbi-button-negative',
			'style': 'display:none',
			'click': L.bind(this.handleStop, this)
		}, _('Stop'));
		this.statusNode = E('em');
		this.warningsNode = E('div');
		this.resultsNode = E('div');
		this.valuesNode = E('div');
		this.updateTargets();
		this.setRunning(false);
		this.targetSelect.addEventListener('change', L.bind(this.setRunning, this, false));

		this.runs = {};
		this.ringNode = E('div', { 'style': 'flex:0 0 190px' });
		this.tilesNode = E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:.8em' });
		this.usesNode = E('div', { 'style': 'margin-top:.6em;min-height:2em' });
		this.legendNode = E('div', { 'style': 'margin-top:1em' });
		this.runNode = E('div', { 'style': 'display:none;margin:1.5em 0' }, [
			E('div', { 'style': 'display:flex;flex-wrap:wrap;gap:1.2em;align-items:center' }, [
				this.ringNode, E('div', { 'style': 'flex:1 1 300px' }, [ this.tilesNode, this.usesNode ])
			]),
			this.legendNode,
			this.chartNode(_('Speed (Mbit/s)'), 'speedNode'),
			this.chartNode(_('Latency (ms), the lower the better'), 'latencyNode'),
			E('p', { 'style': 'font-size:12px;opacity:.75' }, _('The seconds in the shaded areas, in which the speed builds up, do not count.'))
		]);
		window.addEventListener('resize', L.bind(this.renderCharts, this));

		return E('div', { 'class': 'cbi-map' }, [
			E('h2', _('SQM Line Test')),
			E('div', { 'class': 'cbi-map-descr' },
				_('SQM keeps the latency low while the line is busy, but only with a download and an upload speed just below the ones of the line. This page lets this browser measure the line with SQM suspended, and proposes the values. It can also test the ones in use, to compare the two. Nothing is saved until you say so.')),
			E('div', { 'class': 'alert-message notice' }, [
				E('h4', _('Use a PC connected by cable to a LAN port of the router')),
				E('p', _('Over Wi-Fi the test measures the Wi-Fi, not the line. Turn off any VPN on the PC itself, pause the downloads and the streaming of the other devices, and keep this tab in view.')),
				E('p', _('A test takes about half a minute, in which the latency rises for the whole network, and uses up to 3 MB for each Mbit/s of the line (300 MB at 100 Mbit/s). It uses a server of Cloudflare, or one of LibreSpeed when that refuses, as it does with many VPN: they see the public address of the interface. If the page is closed, the router starts SQM again by itself.'))
			]),
			(fwDefaults.flow_offloading == '1' && fwDefaults.flow_offloading_hw == '1')
				? E('div', { 'class': 'alert-message warning' }, _('Hardware flow offloading is on: the connections it takes skip SQM. Choose "Software flow offloading with SQM" in Network → Firewall first.')) : '',
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }, _('Interface')),
				E('div', { 'class': 'cbi-value-field' }, [
					this.targetSelect,
					E('div', { 'class': 'cbi-value-description' }, _('The test leaves from this interface, whatever this PC uses otherwise. Each one has its own values: test the WAN first, then the VPN tunnels it carries.'))
				])
			]),
			E('div', { 'class': 'cbi-value' }, [
				E('label', { 'class': 'cbi-value-title' }),
				E('div', { 'class': 'cbi-value-field' }, [ this.startButton, ' ', this.checkButton, ' ', this.stopButton, ' ', this.statusNode ])
			]),
			this.runNode,
			this.warningsNode,
			this.valuesNode,
			this.resultsNode
		]);
	}
});
