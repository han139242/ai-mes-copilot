<script setup>
import { isNavigationPathAccessible } from '@/config/navigation';
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { getCourseShopfloor } from '@/api/course';
import { useCourseLive } from '@/utils/course-live';

const stations = ref([]);
const busy = ref(false);
const acceptedAt = ref('');
const error = ref('');
const selectedTone = ref('');
const search = ref('');
const latestChange = ref(null);
const selectedStationId = ref(null);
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
function focusLine(id) {
  const heading = document.getElementById(`station-line-${id}`);
  heading?.scrollIntoView({ block: 'nearest' });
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
  try {
    const { data } = await getCourseShopfloor();
    if (!Array.isArray(data)) {
      throw new Error('Invalid shopfloor response');
    }
    if (disposed) {
      return;
    }
    acceptedAt.value = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const previous = new Map(stations.value.map((station) => [station.stationId, stationTone(station)]));
    const changed = data.filter(
      (station) => previous.has(station.stationId) && previous.get(station.stationId) !== stationTone(station),
    );
    if (changed.length) {
      latestChange.value = {
        at: acceptedAt.value,
        stations: changed.map((station) => ({
          id: station.stationId,
          code: station.stationCode,
          from: previous.get(station.stationId),
          to: stationTone(station),
        })),
      };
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
      <div v-if="routing.get(workshop.id) && !search && !selectedTone" class="line-flow" aria-label="车间工艺流向">
        <div class="component-lines">
          <button
            v-for="line in routing.get(workshop.id).components"
            :key="line.id"
            type="button"
            @click="focusLine(line.id)"
          >
            {{ line.name }} <span>{{ line.stations.length }} 工位</span>
          </button>
        </div>
        <span class="flow-junction" aria-hidden="true">→</span>
        <button class="assembly-line" type="button" @click="focusLine(routing.get(workshop.id).assembly.id)">
          <strong>{{ routing.get(workshop.id).assembly.name }}</strong
          ><span>{{ routing.get(workshop.id).assembly.stations.length }} 工位</span>
        </button>
      </div>
      <section v-for="line in workshop.lines.values()" :key="line.id" class="shopfloor-line">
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
              :aria-expanded="selectedStationId === station.stationId"
              :aria-label="'查看' + station.stationName + '工位详情'"
              @click="selectedStationId = selectedStationId === station.stationId ? null : station.stationId"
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
            <div v-if="selectedStationId === station.stationId" class="station-detail">
              <span>绑定 {{ station.equipmentCount }} 台 · 维护 {{ station.maintenance }} 台</span>
              <RouterLink
                v-if="canViewShift"
                :to="{ path: '/mfg/shift-output', query: { stationId: station.stationId } }"
                >查看此工位班次 ↗</RouterLink
              >
            </div>
          </li>
        </ul>
      </section>
    </section>
  </main>
</template>

<style scoped>
.shopfloor {
  max-width: 1480px;
  margin: 0 auto;
  padding: clamp(18px, 3.3vw, 44px);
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
  font-size: clamp(26px, 3.2vw, 44px);
  line-height: 1.15;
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
  border-radius: 10px;
  padding: clamp(14px, 2.5vw, 26px);
  margin-bottom: 16px;
}
.workshop h2 {
  font-size: 21px;
  margin: 0 0 16px;
}
.shopfloor-line {
  display: grid;
  align-items: start;
  grid-template-columns: minmax(115px, 0.85fr) 5fr;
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
.line-flow {
  display: flex;
  align-items: center;
  gap: 0;
  margin: 0 0 17px;
  padding: 12px 16px;
  background: var(--mes-surface-muted);
  border-radius: 8px;
}
.component-lines {
  display: grid;
  gap: 4px;
  width: clamp(150px, 42%, 480px);
}
.line-flow button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 5px;
  position: relative;
  padding: 5px 9px;
  border: 1px solid var(--mes-border);
  border-radius: 4px;
  background: var(--mes-surface);
  color: var(--mes-text);
  font-family: inherit;
  font-weight: 600;
  font-size: 13px;
  line-height: 1.4;
  cursor: pointer;
}
.line-flow button span {
  color: var(--mes-text-secondary);
  font-weight: 400;
  font-size: 12px;
}
.component-lines button::after {
  content: '';
  position: absolute;
  left: 100%;
  top: 50%;
  height: 1px;
  width: 12px;
  background: var(--mes-border-strong);
}
.flow-junction {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  width: 32px;
  margin-left: 12px;
  border-left: 1px solid var(--mes-border-strong);
  height: 63px;
  color: var(--mes-primary);
}
.flow-junction::before {
  content: '';
  display: block;
  flex: 1;
  height: 1px;
  background: var(--mes-border-strong);
}
.line-flow .assembly-line {
  background: var(--mes-primary-soft);
  border-color: var(--mes-primary-border);
  color: var(--mes-primary);
  padding: 9px 13px;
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
.station-toggle:hover,
.station-toggle[aria-expanded='true'] {
  background: var(--mes-primary-soft);
}
.station-detail {
  display: grid;
  gap: 6px;
  padding: 0 9px 9px;
  font-size: 12px;
}
.station-detail a {
  color: var(--mes-primary);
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
@media (max-width: 650px) {
  .line-flow {
    padding: 8px;
  }
  .line-flow button {
    font-size: 11px;
  }
  .line-flow .assembly-line {
    display: grid;
    text-align: start;
    padding: 8px;
  }
  .line-flow button span {
    font-size: 10px;
  }
  .component-lines {
    width: 52%;
  }
  .flow-junction {
    width: 18px;
    height: 55px;
  }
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
@media (max-width: 650px) {
  .shopfloor-line {
    grid-template-columns: 1fr;
  }
  .shopfloor-line h3 {
    margin-block: 2px;
  }
}
</style>
