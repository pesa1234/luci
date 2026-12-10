'use strict';
'require view';
'require form';
'require fs';
'require ui';
'require uci';

/* Kernel default of g_sync_time_ns in sch_cake. */
var defaultSyncTime = '200000';

/* The kernel parameters behind the firewall's "Software flow offloading
 * with SQM" (flow_offloading_sqm), which advanced_setup sets together:
 * nf_flow_table's sqm_compat (kernel hacks 999-714/715), ifb's nf_ingress
 * (999-716) and direct_xmit (999-717). Y or N, missing on a kernel without
 * them, which gets no status section.
 */
var sqmCompatPath = '/sys/module/nf_flow_table/parameters/sqm_compat';
var ifbNfIngressPath = '/sys/module/ifb/parameters/nf_ingress';
var ifbDirectXmitPath = '/sys/module/ifb/parameters/direct_xmit';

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
			L.resolveDefault(uci.load('sqm'), null),
			L.resolveDefault(fs.trimmed(sqmCompatPath), null),
			L.resolveDefault(uci.load('firewall'), null),
			L.resolveDefault(fs.trimmed(ifbNfIngressPath), null),
			L.resolveDefault(fs.trimmed(ifbDirectXmitPath), null)
		]);
	},

	render: function(data) {
		var runtimeValue = data[1] || defaultSyncTime;
		var sqmCompat = data[3];
		var ifbNfIngress = data[5];
		var ifbDirectXmit = data[6];
		var mqInUse = uci.sections('sqm', 'queue').some(function(s) {
			return s.use_mq == '1';
		});
		var fwDefaults = uci.sections('firewall', 'defaults')[0] || {};
		var sfoOn = fwDefaults.flow_offloading == '1';
		var hwOn = sfoOn && fwDefaults.flow_offloading_hw == '1';
		var sqmOn = sfoOn && !hwOn && fwDefaults.flow_offloading_sqm == '1';

		/* The cake_mq settings only affect queues with use_mq enabled:
		 * without one there is nothing to configure for them.
		 */
		if (!mqInUse && sqmCompat == null && ifbDirectXmit == null) {
			this.handleSaveApply = null;
			this.handleSave = null;
			this.handleReset = null;

			return E('div', { 'class': 'cbi-map' }, [
				E('h2', _('CAKE Settings')),
				E('div', { 'class': 'cbi-map-descr' },
					_('These settings only apply to cake_mq, which SQM uses on queues with "use_mq" enabled. No SQM queue has it enabled, so there is nothing to configure here.'))
			]);
		}

		var m = new form.Map('advanced', _('CAKE Settings'), mqInUse ? null :
			_('The cake_mq settings only apply to SQM queues with "use_mq" enabled. No SQM queue has it enabled, so they are not shown.'));
		var s, o;

		if (sqmCompat != null || ifbNfIngress != null || ifbDirectXmit != null) {
			s = m.section(form.TypedSection, 'defaults', _('SQM with software flow offloading'),
				_('Software flow offloading sends the packets of an established connection on a shorter path, and SQM loses some of them on the way: the downloads of a PPPoE or VLAN WAN device (pppoe-wan, eth1.100) skip its ingress shaping, and CAKE\'s "nat" option sees every IPv4 upload as coming from the router, so per-host fairness (dual-srchost, triple-isolate, the share by host of cake_mq) is lost. "Software flow offloading with SQM" in Network → Firewall → Routing/NAT Offloading keeps SQM working: downloads are taken in where SQM shapes them, offloaded once the IFB has shaped them and handed back by the IFB as soon as its queue sends them, and uploads keep their connection for CAKE. It applies at once, also to the connections already running. Hardware flow offloading skips SQM.'));
			s.anonymous = true;
			s.addremove = false;

			o = s.option(form.DummyValue, '_sqm_flow_offloading_status', _('Status'));
			o.rawhtml = false;
			o.cfgvalue = function() {
				var parts = [];

				if (!sfoOn)
					parts.push(_('Software flow offloading is off.'));
				else if (hwOn)
					parts.push(_('Hardware flow offloading is on: the connections it takes skip SQM.'));
				else if (sqmOn)
					parts.push(_('Software flow offloading with SQM is on.'));
				else
					parts.push(_('Software flow offloading is on, without SQM.'));

				if (sqmCompat != null)
					parts.push(sqmCompat == 'Y' ? _('The kernel keeps SQM working with it.') : _('The kernel does not keep SQM working with it.'));

				if (ifbNfIngress != null)
					parts.push(ifbNfIngress == 'Y' ? _('Shaped downloads are offloaded.') : _('Shaped downloads take the regular path.'));

				if (ifbDirectXmit != null)
					parts.push(ifbDirectXmit == 'Y' ? _('The IFB hands the shaped downloads back directly.') : _('The IFB hands the shaped downloads back from a tasklet.'));

				return parts.join(' ');
			};
		}

		/* Only the status above: nothing to save. */
		if (!mqInUse) {
			this.handleSaveApply = null;
			this.handleSave = null;
			this.handleReset = null;

			return m.render();
		}

		s = m.section(form.TypedSection, 'defaults', _('cake_mq'),
			_('Configure global CAKE-related defaults. sync_time sets how often cake_mq works out each sub-cake\'s share of the rate, while the IFB queue policy sets how many TX queues sqm-scripts creates for ingress shaping when SQM uses multiqueue. For most setups, keep sync_time = 200000 ns and IFB queues = Half of cores.'));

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
			_('How many TX queues sqm-scripts creates on ingress IFB devices when use_mq is enabled. `1` creates a single-queue IFB and keeps download shaping on plain cake. More queues spread the downloads over more sub-cakes: cake_mq shares the rate between them by demand and by host, so they cost no speed or fairness, but they spread the work over CPU cores only where the WAN\'s packets arrive on several cores (RSS or packet steering). Software flow offloading doesn\'t change this: with ingress shaping, downloads go through the IFB first, and reach its fast path only after it, with "Software flow offloading with SQM" in the firewall. `Half of cores` is the default. After changing this option, restart SQM so the IFB device is recreated with the new queue count.'));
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
