<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import AppIcon from '@/components/common/AppIcon.vue';
import { getCourseTrace } from '@/api/course';
import { getResourceList, getResourcePage } from '@/api/resource';
import { getResourceConfig } from '@/config/resources';
import { materialBatchOrigin } from '@/utils/material-batch-origin';
import { hasRequestPermission } from '@/utils/permission';

const props = defineProps({
  lotNo: { type: String, required: true },
  batchOrigins: { type: Object, default: () => ({}) },
  batchIds: { type: Object, default: () => ({}) },
  verdict: { type: String, default: '' },
});
const graph = ref(null);
const record = ref(null);
const activeUsage = ref(null);
const hoverUsage = ref(null);
const focusUsage = ref(null);
const grid = ref(null);
const wires = ref([]);
const highlightedUsage = computed(() => hoverUsage.value ?? focusUsage.value ?? activeUsage.value);
const highlightedWire = computed(() => wires.value.find((wire) => wire.id === String(highlightedUsage.value)));
const busy = ref(false);
const failed = ref(false);
const graphFailed = ref(false);
const recordFailed = ref(false);
const verifiedOrigins = ref({});
const verifiedBatchIds = ref({});
let controller;
let loadedLot = null;
const selectedMaterial = computed(() => graph.value?.materials.find((item) => item.usageId === activeUsage.value));
const quantity = (value) =>
  value != null && Number.isFinite(Number(value))
    ? Number(value).toLocaleString('zh-CN', { maximumFractionDigits: 4 })
    : '—';
const formatTime = (value) => (value ? new Date(value).toLocaleString('zh-CN', { hour12: false }) : '—');
const statusLabel = (value) =>
  getResourceConfig('trace-product-lot')
    .fields.find((field) => field.prop === 'status')
    ?.options?.find((item) => item.value === value)?.label ?? value;
const recordsAgree = computed(() => {
  if (busy.value || failed.value || !graph.value || !record.value) {
    return null;
  }
  const source = record.value;
  const projected = graph.value;
  const lines = (rows) =>
    rows
      .map((item) => JSON.stringify([item.batchNo, item.materialName, Number(item.usedQuantity), item.source]))
      .sort()
      .join('|');
  return (
    ['lotNo', 'workOrderNo', 'status'].every((key) => projected[key] === source[key]) &&
    Number(projected.qualifiedQuantity) === Number(source.qualifiedQuantity) &&
    lines(projected.materials) === lines(source.materials)
  );
});
const failureText = computed(() => {
  if (graphFailed.value && recordFailed.value) {
    return '关系图与批次记录暂未更新。';
  }
  if (graphFailed.value) {
    return '关系图暂未更新，可展开最新批次记录。';
  }
  return '批次记录暂未更新，可先查看上方关系图。';
});

function originLabel(batchNo) {
  return props.batchOrigins[batchNo] || verifiedOrigins.value[batchNo] || '来源未核对';
}

async function findBatchOrigin(batchNo, signal) {
  const batchPath = '/api/wms/material-batch';
  const detailPath = '/api/wms/inbound-detail';
  const orderPath = '/api/wms/inbound-order';
  const requestOptions = { signal, suppressErrorMessage: true };
  const { data } = await getResourcePage(batchPath, { keyword: batchNo, current: 1, size: 20 }, requestOptions);
  const batch = data?.records?.find((row) => row.batchNo === batchNo);
  if (signal.aborted) { return ''; }
  verifiedBatchIds.value = { ...verifiedBatchIds.value, [batchNo]: batch?.batchId };
  const declared = materialBatchOrigin(batch);
  if (declared || !batch?.batchId || !hasRequestPermission('get', `${detailPath}/page`) ||
      !hasRequestPermission('get', `${orderPath}/1`)) {return declared;}

  // Older manually entered batch cards can lack an order link; match their confirmed receipt by exact batch id.
  const details = await getResourcePage(detailPath, { batchId: batch.batchId, current: 1, size: 10 }, requestOptions);
  const orderIds = [...new Set((details.data?.records ?? [])
    .filter((line) => String(line.batchId) === String(batch.batchId) && line.inboundId)
    .map((line) => line.inboundId))];
  for (const inboundId of orderIds) {
    if (signal.aborted) {return '';}
    const order = await getResourceList(`${orderPath}/${inboundId}`, undefined, requestOptions);
    if (String(order.data?.inboundId) === String(inboundId) && order.data?.auditStatus === 'APPROVED' &&
        order.data?.inboundType === 'PURCHASE') {return '外购入料';}
  }
  return '';
}

