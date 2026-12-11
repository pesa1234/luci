'use strict';
'require view';
'require form';
'require fs';
'require ui';
'require uci';

/* The presets of advanced_setup's wifi_aql_setup, in us: each station may
 * always have the low limit queued per access category, and the high one
 * while the radio has less than the threshold queued in all.
 */
var presets = {
	kernel: [ 5000, 12000, 24000 ],
	moderate: [ 2500, 6000, 12000 ],
	low: [ 1500, 4000, 8000 ],
	lowest: [ 1000, 2500, 5000 ]
};

/* What advanced_setup applies with wifi_aql unset. */
var defaultPreset = 'low';

var runtimeId = 'advanced-aql-runtime';

function presetLabel(name, title) {
	var v = presets[name];
	var label = _('%s: %d/%d µs, threshold %d µs').format(title, v[0], v[1], v[2]);

	return name == defaultPreset ? _('%s (default)').format(label) : label;
}

function readRuntime() {
	return fs.exec('/etc/init.d/advanced_setup', [ 'runtime_aql' ]).then(function(res) {
		return (res.stdout || '').trim() || (res.stderr || '').trim();
	}).catch(function(err) {
		return err.message;
	});
}

function showRuntime(text) {
	var node = document.getElementById(runtimeId);

	if (node)
		node.textContent = text;
}

/* Apply the preset only once the change has been committed, so that
 * advanced_setup reads the new value from uci instead of the old one.
 */
function reloadAqlAfterApply() {
	var onApplied = function() {
		document.removeEventListener('uci-applied', onApplied);

		fs.exec('/etc/init.d/advanced_setup', [ 'reload', 'aql' ]).then(function() {
			return readRuntime();
		}).then(showRuntime).catch(function(err) {
			ui.addNotification(null, E('p', err.message));
		});
	};

	document.addEventListener('uci-applied', onApplied);
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('advanced'),
			readRuntime()
		]);
	},

	render: function(data) {
		var m, s, o;

		m = new form.Map('advanced', _('Wi-Fi AQL'),
			_('Airtime Queue Limits (AQL) set how much airtime each Wi-Fi station may have queued in the driver and the firmware. Lower limits keep less queued there, so a download to a Wi-Fi client waits less behind its own traffic, for some of its throughput. What a client sends is queued in the client, which these limits do not change. The preset applies to every radio and to the stations already connected, without a Wi-Fi restart.'));

		s = m.section(form.TypedSection, 'defaults');
		s.anonymous = true;
		s.addremove = false;

		o = s.option(form.ListValue, 'wifi_aql', _('AQL preset'),
			_('Each station may always have the low limit queued per access category, and the high one while the radio has less than the threshold queued in all.'));
		o.value('kernel', presetLabel('kernel', _('Kernel default')));
		o.value('moderate', presetLabel('moderate', _('Moderate')));
		o.value('low', presetLabel('low', _('Low')));
		o.value('lowest', presetLabel('lowest', _('Lowest latency')));
		o.default = defaultPreset;

		o = s.option(form.DummyValue, '_aql_runtime', _('Current limits'));
		o.rawhtml = true;
		o.cfgvalue = function() {
			return E('div', { 'id': runtimeId, 'style': 'white-space:pre-line' }, data[1]);
		};

		return m.render();
	},

	handleSaveApply: function(ev, mode) {
		return this.handleSave(ev).then(function() {
			reloadAqlAfterApply();
			return ui.changes.apply(mode == '0');
		});
	}
});
