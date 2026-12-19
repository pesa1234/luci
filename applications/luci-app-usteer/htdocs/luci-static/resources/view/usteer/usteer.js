'use strict';
'require view';
'require rpc';
'require poll';
'require fs';
'require dom';
'require ui';
'require form';
'require uci';
'require network';
'require tools.widgets as widgets';

let Hosts, Remotehosts, Remoteinfo, Localinfo, Clients, WifiNetworks, Initscript;

const dns_cache = [];
const hostapdClientData = [];

function SplitWlan(wlan) {
	let wlansplit = [];
	if (typeof wlan.split('#')[1] !== 'undefined') {
		wlansplit=wlan.split('#');
		if (typeof dns_cache[wlansplit[0]] !== 'undefined') {
			wlansplit[0]=dns_cache[wlansplit[0]];
		}
	} else {
		wlansplit[0]=_('This AP'); 
		wlansplit[1]=wlan; 
	}
	return wlansplit;
}


function collectHearingClient(client_table_entries, mac) {
	if (typeof Clients[mac] !== 'undefined') {
		for (let wlanc in Clients[mac]) {
			let SSID = '';
			let freq = 0;
			if (typeof Localinfo[wlanc] !== 'undefined') {
				SSID = Localinfo[wlanc]['ssid'];
				freq = Localinfo[wlanc]['freq'];
			}
			if (typeof Remoteinfo[wlanc] !== 'undefined') {
				SSID = Remoteinfo[wlanc]['ssid'];
				freq = Remoteinfo[wlanc]['freq'];
			}
			const wlansplit=SplitWlan(wlanc);
			client_table_entries.push([
				'<nobr>' + '%h'.format(wlansplit[0]) + '</nobr>',
				'<nobr>' + '%h'.format(wlansplit[1]) + '</nobr>',
				'%h'.format(SSID),
				'%h'.format(freq),
				Clients[mac][wlanc]['connected'] === true ? 'Yes' : 'No',
				typeof Clients[mac][wlanc]['signal'] !== 'undefined' ? '%h'.format(Clients[mac][wlanc]['signal']) : ''
			]);
		}
	}
}

/* The hearing map as radars, one per node: its stations by signal, from
 * RADAR_STRONG dBm at the center to RADAR_WEAK at the edge, each station
 * at the same angle in every radar; a full dot is connected there, a ring
 * only heard. The tables of the stations stay below, folded. */
const RADAR_R = 130;
const RADAR_STRONG = -20;
const RADAR_WEAK = -95;
const RADAR_RINGS = [-30, -40, -50, -60, -70, -80, -90];
const RADAR_RING_VALUES = [-40, -60, -80];
const SVG_NS = 'http://www.w3.org/2000/svg';

const RADAR_CSS = `
.usteer-radars { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 24px 32px; margin: 8px 0 16px; }
@media (max-width: 800px) { .usteer-radars { grid-template-columns: minmax(0, 1fr); } }
.usteer-radar, .usteer-radar-legend { --radar-series: #257de0; --radar-surface: var(--background-color-high, #fff); }
:root[data-darkmode="true"] .usteer-radar, :root[data-darkmode="true"] .usteer-radar-legend {
	--radar-series: #338ced; --radar-surface: var(--background-color-high, #191919); }
.usteer-radar { position: relative; min-width: 0; }
.usteer-radar h4 { margin: 0; font-size: 1em; }
.usteer-radar .radar-sub { opacity: .7; font-size: .9em; margin: 2px 0 4px; }
.usteer-radar svg { display: block; width: 100%; max-width: 600px; height: auto; margin: 0 auto; overflow: visible; }
.usteer-radar .grid circle { fill: none; stroke: currentColor; stroke-opacity: .15; }
.usteer-radar .grid circle.edge { stroke-opacity: .3; }
.usteer-radar .grid line { stroke: currentColor; stroke-opacity: .1; }
.usteer-radar .grid text, .usteer-radar .trigger text { fill: currentColor; fill-opacity: .6; font-size: 10px; }
.usteer-radar .trigger circle { fill: none; stroke: currentColor; stroke-opacity: .5; stroke-dasharray: 4 4; }
.usteer-radar .sweep { animation: usteer-radar-sweep 8s linear infinite; }
.usteer-radar .sweep path { fill: var(--radar-series); fill-opacity: .07; }
.usteer-radar .sweep line { stroke: var(--radar-series); stroke-opacity: .3; }
@keyframes usteer-radar-sweep { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .usteer-radar .sweep { display: none; } }
.usteer-radar .pt { transition: transform .8s ease; outline: none; }
.usteer-radar .pt .hit { fill: transparent; }
.usteer-radar .pt .dot { stroke: var(--radar-surface); stroke-width: 2; }
.usteer-radar .pt.on .dot { fill: var(--radar-series); }
.usteer-radar .pt.off .dot { fill: var(--radar-surface); stroke: currentColor; stroke-opacity: .55; stroke-width: 1.5; }
.usteer-radar .pt:hover .dot, .usteer-radar .pt:focus .dot { stroke: currentColor; stroke-opacity: 1; stroke-width: 2; }
.usteer-radar .pt text { fill: currentColor; font-size: 11px; }
.usteer-radar .radar-tip { position: absolute; z-index: 2; pointer-events: none; white-space: nowrap;
	padding: 4px 8px; border-radius: 4px; font-size: 12px; line-height: 1.4;
	background: var(--radar-surface); border: 1px solid rgba(128,128,128,.35); box-shadow: 0 2px 6px rgba(0,0,0,.15); }
.usteer-radar .radar-tip strong { display: block; font-size: 13px; }
.usteer-radar .radar-tip span { display: block; opacity: .7; }
.usteer-radar-legend { display: flex; flex-wrap: wrap; gap: 6px 20px; align-items: center; font-size: .9em; opacity: .85; }
.usteer-radar-legend svg { vertical-align: middle; margin-right: 6px; }
`;

function svgEl(tag, attrs) {
	const el = document.createElementNS(SVG_NS, tag);
	for (const k in attrs)
		if (attrs[k] != null)
			el.setAttribute(k, attrs[k]);
	return el;
}

function radarRadius(signal) {
	if (signal == null)
		return RADAR_R;
	const s = Math.max(RADAR_WEAK, Math.min(RADAR_STRONG, signal));
	return RADAR_R * (RADAR_STRONG - s) / (RADAR_STRONG - RADAR_WEAK);
}

function stationName(mac) {
	const host = Hosts ? Hosts[mac.toUpperCase()] : null;
	return (host && host.name) ? String(host.name) : null;
}

/* The name on the radar: without its domain, or the end of the MAC */
function stationLabel(data) {
	return data.name ? data.name.replace(/\..*$/, '') || data.name : '\u2026' + data.mac.substr(9);
}

function bandText(freq) {
	if (!freq)
		return '';
	if (freq < 3000)
		return _('2.4 GHz, channel %d').format(freq == 2484 ? 14 : (freq - 2407) / 5);
	if (freq < 5950)
		return _('5 GHz, channel %d').format((freq - 5000) / 5);
	return _('6 GHz, channel %d').format((freq - 5950) / 5);
}

/* The roaming threshold, when it is a signal level */
function radarTrigger() {
	const v = parseInt(uci.get_first('usteer', 'usteer', 'roam_trigger_snr'));
	return (v < 0) ? v : null;
}

/* Every node: those of this AP first, then by host and band */
function radarNodes() {
	const list = [];
	[[Localinfo, true], [Remoteinfo, false]].forEach(function([info, local]) {
		for (const name in (info || {}))
			list.push({ name: name, local: local, ssid: info[name].ssid, freq: info[name].freq });
	});
	return list.sort(function(a, b) {
		const ha = a.local ? '' : a.name.split('#')[0];
		const hb = b.local ? '' : b.name.split('#')[0];
		return ha.localeCompare(hb) || (a.freq - b.freq) || a.name.localeCompare(b.name);
	});
}