async function loadBatchOrigins(rows, signal) {
  if (!hasRequestPermission('get', '/api/wms/material-batch/page')) {return;}
  const pending = [...new Set(rows.map((item) => item.batchNo).filter(Boolean))]
    .filter((batchNo) => !(props.batchIds?.[batchNo] || verifiedBatchIds.value[batchNo]) ||
      !(props.batchOrigins[batchNo] || verifiedOrigins.value[batchNo]));
  for (let offset = 0; offset < pending.length && !signal.aborted; offset += 4) {
    const names = pending.slice(offset, offset + 4);
    const matches = await Promise.allSettled(names.map((batchNo) => findBatchOrigin(batchNo, signal)));
    if (signal.aborted) {return;}
    const updated = { ...verifiedOrigins.value };
    for (const [index, result] of matches.entries()) {
      if (result.status === 'fulfilled' && result.value) {updated[names[index]] = result.value;}
    }
    verifiedOrigins.value = updated;
  }
}

async function readRelations() {
  controller?.abort();
  const current = new AbortController();
  const lot = props.lotNo;
  controller = current;
  if (loadedLot !== lot) {
    loadedLot = lot;
    graph.value = record.value = null;
    activeUsage.value = null;
    hoverUsage.value = focusUsage.value = null;
    verifiedOrigins.value = {};
    verifiedBatchIds.value = {};
  }
  failed.value = false;
  graphFailed.value = recordFailed.value = false;
  busy.value = true;
  const read = async (method, target) => {
    const response = await getCourseTrace(lot, method, current.signal);
    if (!current.signal.aborted) {
      if (response.data?.lotNo !== lot || !Array.isArray(response.data.materials)) {
        throw new Error('批次关系响应不完整');
      }
      target.value = response.data;
    }
  };
  const [recordResult, graphResult] = await Promise.allSettled([read('soap', record), read('graph', graph)]);
  if (current.signal.aborted) {
    return;
  }
  graphFailed.value = graphResult.status === 'rejected';
  recordFailed.value = recordResult.status === 'rejected';
  failed.value = graphFailed.value || recordFailed.value;
  busy.value = false;
  if (!graphFailed.value) {await loadBatchOrigins(graph.value.materials, current.signal);}
}
watch(() => props.lotNo, readRelations, { immediate: true });
watch([grid, graph], ([element], _, onCleanup) => {
  if (!element) {
    wires.value = [];
    return;
  }
  const lot = element.querySelector('.main-node');
  const buttons = [...element.querySelectorAll('[data-usage]')];
  if (!lot) { return; }
  function measure() {
    const base = element.getBoundingClientRect();
    const box = lot.getBoundingClientRect();
    const stacked = getComputedStyle(element).display === 'flex';
    wires.value = buttons.map((button) => {
      const target = button.getBoundingClientRect();
      const endX = target.left - base.left;
      const endY = target.top + (target.height / 2) - base.top;
      const startX = stacked ? box.left - base.left + 9 : box.right - base.left;
      const startY = stacked ? box.bottom - base.top : box.top + (box.height / 2) - base.top;
      const spine = stacked ? startX : startX + ((endX - startX) * 0.68);
      return { id: button.dataset.usage, path: `M ${startX} ${startY} H ${spine} V ${endY} H ${endX}` };
    });
  }
  const observer = new ResizeObserver(measure);
  [element, lot, ...buttons].forEach((item) => observer.observe(item));
  measure();
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });
onBeforeUnmount(() => controller?.abort());
</script>

