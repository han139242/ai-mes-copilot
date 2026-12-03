<script setup>
import { isNavigationPathAccessible } from '@/config/navigation';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { getCourseShopfloor } from '@/api/course';
import { useCourseLive } from '@/utils/course-live';
import ShopfloorTopology from './ShopfloorTopology.vue';

const stations = ref([]);
const busy = ref(false);
const acceptedAt = ref('');
const error = ref('');
const selectedTone = ref('');
const search = ref('');
const latestChange = ref(null);
const selectedStationId = ref(null);
const inspectorOpen = ref(false);
const focusedLine = ref(null);
const eventHistory = ref([]);
const queuedEquipmentEvents = [];
const canViewShift = isNavigationPathAccessible('/mfg/shift-output');
let refreshTimer;
let pendingRefresh = false;
let disposed = false;

const tones = {
  running: '设备运行',
  attention: '设备待处理',
  maintenance: '维护中',
  disabled: '工位停用',
  idle: '设备未运行',
  empty: '未绑定设备',
};

function stationTone(station) {
  if (station.status === 'DISABLE') {
    return 'disabled';
  }
  if (station.attention) {
    return 'attention';
  }
  if (station.status === 'MAINTAINING' || station.maintenance) {
    return 'maintenance';
  }
  if (station.running) {
    return 'running';
  }
  return station.equipmentCount ? 'idle' : 'empty';
}

const toneCounts = computed(() => {
  const counts = Object.fromEntries(Object.keys(tones).map((key) => [key, 0]));
  for (const station of stations.value) {
    counts[stationTone(station)] += 1;
  }
  return counts;
});

const normalize = (text) =>
  String(text ?? '')
    .normalize('NFKC')
    .toLocaleLowerCase()
    .trim();
const stationResults = computed(() => {
  const query = normalize(search.value);
  return stations.value.filter(
    (station) =>
      (!selectedTone.value || stationTone(station) === selectedTone.value) &&
      (!query ||
        [station.stationCode, station.stationName, station.lineName, station.workshopName].some((field) =>
          normalize(field).includes(query),
        )),
  );
});

const workshops = computed(() => {
  const grouped = new Map();
  for (const station of stationResults.value) {
    const tone = stationTone(station);
    if (!grouped.has(station.workshopId)) {
      grouped.set(station.workshopId, { id: station.workshopId, name: station.workshopName, lines: new Map() });
    }
    const { lines } = grouped.get(station.workshopId);
    if (!lines.has(station.lineId)) {
      lines.set(station.lineId, { id: station.lineId, name: station.lineName, stations: [] });
    }
    lines.get(station.lineId).stations.push({ ...station, tone });
  }
  return [...grouped.values()];
});

function productionFlow(workshop) {
  const lines = [...workshop.lines.values()];
  const assembly = lines.find((line) => line.name === '整机总装测试线');
  const components = lines.filter((line) => ['灯头组件线', '灯臂组件线', '控制底座组件线'].includes(line.name));
  return assembly && components.length ? { assembly, components } : null;
}
const routing = computed(() => new Map(workshops.value.map((shop) => [shop.id, productionFlow(shop)])));
const selectedStation = computed(() => stations.value.find((station) => station.stationId === selectedStationId.value));
const selectedHistory = computed(() =>
  eventHistory.value.filter((entry) => entry.stationId === selectedStationId.value),
);
const equipmentBreakdown = computed(() => {
  const station = selectedStation.value;
  if (!station) {
    return [];
  }
  return [
    { label: '运行', value: station.running, tone: 'running' },
    { label: '维护', value: station.maintenance, tone: 'maintenance' },
    { label: '待处理', value: station.attention, tone: 'attention' },
    { label: '其他', value: station.equipmentCount - station.running - station.maintenance - station.attention, tone: 'idle' },
  ];
});

function openStation(id) {
  selectedStationId.value = id;
  inspectorOpen.value = true;
}