/* One angle per station, the same in every radar: by name, named first */
function radarAngles() {
	const key = mac => (stationName(mac) || '￿' + mac).toLowerCase();
	const macs = Object.keys(Clients || {}).sort((a, b) => key(a).localeCompare(key(b)));
	const angles = {};
	macs.forEach(function(mac, i) {
		angles[mac] = 2 * Math.PI * (i + 0.5) / macs.length - Math.PI / 2;
	});
	return angles;
}

function radarLegend() {
	const key = function(attrs, text) {
		const svg = svgEl('svg', { 'width': 14, 'height': 14, 'viewBox': '-7 -7 14 14' });
		svg.appendChild(svgEl('circle', attrs));
		return E('span', {}, [svg, text]);
	};
	const items = [
		key({ 'r': 5, 'style': 'fill: var(--radar-series)' }, _('connected there')),
		key({ 'r': 4.5, 'fill': 'none', 'stroke': 'currentColor', 'stroke-opacity': .55, 'stroke-width': 1.5 }, _('heard only')),
	];
	const trigger = radarTrigger();
	if (trigger != null) {
		const svg = svgEl('svg', { 'width': 22, 'height': 14, 'viewBox': '0 -7 22 14' });
		svg.appendChild(svgEl('line', { 'x1': 0, 'y1': 0, 'x2': 22, 'y2': 0, 'stroke': 'currentColor', 'stroke-opacity': .5, 'stroke-dasharray': '4 4' }));
		items.push(E('span', {}, [svg, _('roam trigger, %d dBm').format(trigger)]));
	}
	items.push(E('span', {}, _('center %d dBm, edge %d dBm').format(RADAR_STRONG, RADAR_WEAK)));
	return E('div', { 'class': 'usteer-radar-legend' }, items);
}

function radarShowTip(view, g) {
	const d = g.__data;
	if (!d)
		return;
	const lines = [
		E('strong', {}, d.signal != null ? '%d dBm'.format(d.signal) : _('no signal')),
		E('span', {}, d.name || d.mac),
	];
	if (d.name)
		lines.push(E('span', {}, d.mac));
	lines.push(E('span', {}, d.connected ? _('connected there') : _('heard only')));
	dom.content(view.tip, lines);
	view.tip.style.display = '';

	const box = view.root.getBoundingClientRect();
	const dot = g.querySelector('.dot').getBoundingClientRect();
	const x = dot.left - box.left + dot.width / 2;
	const y = dot.top - box.top + dot.height / 2;
	const left = x > box.width / 2;
	view.tip.style.left = (left ? x - 12 : x + 12) + 'px';
	view.tip.style.top = (y - 12) + 'px';
	view.tip.style.transform = left ? 'translateX(-100%)' : '';
}

function radarCreate() {
	const view = {
		pts: {},
		title: E('h4'),
		sub: E('div', { 'class': 'radar-sub' }),
		tip: E('div', { 'class': 'radar-tip', 'style': 'display:none' }),
		svg: svgEl('svg', { 'viewBox': '-215 -152 430 304', 'role': 'img' }),
	};
	const grid = svgEl('g', { 'class': 'grid' });
	grid.appendChild(svgEl('line', { 'x1': -RADAR_R, 'y1': 0, 'x2': RADAR_R, 'y2': 0 }));
	grid.appendChild(svgEl('line', { 'x1': 0, 'y1': -RADAR_R, 'x2': 0, 'y2': RADAR_R }));
	RADAR_RINGS.forEach(function(s) {
		const r = radarRadius(s);
		grid.appendChild(svgEl('circle', { 'r': r }));
		if (RADAR_RING_VALUES.indexOf(s) < 0)
			return;
		const t = svgEl('text', { 'x': 3, 'y': -r - 2 });
		t.textContent = s;
		grid.appendChild(t);
	});
	grid.appendChild(svgEl('circle', { 'class': 'edge', 'r': RADAR_R }));

	const sweep = svgEl('g', { 'class': 'sweep', 'aria-hidden': 'true' });
	const a0 = -Math.PI / 2, a1 = a0 + Math.PI / 6;
	sweep.appendChild(svgEl('path', {
		'd': 'M0 0 L%s %s A%d %d 0 0 1 %s %s Z'.format(
			(RADAR_R * Math.cos(a0)).toFixed(1), (RADAR_R * Math.sin(a0)).toFixed(1), RADAR_R, RADAR_R,
			(RADAR_R * Math.cos(a1)).toFixed(1), (RADAR_R * Math.sin(a1)).toFixed(1))
	}));
	sweep.appendChild(svgEl('line', { 'x1': 0, 'y1': 0,
		'x2': (RADAR_R * Math.cos(a1)).toFixed(1), 'y2': (RADAR_R * Math.sin(a1)).toFixed(1) }));

	view.trigger = svgEl('g', { 'class': 'trigger' });
	view.trigger.appendChild(svgEl('circle', { 'r': 0 }));
	view.trigger.appendChild(svgEl('text', { 'x': 0, 'y': 0, 'text-anchor': 'middle' }));

	view.points = svgEl('g', { 'class': 'pts' });
	[grid, sweep, view.trigger, view.points].forEach(el => view.svg.appendChild(el));
	view.root = E('div', { 'class': 'usteer-radar' }, [view.title, view.sub, view.svg, view.tip]);
	return view;
}

function radarPoint(view, mac) {
	const g = svgEl('g', { 'class': 'pt', 'tabindex': 0 });
	g.appendChild(svgEl('circle', { 'class': 'hit', 'r': 12 }));
	g.appendChild(svgEl('circle', { 'class': 'dot', 'r': 5 }));
	g.appendChild(svgEl('text'));
	const show = () => { view.hover = g; radarShowTip(view, g); };
	const hide = () => { view.hover = null; view.tip.style.display = 'none'; };
	g.addEventListener('pointerenter', show);
	g.addEventListener('focus', show);
	g.addEventListener('pointerleave', hide);
	g.addEventListener('blur', hide);
	view.points.appendChild(g);
	return (view.pts[mac] = g);
}

/* Labels only for the stations connected there, the strongest first. A
 * label goes outside its dot, else above, below or inside it; one that
 * would cover a dot, a ring value or another label is left to the tooltip */
function radarLabels(placed, trigger) {
	const hit = (a, b) => a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
	const boxes = RADAR_RING_VALUES.map(function(s) {
		const y = -radarRadius(s) - 2;
		return [1, y - 10, 22, y + 2];
	});
	if (trigger != null) {
		const y = radarRadius(trigger) + 12;
		boxes.push([-24, y - 10, 24, y + 2]);
	}
	const dots = placed.map(p => [p.x - 6, p.y - 6, p.x + 6, p.y + 6]);

	placed.filter(p => p.data.connected)
		.sort((a, b) => (b.data.signal || -999) - (a.data.signal || -999))
		.forEach(function(p) {
			const text = p.g.querySelector('text');
			const label = stationLabel(p.data);
			const shown = label.length > 18 ? label.substr(0, 17) + '\u2026' : label;
			const w = shown.length * 6.2, h = 12;
			const cos = Math.cos(p.angle), sin = Math.sin(p.angle);
			const side = cos > 0.35 ? 'start' : cos < -0.35 ? 'end' : 'middle';
			const candidates = [
				[cos * 9, sin * 9 + (side == 'middle' ? (sin > 0 ? 9 : -3) : 4), side],
				[0, -9, 'middle'],
				[0, 17, 'middle'],
				[9, 4, 'start'],
				[-9, 4, 'end'],
				[-cos * 9, -sin * 9 + 4, side == 'start' ? 'end' : side == 'end' ? 'start' : 'middle'],
			];
			text.textContent = shown;
			text.style.display = '';

			for (const [dx, dy, anchor] of candidates) {
				const x0 = p.x + dx - (anchor == 'start' ? 0 : anchor == 'end' ? w : w / 2);
				const box = [x0, p.y + dy - h + 2, x0 + w, p.y + dy + 2];
				const own = [p.x - 6, p.y - 6, p.x + 6, p.y + 6];
				if (boxes.some(b => hit(box, b)) ||
				    dots.some(d => d.join() != own.join() && hit(box, d)))
					continue;
				boxes.push(box);
				text.setAttribute('x', dx.toFixed(1));
				text.setAttribute('y', dy.toFixed(1));
				text.setAttribute('text-anchor', anchor);
				return;
			}
			text.style.display = 'none';
		});
}

