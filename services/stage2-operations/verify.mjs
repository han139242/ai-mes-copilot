import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import { gunzipSync } from 'node:zlib';

const base = new URL(process.argv[2] ?? 'http://127.0.0.1:5181');
assert(['127.0.0.1', 'localhost'].includes(base.hostname) && base.protocol === 'http:');
const production = process.argv.includes('--production');
const runtime = process.env.MES_STAGE2_RUNTIME || 'D:/AI-MES-Stage2';
const settings = await readFile(runtime + '/operations/.env', 'utf8');
const brokerPassword = process.env.COURSE_VERIFY_RABBIT_PASSWORD || settings.match(/^OPS_RABBIT_PASSWORD=([^\r\n]+)/m)?.[1];
const brokerPort = Number(process.env.COURSE_VERIFY_RABBIT_PORT || '55673');
assert(Number.isInteger(brokerPort) && brokerPort > 0 && brokerPort < 65536, 'Invalid RabbitMQ management port');
const password = process.env.RUNTIME_LOGIN_PASSWORD;
assert(brokerPassword && password, 'Local test configuration is incomplete');

let token;
async function api(path, { method = 'GET', body, anonymous = false } = {}) {
  const response = await fetch(new URL(path, base), {
    method,
    headers: {
      ...(token && !anonymous ? { Authorization: 'Bearer ' + token } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(12000),
  });
  assert.equal(response.status, 200, method + ' ' + path);
  const json = await response.json();
  assert.equal(json.code, 200, method + ' ' + path);
  return { json, headers: response.headers };
}

function raw(path, encoding, timeout = 8000) {
  return new Promise((resolve, reject) => {
    const request = http.get(new URL(path, base), {
      headers: { 'Accept-Encoding': encoding, Authorization: 'Bearer ' + token },
      timeout,
    }, (response) => {
      const parts = [];
      response.on('data', (part) => parts.push(part));
      response.on('end', () => resolve({ bytes: Buffer.concat(parts), headers: response.headers, status: response.statusCode }));
      response.on('error', reject);
    });
    request.on('timeout', () => request.destroy(new Error(`HTTP check timed out for ${path}`)));
    request.on('error', reject);
  });
}

function nextFrame(socket, predicate) {
  return new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Expected WebSocket frame did not arrive')), 7000);
    socket.addEventListener('message', ({ data }) => {
      const value = JSON.parse(data);
      if (predicate(value)) {
        clearTimeout(timeout);
        resolve(value);
      }
    });
    socket.addEventListener('error', () => {
      clearTimeout(timeout);
      reject(new Error('WebSocket connection failed'));
    }, { once: true });
  });
}

