'use strict';
'require view';
'require form';
'require fs';
'require ui';
'require uci';

/* Kernel default of g_sync_time_ns in sch_cake. */
var defaultSyncTime = '200000';

/* Apply sync_time only once the change has been committed, so that
 * advanced_setup reads the new value from uci instead of the old one.
 */
function reloadCakeAfterApply() {
	var onApplied = function() {
		document.removeEventListener('uci-applied', onApplied);

		fs.exec('/etc/init.d/advanced_setup', [ 'reload', 'cake' ]).catch(function(err) {
			ui.addNotification(null, E('p', err.message));
		});
	};

	document.addEventListener('uci-applied', onApplied);
}

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('advanced'),
			L.resolveDefault(fs.trimmed('/sys/kernel/debug/cake_mq/sync_time_ns'), ''),
			L.resolveDefault(uci.load('sqm'), null)
		]);
	},

	render: function(data) {
		var runtimeValue = data[1] || defaultSyncTime;
		var mqInUse = uci.sections('sqm', 'queue').some(function(s) {
			return s.use_mq == '1';
		});

		/* Both settings only affect cake_mq, which SQM uses only on queues
		 * with use_mq enabled: without one there is nothing to configure.
		 */
		if (!mqInUse) {
			this.handleSaveApply = null;
			this.handleSave = null;
			this.handleReset = null;

			return E('div', { 'class': 'cbi-map' }, [
				E('h2', _('CAKE Settings')),
				E('div', { 'class': 'cbi-map-descr' },
					_('These settings only apply to cake_mq, which SQM uses on queues with "use_mq" enabled. No SQM queue has it enabled, so there is nothing to configure here.'))
			]);
		}

		var m = new form.Map('advanced');
		var s = m.section(form.TypedSection, 'defaults', _('CAKE Settings'),
			_('Configure global CAKE-related defaults. sync_time sets how often cake_mq works out each sub-cake\'s share of the rate, while the IFB queue policy sets how many TX queues sqm-scripts creates for ingress shaping when SQM uses multiqueue. For most setups, keep sync_time = 200000 ns and IFB queues = Half of cores.'));
		var o;

		s.anonymous = true;
		s.addremove = false;

		o = s.option(form.Value, 'cake_sync_time_ns', _('sync_time (ns)'),
			_('Runtime value for /sys/kernel/debug/cake_mq/sync_time_ns: how often one sub-cake works out every sub-cake\'s share, from what each one used and wanted over the last 4 ms. 200000 ns is the default; up to about 1000000 ns works, reacting more slowly, while much higher values let the shares lag behind the traffic. 0 works the shares out for every packet and costs CPU: use it only for short tests.'));
		o.datatype = 'uinteger';
		o.placeholder = defaultSyncTime;
		o.rmempty = false;
		o.cfgvalue = function(section_id) {
			return uci.get('advanced', section_id, 'cake_sync_time_ns') || runtimeValue;
		};
		o.write = function(section_id, value) {
			uci.set('advanced', section_id, 'cake_sync_time_ns', value);
		};

		o = s.option(form.ListValue, 'cake_ifb_tx_queues_mode', _('IFB ingress TX queues'),
			_('How many TX queues sqm-scripts creates on ingress IFB devices when use_mq is enabled. `1` creates a single-queue IFB and keeps download shaping on plain cake. More queues spread the downloads over more sub-cakes: cake_mq shares the rate between them by demand and by host, so they cost no speed or fairness, but they spread the work over CPU cores only where the WAN\'s packets arrive on several cores (RSS or packet steering). Software flow offloading doesn\'t change this: with ingress shaping, downloads go through the IFB and never reach the flowtable. `Half of cores` is the default. After changing this option, restart SQM so the IFB device is recreated with the new queue count.'));
		o.value('1', _('1'));
		o.value('half', _('Half of cores (Default)'));
		o.value('all', _('All cores'));
		o.default = 'half';
		o.rmempty = false;
		o.cfgvalue = function(section_id) {
			return uci.get('advanced', section_id, 'cake_ifb_tx_queues_mode') || 'half';
		};
		o.write = function(section_id, value) {
			uci.set('advanced', section_id, 'cake_ifb_tx_queues_mode', value);
		};

		return m.render();
	},

	handleSaveApply: function(ev, mode) {
		return this.handleSave(ev).then(function() {
			reloadCakeAfterApply();
			return ui.changes.apply(mode == '0');
		});
	}
});