<template>
  <section class="lot-relations" aria-label="生产与用料关系" :aria-busy="busy">
    <p v-if="busy" class="relation-feedback" role="status">
      {{ graph || record ? '正在同步两份批次记录…' : '正在读取批次用料关系…' }}
    </p>
    <figure v-if="graph" class="trace-figure">
      <figcaption>
        <strong><AppIcon name="route" :size="19" />生产与用料关系图</strong
        ><span v-if="graphFailed">显示上次关系图</span>
        <span v-else-if="graph.projectedAt">最近同步 {{ formatTime(graph.projectedAt) }}</span>
      </figcaption>
      <div ref="grid" class="trace-grid">
        <svg class="trace-wires" aria-hidden="true">
          <path v-for="wire in wires" :key="wire.id" :d="wire.path" />
          <path v-if="highlightedWire" class="active-wire" :d="highlightedWire.path" />
        </svg>
        <div class="trace-lineage" :class="{ 'on-path': highlightedWire }">
          <div class="order-node">
            <span class="node-caption"><AppIcon name="clipboard" :size="15" />生产工单</span
            ><strong>{{ graph.workOrderNo }}</strong>
          </div>
          <div class="make-edge">产出</div>
          <div class="main-node">
            <span class="node-caption"><AppIcon name="scan" :size="16" />成品批次</span>
            <strong class="lot-id">{{ graph.lotNo }}</strong>
            <b class="product-name">{{ graph.productName || '产品批次' }}</b>
            <p class="lot-facts">
              <span>{{ statusLabel(graph.status) }}</span
              ><span v-if="verdict">{{ verdict === '暂无终检记录' ? verdict : '终检 · ' + verdict }}</span
              ><span
                >合格 <b>{{ quantity(graph.qualifiedQuantity) }}</b> 件</span
              >
            </p>
          </div>
        </div>
        <div class="material-network">
          <div class="material-title">
            <strong>使用的物料批次</strong><span>{{ graph.materials.length }} 条用料关系</span>
          </div>
          <ul v-if="graph.materials.length" class="trace-materials">
            <li v-for="material in graph.materials" :key="material.usageId">
              <button
                type="button"
                :data-usage="material.usageId"
                :class="{ 'on-path': highlightedUsage === material.usageId }"
                :aria-pressed="activeUsage === material.usageId"
                @pointerenter="hoverUsage = $event.pointerType === 'touch' ? null : material.usageId"
                @pointerleave="hoverUsage = null"
                @focus="focusUsage = material.usageId"
                @blur="focusUsage = null"
                @click="activeUsage = activeUsage === material.usageId ? null : material.usageId"
              >
                <span class="material-ident"
                  ><small
                    class="material-origin"
                    :class="{ 'is-produced': originLabel(material.batchNo) === '自制组件',
                              'is-purchased': originLabel(material.batchNo) === '外购入料' }"
                    >{{ originLabel(material.batchNo) }}</small
                  ><strong>{{ material.materialName }}</strong
                  ><code>{{ material.batchNo }}</code></span
                >
                <span class="material-qty"
                  ><small>用量</small><b>{{ quantity(material.usedQuantity) }}</b></span
                >
              </button>
            </li>
          </ul>
          <p v-else class="no-materials">该批次暂无登记用料。</p>
        </div>
      </div>
      <div v-if="selectedMaterial" class="material-detail">
        <div class="detail-title">
          <strong>{{ selectedMaterial.materialName }}</strong>
          <span class="verification" role="status"
                :class="{ verified: recordsAgree === true, different: recordsAgree === false }">
            <AppIcon v-if="recordsAgree === true" name="check" :size="14" />
            Neo4j 关系图 ↔ SOAP 批次记录{{ recordsAgree === true ? '一致' : recordsAgree === false ? '存在差异' : '待核对' }}
          </span>
        </div>
        <dl class="detail-facts">
          <div><dt>物料批次</dt><dd><code>{{ selectedMaterial.batchNo }}</code></dd></div>
          <div><dt>来源类型</dt><dd>{{ originLabel(selectedMaterial.batchNo) }}</dd></div>
          <div><dt>用量</dt><dd>{{ quantity(selectedMaterial.usedQuantity) }}</dd></div>
          <div><dt>关系来源</dt><dd>{{ selectedMaterial.source === 'APPROVED_REPORT' ? '已审核工序报工' : '批次用料记录' }}</dd></div>
        </dl>
        <slot name="links"
              :batch-id="batchIds[selectedMaterial.batchNo] || verifiedBatchIds[selectedMaterial.batchNo]" />
      </div>
    </figure>
    <p v-if="failed" class="relation-feedback" role="status">
      {{ failureText }}
      <button type="button" @click="readRelations">重新查询</button>
    </p>
    <details v-if="record" class="record-check" :open="!graph || graphFailed || recordsAgree === false">
      <summary>
        最新批次记录 · SOAP
        <span>{{
          busy
            ? '等待核对'
            : recordFailed
              ? '上次记录'
              : recordsAgree === true
                ? '与关系图一致'
                : recordsAgree === false
                  ? '与关系图存在差异'
                  : record.lotNo
        }}</span>
      </summary>
      <p>
        {{ record.workOrderNo }} · {{ statusLabel(record.status) }} · 合格 {{ quantity(record.qualifiedQuantity) }} 件
      </p>
      <ul v-if="record.materials.length" aria-label="批次用料记录">
        <li v-for="(item, index) in record.materials" :key="[item.batchNo, index].join('-')">
          <strong>{{ item.materialName }}</strong
          ><code>{{ item.batchNo }}</code
          ><span>用量 {{ quantity(item.usedQuantity) }}</span>
        </li>
      </ul>
    </details>
  </section>