function focusLine(id) {
  focusedLine.value = id;
  const heading = document.getElementById(`station-line-${id}`);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  heading?.scrollIntoView({ block: 'nearest', behavior: reducedMotion ? 'instant' : 'smooth' });
  heading?.focus({ preventScroll: true });
}
function equipmentTotals(line) {
  return line.stations.reduce(
    (total, station) => ({
      running: total.running + station.running,
      count: total.count + station.equipmentCount,
    }),
    { running: 0, count: 0 },
  );
}

async function refresh() {
  if (disposed) {
    return;
  }
  if (busy.value) {
    pendingRefresh = true;
    return;
  }
  busy.value = true;
  pendingRefresh = false;
  const triggers = queuedEquipmentEvents.splice(0);
  try {
    const { data } = await getCourseShopfloor();
    if (!Array.isArray(data)) {
      throw new Error('Invalid shopfloor response');
    }
    if (disposed) {
      return;
    }
    acceptedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const previous = new Map(stations.value.map((station) => [station.stationId, station]));
    const changed = data.filter(
      (station) => previous.has(station.stationId) &&
        stationTone(previous.get(station.stationId)) !== stationTone(station),
    );
    if (changed.length) {
      latestChange.value = {
        at: acceptedAt.value,
        stations: changed.map((station) => ({
          id: station.stationId,
          code: station.stationCode,
          from: stationTone(previous.get(station.stationId)),
          to: stationTone(station),
        })),
      };
    }
    // 推送只含事件 ID。工位归属只能从事件触发的快照回读比较得到。
    if (triggers.length && !error.value) {
      const records = [];
      for (const station of data) {
        const before = previous.get(station.stationId);
        const fields = ['status', 'running', 'maintenance', 'attention', 'equipmentCount'];
        if (!before || !fields.some((key) => before[key] !== station[key])) {
          continue;
        }
        records.push({
          stationId: station.stationId,
          at: acceptedAt.value,
          events: triggers,
          from: stationTone(before),
          to: stationTone(station),
          before,
          after: station,
        });
      }
      eventHistory.value = [...records, ...eventHistory.value].slice(0, 100);
    }
    stations.value = data;
    error.value = '';
  } catch {
    if (!disposed) {
      error.value = acceptedAt.value ? '更新失败，现显示上一次读取的工位状态。' : '暂时无法读取工位状态。';
    }
  } finally {
    busy.value = false;
    if (pendingRefresh) {
      refresh();
    }
  }
}

const { state, start, stop } = useCourseLive({
  onEvent: (message) => {
    if (message.type === 'equipment-changed') {
      queuedEquipmentEvents.push(message.eventId);
      refresh();
    }
  },
  onReconnect: refresh,
});
onMounted(() => {
  refresh();
  start();
  refreshTimer = window.setInterval(refresh, 60000);
});
onBeforeUnmount(() => {
  disposed = true;
  stop();
  window.clearInterval(refreshTimer);
});
</script>