function radarUpdate(view, node, angles, trigger) {
	const where = SplitWlan(node.name);
	view.title.textContent = '%s · %s'.format(where[0], String(where[1]).replace(/^hostapd\./, ''));

	const placed = [];
	let connected = 0, heard = 0;
	for (const mac in (Clients || {})) {
		const info = Clients[mac][node.name];
		if (!info || angles[mac] == null)
			continue;

		const data = {
			mac: mac,
			name: stationName(mac),
			signal: (typeof info.signal === 'number') ? info.signal : null,
			connected: info.connected === true,
		};
		data.connected ? connected++ : heard++;

		const g = view.pts[mac] || radarPoint(view, mac);
		const r = radarRadius(data.signal);
		const p = { g: g, data: data, angle: angles[mac],
			x: r * Math.cos(angles[mac]), y: r * Math.sin(angles[mac]) };
		g.__data = data;
		g.__seen = true;
		g.setAttribute('class', data.connected ? 'pt on' : 'pt off');
		g.setAttribute('aria-label', '%s, %s'.format(data.name || mac,
			data.signal != null ? '%d dBm'.format(data.signal) : _('no signal')));
		g.style.transform = 'translate(%spx, %spx)'.format(p.x.toFixed(1), p.y.toFixed(1));
		g.querySelector('text').style.display = 'none';
		placed.push(p);
	}

	for (const mac in view.pts) {
		if (view.pts[mac].__seen) {
			view.pts[mac].__seen = false;
			continue;
		}
		if (view.hover === view.pts[mac])
			view.tip.style.display = 'none';
		view.pts[mac].remove();
		delete view.pts[mac];
	}

	radarLabels(placed, trigger);
	if (view.hover && view.hover.isConnected)
		radarShowTip(view, view.hover);

	const tc = view.trigger.querySelector('circle');
	const tt = view.trigger.querySelector('text');
	view.trigger.style.display = (trigger != null) ? '' : 'none';
	if (trigger != null) {
		tc.setAttribute('r', radarRadius(trigger).toFixed(1));
		tt.setAttribute('y', (radarRadius(trigger) + 12).toFixed(1));
		tt.textContent = _('roam %d').format(trigger);
	}

	view.sub.textContent = [ node.ssid, bandText(node.freq),
		_('%d connected, %d heard only').format(connected, heard) ].filter(s => s).join(' · ');
	view.svg.setAttribute('aria-label', '%s: %s'.format(view.title.textContent, view.sub.textContent));
}

function updateRadars(container) {
	if (!container)
		return;

	const views = container.__views || (container.__views = {});
	const angles = radarAngles(), trigger = radarTrigger();
	const nodes = radarNodes();
	const names = {};

	nodes.forEach(function(node, i) {
		const view = views[node.name] || (views[node.name] = radarCreate());
		names[node.name] = true;
		if (container.children[i] !== view.root)
			container.insertBefore(view.root, container.children[i] || null);
		radarUpdate(view, node, angles, trigger);
	});

	for (const name in views) {
		if (names[name])
			continue;
		views[name].root.remove();
		delete views[name];
	}
}

const HearingMap = form.DummyValue.extend({
	renderWidget() {
		const radars = E('div', { 'class': 'usteer-radars', 'id': 'usteer_radars' });
		const list = E('div');
		const body = E([
			E('style', {}, RADAR_CSS),
			E('h3', _('Hearing map')),
			E('div', { 'class': 'cbi-section-descr' },
				_('Each radar is a node: the stations it hears, the closer to the center the stronger. A station keeps the same angle in every radar.')),
			radarLegend(),
			radars,
			E('details', {}, [
				E('summary', {}, _('Stations as a list')),
				E('div', _('Refresh page to get new mac addresses to show up')),
				list
			])
		]);
		updateRadars(radars);
		for (let mac in Clients) {
			let maciphost = '';
			maciphost = '%h'.format(mac);
			const macUp = mac.toUpperCase();
			const macn = macUp.replace(/:/g,'');
			if (typeof Hosts[macUp] !== 'undefined') {
				if ((String(Hosts[macUp]['ipaddrs'][0]).length > 0) && (typeof Hosts[macUp]['ipaddrs'][0] !== 'undefined'))
					maciphost += ' ' + Hosts[macUp]['ipaddrs'];
				if ((String(Hosts[macUp]['name']).length > 0) && (typeof Hosts[macUp]['name'] !== 'undefined'))
					maciphost += ' %h'.format(Hosts[macUp]['name']);
			}
			list.appendChild(
				E('h4', maciphost)
			);
			const client_table = E('table', {'class': 'table cbi-section-table','id':'client_table'+macn}, [
				E('tr', {'class': 'tr table-titles'}, [
					E('th', {'class': 'th'}, _('AP','Name or IP address of access point')),
					E('th', {'class': 'th'}, _('Interface name','interface name in usteer overview')),
					E('th', {'class': 'th', 'style': 'width:25%'}, _('SSID')),
					E('th', {'class': 'th', 'style': 'width:15%'}, _('Frequency','BSS operating frequency in usteer overview')),
					E('th', {'class': 'th', 'style': 'width:15%'}, _('Connected','Connection state in usteer overview')),
					E('th', {'class': 'th', 'style': 'width:15%'}, _('Signal','Signal strength reported by wireless station in usteer overview'))
				])
			]);
			const client_table_entries = [];
			collectHearingClient(client_table_entries, mac);
			cbi_update_table(client_table, client_table_entries, E('em', _('No data')));
			list.appendChild(client_table);
		}
		return E('div', {'class': 'cbi-section cbi-tblsection'}, [body]);
	}
});




function collectWlanAPInfoEntries(connectioninfo_table_entries, wlanAPInfos) {
	for (let wlan in wlanAPInfos) {
		const wlansplit=SplitWlan(wlan);
		connectioninfo_table_entries.push([
			'<nobr>' + '%h'.format(wlansplit[0]) + '</nobr>',
			'<nobr>' + '%h'.format(wlansplit[1]) + '</nobr>',
			'%h'.format(wlanAPInfos[wlan]['bssid']),
			'%h'.format(wlanAPInfos[wlan]['ssid']),
			'%h'.format(wlanAPInfos[wlan]['freq']),
			'%h'.format(wlanAPInfos[wlan]['n_assoc']),
			'%h'.format(wlanAPInfos[wlan]['noise']),
			'%h'.format(wlanAPInfos[wlan]['load']),
			'%h'.format(wlanAPInfos[wlan]['max_assoc']),
			typeof wlanAPInfos[wlan]['roam_events']['source'] !== 'undefined' ? '%h'.format(wlanAPInfos[wlan]['roam_events']['source']) : '',
			typeof wlanAPInfos[wlan]['roam_events']['target'] !== 'undefined' ? '%h'.format(wlanAPInfos[wlan]['roam_events']['target']) : ''
		]);
	}
};


const RSN_CIPHER_MAP = {
    "00-0f-ac-0": _("Use group cipher"),
    "00-0f-ac-1": "WEP-40",
    "00-0f-ac-2": "TKIP",
    "00-0f-ac-3": _("Reserved"),
    "00-0f-ac-4": "AES-CCMP-128",
    "00-0f-ac-5": "WEP-104",
    "00-0f-ac-6": "BIP-CMAC-128",
    "00-0f-ac-7": _("Group addressed traffic not allowed"),
    "00-0f-ac-8": "AES-GCMP-128",
    "00-0f-ac-9": "AES-GCMP-256",
    "00-0f-ac-10": "AES-CCMP-256",
    "00-0f-ac-11": "BIP-GMAC-128",
    "00-0f-ac-12": "BIP-GMAC-256",
    "00-0f-ac-13": "BIP-CMAC-256",
};

