'use strict';

import { mkdtemp, pipe, popen, readfile, rmdir, unlink, writefile } from 'fs';
import { cursor } from 'uci';

const PWDDB_PATH = '/etc/ksmbd/ksmbdpwd.db';
const ADDUSER_BIN = '/usr/sbin/ksmbd.adduser';

const validUsername = u =>
	type(u) == 'string' && length(u) >= 1 && length(u) <= 47 &&
	substr(u, 0, 1) != '-' && !match(u, /[[:cntrl:][:space:]:]/);

// The password is read line by line from the pipe
const validPassword = p =>
	type(p) == 'string' && length(p) >= 1 && length(p) <= 128 &&
	index(p, '\x00') == -1 && !match(p, /[\r\n]/);

function getShareUsers() {
	let ctx = cursor();
	let used = {};

	ctx.foreach('ksmbd', 'share', sec => {
		let raw = (type(sec.users) == 'array') ? join(' ', sec.users) : (sec.users || '');
		for (let u in filter(split(raw, /[\s,]+/), length))
			used[u] = true;
	});

	return keys(used);
}

function getUsers() {
	let lines = split(trim(readfile(PWDDB_PATH) || ''), '\n');
	return filter(map(lines, line => split(line, ':')[0]), length);
}

// The password goes to ksmbd.adduser through a pipe, typed twice as at
// the prompt, so it never shows up on the command line. Reading it from a
// pipe needs ksmbd-tools with "adduser: read the password from a pipe".
function runAdduser(argv, password) {
	let input;

	if (password != null) {
		input = pipe();
		if (!input)
			return { error: 'Failed to create a pipe' };

		input[1].write(password + '\n' + password + '\n');
		input[1].close();
	}

	let cmd = join(' ', [ ADDUSER_BIN, ...map(argv, a => `'${replace(a, "'", "'\\''")}'`) ]) +
		(input ? ' <&' + input[0].fileno() : '') + ' 2>&1';
	let proc = popen(cmd, 'r');
	let out = proc ? (proc.read('all') || '') : null;
	let rc = proc ? proc.close() : -1;

	if (input)
		input[0].close();

	if (!proc)
		return { error: 'Failed to execute ksmbd.adduser' };

	if (rc != 0) {
		// The prompts go to stdout too, keep only the errors
		let errors = [];

		for (let line in split(out, /[\r\n]/)) {
			let m = match(line, /ERROR:\s*(.*)$/);

			if (m)
				push(errors, m[1]);
		}

		return { error: length(errors) ? join('; ', errors) : 'ksmbd.adduser failed', code: rc };
	}

	return { success: true };
}

const methods = {
	listUsers: {
		args: {},
		call: () => ({ users: getUsers() })
	},
	setUser: {
		args: { username: 'str', password: 'str' },
		call: req => {
			let u = req.args?.username, p = req.args?.password;
			if (!validUsername(u) || !validPassword(p))
				return { error: 'Invalid username or password' };

			let flag = (index(getUsers(), u) >= 0) ? '-u' : '-a';
			return runAdduser([ flag, u ], p);
		}
	},
	deleteUser: {
		args: { username: 'str', force: true },
		call: req => {
			let u = req.args?.username;
			if (!validUsername(u))
				return { error: 'Invalid username' };

			if (!req.args?.force && index(getShareUsers(), u) >= 0)
				return { error: `User '${u}' is still used in a share` };

			let dir = mkdtemp('/tmp/.ksmbd-delete.XXXXXX');
			if (!dir)
				return { error: 'Failed to create temporary directory' };

			let path = `${dir}/ksmbd.conf`;
			let res = writefile(path, '#\n')
				? runAdduser([ '-C', path, '-d', u ])
				: { error: 'Failed to write temporary config file' };

			unlink(path);
			rmdir(dir);
			return res;
		}
	}
};

return { 'luci.ksmbd': methods };
