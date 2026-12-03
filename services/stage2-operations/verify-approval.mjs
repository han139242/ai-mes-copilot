import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { setTimeout as wait } from 'node:timers/promises';
import { promisify } from 'node:util';

const [base, statePath, outputPath, mode, priorPath, browserPath] = process.argv.slice(2);
assert(['http://127.0.0.1:5418', 'http://127.0.0.1:5181'].includes(base), 'Use the local Stage 2 entry');
assert(/[/\\]lamp-order-rehearsal-5181-\d{8}-proof[/\\]result\.json$/i.test(statePath), 'Use the proof rehearsal state');
assert(['--approve', '--watch', '--recheck'].includes(mode), 'Specify --approve, --watch, or --recheck');
assert(outputPath.endsWith('.json'), 'Specify the JSON evidence file');
const state = JSON.parse(await readFile(statePath, 'utf8'));
const { reportId, reportNo } = state.pendingCourseReport ?? {};
assert(Number.isSafeInteger(reportId) && reportId > 0 && /^[A-Z0-9-]+$/i.test(reportNo), 'Invalid proof report');
const recheck = mode === '--recheck';
const prior = recheck ? JSON.parse(await readFile(priorPath, 'utf8')) : null;
const browser = recheck ? JSON.parse(await readFile(browserPath, 'utf8')) : null;
if (recheck) {
  assert(priorPath !== outputPath, 'Preserve the original observer evidence');
  for (const record of [prior, browser]) {
    assert.deepEqual([record.origin, record.reportId, record.reportNo], [base, reportId, reportNo]);
  }
  assert.equal(browser.observed.eventId, prior.commit.eventId);
  assert.equal(Number(browser.baseline), prior.dashboard.previous);
  assert.equal(Number(browser.observed.quantity), prior.dashboard.current);
  assert(Number.isFinite(browser.domMs) && browser.domMs >= 0);
}
const credentials = {
  username: process.env.RUNTIME_LOGIN_USER,
  password: process.env.RUNTIME_LOGIN_PASSWORD,
};
assert(credentials.username && credentials.password, 'Load local rehearsal credentials before verification');