const RSN_AKM_MAP = {
	"00-0f-ac-1": "802.1X-SHA1",
	"00-0f-ac-2": "PSK-SHA1",
	"00-0f-ac-3": "802.1X-SHA256-FT",
	"00-0f-ac-4": "PSK-SHA256-FT",
	"00-0f-ac-5": "802.1X-SHA256",
	"00-0f-ac-6": "PSK-SHA256",
	"00-0f-ac-7": "TDLS-SHA256",
	"00-0f-ac-8": "SAE-SHA256",
	"00-0f-ac-9": "SAE-SHA256-FT",
	"00-0f-ac-10": _("AP PeerKey"),
	"00-0f-ac-11": "802.1X_Suite_B-SHA256-128bit",
	"00-0f-ac-12": "802.1X_Suite_B-SHA384-192bit",
	"00-0f-ac-13": "802.1X-SHA384-192bit-FT",
	"00-0f-ac-14": "FILS-SHA256",
	"00-0f-ac-15": "FILS-SHA384",
	"00-0f-ac-16": "FILS-SHA256-FT",
	"00-0f-ac-17": "FILS-SHA384-FT",
	"00-0f-ac-18": "OWE",
	"00-0f-ac-19": "PSK-SHA384-FT",
	"00-0f-ac-20": "PSK-SHA384",
	"00-0f-ac-21": "PASN-SHA256",
	"00-0f-ac-22": "802.1X-SHA384-FT",
	"00-0f-ac-23": "802.1X-SHA384",
	"00-0f-ac-24": "SAE_EXT_KEY-SHA256/384/512",
	"00-0f-ac-25": "SAE_EXT_KEY-SHA256/384/512-FT",
	"00-0f-ac-29": "EPPKE",
	"00-0f-ac-31": "PQC",
	"00-0f-ac-32": "PQC-FT",
};

function translateCipher(value) {
	if (!value) return ""; 
	return RSN_CIPHER_MAP[value] ?? _("Unrecognized cipher code")+": "+value;
}

function translateAkm(value) { 
	if (!value) return _("Install hostapd_cli for AKM and cipher info"); 
	return RSN_AKM_MAP[value] ?? _("Unknown AKM")+": "+value;
}

function tooltip(mac, IP, hostname, wlan) {
	const body= E([]);
	body.appendChild(E('div', '%h'.format(mac)));
	if (typeof IP !== 'undefined') {
		for (let IPaddr in IP['ipaddrs']) body.appendChild(E('div', '%h'.format(IP['ipaddrs'][IPaddr])));
		for (let IPaddr in IP['ip6addrs']) body.appendChild(E('div', '%h'.format(IP['ip6addrs'][IPaddr])));;
	}
	if (hostname !== '') {
		body.appendChild(E('div', '%h'.format(hostname)));
	}
	if (wlan==_('This AP')) {
		body.appendChild(E('div', 
		           '%h '.format(translateAkm(hostapdClientData[mac.toUpperCase()]?.AKMSuiteSelector))+
				   '%h'.format(translateCipher(hostapdClientData[mac.toUpperCase()]?.dot11RSNAStatsSelectedPairwiseCipher))
		));
	}
	return body;
}

function collectWlanAPInfos(compactconnectioninfo_table_entries, wlanAPInfos) {
	for (let wlan in wlanAPInfos) {
		const hostl = E([]);
		const wlansplit=SplitWlan(wlan);
		for (let mac in Clients) {
			if (typeof Clients[mac] !== 'undefined')
				if (typeof Clients[mac][wlan] !== 'undefined')
					if (String(Clients[mac][wlan]['connected']).valueOf() === 'true') {
						let foundname = mac;
						let IP = '';
						let hostname = '';
						const macUp = mac.toUpperCase();
						if (typeof Hosts[macUp] !== 'undefined') {
							if ((typeof Hosts[macUp]['ipaddrs'][0] !== 'undefined') && (String(Hosts[macUp]['ipaddrs'][0]).length > 0)) {
								IP = Hosts[macUp]['ipaddrs'][0];
								foundname = IP;
							}
							if ((typeof Hosts[macUp]['name'] !== 'undefined') && (String(Hosts[macUp]['name']).length > 0)) {
								hostname =  Hosts[macUp]['name'];
								foundname = hostname;
							}
						}
						hostl.appendChild(
							E('span', { 'class': 'cbi-tooltip-container' }, [
								'%h\u2003'.format(foundname),
								E('div', { 'class': 'cbi-tooltip' }, tooltip(mac, Hosts[macUp], hostname, wlansplit[0]))
							])
						);
					}
		}
		compactconnectioninfo_table_entries.push([
			'<nobr>' + '%h'.format(wlansplit[0]) + '</nobr>',
			'<nobr>' + '%h'.format(wlansplit[1]) + '</nobr>',
			'%h'.format(wlanAPInfos[wlan]['ssid']),
			'%h'.format(wlanAPInfos[wlan]['freq']),
			'%h'.format(wlanAPInfos[wlan]['load']),
			'%h'.format(wlanAPInfos[wlan]['n_assoc']),
			hostl
		]);
	}
};

function collectRemoteHosts (remotehosttableentries,Remotehosts) {
	const getUndefinedDnsCacheIPs = (Remotehosts, dns_cache) =>
		Object.keys(Remotehosts).filter(IPaddr => !dns_cache.hasOwnProperty(IPaddr));

	const ipAddrs = getUndefinedDnsCacheIPs(Remotehosts, dns_cache);

	L.resolveDefault(network.reverseLookup(ipAddrs, 1000, 1000), {}).then(function(replies) {
				for (let address of ipAddrs) {
					if (!address)
						continue;
					if (replies[address]) {
						dns_cache[address] = replies[address];
						continue;
					} else {
						if (Hosts.length >0)
							dns_cache[address]=Hosts[
								Object.keys(Hosts).find(mac =>   
									((typeof Hosts[mac]['name'] !== 'undefined') && 
										((Object.keys(Hosts[mac]['ip6addrs']).find(IPaddr2 => (address === Hosts[mac]['ip6addrs'][IPaddr2]))) ||
										(Object.keys(Hosts[mac]['ipaddrs']).find(IPaddr2 => (address === Hosts[mac]['ipaddrs'][IPaddr2])))))
										)
								]['name'];
					}
				}
	});

	for (let IPaddr in Remotehosts) {
		remotehosttableentries.push([IPaddr,'%h'.format(dns_cache[IPaddr]),'%h'.format(Remotehosts[IPaddr]['id'])]);
	}
}


