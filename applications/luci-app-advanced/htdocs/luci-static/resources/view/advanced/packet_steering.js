'use strict';
'require view';
'require uci';
'require fs';
'require form';

/* The RSS table, which advanced_setup sets from this section: without RSS
 * (eth0 with one RX queue) there is none, and without a DSA switch on eth0
 * (the MT7981 of the GL-MT3000, whose two ports are eth0 and eth1) RSS
 * spreads both ports and the WAN has no ring 0 of its own to keep apart,
 * so the page leaves it out.
 */
const ethQueues = '/sys/class/net/eth0/queues';
const ethDsa = '/sys/class/net/eth0/dsa';

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('advanced'),
			uci.load('network'),
			L.resolveDefault(fs.list(ethQueues), []),
			L.resolveDefault(fs.list(ethDsa), [])
		]);
	},

	render: function(data) {
		let hasRss = (data[2] || []).some(function(e) { return e.name == 'rx-3'; }) &&
			(data[3] || []).length > 0;
		let m = new form.Map('advanced');
		let pktSteering = uci.get('network', 'globals', 'packet_steering') || '1';

		let s = m.section(form.TypedSection, 'advanced_packet_steering', _('Packet Steering'),
			_('Configures Receive Packet Steering (RPS) by assigning network interfaces to specific CPU cores. This can distribute incoming traffic more evenly across the system and improve overall responsiveness. It stays in place across network restarts, and interfaces created later, such as a VPN tunnel (WireGuard, OpenVPN) at each start, a PPPoE connection at each dial or the Wi-Fi interfaces after a Wi-Fi reload, get the same setting.'));

		s.anonymous = true;
		s.addremove = false;

		let o = s.option(form.ListValue, "advanced_packet_steering_enable", _("Enable Packet Steering"));
		o.value('0', _("Off"));
		o.value('1', _("On - Standard (Wi-Fi only)"));
		o.value('2', _("On - Advanced (WAN, PPPoE, VPN, bridge and Wi-Fi)"));
		o.default = '0';
		o.rmempty = false;
		
		o.cfgvalue = function(section_id) {
			if (pktSteering === '1' || pktSteering === '2')
				return '0';
			return uci.get('advanced', section_id, 'advanced_packet_steering_enable');
		};

		if (pktSteering === '1' || pktSteering === '2') {
		  o.readonly = true;
		  o.description = _('"Network > Global network options" packet steering is already enabled. Disable that setting before using this page.');
		}

		o.write = function(section_id, value) {
			uci.set('advanced', section_id, 'advanced_packet_steering_enable', value);
			fs.exec("/etc/init.d/advanced_setup", ["reload", "generic"])
					  .then(() => console.log("advanced_setup reload generic done"))
					  .catch(err => console.error(err));
		};
		
		o = s.option(form.Value, "advanced_packet_steering_delay", _("Boot Delay"), _('Delay before advanced packet steering is applied at boot. Default: 30 seconds.'));
		o.value('30', _("30"));
		o.value('10', _("10"));
		o.value('60', _("60"));
		o.datatype = 'integer';
		o.default = '30';

		if (!hasRss)
			return m.render();

		s = m.section(form.TypedSection, 'advanced_packet_steering', _('Ethernet RX'),
			_('The Ethernet frame engine receives on four RX rings, each with its own interrupt and CPU (ring N on CPU N): RSS spreads the connections of the wired LAN ports over them, and everything the WAN port (eth1) receives arrives on ring 0, which advanced packet steering spreads over CPU1-3. This applies to the next packet, without a restart. As an access point, take the uplink on a LAN port (on the GL-MT6000, lan1 is the 2.5 Gbit/s one): the WAN port, also as a port of the LAN bridge, receives everything on ring 0, and only advanced packet steering spreads it, as it does for the WAN.'));

		s.anonymous = true;
		s.addremove = false;

		o = s.option(form.Flag, 'rss_ring0', _('Ring 0 in RSS'),
			_('Off: the LAN ports\' connections go to rings 1-3 (CPU1-3) only, so ring 0 (CPU0) is left with the WAN port, and with handing it to packet steering. On (default): all four rings.'));
		o.default = '1';
		o.rmempty = false;

		return m.render();
	}
});
