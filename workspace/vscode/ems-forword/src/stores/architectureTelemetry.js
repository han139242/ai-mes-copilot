import { computed, reactive, ref, shallowRef, triggerRef } from 'vue';

const capacity = 40;
const slots = shallowRef(new Array(capacity));
let cursor = 0;
let count = 0;
let sequence = 0;
let generation = 0;

export const hudOpen = ref(false);
export const architectureLive = reactive({ state: 'idle', instance: '', events: [] });

export function openArchitectureHud() {
  hudOpen.value = true;
}

export const requestTrace = computed(() => {
  const buffer = slots.value;
  return Array.from({ length: count }, (_, offset) => buffer[(cursor + capacity - 1 - offset) % capacity]);
});

export function beginMeasurement() {
  return { start: performance.now(), generation };
}

export function parseArchitectureHeaders(headers = {}) {
  const entries = Object.entries(headers).map(([key, value]) => [key.toLowerCase(), value]);
  const values = new Map(entries);
  const read = (name) => String(headers.get?.(name) ?? values.get(name) ?? '');
  return {
    instance: read('x-mes-instance'),
    requestId: read('x-request-id'),
    route: read('x-course-db-route'),
    server: read('x-course-db-server'),
    cache: read('x-course-cache'),
    revision: read('x-course-revision'),
  };
}

export function recordResponse(response, finished = performance.now()) {
  const config = response?.config;
  const span = config?.architectureMeasurement;
  if (!span || span.generation !== generation) {
    return;
  }
  let path;
  try {
    path = new URL(config.url, 'http://localhost').pathname;
  } catch {
    return;
  }
  slots.value[cursor] = {
    ...parseArchitectureHeaders(response.headers),
    key: ++sequence,
    method: String(config.method || 'get').toUpperCase(),
    path,
    status: response.status,
    elapsedMs: Math.max(0, finished - span.start),
  };
  cursor = (cursor + 1) % capacity;
  count = Math.min(count + 1, capacity);
  triggerRef(slots);
}

export const architectureSummary = computed(() => {
  const rows = requestTrace.value;
  const instances = { 'app-a': 0, 'app-b': 0 };
  const servers = { 351: 0, 352: 0 };
  const cache = { HIT: 0, MISS: 0 };
  const routes = { primary: 0, replica: 0, 'primary-fallback': 0 };
  for (const row of rows) {
    for (const [tally, value] of [[instances, row.instance], [servers, row.server],
      [cache, row.cache], [routes, row.route]]) {
      if (Object.hasOwn(tally, value)) {
        tally[value]++;
      }
    }
  }
  const hitsAndMisses = cache.HIT + cache.MISS;
  const times = rows.map((row) => row.elapsedMs).sort((a, b) => a - b);
  const midpoint = Math.floor(times.length / 2);
  let median = null;
  if (times.length) {
    median = times.length % 2 ? times[midpoint] : (times[midpoint - 1] + times[midpoint]) / 2;
  }
  return {
    instances, servers, routes, cache,
    hitRate: hitsAndMisses ? (cache.HIT / hitsAndMisses) * 100 : null,
    latest: rows[0]?.elapsedMs ?? null,
    median,
  };
});

export function recordLiveEvent(frame) {
  if (!frame?.eventId || !['report-approved', 'quality-changed', 'equipment-changed'].includes(frame.type)
      || architectureLive.events.some((item) => item.eventId === frame.eventId)) {
    return false;
  }
  architectureLive.events.unshift({ ...frame, receivedAt: Date.now() });
  architectureLive.events.splice(capacity);
  return true;
}

export function clearTelemetry() {
  generation++;
  cursor = 0;
  count = 0;
  slots.value = new Array(capacity);
  architectureLive.events.splice(0);
}
