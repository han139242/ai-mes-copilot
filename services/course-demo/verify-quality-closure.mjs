import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';

const cwd = fileURLToPath(new URL('.', import.meta.url));
const outFile = process.argv[2];
const stage2 = process.argv.includes('--stage2');
const database = stage2 ? 'mes_lamp_stage2_20261108' : 'mes_lamp_course';
const origin = stage2 ? process.env.COURSE_BENCH_ORIGIN : 'http://127.0.0.1:5281';
const port = stage2 ? process.env.COURSE_BENCH_MYSQL_PORT : null;
const dbUser = stage2 ? process.env.COURSE_BENCH_MYSQL_USER : null;
const expectedServer = stage2 ? '351' : '101';
if (stage2) {
  assert(/^http:\/\/127\.0\.0\.1:\d{4,5}$/.test(origin ?? '') && port === '3357');
  assert(dbUser && process.env.MYSQL_PWD, '需要本机备场 MySQL 配置');
}
const start = '2026-11-10';
const end = '2026-11-16';
const marker = `C4-PERF-${Date.now()}`;
const settings = stage2 ? '' : await readFile(new URL('.env', import.meta.url), 'utf8');
const password = stage2 ? process.env.RUNTIME_LOGIN_PASSWORD : settings.match(/^COURSE_LOGIN_PASSWORD=(.+)$/m)?.[1].trim();
assert(password, '需要本机课程配置');

function sql(statement) {
  const options = { cwd, input: statement, encoding: 'utf8', timeout: 20000, windowsHide: true };
  const result = stage2
    ? spawnSync(process.env.COURSE_BENCH_MYSQL ?? 'mysql.exe',
      ['--no-defaults', '--protocol=tcp', '-h', '127.0.0.1', '-P', port, '-u', dbUser,
        '-BNr', '--default-character-set=utf8mb4', database], options)
    : spawnSync('docker', ['compose', 'exec', '-T', 'mysql-primary', 'bash', '-c',
      'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -BNr --default-character-set=utf8mb4 mes_lamp_course'], options);
  if (result.status !== 0) throw new Error('教学 MySQL 读写失败');
  return result.stdout.trimEnd();
}

async function call(path, token, body) {
  const begin = performance.now();
  const res = await fetch(origin + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      Accept: 'application/json', 'Accept-Encoding': 'identity',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(12000),
  });
  const wire = await res.text();
  const payload = JSON.parse(wire);
  if (!res.ok || payload.code !== 200) throw new Error(`${path}: ${res.status}/${payload.code}`);
  return { payload, elapsedMs: performance.now() - begin, bytes: Buffer.byteLength(wire),
    instance: res.headers.get('X-MES-Instance'), requestId: res.headers.get('X-Request-ID'),
    dbServer: res.headers.get('X-Course-DB-Server') };
}

function counts(rows) {
  const period = rows.filter(({ createdTime }) => typeof createdTime === 'string'
    && createdTime.slice(0, 10) >= start && createdTime.slice(0, 10) <= end);
  const closed = period.filter(({ status }) => status === 'CLOSED').length;
  return { total: period.length, closed, rate: period.length ? Number((100 * closed / period.length).toFixed(2)) : null,
    openCount: rows.filter(({ status }) => status !== 'CLOSED').length };
}

function digests() {
  const rows = sql(`SELECT DIGEST_TEXT,COUNT_STAR,SUM_ROWS_SENT FROM performance_schema.events_statements_summary_by_digest
                    WHERE SCHEMA_NAME='${database}' AND DIGEST_TEXT LIKE '%qms_nonconforming_order%' AND DIGEST_TEXT LIKE 'SELECT%';`);
  return new Map(rows.split('\n').filter(Boolean).map((row) => {
    const [query, calls, rowsSent] = row.split('\t');
    return [query, { calls: Number(calls), rowsSent: Number(rowsSent) }];
  }));
}

const round = (value) => Number(value.toFixed(2));
function summarize(samples) {
  const sorted = samples.map(({ elapsedMs }) => elapsedMs).sort((a, b) => a - b);
  const percentile = (p) => round(sorted[Math.ceil(sorted.length * p) - 1]);
  return {
    samples: samples.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95),
    requestsPerSecondSequential: round(samples.length * 1000 / samples.reduce((sum, sample) => sum + sample.elapsedMs, 0)),
    medianResponseBytes: samples.map(({ bytes }) => bytes).sort((a, b) => a - b)[Math.ceil(samples.length / 2) - 1], errors: 0,
    nodes: [...new Set(samples.map(({ instance }) => instance))].sort(),
  };
}