const run = promisify(execFile);
const runtime = process.env.MES_STAGE2_RUNTIME || 'D:/AI-MES-Stage2';
const localSettings = await readFile(runtime + '/operations/.env', 'utf8');
function managementAuth(account, key) {
  const line = localSettings.split(/\r?\n/).find((entry) => entry.startsWith(`${key}=`));
  assert(line, `Missing local ${key} setting`);
  return 'Basic ' + Buffer.from(account + ':' + line.slice(key.length + 1).trim()).toString('base64');
}
async function management(port, path, account, key, body) {
  const response = await fetch(`http://127.0.0.1:${port}${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: managementAuth(account, key), 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(6000),
  });
  assert.equal(response.status, 200, path);
  return response.json();
}
async function query(node, statement) {
  const dockerName = `stage2-native-mysql-${node}`;
  const mysql = 'export MYSQL_PWD="$MYSQL_ROOT_PASSWORD"; exec mysql --protocol=SOCKET -uroot ' +
    '--batch --skip-column-names --default-character-set=utf8mb4 mes_lamp_stage2_20261108 -e "$1"';
  const { stdout } = await run('docker', ['exec', dockerName, 'sh', '-c', mysql, 'mysql', statement],
    { encoding: 'utf8', timeout: 6000, windowsHide: true });
  return stdout.trim().split('\t');
}

let token;
async function api(path, method = 'GET', body) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(12000),
  });
  const result = await response.json();
  assert.equal(response.status, 200, `${method} ${path}`);
  assert.equal(result.code, 200, `${method} ${path}`);
  return { result, requestId: response.headers.get('x-request-id'), instance: response.headers.get('x-mes-instance') };
}

function frame(socket, predicate, timeout) {
  return new Promise((resolve, reject) => {
    const deadline = setTimeout(() => finish(new Error('Expected WebSocket frame did not arrive')), timeout);
    function finish(error, value) {
      clearTimeout(deadline);
      socket.removeEventListener('message', receive);
      socket.removeEventListener('error', fail);
      if (error) reject(error);
      else resolve(value);
    }
    function receive({ data }) {
      const message = JSON.parse(data);
      if (predicate(message)) finish(null, { message, receivedAt: performance.now() });
    }
    function fail() { finish(new Error('Failed to open the live WebSocket')); }
    socket.addEventListener('message', receive);
    socket.addEventListener('error', fail, { once: true });
  });
}

const reportQuery = `SELECT @@server_id,r.report_no,r.audit_status,COALESCE(l.lot_no,'-'),COALESCE(o.event_id,'-'),
  COALESCE(o.state,'-'),COALESCE(n.processed_at,'-') FROM mfg_work_report r
  LEFT JOIN trace_product_lot l ON l.source_report_id=r.report_id AND l.deleted_flag=0
  LEFT JOIN course_report_outbox o ON o.report_id=r.report_id
  LEFT JOIN course_report_notice n ON n.event_id=o.event_id
  WHERE r.report_id=${reportId} AND r.deleted_flag=0`;
const dashboard = '/api/dashboard/';
const materialRows = ({ materials }) => materials.map(({ batchNo, usedQuantity, source }) =>
  JSON.stringify([batchNo, Number(usedQuantity), source])).sort();
const evidence = { origin: base, mode, reportId, reportNo, verifiedAt: new Date().toISOString() };
let socket;
try {
  token = (await api('/api/auth/login', 'POST', credentials)).result.token;
  assert(token);
  const route = await fetch(base + '/api/mfg/work-order/page?current=1&size=1&consistentRead=true', {
    headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(8000),
  });
  assert.equal(route.headers.get('x-course-db-server'), '351', 'Approval is restricted to the native Stage 2 database');
  const initial = await query('source', reportQuery);
  assert.deepEqual(initial.slice(0, 3), ['351', reportNo, recheck ? 'APPROVED' : 'SUBMITTED']);
  const before = recheck ? null : await api(dashboard + 'summary');
  const date = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const previousDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(Date.now() - 6 * 86400000);
  const trendPath = `${dashboard}production-trend?beginDate=${previousDate}&endDate=${date}`;
  const earlierTrend = recheck ? null : await api(trendPath);
  const currentDay = ({ result }) => result.data.find((item) => item.date === date);
  const seen = [];
  if (!recheck) {
    const ticket = (await api(dashboard + 'course-live-ticket', 'POST')).result.data.ticket;
    socket = new WebSocket(base.replace('http:', 'ws:') + dashboard + 'course-live?ticket=' + encodeURIComponent(ticket));
    evidence.viewer = (await frame(socket, ({ type }) => type === 'connected', 10000)).message.instance;
    socket.addEventListener('message', ({ data }) => seen.push({ message: JSON.parse(data), receivedAt: performance.now() }));
  }

  let elapsedOrigin;
  if (mode === '--approve') {
    elapsedOrigin = performance.now();
    const audit = await api(`/api/mfg/work-report/${reportId}/audit`, 'PUT', {
      auditResult: 'APPROVED', auditComment: '课程备场验证样本，独立于留给老师的待审单',
    });
    evidence.approval = { requestId: audit.requestId, instance: audit.instance, elapsedMs: Math.round(performance.now() - elapsedOrigin) };
  } else if (!recheck) {
    console.log(`Waiting for a real approval of dedicated proof report ${reportNo}.`);
  }

  let main;
  let replica;
  const started = performance.now();
  const observedTimeout = mode === '--watch' ? 180000 : 15000;
  while (performance.now() - started < observedTimeout) {
    [main, replica] = await Promise.all([query('source', reportQuery), query('replica', reportQuery)]);
    if (main[2] === 'APPROVED' && main[5] === 'SENT' && main[6] !== '-' && replica.slice(1).join('\t') === main.slice(1).join('\t')) break;
    await wait(mode === '--approve' ? 120 : 600);
  }
  assert.deepEqual([main[0], replica[0], main[1], main[2], main[5]], ['351', '352', reportNo, 'APPROVED', 'SENT']);
  assert.deepEqual(replica.slice(1), main.slice(1));
  const [, , auditStatus, lotNo, eventId, brokerState, noticeAt] = main;
  assert(/^[\da-f-]{36}$/i.test(eventId) && noticeAt !== '-');
  evidence.commit = { sourceServer: 351, replicaServer: 352, auditStatus, lotNo, eventId, brokerState, noticeAt,
    observedAt: new Date().toISOString(),
    observedMs: elapsedOrigin === undefined ? null : Math.round(performance.now() - elapsedOrigin) };

  const lot = `/api/trace/product-lot/${encodeURIComponent(lotNo)}`;
  if (recheck) {
    assert.deepEqual([lotNo, eventId, noticeAt], [prior.commit.lotNo, prior.commit.eventId, prior.commit.noticeAt]);
    evidence.commit.observedAt = prior.commit.observedAt;
    evidence.dashboard = prior.dashboard;
    evidence.browser = { eventId, domMs: browser.domMs, observed: browser.observed, teacherNo: browser.teacherNo };
  } else {
    const after = await api(dashboard + 'summary');
    const laterTrend = await api(trendPath);
    const previous = Number(before.result.data.todayQualifiedQuantity);
    const current = Number(after.result.data.todayQualifiedQuantity);
    evidence.dashboard = { previous, current, increment: current - previous, requestId: after.requestId,
      dayTrendBefore: currentDay(earlierTrend), dayTrendAfter: currentDay(laterTrend) };
    const reportFrame = seen.find(({ message }) => message.eventId === eventId);
    assert(reportFrame, 'The audit event was not observed by the open viewer');
    evidence.frame = { ...reportFrame.message,
      observedAt: new Date(performance.timeOrigin + reportFrame.receivedAt).toISOString(),
      elapsedMs: elapsedOrigin === undefined ? null : Math.round(reportFrame.receivedAt - elapsedOrigin) };
  }
  const soap = await api(lot + '/course-soap');
  const graphDeadline = performance.now() + 3500;
  let graph;
  while (performance.now() < graphDeadline) {
    try {
      graph = await api(lot + '/course-graph');
      if (materialRows(graph.result.data).join('\n') === materialRows(soap.result.data).join('\n')) break;
    } catch (error) {
      if (performance.now() >= graphDeadline) throw error;
    }
    await wait(120);
  }
  assert(graph, 'The live Neo4j projection did not become available');
  const { data } = graph.result;
  assert.equal(data.lotNo, lotNo);
  const identity = (record) => [record.lotNo, record.workOrderNo, record.status, Number(record.qualifiedQuantity)];
  assert.deepEqual(identity(soap.result.data), identity(data));
  assert.deepEqual(materialRows(soap.result.data), materialRows(data));
  evidence.trace = { graphRequest: graph.requestId, soapRequest: soap.requestId, observedAt: new Date().toISOString(), data };
  assert.equal(evidence.dashboard.increment, 10);
  assert.equal(evidence.dashboard.dayTrendAfter.qualifiedQuantity - evidence.dashboard.dayTrendBefore.qualifiedQuantity, 10);
  assert.equal(data.materials.length, 7);

  assert(/^[A-Z0-9-]+$/i.test(lotNo), 'Unexpected proof lot number');
  const soapEnvelope = await fetch(base + '/course-soap/', {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/xml; charset=utf-8' },
    body: '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"><s:Body>' +
      '<GetBatchTraceRequest xmlns="urn:ai-mes:course:batch-trace:v1"><lotNo>' + lotNo + '</lotNo>' +
      '</GetBatchTraceRequest></s:Body></s:Envelope>',
    signal: AbortSignal.timeout(6000),
  });
  assert.equal(soapEnvelope.status, 200);
  const xml = await soapEnvelope.text();
  assert(xml.includes(data.workOrderNo) && data.materials.every((material) => xml.includes(material.batchNo)));
  await writeFile(outputPath.replace(/\.json$/, '.soap.xml'), xml);
  const rawGraph = await management(17474, '/db/neo4j/tx/commit', 'neo4j', 'OPS_NEO4J_PASSWORD', {
    statements: [{ statement: 'MATCH (p:ProductLot {lotNo:$lot})-[r:USED_BATCH]->(m) RETURN m.batchNo,r.usedQuantity',
      parameters: { lot: lotNo } }],
  });
  assert.deepEqual(rawGraph.errors, []);
  const pairs = data.materials.map(({ batchNo, usedQuantity }) => JSON.stringify([batchNo, Number(usedQuantity)])).sort();
  assert.deepEqual(rawGraph.results[0].data.map(({ row }) => JSON.stringify(row)).sort(), pairs);
  evidence.trace.neo4j = { relations: rawGraph.results[0].data.length, matchesSoapAndBusiness: true };

  const queue = 'course.mes.report-notifications';
  const queueState = await management(15673, `/api/queues/%2F/${queue}`, 'stage2_ops', 'OPS_RABBIT_PASSWORD');
  assert(queueState.durable && queueState.consumers > 0);
  const [payload] = await query('source', `SELECT payload FROM course_report_outbox WHERE event_id='${eventId}'`);
  assert.equal(JSON.parse(payload).eventId, eventId);
  const replayStarted = new Date().toISOString();
  const replay = await management(15673, '/api/exchanges/%2F/amq.default/publish', 'stage2_ops', 'OPS_RABBIT_PASSWORD', {
    properties: { message_id: eventId, content_type: 'application/json', delivery_mode: 2 },
    routing_key: queue, payload, payload_encoding: 'string',
  });
  assert(replay.routed);
  const workerTag = `course-mq state=processed eventId=${eventId}`;
  let delivered = false;
  for (let attempt = 0; attempt < 12 && !delivered; attempt++) {
    const { stdout, stderr } = await run('docker', ['logs', '--since', replayStarted, 'stage2-mes-production-worker-1'],
      { encoding: 'utf8', timeout: 6000, windowsHide: true });
    delivered = (stdout + stderr).includes(workerTag);
    if (!delivered) await wait(200);
  }
  assert(delivered, 'The worker did not log delivery of the repeated proof event');
  const notice = await query('source', `SELECT COUNT(*),MIN(processed_at) FROM course_report_notice WHERE event_id='${eventId}'`);
  assert.deepEqual(notice, ['1', noticeAt]);
  evidence.rabbit = { queue, consumers: queueState.consumers, eventId, repeatedDelivery: true, distinctNotices: Number(notice[0]) };
  evidence.pass = true;
} catch (error) {
  evidence.pass = false;
  evidence.error = error.message;
  process.exitCode = 1;
} finally {
  if (socket) socket.close();
  if (token) await api('/api/auth/logout', 'POST').catch(() => {});
  await writeFile(outputPath, `${JSON.stringify(evidence, null, 2)}\n`);
  console.log(JSON.stringify(evidence, null, 2));
}