const result = {入口: base.origin, 核验时间: new Date().toISOString()};
const sockets = [];
try {
  const challenge = await api('/api/auth/face/identify-challenge', { method: 'POST', body: {}, anonymous: true });
  assert(challenge.json.data.challengeId);
  result.原有刷脸挑战 = true;

  const auth = await api('/api/auth/login', { method: 'POST', body: { username: process.env.RUNTIME_LOGIN_USER || 'admin', password }, anonymous: true });
  token = auth.json.token;
  assert(token);
  const face = await api('/api/auth/face/me');
  assert(face.json.data);
  result.原有密码账号及个人状态 = true;

  const options = (await api('/api/dashboard/course-rmi-options')).json.data;
  const shiftResponse = await api('/api/dashboard/course-rmi?date=' + options.date);
  const shift = shiftResponse.json.data;
  assert(shift.station && shift.shift && Number.isFinite(shift.reportCount));
  result.班次RMI = {
    日期: options.date,
    笔数: shift.reportCount,
    合格: shift.qualifiedQuantity,
    请求: shiftResponse.headers.get('x-request-id'),
  };
  const stations = (await api('/api/dashboard/course-shopfloor')).json.data;
  assert(stations.length > 0);
  result.车间工位 = stations.length;
  const wsdl = await fetch(new URL('/course-soap/batch-trace.wsdl', base), { signal: AbortSignal.timeout(8000) });
  assert.equal(wsdl.status, 200);
  assert.match(await wsdl.text(), /GetBatchTrace/);

  let match;
  const requiredMaterialCount = process.argv.includes('--require-materials') ? 7 : null;
  const lots = (await api('/api/trace/product-lot/page?current=1&size=15')).json.data.records;
  for (const { lotNo } of lots) {
    const item = '/api/trace/product-lot/' + encodeURIComponent(lotNo) + '/course-';
    const soapResponse = await api(item + 'soap');
    const soap = soapResponse.json.data;
    if ((match && !soap.materials.length) || (requiredMaterialCount && soap.materials.length !== requiredMaterialCount)) continue;
    const graph = (await api(item + 'graph')).json.data;
    const materialLines = (record) => record.materials.map(
      ({ batchNo, usedQuantity, source }) => JSON.stringify([batchNo, Number(usedQuantity), source]),
    ).sort();
    assert.equal(soap.lotNo, graph.lotNo);
    assert(soap.workOrderNo && soap.workOrderNo === graph.workOrderNo);
    assert.deepEqual(materialLines(soap), materialLines(graph));
    match = {
      批次: lotNo,
      工单: soap.workOrderNo,
      用料: soap.materials.length,
      请求: soapResponse.headers.get('x-request-id'),
    };
    if (soap.materials.length) break;
  }
  assert(match, requiredMaterialCount ? 'No batch with seven verified material relations' : 'No source-backed order and lot relation found');
  const missingBatchPath = '/api/trace/product-lot/VERIFY-MISSING-' + randomUUID() + '/course-soap';
  const missingBatch = await fetch(new URL(missingBatchPath, base), {
    headers: { Authorization: 'Bearer ' + token },
    signal: AbortSignal.timeout(8000),
  });
  assert.equal((await missingBatch.json()).code, 404);
  result.同一批次SOAP与Neo4j = match;
  result.SOAP未找到批次 = { 请求: missingBatch.headers.get('x-request-id'), 返回: 404 };

  const productPath = '/api/mdm/product/page?current=1&size=200';
  await api(productPath);
  const product = await api(productPath);
  assert.equal(product.headers.get('x-course-cache'), 'HIT');
  const revision = Number(product.headers.get('x-course-revision'));
  assert(Number.isSafeInteger(revision) && revision >= 1);
  result.Memcached = { 命中: true, 版本: revision };

  const nodes = new Set();
  for (let index = 0; index < 8; index++) nodes.add((await api('/api/auth/info')).headers.get('x-mes-instance'));
  assert.deepEqual([...nodes].sort(), ['app-a', 'app-b']);
  result.Nginx应用节点 = [...nodes];

  const routes = {};
  for (const path of ['/api/mfg/work-order/page', '/api/wms/inbound-order/page', '/api/trace/product-lot/page']) {
    const { headers } = await api(path + '?current=1&size=2');
    const fresh = await api(path + '?current=1&size=2&consistentRead=true');
    routes[path] = {
      普通: headers.get('x-course-db-route'),
      数据库: headers.get('x-course-db-server'),
      强一致: fresh.headers.get('x-course-db-route'),
      强一致数据库: fresh.headers.get('x-course-db-server'),
    };
  }
  if (process.argv.includes('--require-replica')) {
    for (const route of Object.values(routes)) {
      assert.equal(route.普通, 'replica');
      assert.equal(route.强一致, 'primary');
      assert.notEqual(route.数据库, route.强一致数据库);
      if (production) assert.deepEqual([route.数据库, route.强一致数据库], ['352', '351']);
    }
  }
  result.实际数据库路由 = routes;

  const { json: ticket } = await api('/api/dashboard/course-live-ticket', { method: 'POST' });
  const address = new URL('/api/dashboard/course-live', base);
  address.protocol = 'ws:';
  address.searchParams.set('ticket', ticket.data.ticket);
  const socket = new WebSocket(address);
  sockets.push(socket);
  const hello = await nextFrame(socket, (frame) => frame.type === 'connected');
  const eventId = randomUUID();
  const frame = nextFrame(socket, (message) => message.eventId === eventId);
  const broker = await fetch(`http://127.0.0.1:${brokerPort}/api/exchanges/%2F/course.mes.events/publish`, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from('stage2_ops:' + brokerPassword).toString('base64'),
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      properties: {},
      routing_key: 'dashboard.equipment',
      payload: JSON.stringify({ eventId, recordedAt: new Date().toISOString() }),
      payload_encoding: 'string',
    }),
    signal: AbortSignal.timeout(6000),
  });
  assert.equal(broker.status, 200);
  assert.equal((await broker.json()).routed, true);
  assert.equal((await frame).type, 'equipment-changed');
  result.RabbitMQ转WebSocket = { 事件: eventId, 节点: hello.instance, 口径: '诊断消息，无业务写入' };

  const exportStarted = performance.now();
  const zip = await raw('/api/mfg/work-report/excel', 'identity', 24000);
  assert.equal(zip.status, 200);
  assert.equal(zip.bytes.subarray(0, 2).toString(), 'PK');
  result.POI导出 = zip.bytes.length;
  result.POI导出观测 = { 耗时毫秒: Math.round(performance.now() - exportStarted), 节点: zip.headers['x-mes-instance'] };
  const quality = await api('/api/qms/nonconforming-order/closure-statistics?beginDate=2026-11-01&endDate=2026-12-02');
  assert(typeof quality.json.data === 'object');
  result.质量数据库聚合 = quality.json.data;

  result.Gzip = {};
  let assets = ['/src/pages/login/index.vue'];
  if (production) {
    const shell = await raw('/', 'identity');
    assert.equal(shell.status, 200);
    const html = shell.bytes.toString('utf8');
    const script = html.match(/<script\b[^>]*\bsrc="(\/assets\/[^"/]+\.js)"/i)?.[1];
    const style = html.match(/<link\b[^>]*\bhref="(\/assets\/[^"/]+\.css)"/i)?.[1];
    assert(script && style, 'HTML should reference hashed JS and CSS from Vite dist');
    const devSource = await raw('/src/pages/login/index.vue', 'identity');
    assert.equal(devSource.status, 404, 'Production must not expose Vite source files');
    assets = [script, style];
    result.生产构建 = { 静态资源: assets, Vite源码路径状态: devSource.status };
  }
  for (const path of [...assets, productPath]) {
    const [plain, gzip] = await Promise.all([raw(path, 'identity'), raw(path, 'gzip')]);
    assert.equal(plain.status, 200);
    assert.equal(gzip.status, 200);
    assert.equal(gzip.headers['content-encoding'], 'gzip');
    assert.deepEqual(gunzipSync(gzip.bytes), plain.bytes);
    result.Gzip[path] = [plain.bytes.length, gzip.bytes.length];
  }
  console.log(JSON.stringify(result, null, 2));
} finally {
  sockets.forEach((socket) => socket.close());
  if (token) await api('/api/auth/logout', { method: 'POST' });
}