<template>
  <main class="shopfloor">
    <header class="shopfloor-head">
      <div>
        <h1>车间工位</h1>
        <p>按车间和产线查看各工位已绑定设备的运行、停机和维护状态。</p>
      </div>
      <nav aria-label="关联页面">
        <RouterLink v-if="isNavigationPathAccessible('/eam/equipment')" to="/eam/equipment">设备台账</RouterLink>
        <RouterLink to="/big-screen/production">生产大屏</RouterLink>
      </nav>
    </header>
    <div class="shopfloor-bar">
      <div class="shopfloor-legend" role="group" aria-label="按工位状态筛选">
        <button type="button" :aria-pressed="!selectedTone" @click="selectedTone = ''">
          全部工位 <b>{{ acceptedAt ? stations.length : '—' }}</b>
        </button>
        <button
          v-for="(label, key) in tones"
          :key="key"
          type="button"
          :data-tone="key"
          :aria-pressed="selectedTone === key"
          @click="selectedTone = selectedTone === key ? '' : key"
        >
          {{ label }} <b>{{ acceptedAt ? toneCounts[key] : '—' }}</b>
        </button>
      </div>
      <div class="shopfloor-sync">
        <span role="status" :data-live="state"
          >{{
            state === 'connected'
              ? '已连接实时推送'
              : state === 'reconnecting'
                ? '正在重连 · 每分钟刷新'
                : '每分钟刷新'
          }}<template v-if="acceptedAt"> · {{ acceptedAt }}</template></span
        >
        <button type="button" :disabled="busy" @click="refresh">{{ busy ? '刷新中…' : '刷新' }}</button>
      </div>
    </div>
    <div class="shopfloor-search">
      <label>
        <span>查找工位</span>
        <input v-model="search" type="search" maxlength="64" placeholder="编号、名称、产线或车间" />
      </label>
      <span v-if="acceptedAt" role="status">显示 {{ stationResults.length }} / {{ stations.length }} 个工位</span>
      <button
        v-if="search || selectedTone"
        type="button"
        @click="
          search = '';
          selectedTone = '';
        "
      >
        清除筛选
      </button>
    </div>
    <p v-if="error" class="shopfloor-error" role="alert">{{ error }}</p>
    <p v-if="!acceptedAt && !error" role="status">正在读取工位</p>
    <p v-else-if="acceptedAt && !workshops.length" class="shopfloor-empty">
      {{ search || selectedTone ? '没有符合当前筛选条件的工位。' : '当前没有已归属车间的工位。' }}
    </p>
    <div v-if="latestChange" class="change-strip" role="status">
      <strong>最近状态变化</strong><time>{{ latestChange.at }}</time>
      <span v-for="item in latestChange.stations" :key="item.id">
        {{ item.code }} · {{ tones[item.from] }} → {{ tones[item.to] }}
      </span>
    </div>
    <section v-for="workshop in workshops" :key="workshop.id" class="workshop">
      <h2>{{ workshop.name || `车间 ${workshop.id}` }}</h2>
      <ShopfloorTopology
        v-if="routing.get(workshop.id) && !search && !selectedTone"
        :flow="routing.get(workshop.id)"
        :focused="focusedLine"
        @focus-line="focusLine"
      />
      <section
        v-for="line in workshop.lines.values()"
        :key="line.id"
        class="shopfloor-line"
        :class="{ 'is-focused': focusedLine === line.id }"
      >
        <div class="line-identity">
          <h3 :id="'station-line-' + line.id" tabindex="-1">{{ line.name || `产线 ${line.id}` }}</h3>
          <template v-if="equipmentTotals(line).count">
            <small>运行 {{ equipmentTotals(line).running }} / {{ equipmentTotals(line).count }} 台</small>
            <progress
              :value="equipmentTotals(line).running"
              :max="equipmentTotals(line).count"
              :aria-label="line.name + '设备运行占比'"
            />
          </template>
        </div>
        <ul class="shopfloor-stations">
          <li
            v-for="station in line.stations"
            :key="station.stationId"
            :data-station="station.stationCode"
            :data-tone="station.tone"
            :class="{ 'is-changed': latestChange?.stations.some((item) => item.id === station.stationId) }"
          >
            <button
              type="button"
              class="station-toggle"
              aria-haspopup="dialog"
              :aria-expanded="inspectorOpen && selectedStationId === station.stationId"
              :aria-label="'查看' + station.stationName + '工位详情'"
              @click="openStation(station.stationId)"
            >
              <span class="station-code">{{ station.stationCode }}</span>
              <strong>{{ station.stationName || '未命名工位' }}</strong>
              <span class="station-status"
                >{{ tones[station.tone]
                }}<template v-if="station.equipmentCount">
                  · {{ station.running }}/{{ station.equipmentCount }} 台运行</template
                ></span
              >
            </button>
          </li>
        </ul>
      </section>
    </section>
    <el-drawer
      v-model="inspectorOpen"
      class="station-inspector"
      modal-class="station-inspector-overlay"
      title="工位详情"
      size="min(430px, 100%)"
      append-to-body
    >
      <article v-if="selectedStation" class="inspector-body">
        <header>
          <code>{{ selectedStation.stationCode }}</code>
          <h2>{{ selectedStation.stationName || '未命名工位' }}</h2>
          <p>{{ selectedStation.workshopName }} / {{ selectedStation.lineName }}</p>
          <span class="station-status inspector-status" :data-tone="stationTone(selectedStation)">
            {{ tones[stationTone(selectedStation)] }}
          </span>
        </header>
        <section>
          <h3>绑定设备 <b>{{ selectedStation.equipmentCount }} 台</b></h3>
          <dl class="inspector-meters">
            <div v-for="part in equipmentBreakdown" :key="part.tone" :data-tone="part.tone">
              <dt>{{ part.label }}</dt>
              <dd>
                <progress aria-hidden="true" :value="part.value" :max="selectedStation.equipmentCount || 1" />
                <b>{{ part.value }} 台</b>
              </dd>
            </div>
          </dl>
        </section>
        <section>
          <h3>实时状态轨迹</h3>
          <p v-if="!selectedHistory.length">本页会话尚未在设备推送后的回读中观察到此工位变化。</p>
          <ol v-else class="station-history">
            <li v-for="entry in selectedHistory" :key="entry.events.join(',')">
              <time>{{ entry.at }}</time>
              <b>{{ entry.from === entry.to ? tones[entry.to] : tones[entry.from] + ' → ' + tones[entry.to] }}</b>
              <span>
                运行 {{ entry.before.running }} → {{ entry.after.running }} 台 ·
                维护 {{ entry.before.maintenance }} → {{ entry.after.maintenance }} 台
              </span>
              <span>
                待处理 {{ entry.before.attention }} → {{ entry.after.attention }} 台 ·
                绑定 {{ entry.before.equipmentCount }} → {{ entry.after.equipmentCount }} 台
              </span>
              <small>触发回读的推送 · {{ entry.events.join('、') }}</small>
            </li>
          </ol>
        </section>
        <nav class="inspector-links" aria-label="工位关联页面">
          <RouterLink
            v-if="canViewShift"
            :to="{ path: '/mfg/shift-output', query: { stationId: selectedStation.stationId } }"
          >
            查看此工位班次产量 (RMI) ↗
          </RouterLink>
          <RouterLink v-if="isNavigationPathAccessible('/eam/equipment')" to="/eam/equipment">前往设备台账 ↗</RouterLink>
        </nav>
      </article>
      <p v-else role="status">本次读取已不包含该工位。</p>
    </el-drawer>
  </main>
