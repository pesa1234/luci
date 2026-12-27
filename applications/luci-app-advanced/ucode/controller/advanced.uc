// This is free software, licensed under the GNU General Public License v2.

'use strict';

return {
	// The address this browser reaches the router from, which the browser
	// itself does not know: the SQM line test steers its connections.
	action_client: function() {
		http.prepare_content('application/json');
		http.write_json({ address: http.getenv('REMOTE_ADDR') });
	}
};
