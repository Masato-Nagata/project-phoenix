'use strict';
// Listener probe (task 4.12, M4-1C1e). Plan-only artefact: it has NOT been run by the author of this change.
// It is started in a container that joins the network namespace of the target (`--network container:<id>`). It only reads the files
// /proc/net/tcp, tcp6, udp, udp6 and /proc/net/dev and prints one line `PHX_LISTENER_OBS {json}`. It opens no socket and writes nothing.
const fs = require('fs');
const out = { schema: 'phx-listener-obs/1', tables: {}, dev: null };
for (const t of ['tcp', 'tcp6', 'udp', 'udp6']) {
  try { out.tables[t] = { status: 'ok', text: fs.readFileSync('/proc/net/' + t, 'utf8') }; }
  catch (e) { out.tables[t] = { status: 'error:' + ((e && e.code) || 'unknown'), text: '' }; }
}
try { out.dev = { status: 'ok', text: fs.readFileSync('/proc/net/dev', 'utf8') }; }
catch (e) { out.dev = { status: 'error:' + ((e && e.code) || 'unknown'), text: '' }; }
process.stdout.write('PHX_LISTENER_OBS ' + JSON.stringify(out) + '\n');
