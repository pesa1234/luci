'use strict';
'require view';
'require fs';
'require ui';
'require form';
'require uci';
'require tools.widgets as widgets';
'require ksmbd.users as ksmbdUsers';

// Shares added at runtime (ksmbd-autoshare, ksmbd-hotplug) are kept in
// /var/run/config/ksmbd, which rpcd's uci does not see
var RUNTIME_CONFIG = '/var/run/config/ksmbd';

function parseRuntimeShares(data) {
	var shares = [], s = null;

	(data || '').split('\n').forEach(function(line) {
		var m = line.match(/^\s*config\s+(\S+)(?:\s+'?([^'\s]+)'?)?/);

		if (m) {
			s = (m[1] == 'share') ? { sid: m[2], opts: {} } : null;
			if (s)
				shares.push(s);
		}
		else if (s && (m = line.match(/^\s*option\s+(\S+)\s+(?:'((?:[^']|'\\'')*)'|(\S+))\s*$/))) {
			s.opts[m[1]] = (m[2] != null) ? m[2].replace(/'\\''/g, "'") : m[3];
		}
	});

	return shares;
}

// Replace some options of one section, keeping the rest of the file as is
function setRuntimeOptions(data, sid, values) {
	var out = [], cur = null;

	function flush() {
		var blank = [];

		if (cur != sid)
			return;

		while (out.length && out[out.length - 1].trim() == '')
			blank.unshift(out.pop());

		for (var opt in values)
			if (values[opt] != null && values[opt] !== '')
				out.push('\toption ' + opt + " '" + String(values[opt]).replace(/'/g, "'\\''") + "'");

		out.push.apply(out, blank);
	}

	(data || '').split('\n').forEach(function(line) {
		var m = line.match(/^\s*config\s+\S+(?:\s+'?([^'\s]+)'?)?/);

		if (m) {
			flush();
			cur = m[1];
		}
		else if (cur == sid && (m = line.match(/^\s*option\s+(\S+)/)) && m[1] in values) {
			return;
		}

		out.push(line);
	});
	flush();

	return out.join('\n');
}

function yesNo(value, dflt) {
	return /^(1|yes|on|true|enabled)$/.test(value != null ? value : dflt) ? _('Yes') : _('No');
}

function stripSlash(path) {
	return (path || '').replace(/\/+$/, '');
}

// The ksmbd init script skips a runtime share when a configured share
// has the same name or path
function isConfigured(share) {
	return uci.sections('ksmbd', 'share').some(function(s) {
		return (s.name != null && s.name == share.opts.name) ||
			(s.path != null && stripSlash(s.path) == stripSlash(share.opts.path));
	});
}

function editRuntimeShare(ctx, share) {
	var m = new form.JSONMap({ share: Object.assign({}, share.opts) }),
	    s = m.section(form.NamedSection, 'share', 'share'),
	    o;

	o = s.option(form.Value, 'name', _('Name'));
	o.rmempty = false;

	o = s.option(form.Value, 'path', _('Path'));
	o.readonly = true;

	o = s.option(form.Flag, 'browseable', _('Browse-able'));
	o.enabled = 'yes';
	o.disabled = 'no';
	o.default = 'yes';

	o = s.option(form.Flag, 'read_only', _('Read-only'));
	o.enabled = 'yes';
	o.disabled = 'no';
	o.default = 'yes'; // ksmbd.conf default

	o = s.option(form.Flag, 'guest_ok', _('Allow guests'));
	o.enabled = 'yes';
	o.disabled = 'no';
	o.default = 'no'; // ksmbd.conf default

	s.option(form.Value, 'users', _('Allowed users'));

	s.option(form.Flag, 'force_root', _('Force Root'));

	function formValues() {
		var values = {};

		[ 'name', 'browseable', 'read_only', 'guest_ok', 'users', 'force_root' ].forEach(function(opt) {
			values[opt] = L.toArray(m.lookupOption(opt, 'share'))[0].formvalue('share');
		});

		if (!values.name)
			values.name = share.opts.name;

		return values;
	}

	// Change the runtime share, it is gone once the device is unplugged
	function applyRuntime() {
		var values = formValues();

		return fs.read(RUNTIME_CONFIG).then(function(data) {
			if (!parseRuntimeShares(data).some(function(s) { return s.sid == share.sid }))
				throw new Error(_('The device has been unplugged'));

			return fs.write(RUNTIME_CONFIG, setRuntimeOptions(data, share.sid, values));
		}).then(function() {
			return fs.exec('/etc/init.d/ksmbd', [ 'reload' ]);
		}).then(function() {
			for (var opt in values) {
				if (values[opt] !== '')
					share.opts[opt] = values[opt];
				else
					delete share.opts[opt];
			}

			ui.hideModal();
			ctx.refresh();
		}).catch(function(err) {
			ui.addNotification(null, E('p', err.message), 'error');
		});
	}

	// Copy it to /etc/config/ksmbd, which wins over the runtime share.
	// The share is added from the save callback, after the form has been
	// parsed: parsing drops the options of sections it has not loaded yet.
	function savePermanent() {
		var values = Object.assign({}, share.opts, formValues());

		ui.hideModal();

		return ctx.map.save(function() {
			var sid = uci.add('ksmbd', 'share');

			for (var opt in values)
				if (values[opt] != null && values[opt] !== '')
					uci.set('ksmbd', sid, opt, values[opt]);
		}, true).then(function() {
			ctx.refresh();
			ui.changes.apply(true);
		}).catch(function(err) {
			ui.addNotification(null, E('p', err.message), 'error');
		});
	}

	return m.render().then(function(node) {
		ui.showModal(_('Edit share'), [
			node,
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, _('Cancel')), ' ',
				share.sid ? E('button', {
					'class': 'cbi-button cbi-button-apply',
					'click': ui.createHandlerFn(null, applyRuntime)
				}, _('Apply until unplugged')) : '', ' ',
				E('button', {
					'class': 'cbi-button cbi-button-positive important',
					'click': ui.createHandlerFn(null, savePermanent)
				}, _('Save permanently'))
			])
		], 'cbi-modal');
	});
}