</template>
<style scoped>
.lot-relations {
  container: trace-drawer / inline-size;
  min-width: 0;
  margin-block: 12px;
}
.lot-relations :is(p, figure) {
  margin: 0;
}
.trace-figure figcaption,
.trace-figure figcaption > *,
.material-title {
  display: flex;
  align-items: center;
}
.trace-figure {
  --wire: #6daba5;
  --arm: clamp(24px, 2.8vw, 48px);
  --stem: 22px;
  margin: 0;
  border-radius: 8px;
  overflow: hidden;
  color: #f1faf7;
  background: linear-gradient(107deg, #122c38, #163e46 70%, #16434a);
}
.trace-figure figcaption {
  padding: 13px 20px;
  justify-content: space-between;
  gap: 8px 20px;
  border-bottom: 1px solid #3e5c63;
}
.trace-figure figcaption > strong {
  gap: 8px;
  font-size: 16px;
}
.trace-figure figcaption > span {
  gap: 8px;
  color: #bbd7d5;
  font-size: 12px;
}
.trace-figure figcaption i {
  width: 1px;
  height: 12px;
  background: #799e9e;
}
.trace-grid {
  position: relative;
  display: grid;
  grid-template-columns: minmax(0, 0.8fr) minmax(0, 1.15fr);
  align-items: center;
  column-gap: var(--arm);
  padding: 15px clamp(16px, 3cqi, 24px) 20px;
}
.trace-lineage {
  min-width: 0;
}
.trace-wires {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  fill: none;
  stroke: var(--wire);
  stroke-width: 1;
  pointer-events: none;
}
.trace-wires .active-wire {
  stroke: #b7f4d5;
  stroke-width: 2;
}
.trace-lineage.on-path {
  --wire: #b7f4d5;
}
.trace-lineage.on-path :is(.main-node, .order-node) {
  border-color: var(--wire);
}
.node-caption {
  display: flex;
  gap: 7px;
  align-items: center;
  color: #bfd9d8;
  font-size: 13px;
  font-weight: 600;
}
.order-node,
.main-node {
  position: relative;
  width: 100%;
  overflow-wrap: anywhere;
}
.order-node {
  width: max-content;
  max-width: 100%;
  padding: 10px 15px;
  border: 1px solid #57757e;
  border-radius: 7px;
  background: #203e49;
}
.order-node > strong {
  display: block;
  margin-top: 3px;
  font:
    600 clamp(14px, 1.28vw, 20px)/1.3 Consolas,
    monospace;
  color: #edf7f5;
}
.make-edge {
  position: relative;
  height: 31px;
  margin-left: 23px;
  padding-left: 12px;
  display: flex;
  align-items: center;
  border-left: 1px solid var(--wire);
  color: #bad7d1;
  font-size: 12px;
}
.make-edge::after {
  position: absolute;
  bottom: 1px;
  left: -3px;
  content: '';
  width: 5px;
  height: 5px;
  border: solid var(--wire);
  border-width: 0 1px 1px 0;
  transform: rotate(45deg);
}
.main-node {
  border: 1px solid #89d2b7;
  border-radius: 8px;
  background: #20544f;
  padding: clamp(12px, 1.8cqi, 16px);
  container-type: inline-size;
}
.main-node .node-caption {
  color: #bcf5d8;
}
.lot-id {
  display: block;
  margin: 8px 0 4px;
  color: #fff;
  font:
    650 clamp(14px, 8cqi, 19px)/1.2 Consolas,
    monospace;
  letter-spacing: -0.025em;
}
.product-name {
  display: block;
  font-weight: 550;
  font-size: 16px;
  color: #e4f4eb;
}
.lot-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 5px 14px;
  align-items: baseline;
  margin-top: 12px !important;
  font-size: 13px;
  color: #daefea;
}
.lot-facts b {
  color: #fff;
  font-size: 19px;
  font-variant-numeric: tabular-nums;
}
.material-network {
  min-width: 0;
}
.material-title {
  justify-content: space-between;
  gap: 8px;
  padding-left: calc(var(--stem) * 2);
  padding-bottom: 5px;
  font-size: 14px;
}
.material-title > span {
  color: #b8d5d0;
  font-size: 12px;
}
.trace-materials {
  list-style: none;
  padding: 0 0 0 var(--stem);
  margin: 0;
}
.trace-materials li {
  position: relative;
  min-width: 0;
  padding: 2px 0 2px var(--stem);
}
.trace-materials button {
  display: flex;
  width: 100%;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 5px 12px;
  border: 1px solid #496b71;
  border-radius: 5px;
  background: #21464d;
  color: #eef7f5;
  text-align: left;
  cursor: pointer;
}
.trace-materials button:is(.on-path, [aria-pressed='true']) {
  background: #285957;
  border-color: #a2dccc;
}
.trace-materials button:focus-visible,
.relation-feedback button:focus-visible {
  outline: 2px solid currentColor;
  outline-offset: 2px;
}
.material-ident {
  display: flex;
  gap: 2px 12px;
  align-items: baseline;
  flex-wrap: wrap;
  min-width: 0;
  overflow-wrap: anywhere;
}
.material-ident strong {
  font-size: 14px;
}
.material-origin {
  border-radius: 3px;
  padding: 1px 4px;
  background: #28475e;
  color: #d4e9ff;
  font-size: 11px;
  white-space: nowrap;
}
.material-origin.is-produced {
  background: #214c43;
  color: #c6f4d6;
}
.material-origin.is-purchased {
  background: #294463;
  color: #d9eaff;
}
.material-ident code,
.material-detail code {
  font:
    12px/1.4 Consolas,
    monospace;
  color: #c4dddb;
}
.material-qty {
  flex: none;
  display: flex;
  align-items: baseline;
  gap: 5px;
}
.material-qty small {
  color: #b8d4d1;
  font-size: 12px;
}
.material-qty b {
  font:
    700 18px/1.2 Consolas,
    monospace;
  color: #fff;
}
.material-detail {
  display: grid;
  gap: 9px;
  padding: 12px 20px;
  border-top: 1px solid #496b71;
  background: #1a343e;
  font-size: 13px;
}
.detail-title,
.detail-facts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 20px;
  align-items: baseline;
}
.detail-title {
  justify-content: space-between;
}
.detail-facts,
.detail-facts dd {
  margin: 0;
}
.detail-facts dt {
  color: #bed5d3;
  font-size: 12px;
}
.detail-facts dd {
  margin-block-start: 2px;
}
.verification {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: #cad8de;
}
.verification.verified { color: #b5eccb; }
.verification.different { color: #ffdb99; }
.lot-id,
.order-node > strong,
.material-ident code,
.material-detail code,
.record-check code {
  display: block;
  max-width: 100%;
  overflow-x: auto;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
  scrollbar-width: thin;
}
.material-qty,
.detail-facts dd {
  font-variant-numeric: tabular-nums;
}

.record-check,
.relation-feedback {
  padding: 9px 0;
  color: var(--mes-text-secondary);
  font-size: 13px;
}
.record-check summary {
  cursor: pointer;
  color: var(--mes-text);
  font-weight: 650;
}
.record-check summary span {
  margin-inline-start: 8px;
  color: var(--mes-text-secondary);
  font-weight: 450;
}
.record-check ul {
  list-style: none;
  padding: 0;
}
.record-check li {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 10px;
  padding: 6px 0;
  border-bottom: 1px solid var(--mes-border);
}
.record-check p {
  margin: 7px 0;
}
.record-check code {
  overflow-wrap: anywhere;
}
.relation-feedback button {
  margin-inline-start: 8px;
  font: inherit;
  color: var(--mes-primary);
  cursor: pointer;
}
.no-materials {
  color: #d1eae3;
  padding: 10px;
}
@container trace-drawer (max-width: 660px) {
  .trace-figure {
    margin: 0;
    --stem: 13px;
  }
  .trace-figure figcaption {
    align-items: start;
    flex-direction: column;
    gap: 3px;
    padding: 11px 14px;
  }
  .trace-grid {
    display: flex;
    flex-direction: column;
    align-items: stretch;
    padding: 13px 14px;
    gap: 12px;
  }
  .trace-lineage {
    position: relative;
    padding-left: 12px;
  }
  .order-node {
    padding: 7px 12px;
  }
  .make-edge {
    height: 24px;
  }
  .material-title {
    padding-left: 36px;
  }
  .trace-materials {
    padding-left: 25px;
  }
  .material-ident {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    justify-items: start;
    gap: 0;
  }
  .trace-materials button {
    min-height: 43px;
  }
}
@container trace-drawer (max-width: 390px) {
  .trace-materials button {
    flex-wrap: wrap;
    gap: 3px 10px;
  }
  .trace-materials .material-ident {
    flex: 1 1 180px;
  }
  .material-detail { padding-inline: 14px; }
}
</style>
