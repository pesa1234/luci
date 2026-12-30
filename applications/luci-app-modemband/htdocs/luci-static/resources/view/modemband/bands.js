'use strict';
'require view';
'require fs';
'require ui';

const SCRIPT = '/usr/bin/modemband.sh';

function readBands() {
	return fs.exec_direct(SCRIPT, [ 'json' ]).then(JSON.parse).catch(() => null);
}

function notify(message, severity) {
	ui.addTimeLimitedNotification(null, E('p', message), 10000, severity);
}

return view.extend({
	handleSave: null,
	handleSaveApply: null,
	handleReset: null,

	load: readBands,

	checkboxes() {
		return [ ...document.querySelectorAll('#bands input[type="checkbox"]') ];
	},

	handleSelectAll() {
		this.checkboxes().forEach((box) => { box.checked = true; });
	},

	handleApply() {
		const wanted = this.checkboxes().filter((box) => box.checked).map((box) => box.value).join(' ');

		if (!wanted) {
			notify(_('Select at least one band.'), 'warning');
			return;
		}

		if (wanted === this.current) {
			notify(_('These bands are already set.'), 'info');
			return;
		}

		return fs.exec_direct(SCRIPT, [ 'setbands', wanted ]).then(readBands).then((data) => {
			this.current = data?.enabled?.join(' ');

			if (this.current === wanted)
				notify(_('Bands saved in the modem. The mobile connection restarts in about 30 seconds.'), 'info');
			else
				notify(_('The modem did not accept the selected bands.'), 'danger');
		}).catch((err) => notify(err.message, 'danger'));
	},

	render(data) {
		const title = E('h2', _('LTE Bands'));

		if (!data?.supported?.length)
			return E([ title, E('div', { 'class': 'alert-message warning' },
				_('The modem does not answer. If the router has just started, wait a moment and reload the page.')) ]);

		this.current = data.enabled.join(' ');

		return E([
			title,
			E('div', { 'class': 'cbi-map-descr' },
				_('Bands the modem is allowed to use. The choice is stored in the modem and survives a restart.')),
			E('div', { 'class': 'cbi-section', 'id': 'bands' }, [
				E('h3', 'Quectel EC200A-EU'),
				E('table', { 'class': 'table' }, data.supported.map(({ band, mhz }) =>
					E('tr', { 'class': 'tr' }, [
						E('td', { 'class': 'td left' }, E('label', [
							E('input', {
								'type': 'checkbox',
								'value': band,
								'checked': data.enabled.includes(band) ? '' : null
							}),
							' ', E('strong', 'B' + band)
						])),
						E('td', { 'class': 'td left' }, mhz + ' MHz')
					])))
			]),
			E('div', { 'class': 'cbi-page-actions' }, [
				E('button', {
					'class': 'btn cbi-button',
					'click': ui.createHandlerFn(this, 'handleSelectAll')
				}, _('Select all')),
				' ',
				E('button', {
					'class': 'btn cbi-button-apply important',
					'click': ui.createHandlerFn(this, 'handleApply')
				}, _('Apply'))
			])
		]);
	}
});