</template>

<style scoped>
.shopfloor {
  max-width: 1480px;
  margin: 0 auto;
  padding: var(--mes-page-padding);
  color: var(--mes-text);
}
.shopfloor-head,
.shopfloor-bar {
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 12px 24px;
}
.shopfloor-head h1 {
  margin: 0;
  font-size: 1.625rem;
  line-height: 1.25;
}
.shopfloor-head p {
  color: var(--mes-text-secondary);
  margin: 8px 0 0;
  line-height: 1.6;
}
.shopfloor-head nav,
.shopfloor-sync {
  display: flex;
  align-items: center;
  gap: 16px;
  flex-wrap: wrap;
}
.shopfloor-head a {
  color: var(--mes-primary);
  text-underline-offset: 4px;
}
.shopfloor-bar {
  margin: 22px 0 18px;
  border-block: 1px solid var(--mes-border);
  padding: 12px 0;
  align-items: center;
}
.shopfloor-legend {
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 8px 16px;
  list-style: none;
  font-size: 13px;
}
.shopfloor-legend button[data-tone]::before,
.station-status::before {
  content: '';
  display: inline-block;
  width: 8px;
  height: 8px;
  margin-inline-end: 5px;
  vertical-align: middle;
  background: var(--station-tone);
  border-radius: 50%;
}
.shopfloor-sync {
  color: var(--mes-text-secondary);
  font-size: 13px;
}
.shopfloor-sync [data-live='connected'] {
  color: var(--mes-success);
}
.shopfloor-search,
.shopfloor-search label {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
}
.shopfloor-search {
  margin-block: 14px 18px;
  color: var(--mes-text-secondary);
  font-size: 14px;
}
.shopfloor-search label {
  color: var(--mes-text);
}
.shopfloor-search input {
  width: min(290px, 100%);
  box-sizing: border-box;
  min-height: 42px;
  padding: 7px 10px;
  border: 1px solid var(--mes-border-strong);
  border-radius: 6px;
  background: var(--mes-surface);
  color: var(--mes-text);
  font: inherit;
}
.shopfloor-search button {
  padding: 6px 0;
  border: 0;
  background: transparent;
  color: var(--mes-primary);
  font: inherit;
  cursor: pointer;
}
.shopfloor-empty {
  color: var(--mes-text-secondary);
}
.shopfloor-sync button {
  background: var(--mes-surface);
  border: 1px solid var(--mes-border-strong);
  color: var(--mes-primary);
  border-radius: 6px;
  padding: 7px 12px;
  font: inherit;
  cursor: pointer;
}
.shopfloor-error {
  color: var(--mes-danger);
}
.workshop {
  background: var(--mes-surface);
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-lg);
  padding: var(--mes-space-5);
  margin-bottom: 16px;
}
.workshop h2 {
  font-size: 21px;
  margin: 0 0 16px;
}
.shopfloor-line {
  display: grid;
  align-items: start;
  grid-template-columns: minmax(115px, 0.85fr) minmax(0, 5fr);
  gap: 10px 18px;
}
.shopfloor-line + .shopfloor-line {
  margin-top: 18px;
  padding-top: 18px;
  border-top: 1px solid var(--mes-border);
}
.shopfloor-line h3 {
  margin: 9px 0;
  font-size: 16px;
}
.shopfloor-line.is-focused .line-identity {
  border-inline-start: 3px solid var(--mes-primary);
  padding-inline-start: var(--mes-space-2);
}
.shopfloor-line.is-focused .line-identity h3 { color: var(--mes-primary); }
.shopfloor-stations {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 132px), 1fr));
  gap: 8px;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}