assert.equal(sql('SELECT CONCAT(DATABASE(),":",@@server_id,":",@@read_only);'), database + ':' + expectedServer + ':0');
const auth = await call('/api/auth/login', null, { username: process.env.RUNTIME_LOGIN_USER || 'admin', password });
assert(auth.payload.token);
const token = auth.payload.token;
const page = '/api/qms/nonconforming-order/page?current=1&size=200';
const aggregate = `/api/qms/nonconforming-order/closure-statistics?beginDate=${start}&endDate=${end}`;
const cleanup = `DELETE FROM qms_nonconforming_order WHERE ncr_no LIKE '${marker}-%' AND remark='course-quality-closure-benchmark';`;
const fixture = Array.from({ length: 296 }, (_, i) => {
  const status = i % 11 === 0 ? 'NULL' : i % 3 === 0 ? "'CLOSED'" : "'PROCESSING'";
  let date = `2026-11-${String(10 + i % 7).padStart(2, '0')} 12:00:${String(i % 60).padStart(2, '0')}`;
  if (i === 0) date = '2026-11-10 00:00:00';
  else if (i === 1) date = '2026-11-16 23:59:59';
  else if (i === 2) date = '2026-11-17 00:00:00';
  else if (i >= 280) date = i % 2 === 0 ? null : '2026-11-09 08:00:00';
  const deleted = i >= 293 ? 1 : 0;
  return `('${marker}-${i}','课程性能样本','REWORK','SUBMITTED',${status},'course-quality-closure-benchmark',${date ? `'${date}'` : 'NULL'},${deleted})`;
});

const before = [];
const after = [];
let output;
let fixtureMayExist = false;
try {
  if (stage2) {
    const identity = await call('/api/trace/product-lot/page?current=1&size=1&consistentRead=true', token);
    assert.equal(identity.dbServer, expectedServer, '页面与受保护的测试写库必须是同一个主节点');
    assert.equal(sql('SELECT COUNT(*) FROM qms_nonconforming_order WHERE deleted_flag=0;'), '0', '需使用无既有不合格单的验收副本');
  }
  fixtureMayExist = true;
  sql(`INSERT INTO qms_nonconforming_order (ncr_no,defect_reason,disposition_type,approval_status,status,remark,created_time,deleted_flag)
       VALUES ${fixture.join(',')};`);
  const rows = sql("SELECT status,created_time FROM qms_nonconforming_order WHERE deleted_flag=0;").split('\n').map((row) => {
    const [status, createdTime] = row.split('\t');
    return { status: status === 'NULL' ? null : status, createdTime: createdTime === 'NULL' ? null : createdTime };
  });
  const expected = counts(rows);
  const [original, improved] = await Promise.all([call(page, token), call(aggregate, token)]);
  assert.equal(original.payload.data.records.length, 200);
  const legacyResult = counts(original.payload.data.records);
  assert(expected.total > 200 && legacyResult.total < expected.total);
  assert.deepEqual(improved.payload.data, expected);
  for (let i = 0; i < 6; i += 1) {
    await call(page, token);
    await call(aggregate, token);
  }
  const baseDigests = digests();
  for (let i = 0; i < 60; i += 1) {
    const variants = i % 2 === 0 ? [[page, before], [aggregate, after]] : [[aggregate, after], [page, before]];
    for (const [path, samples] of variants) {
      const { payload, ...sample } = await call(path, token);
      if (samples === after) assert.deepEqual(payload.data, expected);
      samples.push(sample);
    }
  }
  const sqlEvidence = [...digests()].map(([query, result]) => ({
    query, calls: result.calls - (baseDigests.get(query)?.calls ?? 0),
    rowsSent: result.rowsSent - (baseDigests.get(query)?.rowsSent ?? 0),
  })).filter(({ calls }) => calls > 0);
  if (process.argv.includes('--require-sql')) {
    const paginationCount = sqlEvidence.find(({ query }) => /COUNT\s*\(\s*\*\s*\)/i.test(query));
    const paginationRows = sqlEvidence.find(({ query }) => /LIMIT\s+\?/i.test(query));
    const aggregation = sqlEvidence.find(({ query }) => /COUNT\s*\(\s*CASE\s+WHEN/i.test(query));
    assert.deepEqual([paginationCount?.calls, paginationCount?.rowsSent], [60, 60], 'Missing 60 pagination counts');
    assert.deepEqual([paginationRows?.calls, paginationRows?.rowsSent], [60, 12000], 'Missing 60 paginated query samples');
    assert.deepEqual([aggregation?.calls, aggregation?.rowsSent], [60, 60], 'Missing 60 one-row aggregation samples');
  }
  output = { timestamp: new Date().toISOString(), origin, dateRange: [start, end], load: '6 warm-ups, 60 samples for each variant, concurrency 1, alternating order, identity encoding',
    rowCount: rows.length, legacyResult, expected, actual: improved.payload.data, legacy: summarize(before), aggregate: summarize(after),
    database, serverId: Number(expectedServer), sqlEvidence, raw: { legacy: before, aggregate: after } };
} finally {
  try {
    if (fixtureMayExist) {
      sql(cleanup);
      assert.equal(sql(`SELECT COUNT(*) FROM qms_nonconforming_order WHERE ncr_no LIKE '${marker}-%';`), '0');
    }
  } finally {
    await call('/api/auth/logout', token, {});
  }
}
output.fixtureRemoved = true;
if (outFile) await writeFile(outFile, JSON.stringify(output, null, 2));
const { raw, ...summary } = output;
console.log(JSON.stringify(summary, null, 2));
