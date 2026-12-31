'use strict';
'require view';
'require fs';
'require poll';
'require network';

const LTE_FREQUENCY = { 1: 2100, 3: 1800, 5: 850, 7: 2600, 8: 900, 20: 800, 28: 700 };
const LTE_BANDWIDTH = [ 1.4, 3, 5, 10, 15, 20 ];

/* Access technology numbers of AT+COPS and AT+CREG */
const TECHNOLOGY = {
	0: '2G (GSM)', 2: '3G (UMTS)', 3: '2G (EDGE)', 4: '3G (HSDPA)',
	5: '3G (HSUPA)', 6: '3G (HSPA)', 7: '4G (LTE)'
};

/* [ lowest value of the bar, highest value, weak from, fair from, good from, excellent from ] */
const RANGES = {
	RSSI: [ -113, -51, -105, -95, -85, -75 ],
	RSRP: [ -120, -70, -110, -100, -90, -80 ],
	RSRQ: [ -20, -3, -18, -15, -12, -10 ],
	SINR: [ -10, 30, -5, 0, 13, 20 ]
};

/* Turn '+NAME: "a",1,b' lines into { NAME: [ 'a', '1', 'b' ] } */
function parseReplies(text) {
	const replies = {};

	for (const line of text.split(/\r?\n/)) {
		const reply = line.match(/^\+(\w+): *(.*)$/);
		const revision = line.match(/^Revision: *(\S+)/);

		if (reply)
			replies[reply[1]] ??= reply[2].split(',').map((field) => field.replace(/"/g, '').trim());
		else if (revision)
			replies.revision = revision[1];
	}

	return replies;
}

/* 1 and 5 mean registered (home network, roaming) */
function registration(reply) {
	return reply ? +reply[1] : 0;
}

function parseCell(replies) {
	const [ , , technology, duplex, , , id, pci, earfcn, band, , bandwidth, tac, rsrp, rsrq, rssi, sinr ] = replies.QENG ?? [];
	const csq = +(replies.CSQ?.[0] ?? 99);

	/* Without a cell the modem reports -140 dBm and fills the rest with made-up values */
	if (technology === 'LTE' && +rsrp <= -140)
		return { signal: {} };

	if (technology === 'LTE' && rsrp) {
		return {
			band: 'B%d (%s, %s MHz)'.format(band, duplex, LTE_FREQUENCY[band] ?? '?'),
			bandwidth: LTE_BANDWIDTH[bandwidth] ? LTE_BANDWIDTH[bandwidth] + ' MHz' : null,
			id, pci, earfcn, area: tac,
			signal: { RSRP: rsrp, RSRQ: rsrq, SINR: sinr, RSSI: rssi }
		};
	}

	return {
		band: replies.QNWINFO?.[2],
		id: replies.CREG?.[3],
		area: replies.CREG?.[2],
		signal: { RSSI: csq <= 31 ? 2 * csq - 113 : null }
	};
}

function describeState(replies, iface) {
	const states = [ registration(replies.CREG), registration(replies.CEREG) ];
	const address = iface?.getIPAddr();

	if (replies.CPIN?.[0] !== 'READY')
		return [ 'danger', replies.CPIN ? _('SIM locked (%s)').format(replies.CPIN[0]) : _('SIM card not detected') ];

	if (!states.some((state) => state === 1 || state === 5)) {
		if (states.includes(3))
			return [ 'danger', _('Registration denied by the network') ];

		return [ 'warning', _('Searching for a network') ];
	}

	if (!address)
		return [ 'warning', _('Registered, no data connection') ];

	/* netifd does not notice when the network ends the session: the modem
	   then has another address, or none */
	if (replies.CGPADDR?.[1] !== address)
		return [ 'danger', _('Data session lost: restart the interface in Network > Interfaces') ];

	return [ 'success', states.includes(5) && !states.includes(1) ? _('Connected (roaming)') : _('Connected') ];
}

/* From 1 (very weak) to 5 (excellent), 0 without a value */
function signalLevel(name, value) {
	if (value == null || value === '' || isNaN(value))
		return 0;

	return 1 + RANGES[name].slice(2).filter((from) => +value >= from).length;
}

function describeLevel(level) {
	return [ _('no signal'), _('very weak'), _('weak'), _('fair'), _('good'), _('excellent') ][level];
}

/* Bars like on a phone. A strong signal with a lot of interference is as slow
   as a weak one, so the worse of strength and SINR counts. */
function signalOverview(signal) {
	const strength = signalLevel('RSRP', signal.RSRP) || signalLevel('RSSI', signal.RSSI);
	const clean = signalLevel('SINR', signal.SINR) || 5; /* 2G and 3G have no SINR */
	const level = Math.min(strength, clean);
	const color = 'var(--%s)'.format(level > 3 ? 'success-color-high, #00ac59' : level > 2 ? 'warn-color-high, #efbd0b' : 'error-color-high, #f62b12');
	let text = describeLevel(level);

	if (level > 0 && level < 4)
		text += ': ' + (strength < clean ? _('low reception') : strength > clean ? _('interference') : _('low reception and interference'));

	return E('div', { 'style': 'display:flex;align-items:center;gap:.75em' }, [
		E('div', { 'style': 'display:flex;align-items:flex-end;gap:3px;height:24px', 'aria-hidden': 'true' },
			[ 1, 2, 3, 4, 5 ].map((bar) => E('span', {
				'style': 'width:6px;border-radius:1px;height:%d%%;%s'.format(20 * bar,
					bar <= level ? 'background:' + color : 'background:currentColor;opacity:.2')
			}))),
		E('span', [ E('strong', '%d/5'.format(level)), ' ', text ])
	]);
}

function signalBar(name, value) {
	const [ min, max ] = RANGES[name];
	const quality = describeLevel(signalLevel(name, value));
	const percent = Math.max(0, Math.min(100, 100 * (value - min) / (max - min)));

	return E('div', {
		'class': 'cbi-progressbar',
		'title': '%d %s (%s)'.format(value, /^RS(RP|SI)$/.test(name) ? 'dBm' : 'dB', quality)
	}, E('div', { 'style': 'width:%d%%'.format(percent) }));
}

function section(title, rows) {
	return E('div', { 'class': 'cbi-section' }, [
		E('h3', title),
		E('table', { 'class': 'table' }, rows.filter(([ , value ]) => value != null && value !== '').map(([ name, value ]) =>
			E('tr', { 'class': 'tr' }, [
				E('td', { 'class': 'td left', 'width': '33%' }, name),
				E('td', { 'class': 'td left' }, value)
			])))
	]);
}

return view.extend({
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	load() {
		network.flushCache();

		return Promise.all([
			L.resolveDefault(fs.exec_direct('/usr/bin/kuwfi-modem', [ 'status' ]), ''),
			network.getNetworks()
		]);
	},

	renderStatus([ text, networks ]) {
		const replies = parseReplies(text ?? '');

		if (!replies.revision)
			return E('div', { 'class': 'alert-message warning' },
				_('The modem does not answer. If the router has just started, wait a moment.'));

		/* The ncm interface has no address itself, its dynamic child "<name>_4" has */
		const parent = networks.find((net) => net.getProtocol() === 'ncm');
		const iface = networks.find((net) => net.getName() === parent?.getName() + '_4');
		const device = iface?.getL3Device();
		const [ severity, state ] = describeState(replies, iface);
		const cell = parseCell(replies);
		const [ , , operator, technology ] = replies.COPS ?? [];
		const temperature = +replies.QTEMP?.[0];

		return E([
			section(_('Connection'), [
				[ _('State'), E('span', { 'class': 'label ' + severity }, state) ],
				[ _('Operator'), operator ],
				[ _('Technology'), TECHNOLOGY[technology] ],
				[ _('Connected for'), severity === 'success' ? '%t'.format(iface.getUptime()) : null ],
				[ _('IPv4 address'), iface?.getIPAddr() ],
				[ _('APN'), replies.CGCONTRDP?.[2]?.replace(/\.mnc\d+\.mcc\d+\.gprs$/, '') ],
				[ _('Received'), device ? '%1024.1mB'.format(device.getRXBytes()) : null ],
				[ _('Sent'), device ? '%1024.1mB'.format(device.getTXBytes()) : null ]
			]),
			section(_('Signal'), [
				[ _('Overall'), signalOverview(cell.signal) ],
				...Object.entries(cell.signal)
					.map(([ name, value ]) => [ name, value != null && value !== '-' ? signalBar(name, +value) : null ])
			]),
			section(_('Cell'), [
				[ _('Band'), cell.band ],
				[ _('Bandwidth'), cell.bandwidth ],
				[ _('Cell ID'), cell.id ],
				[ _('Physical cell ID'), cell.pci ],
				[ _('Area code'), cell.area ],
				[ 'EARFCN', cell.earfcn ]
			]),
			section(_('Modem'), [
				[ _('Model'), 'Quectel EC200A-EU' ],
				[ _('Firmware'), replies.revision ],
				[ _('Temperature'), temperature > 0 && temperature < 255 ? temperature + ' °C' : null ]
			])
		]);
	},

	render(data) {
		const status = E('div', this.renderStatus(data));

		poll.add(() => this.load().then((fresh) => {
			status.replaceChildren(this.renderStatus(fresh));
		}), 5);

		return E([ E('h2', _('LTE / 3G')), status ]);
	}
});
