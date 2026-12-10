'use strict';
'require view';
'require uci';
'require fs';
'require form';

/* The Ethernet driver's RX options (kernel patches 999-9928 to 999-9932),
 * which advanced_setup writes from this section: missing on a kernel
 * without them, and without RSS (eth0 with one RX queue, as on the MT7981)
 * they have nothing to act on, so the page leaves them out.
 */
const mtkParams = '/sys/module/mtk_eth/parameters/';
const ethQueues = '/sys/class/net/eth0/queues';

return view.extend({
	load: function() {
		return Promise.all([
			uci.load('advanced'),
			uci.load('network'),
			L.resolveDefault(fs.trimmed(mtkParams + 'pdma_stag'), null),
			L.resolveDefault(fs.trimmed(mtkParams + 'dsa_gro'), null),
			L.resolveDefault(fs.trimmed(mtkParams + 'rx_dim_per_ring'), null),
			L.resolveDefault(fs.trimmed(mtkParams + 'rx_dim_max_us'), null),
			L.resolveDefault(fs.list(ethQueues), [])
		]);
	},

	render: function(data) {
		let pdmaStag = data[2];
		let dsaGro = data[3];
		let dimPerRing = data[4];
		let dimMaxUs = data[5];
		let hasRss = (data[6] || []).some(function(e) { return e.name == 'rx-3'; });
		let m = new form.Map('advanced');
		let pktSteering = uci.get('network', 'globals', 'packet_steering') || '1';

		let s = m.section(form.TypedSection, 'advanced_packet_steering', _('Packet Steering'),
			_('Configures Receive Packet Steering (RPS) by assigning network interfaces to specific CPU cores. This can distribute incoming traffic more evenly across the system and improve overall responsiveness. It stays in place across network restarts, and interfaces created later, such as a VPN tunnel (WireGuard, OpenVPN) at each start or the Wi-Fi interfaces after a Wi-Fi reload, get the same setting.'));

		s.anonymous = true;
		s.addremove = false;

		let o = s.option(form.ListValue, "advanced_packet_steering_enable", _("Enable Packet Steering"));
		o.value('0', _("Off"));
		o.value('1', _("On - Standard (Wi-Fi only)"));
		o.value('2', _("On - Advanced (WAN, VPN, bridge and Wi-Fi)"));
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

		if (!hasRss || pdmaStag == null)
			return m.render();

		s = m.section(form.TypedSection, 'advanced_packet_steering', _('Ethernet RX'),
			_('The Ethernet frame engine receives on four RX rings, each with its own interrupt and CPU (ring N on CPU N): RSS spreads the connections of one side over them, and everything else arrives on ring 0. Packet steering (RPS) then spreads over other CPUs what arrives on one. These settings apply to the next packet, without a restart; unset, each is as the kernel has it.'));

		s.anonymous = true;
		s.addremove = false;

		o = s.option(form.ListValue, 'rss_side', _('RSS spreads'),
			_('LAN ports (default): the connections of the wired LAN ports spread over the four rings, and everything the WAN port (eth1) receives arrives on ring 0, which advanced packet steering spreads over CPU1-3. WAN port: what eth1 receives spreads over the rings, and the LAN ports arrive on ring 0, which advanced packet steering spreads over CPU1-3. RSS spreads connections, not packets: a single connection, such as one VPN tunnel to one server, stays on one ring either way.'));
		o.value('lan', _('LAN ports (default)'));
		o.value('wan', _('WAN port (eth1)'));
		o.default = 'lan';
		o.rmempty = false;

		o = s.option(form.Flag, 'rss_ring0', _('Ring 0 in RSS'),
			_('Off: what RSS spreads goes to rings 1-3 (CPU1-3) only, so ring 0 (CPU0) is left with the side RSS doesn\'t spread, and with handing it to packet steering. On (default): all four rings.'));
		o.default = '1';
		o.rmempty = false;

		if (dsaGro != null) {
			o = s.option(form.Flag, 'dsa_gro', _('LAN frames in one pass'),
				_('What the LAN ports receive goes from the Ethernet driver straight into GRO on its port (lan1-5), in one pass rather than through eth0 first and then the port\'s own queue, a second pass in a softirq: less CPU for LAN traffic. Packet steering then runs on the ports instead of eth0. While anything takes the frames on eth0 itself (tcpdump -i eth0, tc or netfilter ingress on eth0), they take the usual path. Default: off.'));
			o.default = '0';
			o.rmempty = false;
		}

		if (dimPerRing != null) {
			o = s.option(form.Flag, 'rx_dim_per_ring', _('Interrupt moderation per ring'),
				_('Adaptive interrupt moderation holds an RX interrupt back to gather more packets, by how busy the traffic is. On: each ring by its own traffic, so a quiet ring isn\'t held back as long as the busiest one. Off (default): one setting, from all the rings, for all of them.'));
			o.default = '0';
			o.rmempty = false;
		}

		if (dimMaxUs != null) {
			o = s.option(form.Value, 'rx_dim_max_us', _('Longest RX interrupt delay (µs)'),
				_('The longest adaptive moderation may hold an RX interrupt back. 0 (default): as it picks, up to 260 µs. A cap such as 40 lowers the latency of a busy ring, for a little more CPU.'));
			o.datatype = 'uinteger';
			o.placeholder = '0';
		}

		o = s.option(form.Flag, 'napi_pin', _('Pin the NAPI threads'),
			_('Run each of the Ethernet driver\'s NAPI threads (TX, RX rings 0-3) only on the CPU that takes its interrupt: TX on CPU1, ring N on CPU N. Each ring\'s work then stays where its interrupt is, but a busy CPU can\'t hand it to another. Off (default): the scheduler places them. GL-MT6000 only.'));
		o.default = '0';
		o.rmempty = false;

		return m.render();
	}
});