const Clientinfooverview = form.DummyValue.extend({
	renderWidget() {
		const body = E([
			E('h3', _('Remote hosts'))
		]);
		const remotehost_table = E('table', {'class': 'table cbi-section-table', 'id': 'remotehost_table'}, [
			E('tr', {'class': 'tr table-titles'}, [
				E('th', {'class': 'th'}, _('IP address')),
				E('th', {'class': 'th'}, _('Hostname')),
				E('th', {'class': 'th'}, _('Identifier'))
			])
		]);
		const remotehosttableentries = [];
		collectRemoteHosts(remotehosttableentries,Remotehosts);
		cbi_update_table(remotehost_table, remotehosttableentries, E('em', _('No data')));
		body.appendChild(remotehost_table);
		body.appendChild(
			E('h3', _('Client list'))
		);
		const connectioninfo_table = E('table', {'class': 'table cbi-section-table', 'id': 'connectioninfo_table'}, [
			E('tr', {'class': 'tr table-titles'}, [
				E('th', {'class': 'th'}, _('AP','Name or IP address of access point')),
				E('th', {'class': 'th'}, _('Interface name','interface name in usteer overview')),
				E('th', {'class': 'th'}, _('BSSID')),
				E('th', {'class': 'th'}, _('SSID')),
				E('th', {'class': 'th'}, _('Frequency','BSS operating frequency in usteer overview')),
				E('th', {'class': 'th'}, _('N','Number of associated clients in usteer overview')),
				E('th', {'class': 'th'}, _('Noise','Channel noise in usteer overview')),
				E('th', {'class': 'th'}, _('Load','Channel load in usteer overview')),
				E('th', {'class': 'th'}, _('Max assoc','Max associated clients in usteer overview')),
				E('th', {'class': 'th'}, _('Roam src','Roam source in usteer overview')),
				E('th', {'class': 'th'}, _('Roam tgt','Roam target in usteer overview'))
			])
		]);
		const connectioninfo_table_entries = [];
		collectWlanAPInfoEntries(connectioninfo_table_entries, Localinfo);
		collectWlanAPInfoEntries(connectioninfo_table_entries, Remoteinfo);

		cbi_update_table(connectioninfo_table, connectioninfo_table_entries, E('em', _('No data')));
		body.appendChild(connectioninfo_table);
		const compactconnectioninfo_table = E('table', {'class': 'table cbi-section-table','id': 'compactconnectioninfo_table'}, [
			E('tr', {'class': 'tr table-titles'}, [
				E('th', {'class': 'th'}, _('AP','Name or IP address of access point')),
				E('th', {'class': 'th'}, _('Interface name','interface name in usteer overview')),
				E('th', {'class': 'th'}, _('SSID')),
				E('th', {'class': 'th'}, _('Frequency', 'BSS operating frequency in usteer overview')),
				E('th', {'class': 'th'}, _('Load', 'Channel load in usteer overview')),
				E('th', {'class': 'th'}, _('N', 'Number of associated clients in usteer overview')),
				E('th', {'class': 'th'}, _('Host', 'host hint in usteer overview'))
			])
		]);
		const compactconnectioninfo_table_entries = [];
		collectWlanAPInfos(compactconnectioninfo_table_entries, Localinfo);
		collectWlanAPInfos(compactconnectioninfo_table_entries, Remoteinfo);
		cbi_update_table(compactconnectioninfo_table, compactconnectioninfo_table_entries, E('em', _('No data')));
		body.appendChild(compactconnectioninfo_table);
		return E('div', {'class': 'cbi-section cbi-tblsection'}, [body]);
	}
});

const Settingstitle = form.DummyValue.extend({
	renderWidget() {
		const body = E([
			E('h3', _('Settings')),
			E('div',
				_('The first four options below are mandatory.') + ' ' +
				_('Also be sure to enable rrm reports, 802.11kv, etc.') + ' ' +
				_('See <a %s>documentation</a>').format('href="https://openwrt.org/docs/guide-user/network/wifi/usteer"')
			),
		]);
		return E('div', [body]);
	}
});

/* The buttons of the page, at the end of each tab of settings only */
let footerView;
const Settingsfooter = form.DummyValue.extend({
	renderWidget() {
		return E('div', {'style': 'width:100%'}, [footerView.super('addFooter', [])]);
	}
});

function parseAllSta(text) {
    const lines = text.split('\n');
    let currentMac = null;

    for (const raw of lines) {
        const line = raw.trim();
        // Detect MAC address line
        if (/^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i.test(line)) {
            currentMac = line.toUpperCase();
            hostapdClientData[currentMac] = {};
            continue;
        }
        if (currentMac && line.includes('=')) {
            const [key, value] = line.split('=');
            hostapdClientData[currentMac][key] = value;
        }
    }
}

function getCipherAKM() {
	for (const wlan in Localinfo) {		
		fs.stat('/usr/sbin/hostapd_cli').then(stat => {
			if (!stat || stat.type !== 'file') { return; }
			fs.exec_direct('/usr/sbin/hostapd_cli', ['-i', wlan.split('.')[1], 'all_sta'])
				.then(res => { parseAllSta(res); })
				.catch(err => {});
		}).catch (function (){return null;});
	}
}