function updateRuntimeShares(ctx) {
	cbi_update_table(ctx.table, ctx.shares.map(function(share) {
		// ksmbd.conf defaults: read only = yes, guest ok = no
		return [
			share.opts.name,
			share.opts.path,
			yesNo(share.opts.read_only, 'yes'),
			yesNo(share.opts.guest_ok, 'no'),
			isConfigured(share) ? E('em', _('Configured')) : E('button', {
				'class': 'cbi-button cbi-button-edit',
				'click': ui.createHandlerFn(null, editRuntimeShare, ctx, share)
			}, _('Edit'))
		];
	}), _('No automatic shares'));
}

function renderRuntimeShares(map, data) {
	var ctx = {
		map: map,
		shares: parseRuntimeShares(data),
		table: E('table', { 'class': 'table cbi-section-table' }, [
			E('tr', { 'class': 'tr table-titles' }, [
				E('th', { 'class': 'th' }, _('Name')),
				E('th', { 'class': 'th' }, _('Path')),
				E('th', { 'class': 'th' }, _('Read-only')),
				E('th', { 'class': 'th' }, _('Allow guests')),
				E('th', { 'class': 'th cbi-section-actions' })
			])
		])
	};

	ctx.refresh = function() {
		updateRuntimeShares(ctx);
	};
	ctx.refresh();

	return E('div', { 'class': 'cbi-section cbi-tblsection' }, [
		E('h3', _('Automatic shares')),
		E('div', { 'class': 'cbi-section-descr' },
			_('Shares added at runtime for removable devices, e.g. by ksmbd-autoshare. They are not stored in /etc/config/ksmbd and are removed when the device is unplugged. Edit a share to change it until the device is unplugged or to save it permanently.')),
		ctx.table
	]);
}

