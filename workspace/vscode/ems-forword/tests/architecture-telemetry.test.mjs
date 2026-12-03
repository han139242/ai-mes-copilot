import test from 'node:test';
import assert from 'node:assert/strict';
import {
  architectureLive, architectureSummary, beginMeasurement, clearTelemetry,
  parseArchitectureHeaders, recordLiveEvent, recordResponse, requestTrace,
} from '../src/stores/architectureTelemetry.js';

function capture(headers, elapsed = 10) {
  const span = { ...beginMeasurement(), start: 1000 };
  recordResponse({
    config: { url: '/api/mfg/work-order/page?keyword=private', method: 'get', architectureMeasurement: span },
    headers,
    status: 200,
  }, span.start + elapsed);
}

test('captures only six response headers, accepting fetch and Axios/plain header representations', () => {
  const headers = {
    'X-MES-INSTANCE': 'app-a', 'X-Request-ID': 'id1', 'X-Course-DB-Route': 'replica',
    'X-Course-DB-Server': '352', 'X-Course-Cache': 'HIT', 'X-Course-Revision': '7',
    authorization: 'redacted',
  };
  const fields = { instance: 'app-a', requestId: 'id1', route: 'replica', server: '352', cache: 'HIT', revision: '7' };
  assert.deepEqual(parseArchitectureHeaders(headers), fields);
  assert.deepEqual(parseArchitectureHeaders(new Headers(headers)), fields);
  assert.equal(parseArchitectureHeaders({}).requestId, '');
});

test('the ring retains exactly the latest forty responses in completion order and omits query strings', () => {
  clearTelemetry();
  for (let index = 0; index < 85; index++) {
    capture({ 'x-request-id': String(index) });
  }
  assert.equal(requestTrace.value.length, 40);
  assert.equal(requestTrace.value[0].requestId, '84');
  assert.equal(requestTrace.value.at(-1).requestId, '45');
  assert.equal(requestTrace.value[0].path, '/api/mfg/work-order/page');
  assert.equal(requestTrace.value[0].elapsedMs, 10);
});

test('aggregates node, route and cache samples without inferring missing headers or counting bypass as misses', () => {
  clearTelemetry();
  capture({ 'x-mes-instance': 'app-a', 'x-course-db-route': 'primary-fallback', 'x-course-db-server': '351' }, 10);
  capture({ 'x-mes-instance': 'app-b', 'x-course-db-route': 'replica', 'x-course-db-server': '352' }, 22);
  capture({ 'x-mes-instance': 'app-b', 'x-course-db-route': 'primary', 'x-course-db-server': '351' }, 16);
  capture({ 'x-course-cache': 'HIT' }, 12);
  capture({ 'x-course-cache': 'MISS' }, 1);
  capture({ 'x-course-cache': 'BYPASS' }, 35);
  assert.deepEqual(architectureSummary.value, {
    instances: { 'app-a': 1, 'app-b': 2 }, servers: { 351: 2, 352: 1 }, cache: { HIT: 1, MISS: 1 },
    routes: { primary: 1, replica: 1, 'primary-fallback': 1 }, hitRate: 50, latest: 35, median: 14,
  });
});

test('only valid unique business events enter the session timeline; reset invalidates in-flight responses', () => {
  clearTelemetry();
  const span = beginMeasurement();
  capture({ 'x-mes-instance': 'app-a' });
  assert.equal(recordLiveEvent({ type: 'connected', instance: 'app-a' }), false);
  const frame = { type: 'equipment-changed', eventId: 'real-frame-id', instance: 'app-b' };
  assert.equal(recordLiveEvent(frame), true);
  assert.equal(recordLiveEvent(frame), false);
  assert.equal(architectureLive.events.length, 1);
  clearTelemetry();
  recordResponse({ config: { architectureMeasurement: span, url: '/api/old' }, headers: {}, status: 200 });
  assert.deepEqual(architectureLive.events, []);
  assert.deepEqual(requestTrace.value, []);
  assert.equal(architectureSummary.value.hitRate, null);
  assert.equal(architectureSummary.value.latest, null);
  assert.equal(architectureSummary.value.median, null);
});