return view.extend({
	callGetRemotehosts: rpc.declare({
		object: 'usteer',
		method: 'remote_hosts',
		expect: {'': {}}
	}),
	callGetRemoteinfo: rpc.declare({
		object: 'usteer',
		method: 'remote_info',
		expect: {'': {}}
	}),
	callGetLocalinfo: rpc.declare({
		object: 'usteer',
		method: 'local_info',
		expect: {'': {}}
	}),
	callGetClients: rpc.declare({
		object: 'usteer',
		method: 'get_clients',
		expect: {'': {}}
	}),
	load() {
		return Promise.all([
			rpc.list('usteer'),
			network.fetchHostHints().catch (function (){return null;}),
			this.callGetRemotehosts().catch (function (){return null;}),
			this.callGetRemoteinfo().catch (function (){return null;}),
			this.callGetLocalinfo().catch (function (){return null;}),
			this.callGetClients().catch (function (){return null;}),
			network.getWifiNetworks().catch (function (){return null;}),
			fs.read('/etc/init.d/usteer').catch (function (){return null;})			
		]);
	},

	poll_status(nodes, data) {
		
		Hosts = data[1];
		Remotehosts = data[2];
		Remoteinfo = data[3];
		Localinfo = data[4];
		Clients = data[5];

		getCipherAKM();	 

		const remotehosttableentries = [];
		collectRemoteHosts(remotehosttableentries,Remotehosts);
		cbi_update_table(nodes.querySelector('#remotehost_table'), remotehosttableentries, E('em', _('No data')));

		const connectioninfo_table_entries = [];
		collectWlanAPInfoEntries(connectioninfo_table_entries, Localinfo);
		collectWlanAPInfoEntries(connectioninfo_table_entries, Remoteinfo);
		cbi_update_table(nodes.querySelector('#connectioninfo_table'), connectioninfo_table_entries, E('em', _('No data')));

		const compactconnectioninfo_table_entries = [];
		collectWlanAPInfos(compactconnectioninfo_table_entries, Localinfo);
		collectWlanAPInfos(compactconnectioninfo_table_entries, Remoteinfo);
		cbi_update_table(nodes.querySelector('#compactconnectioninfo_table'), compactconnectioninfo_table_entries, E('em', _('No data')));
		
		for (let mac in Clients) {
			const macn = mac.toUpperCase().replace(/:/g,'');
			const client_table_entries = [];
			collectHearingClient(client_table_entries, mac);
			cbi_update_table(nodes.querySelector('#client_table'+macn), client_table_entries, E('em', _('No data')));
		}

		updateRadars(nodes.querySelector('#usteer_radars'));
		return;
	},

	render(data) {
		let m, s, o;

		if (!('usteer' in data[0])) {
			m = new form.Map('usteer', _('Usteer'),
				_('Usteer is not running. Make sure it is installed and running.') +' '+
				_('An incorrect parameter can cause usteer to fail to start up.') +' '+
				_('To get it started, try running %s').format('<code>/etc/init.d/usteer start</code>')
			);
		}

		else {
			m = new form.Map('usteer', _('Usteer'));
		}

		Hosts = data[1];
		Remotehosts = data[2];
		Remoteinfo = data[3];
		Localinfo = data[4];
		Clients = data[5];
		WifiNetworks = data[6];
		Initscript = data[7];

		getCipherAKM();
		
		s = m.section(form.TypedSection);
		s.anonymous = true;
		s.tab('status', _('Status'));
		s.tab('hearingmap', _('Hearing map'));
		s.tab('settings', _('Settings'));
		s.tab('roaming', _('Roaming'));
		s.tab('bandsteering', _('Band steering'));
		s.tab('kick', _('Signal and load'));
		s.tab('advanced', _('Advanced'));

		if (('usteer' in data[0])) {
			o = s.taboption('status', Clientinfooverview);
			o.readonly = true;

			o = s.taboption('hearingmap', HearingMap);
			o.readonly = true;
		}

		footerView = this;

		/* The aggressiveness an option needs. A usteer with the drop kick
		 * has a level 2 of its own, and the levels above it one up. */
		const newLevels = Initscript.includes('roam_drop_kick_snr');
		const level = Initscript.includes('aggressiveness') ? {
			passive: 1,
			drop_kick: 2,
			disassoc: newLevels ? 3 : 2,
			max: newLevels ? 5 : 4,
			def: newLevels ? 4 : 3,
		} : null;

		/* Show an option only from aggressiveness min on, for every station
		 * or for one of aggressiveness_mac_list, and only while cond holds */
		function depends(o, min, cond) {
			o.retain = true;

			if (!level || !min) {
				if (cond)
					o.depends(cond);
				return;
			}

			const range = '[%d-%d]'.format(min, level.max);

			o.depends(Object.assign({
				aggressiveness: new RegExp('^(?:%s)$'.format((min <= level.def) ? '|' + range : range))
			}, cond));

			if (Initscript.includes('aggressiveness_mac_list'))
				o.depends(Object.assign({
					aggressiveness_mac_list: new RegExp('(?:[0-9a-f]{2}:){5}[0-9a-f]{2}.' + range, 'i')
				}, cond));
		}

		/* Values that enable what depends on them: '' is the default */
		const nonzero = /^-?[1-9][0-9]*$/;
		const nonzeroOrDefault = /^(?:|-?[1-9][0-9]*)$/;

		/* Settings */

		o = s.taboption('settings', Settingstitle);
		o.readonly = true;

		o = s.taboption('settings', widgets.NetworkSelect, 'network', _('Network'), _('The network interface for inter-AP communication'));

		o = s.taboption('settings', form.Flag, 'syslog', _('Log messages to syslog'),_('default true'));
		o.default = '1';
		o.rmempty = false;

		o = s.taboption('settings', form.Flag, 'local_mode', _('Local mode'), _('Disable network communication')+' ('+_('default false')+')');
		o.rmempty = false;

		o = s.taboption('settings', form.Flag, 'ipv6', _('IPv6 mode'), _('Use IPv6 for remote exchange')+' ('+_('default false')+')');
		o.rmempty = false;

		if (Initscript.includes('host_list')) {
			o = s.taboption('settings', form.DynamicList, 'host_list', _('Host list'),
				_('IP addresses of the other usteer hosts: messages from any other address are dropped')+' ('+_('empty means all')+')');
			o.optional = true;
			o.datatype = 'list(ipaddr)';
		}

		o = s.taboption('settings', form.DynamicList, 'ssid_list', _('SSID list'), _('List of SSIDs to enable steering on')+' ('+_('empty means all')+')');
		WifiNetworks.forEach(function (wifiNetwork) {
			if (wifiNetwork && typeof wifiNetwork === 'object')
				if (wifiNetwork.getSSID() && (!o.keylist || o.keylist.indexOf(wifiNetwork.getSSID()) === -1)) {
					o.value(wifiNetwork.getSSID())
				}
		});
		o.optional = true;
		o.datatype = 'list(string)';

		o = s.taboption('settings', form.ListValue, 'debug_level', _('Debug level'),
			Initscript.includes('log_mac_list') ? _('From Verbose on, chosen stations can be logged in detail') : null);
		o.value('0', _('Fatal'));
		o.value('1', _('Info'));
		o.value('2', _('Verbose'));
		o.value('3', _('Some debug'));
		o.value('4', _('Network packet info'));
		o.value('5', _('All debug messages'));
		o.rmempty = false;
		o.editable = true;

		if (Initscript.includes('log_mac_list')) {
			o = s.taboption('settings', form.DynamicList, 'log_mac_list', _('Log MAC list'),
				_('MACs of the stations whose requests, answers, link and roaming decisions are logged in detail')
			);
			o.optional = true;
			o.datatype = 'list(macaddr)';
			o.depends('debug_level', /^[2-5]$/);
			o.retain = true;
		}

		o = s.taboption('settings', form.MultiValue, 'event_log_types', _('Event log types'), _('Message types to include in log.'));
		o.value('probe_req_accept');
		o.value('probe_req_deny');
		o.value('auth_req_accept');
		o.value('auth_req_deny');
		o.value('assoc_req_accept');
		o.value('assoc_req_deny');
		o.value('load_kick_trigger');
		o.value('load_kick_reset');
		o.value('load_kick_min_clients');
		o.value('load_kick_no_client');
		o.value('load_kick_client');
		o.value('signal_kick');
		o.optional = true;
		o.datatype = 'list(string)';

		o = s.taboption('settings', Settingsfooter, '_footer_settings');
		o.readonly = true;

		/* Roaming */

		if (level) {
			o = s.taboption('roaming', form.ListValue, 'aggressiveness', _('Aggressiveness'),
				_('Aggressiveness of BSS-transition-request to push a station to another node (AP or band).')+' '+
				_('Only the options that the chosen level uses are shown, here and in the other tabs; a level of Aggressiveness mac list counts too.')
			);
			o.value('0', _('0 No active transition'));
			o.value('1', _('1 Passive BSS-transition-request'));
			if (newLevels) {
				o.value('2', _('2 Passive BSS-transition-request, and disconnection of a station that turned down the request of its fall'));
				o.value('3', _('3 BSS-transition-request with disassociation imminent'));
				o.value('4', _('4 BSS-transition-request with disassociation imminent and timer'));
				o.value('5', _('5 BSS-transition-request with disassociation imminent, timer and forced disassociation'));
			} else {
				o.value('2', _('2 BSS-transition-request with disassociation imminent'));
				o.value('3', _('3 BSS-transition-request with disassociation imminent and timer'));
				o.value('4', _('4 BSS-transition-request with disassociation imminent, timer and forced disassociation'));
			}
			o.default = String(level.def);
			o.optional = true;
			o.datatype = 'uinteger';
		}

		if (Initscript.includes('aggressiveness_mac_list')) {
			o = s.taboption('roaming', form.DynamicList, 'aggressiveness_mac_list', _('Aggressiveness mac list'),
				_('List of MACs (lower case) to set aggressiveness per station, e.g. ff:ff:ff:ff:ff:ff,2')+' '+
				_('See option above for a list of numberical values')
			);
			o.optional = true;
			o.datatype = 'list(string)';
		}

		o = s.taboption('roaming', form.Value, 'roam_scan_snr', _('Roam scan SNR'), _('Minimum signal-to-noise ratio or signal level (dBm) before attempting to trigger client scans for roam'));
		o.optional = true;
		o.placeholder = 0;
		o.datatype = 'integer';
		depends(o, level && level.passive);

		o = s.taboption('roaming', form.Value, 'roam_trigger_snr', _('Roam trigger SNR'), _('Minimum signal-to-noise ratio or signal level (dBm) before attempting to trigger forced client roaming'));
		o.optional = true;
		o.placeholder = 0;
		o.datatype = 'integer';
		depends(o, level && level.passive);

		o = s.taboption('roaming', form.Value, 'signal_diff_threshold', _('Signal diff threshold'), _('Minimum signal strength difference until AP steering policy is active'));
		o.optional = true;
		o.placeholder = 0;
		o.datatype = 'uinteger';

		o = s.taboption('roaming', form.Value, 'roam_scan_tries', _('Roam scan tries'), _('Maximum number of client roaming scan trigger attempts'));
		o.optional = true;
		o.placeholder = 3;
		o.datatype = 'uinteger';
		depends(o, level && level.passive);

		o = s.taboption('roaming', form.Value, 'roam_scan_interval', _('Roam scan interval'), _('Minimum time (ms) between client roaming scan trigger attempts'));
		o.optional = true;
		o.placeholder = 10000;
		o.datatype = 'uinteger';
		depends(o, level && level.passive);

		o = s.taboption('roaming', form.Value, 'roam_scan_timeout', _('Roam scan timeout'),
			_('When roam_scan_tries is exceeded, retry scanning after this timeout (in ms).') + ' ' +
			_('In case this option is disabled, the client is kicked instead')
		);
		o.optional = true;
		o.placeholder = 0;
		o.datatype = 'uinteger';
		depends(o, level && level.passive);

		o = s.taboption('roaming', form.Value, 'roam_trigger_interval', _('Roam trigger interval'), _('Minimum time (ms) between client roaming trigger attempts'));
		o.optional = true;
		o.placeholder = 60000;
		o.datatype = 'uinteger';
		depends(o, level && level.passive);

		o = s.taboption('roaming', form.Value, 'roam_kick_delay', _('Roam kick delay'), _('Timeout (ms) for client roam requests. usteer will kick the client after this times out.'));
		o.optional = true;
		o.placeholder = 10000;
		o.datatype = 'uinteger';
		depends(o, level && level.passive);

		o = s.taboption('roaming', form.Value, 'steer_reject_timeout', _('Steer reject timeout'), _('Timeout (ms) for which a client will not be steered after rejecting a BSS-transition-request'));
		o.optional = true;
		o.placeholder = 60000;
		o.datatype = 'uinteger';
		depends(o, level && level.passive);

		if (Initscript.includes('reassociation_delay')) {
			o = s.taboption('roaming', form.Value, 'reassociation_delay', _('Reassociation delay'),
				_('Timeout (s in "1024ms") a station is requested to avoid reassociation after bss transition')
			);
			o.optional = true;
			o.placeholder = 30;
			o.datatype = 'uinteger';
			depends(o, level && level.disassoc);
		}

		if (Initscript.includes('roam_drop_threshold')) {
			o = s.taboption('roaming', form.Value, 'roam_drop_threshold', _('Roam drop threshold'),
				_('When the signal of a client falls below roam_trigger_snr by at least this many dB within roam_drop_interval, send it at once a BSS-transition-request naming every node but those that hear it clearly weaker.')+' '+
				_('A value of 0 disables it.')
			);
			o.optional = true;
			o.placeholder = 0;
			o.datatype = 'uinteger';
			depends(o, level && level.passive);

			o = s.taboption('roaming', form.Value, 'roam_drop_interval', _('Roam drop interval'),
				_('Time (ms) over which roam_drop_threshold is measured, also the minimum time between two such requests')
			);
			o.optional = true;
			o.placeholder = 5000;
			o.datatype = 'uinteger';
			depends(o, level && level.passive, { roam_drop_threshold: nonzero });
		}

		if (Initscript.includes('roam_drop_repeat_snr')) {
			o = s.taboption('roaming', form.Value, 'roam_drop_repeat_snr', _('Roam drop repeat SNR'),
				_('Below this signal-to-noise ratio or signal level (dBm), a client that got a request for a fall gets it again every roam_drop_interval while its signal keeps falling.')+' '+
				_('A value of 0 disables it.')
			);
			o.optional = true;
			o.placeholder = 0;
			o.datatype = 'integer';
			depends(o, level && level.passive, { roam_drop_threshold: nonzero });
		}

		if (Initscript.includes('roam_drop_kick_snr')) {
			o = s.taboption('roaming', form.Value, 'roam_drop_kick_snr', _('Roam drop kick SNR'),
				_('A client that turned down a request for its fall and stays at this signal-to-noise ratio or signal level (dBm) or below for roam_drop_kick_delay is disconnected, so that it associates anew wherever it hears best.')+' '+
				_('A value of 0 disables it.')
			);
			o.optional = true;
			o.placeholder = 0;
			o.datatype = 'integer';
			depends(o, level && level.drop_kick, { roam_drop_threshold: nonzero });

			o = s.taboption('roaming', form.Value, 'roam_drop_kick_delay', _('Roam drop kick delay'),
				_('Time (ms) a client stays at or below roam_drop_kick_snr before it is disconnected')
			);
			o.optional = true;
			o.placeholder = 3000;
			o.datatype = 'uinteger';
			depends(o, level && level.drop_kick, { roam_drop_threshold: nonzero, roam_drop_kick_snr: nonzero });
		}

		if (Initscript.includes('roam_drop_kick_silent')) {
			o = s.taboption('roaming', form.Value, 'roam_drop_kick_silent', _('Roam drop kick silent'),
				_('A client that turned down a request for its fall, and then sends nothing for this long (ms) within steer_reject_timeout of its answer, its last signal at or below roam_trigger_snr, is disconnected too: the signal of a client that sends nothing stays at its last value.')+' '+
				_('A value of 0 disables it.')
			);
			o.optional = true;
			o.placeholder = 0;
			o.datatype = 'uinteger';
			depends(o, level && level.drop_kick, { roam_drop_threshold: nonzero });
		}

		if (Initscript.includes('roam_moved_inactive')) {
			o = s.taboption('roaming', form.Value, 'roam_moved_inactive', _('Roam moved inactive'),
				_('A client connected here that another node reports connected since a later time, or that has sent nothing here for this long (ms) while another node reports it connected and has heard it since, gets no more requests here.')+' '+
				_('A value of 0 disables it.')
			);
			o.optional = true;
			o.placeholder = 0;
			o.datatype = 'uinteger';
			depends(o, level && level.passive);
		}

		if (Initscript.includes('roam_reject_limit')) {
			o = s.taboption('roaming', form.Value, 'roam_reject_limit', _('Roam reject limit'),
				_('A client that turns down, or leaves unanswered, this many roaming BSS-transition-requests in a row gets no more of them until it connects anew.')+' '+
				_('A value of 0 disables it.')
			);
			o.optional = true;
			o.placeholder = 0;
			o.datatype = 'uinteger';
			depends(o, level && level.passive);
		}

		o = s.taboption('roaming', form.Value, 'link_measurement_interval', _('Link measurement interval'),
			_('Interval (ms) the device is sent a link-measurement request to help assess the bi-directional link quality.') +
			_('Setting the interval to 0 disables link-measurements.')
		);
		o.optional = true;
		o.placeholder = 30000;
		o.datatype = 'uinteger';

		o = s.taboption('roaming', Settingsfooter, '_footer_roaming');
		o.readonly = true;

		/* Band steering */

		o = s.taboption('bandsteering', form.Value, 'band_steering_interval', _('Band steering interval'), _('Attempting to steer clients to a higher frequency-band every n ms. A value of 0 disables band-steering.'));
		o.optional = true;
		o.placeholder = (Initscript.includes('aggressiveness')) ? 30000: 120000;
		o.datatype = 'uinteger';
		depends(o, level && level.passive);

		o = s.taboption('bandsteering', form.Value, 'band_steering_min_snr', _('Band steering min SNR'), _('Minimal SNR or absolute signal a device has to maintain over band_steering_interval to be steered to a higher frequency band.'));
		o.optional = true;
		o.placeholder = -60;
		o.datatype = 'integer';
		depends(o, level && level.passive, { band_steering_interval: nonzeroOrDefault });

		if (Initscript.includes('band_steering_signal_threshold')) {
			o = s.taboption('bandsteering', form.Value, 'band_steering_signal_threshold', _('Band steering signal threshold'),
				_('SNR difference that the signal must be better compared to signal was on connection to node.')+' '+
				_('Avoids conflicts between roaming and band-steering policies.')+' '+
				_('A value of 0 disables threshold.')
			);
			o.optional = true;
			o.placeholder = 0;
			o.datatype = 'uinteger';
			depends(o, level && level.passive, { band_steering_interval: nonzeroOrDefault });
		}

		if (Initscript.includes('band_return_snr')) {
			o = s.taboption('bandsteering', form.Value, 'band_return_snr', _('Band return SNR'),
				_('A client on 2.4 GHz whose beacon report shows a 5 GHz node of its SSID at this signal-to-noise ratio or signal level (dBm) or more gets a BSS-transition-request naming that node.')+' '+
				_('A value of 0 disables it.')
			);
			o.optional = true;
			o.placeholder = 0;
			o.datatype = 'integer';
			depends(o, level && level.passive);

			o = s.taboption('bandsteering', form.Value, 'band_return_interval', _('Band return interval'),
				_('Time (ms) between two beacon requests to a client on 2.4 GHz for band_return_snr')
			);
			o.optional = true;
			o.placeholder = 60000;
			o.datatype = 'uinteger';
			depends(o, level && level.passive, { band_return_snr: nonzero });
		}

		o = s.taboption('bandsteering', Settingsfooter, '_footer_bandsteering');
		o.readonly = true;

		/* Signal and load */

		o = s.taboption('kick', form.Value, 'min_connect_snr', _('Min connect SNR'), _('Minimum signal-to-noise ratio or signal level (dBm) to allow connections'));
		o.optional = true;
		o.placeholder = 0;
		o.datatype = 'integer';

		o = s.taboption('kick', form.Value, 'min_snr', _('Min SNR'), _('Minimum signal-to-noise ratio or signal level (dBm) to remain connected'));
		o.optional = true;
		o.placeholder = 0;
		o.datatype = 'integer';

		o = s.taboption('kick', form.Value, 'min_snr_kick_delay', _('Min SNR kick delay'), _('Timeout after which a station with SNR < min_SNR will be kicked'));
		o.optional = true;
		o.placeholder = 5000;
		o.datatype = 'uinteger';
		depends(o, null, { min_snr: nonzero });

		o = s.taboption('kick', form.Flag, 'load_kick_enabled', _('Load kick enabled'), _('Enable kicking client on excessive channel load')+' ('+_('default false')+')');
		o.optional = true;

		o = s.taboption('kick', form.Value, 'load_kick_threshold', _('Load kick threshold'), _('Minimum channel load (%) before kicking clients'));
		o.optional = true;
		o.placeholder = 75;
		o.datatype = 'uinteger';
		depends(o, null, { load_kick_enabled: '1' });

		o = s.taboption('kick', form.Value, 'load_kick_delay', _('Load kick delay'), _('Minimum amount of time (ms) that channel load is above threshold before starting to kick clients'));
		o.optional = true;
		o.placeholder = 10000;
		o.datatype = 'uinteger';
		depends(o, null, { load_kick_enabled: '1' });

		o = s.taboption('kick', form.Value, 'load_kick_min_clients', _('Load kick min clients'), _('Minimum number of connected clients before kicking based on channel load'));
		o.optional = true;
		o.placeholder = 10;
		o.datatype = 'uinteger';
		depends(o, null, { load_kick_enabled: '1' });

		o = s.taboption('kick', form.Value, 'load_kick_reason_code', _('Load kick reason code'),
			_('Reason code on client kick based on channel load.') + ' Default: WLAN_REASON_DISASSOC_AP_BUSY)'
		);
		o.optional = true;
		o.placeholder = 5;
		o.datatype = 'uinteger';
		depends(o, null, { load_kick_enabled: '1' });

		o = s.taboption('kick', Settingsfooter, '_footer_kick');
		o.readonly = true;

		/* Advanced */

		o = s.taboption('advanced', form.Flag, 'assoc_steering', _('Assoc steering'), _('Allow rejecting assoc requests for steering purposes')+' ('+_('default false')+')');
		o.optional = true;

		o = s.taboption('advanced', form.Flag, 'probe_steering', _('Probe steering'), _('Allow ignoring probe requests for steering purposes')+' ('+_('default false')+')');
		o.optional = true;

		o = s.taboption('advanced', form.Value, 'initial_connect_delay', _('Initial connect delay'), _('Initial delay (ms) before responding to probe requests (to allow other APs to see packets as well)'));
		o.optional = true;
		o.placeholder = 0;
		o.datatype = 'uinteger';

		o = s.taboption('advanced', form.Value, 'load_balancing_threshold', _('Load balancing threshold'), _('Minimum number of stations delta between APs before load balancing policy is active'));
		o.optional = true;
		o.placeholder = 0;
		o.datatype = 'uinteger';

		o = s.taboption('advanced', form.Value, 'band_steering_threshold', _('Band steering threshold'), _('Minimum number of stations delta between bands before band steering policy is active'));
		o.optional = true;
		o.placeholder = 5;
		o.datatype = 'uinteger';
		depends(o, null, { load_balancing_threshold: nonzero });

		o = s.taboption('advanced', form.Value, 'max_neighbor_reports', _('Max neighbor reports'), _('Maximum number of neighbor reports set for a node'));
		o.optional = true;
		o.placeholder = 8;
		o.datatype = 'uinteger';

		o = s.taboption('advanced', form.Value, 'sta_block_timeout', _('Sta block timeout'), _('Maximum amount of time (ms) a station may be blocked due to policy decisions'));
		o.optional = true;
		o.placeholder = 30000;
		o.datatype = 'uinteger';

		o = s.taboption('advanced', form.Value, 'max_retry_band', _('Max retry band'), _('Maximum number of consecutive times a station may be blocked by policy'));
		o.optional = true;
		o.placeholder = 5;
		o.datatype = 'uinteger';

		o = s.taboption('advanced', form.Value, 'seen_policy_timeout', _('Seen policy timeout'), _('Maximum idle time of a station entry (ms) to be considered for policy decisions'));
		o.optional = true;
		o.placeholder = 30000;
		o.datatype = 'uinteger';

		o = s.taboption('advanced', form.Value, 'local_sta_timeout', _('Local sta timeout'), _('Maximum amount of time (ms) a local unconnected station is tracked'));
		o.optional = true;
		o.placeholder = 120000;
		o.datatype = 'uinteger';

		o = s.taboption('advanced', form.Value, 'local_sta_update', _('Local sta update'), _('Local station information update interval (ms)'));
		o.optional = true;
		o.placeholder = 1000;
		o.datatype = 'uinteger';

		o = s.taboption('advanced', form.Value, 'measurement_report_timeout', _('Measurement report timeout'), _('Maximum amount of time (ms) a measurement report is stored'));
		o.optional = true;
		o.placeholder = 120000;
		o.datatype = 'uinteger';

		o = s.taboption('advanced', form.Value, 'roam_process_timeout', _('Roam process timeout'), _('Timeout (in ms) after which a association following a disassociation is not seen as a roam'));
		o.optional = true;
		o.placeholder = 5000;
		o.datatype = 'uinteger';

		o = s.taboption('advanced', form.Value, 'remote_update_interval', _('Remote update interval'), _('Interval (ms) between sending state updates to other APs'));
		o.optional = true;
		o.placeholder = 1000;
		o.datatype = 'uinteger';

		o = s.taboption('advanced', form.Value, 'remote_node_timeout', _('Remote node timeout'), _('Number of remote update intervals after which a remote-node is deleted'));
		o.optional = true;
		o.placeholder = 10;
		o.datatype = 'uinteger';

		o = s.taboption('advanced', form.Value, 'node_up_script', _('Node up script'), _('Script to run after bringing up a node'));
		o.optional = true;
		o.datatype = 'string';

		o = s.taboption('advanced', Settingsfooter, '_footer_advanced');
		o.readonly = true;

		return m.render().then(L.bind(function(m, nodes) {
			poll.add(L.bind(function() {
				return Promise.all([
				rpc.list('usteer'),
				network.fetchHostHints().catch (function (){return null;}),
				this.callGetRemotehosts().catch (function (){return null;}),
				this.callGetRemoteinfo().catch (function (){return null;}),
				this.callGetLocalinfo().catch (function (){return null;}),
				this.callGetClients().catch (function (){return null;})
				]).then(L.bind(this.poll_status, this, nodes));
			}, this), 5);
			return nodes;
		}, this, m));
	},
	addFooter() { 
		return null;
	},
});
