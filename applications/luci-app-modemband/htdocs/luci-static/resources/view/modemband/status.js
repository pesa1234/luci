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

/* [ lowest value of the bar, highest value, fair from, good from, excellent from ] */
const RANGES = {
	RSSI: [ -113, -51, -95, -85, -75 ],
	RSRP: [ -120, -70, -100, -90, -80 ],
	RSRQ: [ -20, -3, -15, -12, -10 ],
	SINR: [ -10, 30, 0, 13, 20 ]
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

function signalBar(name, value) {
	const [ min, max, fair, good, excellent ] = RANGES[name];
	const quality = value >= excellent ? _('excellent') : value >= good ? _('good') : value >= fair ? _('fair') : _('weak');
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
			L.resolveDefault(fs.exec_direct('/usr/bin/modemband.sh', [ 'status' ]), ''),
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
			section(_('Signal'), Object.entries(cell.signal)
				.map(([ name, value ]) => [ name, value != null && value !== '-' ? signalBar(name, +value) : null ])),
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