[data-tone] {
  --station-tone: var(--mes-text-muted);
}
[data-tone='running'] {
  --station-tone: var(--mes-success);
}
[data-tone='attention'] {
  --station-tone: var(--mes-danger);
}
[data-tone='maintenance'] {
  --station-tone: var(--mes-warning);
}
.shopfloor-stations li {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  background: var(--mes-surface-muted);
  border: 1px solid var(--mes-border);
  border-radius: 8px;
  padding: 0;
  overflow-wrap: anywhere;
}
.station-toggle {
  display: grid;
  gap: 6px;
  min-width: 0;
  width: 100%;
  padding: 9px;
  background: transparent;
  border: 0;
  border-radius: 7px;
  color: inherit;
  text-align: start;
  font: inherit;
  cursor: pointer;
}
.station-toggle[aria-expanded='true'] {
  background: var(--mes-primary-soft);
}
@media (hover: hover) {
  .station-toggle:hover { background: var(--mes-primary-soft); }
}
.shopfloor :is(button, input, a, h3):focus-visible,
.inspector-links a:focus-visible {
  outline: 2px solid var(--mes-primary);
  outline-offset: 2px;
}
.line-identity small {
  display: block;
  color: var(--mes-text-secondary);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.line-identity progress {
  display: block;
  margin: 5px 0;
  width: min(95px, 100%);
  height: 4px;
  border: 0;
  border-radius: 4px;
  overflow: hidden;
  accent-color: var(--mes-success);
}
.line-identity progress::-webkit-progress-bar {
  background: var(--mes-border);
}
.line-identity progress::-webkit-progress-value {
  background: var(--mes-success);
}
.shopfloor-legend button {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: 1px solid transparent;
  background: transparent;
  padding: 7px 8px;
  border-radius: 6px;
  color: var(--mes-text-secondary);
  font: inherit;
  cursor: pointer;
}
.shopfloor-legend button b {
  color: var(--mes-text);
  font-variant-numeric: tabular-nums;
}
.shopfloor-legend button[aria-pressed='true'] {
  border-color: var(--mes-primary-border);
  background: var(--mes-primary-soft);
  color: var(--mes-primary);
}
.shopfloor-stations .is-changed {
  outline: 2px solid var(--station-tone);
  outline-offset: 1px;
}
.change-strip {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 14px;
  padding: 8px 0 16px;
  font-size: 14px;
}
.change-strip time {
  font-variant-numeric: tabular-nums;
  color: var(--mes-text-secondary);
}
.shopfloor-stations span {
  color: var(--mes-text-secondary);
  font-size: 12px;
}
.shopfloor-stations strong {
  font-size: 14px;
}
.station-code {
  font-variant-numeric: tabular-nums;
}
.inspector-body {
  display: grid;
  gap: var(--mes-space-6);
  color: var(--mes-text);
  font-variant-numeric: tabular-nums;
}
.inspector-body h2 { margin: var(--mes-space-2) 0 0; font-size: 1.375rem; line-height: 1.3; }
.inspector-body h3 {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  margin: 0 0 var(--mes-space-3);
  font-size: var(--mes-font-section);
}
.inspector-body h3 b,
.inspector-body p { font-size: var(--mes-font-body); color: var(--mes-text-secondary); }
.inspector-body p { line-height: 1.6; margin: var(--mes-space-1) 0; }
.inspector-body code { color: var(--mes-text-secondary); font-family: var(--mes-font-mono); overflow-wrap: anywhere; }
.inspector-status {
  display: inline-flex;
  align-items: center;
  margin-block-start: var(--mes-space-2);
  padding: var(--mes-space-1) var(--mes-space-2);
  border: 1px solid var(--mes-border);
  border-radius: var(--mes-radius-sm);
  font-size: var(--mes-font-label);
}
.inspector-meters { display: grid; gap: var(--mes-space-2); margin: 0; }
.inspector-meters > div,
.inspector-meters dd { display: flex; align-items: center; gap: var(--mes-space-3); }
.inspector-meters dt { min-width: 4em; color: var(--mes-text-secondary); }
.inspector-meters dd { flex: 1; margin: 0; }
.inspector-meters b { min-width: 3em; text-align: end; }
.inspector-meters progress {
  flex: 1;
  min-width: 0;
  width: 100%;
  height: 5px;
  border: 0;
  overflow: hidden;
  border-radius: var(--mes-radius-pill);
  accent-color: var(--station-tone);
}
.inspector-meters progress::-webkit-progress-bar { background: var(--mes-border); }
.inspector-meters progress::-webkit-progress-value { background: var(--station-tone); }
.station-history { display: grid; gap: var(--mes-space-3); padding: 0; margin: 0; list-style: none; }
.station-history li { display: grid; gap: var(--mes-space-1); font-size: var(--mes-font-label); }
.station-history :is(time, small) { color: var(--mes-text-secondary); overflow-wrap: anywhere; }
.inspector-links {
  display: flex;
  flex-wrap: wrap;
  gap: var(--mes-space-2);
  padding-block-start: var(--mes-space-4);
  border-block-start: 1px solid var(--mes-border);
}
.inspector-links a {
  padding: var(--mes-space-2) var(--mes-space-3);
  border: 1px solid var(--mes-border-strong);
  border-radius: var(--mes-radius-sm);
  color: var(--mes-primary);
  text-decoration: none;
}
.inspector-links a:first-child { background: var(--mes-primary-soft); border-color: var(--mes-primary-border); }
:global(.station-inspector .el-drawer__body) { overscroll-behavior: contain; }
:global(.station-inspector-overlay .station-inspector) {
  transition: transform var(--mes-duration-base) var(--mes-ease-standard);
}
:global(.station-inspector-overlay.el-drawer-fade-enter-active),
:global(.station-inspector-overlay.el-drawer-fade-leave-active) {
  transition: opacity var(--mes-duration-base) var(--mes-ease-standard);
}
:global(.station-inspector-overlay.el-drawer-fade-enter-from),
:global(.station-inspector-overlay.el-drawer-fade-leave-to) { opacity: 0; }
:global(.station-inspector .el-drawer__close-btn:focus-visible) {
  outline: 2px solid var(--mes-primary);
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) {
  :global(.station-inspector-overlay),
  :global(.station-inspector-overlay .el-drawer) { transition: none !important; animation: none !important; }
}
@media (max-width: 650px) {
  .shopfloor, .workshop { padding: var(--mes-space-3); }
  .shopfloor-search input { font-size: 1rem; }
  .shopfloor-line {
    grid-template-columns: 1fr;
  }
  .shopfloor-line h3 {
    margin-block: 2px;
  }
}
</style>