return view.extend({
	load: function() {
		return Promise.all([
			L.resolveDefault(fs.stat('/sbin/block'), null),
			L.resolveDefault(fs.stat('/etc/config/fstab'), null),
			L.resolveDefault(fs.exec('/usr/sbin/ksmbd.mountd', ['-V']), {}).then(function(res) { return L.toArray((res.stdout || '').match(/version : (\S+)/))[1] }),
			L.resolveDefault(fs.exec('/sbin/modinfo', ['ksmbd']), {}).then(function(res) { return L.toArray((res.stdout || '').match(/vermagic:\t(\S+)/))[1] }),
			ksmbdUsers.getUsers(true),
			L.resolveDefault(fs.read(RUNTIME_CONFIG), null)
		]);
	},

	syncDropdowns: function() {
		if (!this.usersOption || !this.usersMgr)
			return;

		var choices = (this.usersOption.baseChoices || []).slice();
		this.usersMgr.getEffectiveUsers().forEach(function(u) {
			if (choices.indexOf(u) === -1)
				choices.push(u);
		});

		this.usersOption.keylist = choices.slice();
		this.usersOption.vallist = choices.slice();

		uci.sections('ksmbd', 'share', L.bind(function(sec) {
			var dd = this.usersOption.getUIElement(sec['.name']);
			if (dd) {
				dd.clearChoices(false);
				dd.addChoices(choices, {});
			}
		}, this));
	},

	saveForm: function(ev) {
		return this.usersMgr.validate().then(L.bind(function() {
			var sections = this.usersMgr.getSectionsSnapshot();
			return this.super('handleSave', [ ev ]).then(function() {
				return sections;
			});
		}, this));
	},

	handleSave: function(ev) {
		return this.saveForm(ev).then(L.bind(function(sections) {
			return this.usersMgr.sync(sections);
		}, this)).catch(function(err) {
			if (err)
				ui.addNotification(null, E('p', err.message || err), 'danger');
		});
	},

	handleSaveApply: function(ev, mode) {
		var savedSections = null;

		return this.saveForm(ev).then(L.bind(function(sections) {
			savedSections = sections;
			return this.usersMgr.sync(sections);
		}, this)).then(L.bind(function(userChanged) {
			return uci.changes().then(L.bind(function(changes) {
				var hasUci = changes && Object.keys(changes).length > 0;
				if (!hasUci) {
					return this.usersMgr.deleteRemoved(savedSections, false).then(function(userDeleted) {
						ui.changes.setIndicator(0);
						ui.addTimeLimitedNotification(null, E('p',
							(userChanged || userDeleted)
								? _('Configuration changes applied.')
								: _('There are no changes to apply')
						), 5000, 'info');
					});
				}

				ui.changes.apply(mode == '0');
			}, this));
		}, this)).catch(function(err) {
			if (err)
				ui.addNotification(null, E('p', err.message || err), 'danger');
		});
	},

	handleReset: function(ev) {
		return this.super('handleReset', arguments).then(L.bind(function() {
			return this.usersMgr.reset();
		}, this));
	},

	render: function(stats) {
		var m, s, o, v, v2;
		v = '?';
		v2 = '?';

		this.usersMgr = new ksmbdUsers.Manager({
			dbUsers: stats[4] || [],
			getShareName: L.bind(function(sid) {
				var nameEl = this.nameOption && this.nameOption.getUIElement(sid);
				return nameEl ? nameEl.getValue() : null;
			}, this),
			getBaseChoices: L.bind(function() {
				return (this.usersOption && this.usersOption.baseChoices) || [];
			}, this),
			onUsersChanged: L.bind(this.syncDropdowns, this)
		});

		m = new form.Map('ksmbd', _('Network Shares'));

		if (stats[2])
			v = stats[2].trim();
		if (stats[3])
			v2 = stats[3].trim();
		if (v != v2)
			v = v + '/' + v2;
		s = m.section(form.TypedSection, 'globals', 'Ksmbd/Kmod Version ' + v);
		s.anonymous = true;

		s.tab('general',  _('General Settings'));
		s.tab('users',    _('Users'),
			_('Manage users and passwords stored in /etc/ksmbd/ksmbdpwd.db. Users assigned to a share cannot be deleted until removed from that share. Added users and password changes take effect immediately on Save and cannot be reverted; user deletions take effect on Save & Apply. Reloading the page before applying restores pending removals.'));
		s.tab('template', _('Edit Template'), _('Edit the template that is used for generating the ksmbd configuration.'));

		o = s.taboption('general', widgets.NetworkSelect, 'interface', _('Interface'),
			_('Listen only on the given interface or, if unspecified, on lan'));
		o.multiple = true;
		o.cfgvalue = (section_id => L.toArray(uci.get('ksmbd', section_id, 'interface')));
		o.write = function(section_id, formvalue) {
			var cfgvalue = this.cfgvalue(section_id),
			    oldNetworks = L.toArray(cfgvalue),
			    newNetworks = L.toArray(formvalue);
			oldNetworks.sort();
			newNetworks.sort();
			if (oldNetworks.join(' ') == newNetworks.join(' '))
				return;
			return uci.set('ksmbd', section_id, 'interface', newNetworks.join(' '));
		};

		o = s.taboption('general', form.Value, 'workgroup', _('Workgroup'));
		o.placeholder = 'WORKGROUP';

		o = s.taboption('general', form.Value, 'description', _('Description'));
		o.placeholder = 'Ksmbd on OpenWrt';

		o = s.taboption('general', form.Flag, 'allow_guest_ipc', _('Allow guest on IPC$.'),
			_('Add optional guest access to IPC$ share, disabled by default'));

		o = s.taboption('general', form.Flag, 'allow_legacy_protocols', _('Allow legacy (insecure) protocols/authentication.'),
			_('Allow legacy smb(v1)/Lanman connections, needed for older devices without smb(v2.1/3) support.'));

		o = s.taboption('users', form.DummyValue, '_users');
		o.renderWidget = L.bind(function() {
			return this.usersMgr.render();
		}, this);

		o = s.taboption('template', form.TextValue, '_tmpl',
			null,
			_("This is the content of the file '/etc/ksmbd/ksmbd.conf.template' from which your ksmbd configuration will be generated. \
			Values enclosed by pipe symbols ('|') should not be changed. They get their values from the 'General Settings' tab."));
		o.rows = 20;
		o.cfgvalue = function(section_id) {
			return fs.trimmed('/etc/ksmbd/ksmbd.conf.template');
		};
		o.write = function(section_id, formvalue) {
			return fs.write('/etc/ksmbd/ksmbd.conf.template', formvalue.trim().replace(/\r\n/g, '\n') + '\n');
		};

		s = m.section(form.TableSection, 'share', _('Shared Directories'),
			_('Please add directories to share. Each directory refers to a folder on a mounted device.'));
		s.anonymous = true;
		s.addremove = true;
		s.handleRemove = L.bind(function(section_id) {
			return Promise.resolve(
				form.TableSection.prototype.handleRemove.apply(this.shareSection, arguments)
			).then(L.bind(function() {
				this.usersMgr.removeShare(section_id);
			}, this));
		}, this);
		this.shareSection = s;

		o = s.option(form.Value, 'name', _('Name'));
		o.onchange = L.bind(function() {
			this.usersMgr.refreshUsage();
		}, this);
		this.nameOption = o;

		o = s.option(widgets.FolderSelect, 'path', _('Path'));
		o.rootPath = '/mnt';
		if (stats[0] && stats[1]) {
			o.titleref = L.url('admin', 'system', 'mounts');
		}

		o = s.option(form.Flag, 'browseable', _('Browse-able'));
		o.enabled = 'yes';
		o.disabled = 'no';
		o.default = 'yes';

		o = s.option(form.Flag, 'read_only', _('Read-only'));
		o.enabled = 'yes';
		o.disabled = 'no';
		o.default = 'no'; // ksmbd.conf default is 'yes'
		o.rmempty = false;

		s.option(form.Flag, 'force_root', _('Force Root'));

		o = s.option(widgets.UserSelect, 'users', _('Allowed users'));
		o.titleref = '#users';
		o.create = true;
		o.groups = [ '@', '+' ];
		o.multiple = true;
		o.delimiter = ',';
		o.rmempty = true;
		o.load = function(section_id) {
			return Promise.all([
				widgets.UserSelect.prototype.load.call(this, section_id),
				ksmbdUsers.getUsers()
			]).then(L.bind(function(res) {
				var users = res[1];

				this.baseChoices = (this.keylist || []).filter(function(u) {
					return users.indexOf(u) === -1;
				});

				for (var i = 0; i < users.length; i++) {
					if (!this.keylist || this.keylist.indexOf(users[i]) === -1)
						this.value(users[i]);
				}

				return res[0];
			}, this));
		};
		o.onchange = L.bind(function(ev, section_id, value) {
			this.usersMgr.setShareUsers(section_id, value);
		}, this);
		this.usersOption = o;

		o = s.option(form.Flag, 'guest_ok', _('Allow guests'));
		o.enabled = 'yes';
		o.disabled = 'no';
		o.default = 'yes'; // ksmbd.conf default is 'no'
		o.rmempty = false;

		o = s.option(form.Flag, 'inherit_owner', _('Inherit owner'));
		o.enabled = 'yes';
		o.disabled = 'no';
		o.default = 'no';

		o = s.option(form.Flag, 'hide_dot_files', _('Hide dot files'));
		o.enabled = 'yes';
		o.disabled = 'no';
		o.default = 'yes';

		o = s.option(widgets.FilePermissions, '_permissions', _('Permissions'));

		return m.render().then(L.bind(function(mapNode) {
			var usersLink = mapNode.querySelector('a[href="#users"]');
			if (usersLink) {
				usersLink.addEventListener('click', function(ev) {
					var tabLink = mapNode.querySelector('.cbi-tabmenu > li[data-tab="users"] > a');
					if (tabLink) {
						ev.preventDefault();
						tabLink.click();
						tabLink.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
					}
				});
			}

			return this.usersMgr.reset().then(function() {
				var nodes = [ mapNode ];

				// Only when the file exists, i.e. a runtime share was added since boot
				if (stats[5] != null)
					nodes.push(renderRuntimeShares(m, stats[5]));

				// Kept outside the map node, which is rebuilt on save
				return E('div', {}, nodes);
			});
		}, this));
	}
});
