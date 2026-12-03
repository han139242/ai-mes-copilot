import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';

const base = new URL(process.argv[2] ?? 'https://localhost:15443');
const output = process.argv[3];
assert(output && process.env.RUNTIME_LOGIN_PASSWORD && process.env.NODE_EXTRA_CA_CERTS);
assert.equal(base.hostname, 'localhost');
assert.equal(base.protocol, 'https:');
assert(['15443','5443'].includes(base.port));

let token;
async function api(path, body) {
  const response = await fetch(new URL(path, base), {
    method: 'POST',
    signal: AbortSignal.timeout(8000),
    headers: {
      ...(token ? {Authorization: 'Bearer ' + token} : {}),
      ...(body ? {'Content-Type': 'application/json'} : {}),
    },
    ...(body ? {body: JSON.stringify(body)} : {}),
  });
  const data = await response.json();
  assert.equal(response.status, 200);
  assert.equal(data.code, 200);
  return data;
}

let socket;
try {
  const session = await api('/api/auth/login', {
    username: process.env.RUNTIME_LOGIN_USERNAME || 'admin',
    password: process.env.RUNTIME_LOGIN_PASSWORD,
  });
  token = session.token;
  assert(token);
  const {data} = await api('/api/dashboard/course-live-ticket');
  const ws = new URL('/api/dashboard/course-live', base);
  ws.protocol = 'wss:';
  ws.searchParams.set('ticket', data.ticket);
  socket = new WebSocket(ws);
  const hello = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('No authenticated WSS acknowledgement')), 7500);
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      if (message.type === 'connected') {
        clearTimeout(timer);
        resolve(message);
      }
    });
    socket.addEventListener('error', () => {
      clearTimeout(timer);
      reject(new Error('WSS handshake failed'));
    }, {once: true});
  });
  assert(['app-a','app-b'].includes(hello.instance));
  await writeFile(output, JSON.stringify({
    checkedAt: new Date().toISOString(), origin: base.origin, scheme: 'wss',
    endpoint: '/api/dashboard/course-live', certificateAndHostnameVerified: true,
    authenticatedHandshake: hello.type, instance: hello.instance,
  }, null, 2) + '\n');
  console.log('TLS-validated authenticated WSS reached ' + hello.instance);
} finally {
  socket?.close();
  if (token) await api('/api/auth/logout');
}
