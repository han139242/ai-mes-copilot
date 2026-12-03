import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { materialBatchOrigin } from '../src/utils/material-batch-origin.js';

const component = readFileSync(new URL('../src/components/business/LotTraceDrawer.vue', import.meta.url), 'utf8');
const script = component.split('<script setup>')[1].split('</script>')[0].replace(/^import .+;\r?$/gm, '');
const source = { direction: 'outputs', url: '/api/trace/material-usage/batch/1', label: 'MAT-1' };
const first = { batchId: 1, productLotId: 21, usageId: 91, usedQuantity: 10 };
const second = { batchId: 1, productLotId: 22, usageId: 92, usedQuantity: 4 };

function createDrawer() {
  const open = { value: false };
  const pending = [];
  let update;
  const context = {
    AbortController,
    authRevision: { value: 1 },
    defineModel: () => open,
    defineProps: () => ({ selection: source }),
    ref: (value) => ({ value }),
    shallowRef: (value) => ({ value }),
    computed: (get) => ({ get value() { return get(); } }),
    watch: (_, callback) => { update = callback; },
    onBeforeUnmount: () => {},
    nextTick: (fn) => Promise.resolve().then(fn),
    useRouter: () => ({}),
    getToken: () => 'fixture-account',
    getResourceConfig: () => ({ routePath: '/test' }),
    isNavigationPathAccessible: () => false,
    isResourceFocusId: (id) => /^[1-9]\d*$/.test(String(id)),
    hasRequestPermission: () => true,
    getResourceList: (url, _, { signal }) => new Promise((resolve, reject) => pending.push({ url, signal, resolve, reject })),
  };
  vm.runInNewContext(script + '\nglobalThis.drawer = { verifyOutput, returnToOutputs, closeRequest, load, state, data };', context);
  function setOpen(nextValue) {
    const previous = open.value;
    open.value = nextValue;
    update([nextValue], [previous]);
  }
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  async function resolveNext(data) {
    const nextRequest = pending.shift();
    assert.ok(nextRequest, 'Expected an in-flight drawer request');
    nextRequest.resolve({ data });
    await flush();
    return nextRequest;
  }
  return { ...context.drawer, pending, setOpen, resolveNext, flush };
}

test('回到去向再查另一生产批，较早反查的迟到响应不会覆盖新批次', async () => {
  const drawer = createDrawer();
  const forward = [first, second];
  drawer.setOpen(true);
  await drawer.resolveNext(forward);

  drawer.verifyOutput(first);
  const delayed = drawer.pending.shift();
  assert.equal(delayed.url, '/api/trace/product-lot/21/trace');
  await drawer.returnToOutputs();
  assert.equal(delayed.signal.aborted, true);
  assert.equal(drawer.data.value, forward);
  assert.equal(drawer.pending.length, 0);

  drawer.verifyOutput(second);
  const detail = { productLotId: 22, materials: [second] };
  await drawer.resolveNext(detail);
  delayed.resolve({ data: { productLotId: 21, materials: [first] } });
  await drawer.flush();
  assert.equal(drawer.state.value, 'ready');
  assert.equal(drawer.data.value, detail);
});

test('反查失败后重试相同生产批，原去向在返回时仍可用', async () => {
  const drawer = createDrawer();
  const forward = [first, second];
  drawer.setOpen(true);
  await drawer.resolveNext(forward);
  drawer.verifyOutput(first);

  const failedRequest = drawer.pending.shift();
  failedRequest.reject(new Error('Fixture transport error'));
  await drawer.flush();
  assert.equal(drawer.state.value, 'error');
  assert.equal(drawer.data.value, null);

  const retry = drawer.load();
  const detail = { productLotId: 21, materials: [first] };
  assert.equal((await drawer.resolveNext(detail)).url, failedRequest.url);
  await retry;
  assert.equal(drawer.data.value, detail);
  await drawer.returnToOutputs();
  assert.equal(drawer.data.value, forward);
});

test('关闭已读取的生产批详情时退出 ready 状态，过渡期间不访问已清空的批次', async () => {
  const drawer = createDrawer();
  drawer.setOpen(true);
  await drawer.resolveNext([first]);
  drawer.verifyOutput(first);
  await drawer.resolveNext({ productLotId: 21, materials: [first] });
  drawer.setOpen(false);
  assert.equal(drawer.data.value, null);
  assert.equal(drawer.state.value, 'idle');
});

test('父页面先关闭且组件稍后发出 close，下一次打开仍可重新查询', async () => {
  const drawer = createDrawer();
  drawer.setOpen(true);
  await drawer.resolveNext([first]);
  drawer.verifyOutput(first);
  drawer.setOpen(false);
  drawer.closeRequest();
  assert.equal(drawer.pending.shift().signal.aborted, true);
  drawer.setOpen(true);
  const request = await drawer.resolveNext([second]);
  assert.equal(request.url, source.url);
  assert.equal(drawer.state.value, 'ready');
  assert.equal(drawer.data.value[0].usageId, second.usageId);
});

const relationsComponent = readFileSync(new URL('../src/components/business/ProductLotRelations.vue', import.meta.url), 'utf8');
const relationsScript = relationsComponent.split('<script setup>')[1].split('</script>')[0].replace(/^import .+;\r?$/gm, '');

function createRelations(overrides = {}) {
  const props = { lotNo: 'A', batchOrigins: {} };
  const pending = [];
  const context = {
    AbortController,
    defineProps: () => props,
    ref: (value) => ({ value }),
    computed: (get) => ({ get value() { return get(); } }),
    watch: () => {},
    onBeforeUnmount: () => {},
    hasRequestPermission: () => false,
    materialBatchOrigin,
    getCourseTrace: (lotNo, method, signal) => new Promise((resolve, reject) => pending.push({ lotNo, method, signal, resolve, reject })),
    ...overrides,
  };
  vm.runInNewContext(relationsScript + '\nglobalThis.relations = { readRelations, graph, record, busy, failed, recordsAgree, originLabel };', context);
  return { ...context.relations, props, pending };
}

test('前序用料按确切批号识别自制组件和已确认采购入库，草稿与供应商号误匹配不当作来源', async () => {
  const orders = new Map([
    ['/api/wms/inbound-order/103', { inboundId: 103, auditStatus: 'APPROVED', inboundType: 'PURCHASE' }],
    ['/api/wms/inbound-order/104', { inboundId: 104, auditStatus: 'DRAFT', inboundType: 'PURCHASE' }],
  ]);
  const relations = createRelations({
    hasRequestPermission: () => true,
    getResourcePage: async (url, parameters) => {
      if (url.endsWith('/material-batch')) {
        const rows = {
          produced: [{ batchNo: 'produced', batchId: 1, sourceOrderType: 'PRODUCT_LOT' }],
          purchased: [{ batchNo: 'other', supplierBatchNo: 'purchased', supplierId: 20 }, { batchNo: 'purchased', batchId: 3 }],
          draft: [{ batchNo: 'draft', batchId: 4 }],
          unrelated: [{ batchNo: 'other', supplierBatchNo: 'unrelated', supplierId: 20 }],
        };
        return { data: { records: rows[parameters.keyword] } };
      }
      assert.ok(url.endsWith('/inbound-detail'));
      return { data: { records: [{ batchId: parameters.batchId, inboundId: 100 + parameters.batchId }] } };
    },
    getResourceList: async (url) => ({ data: orders.get(url) }),
  });
  const read = relations.readRelations();
  const materials = ['produced', 'purchased', 'draft', 'unrelated'].map((batchNo) => ({ batchNo }));
  for (const request of relations.pending) request.resolve({ data: { lotNo: 'A', materials } });
  await read;
  assert.equal(relations.originLabel('produced'), '自制组件');
  assert.equal(relations.originLabel('purchased'), '外购入料');
  assert.equal(relations.originLabel('draft'), '来源未核对');
  assert.equal(relations.originLabel('unrelated'), '来源未核对');
});

test('批次切换取消旧请求，源记录先到可读，关系图故障后可重新查询', async () => {
  const relations = createRelations();
  const firstRead = relations.readRelations();
  relations.props.lotNo = 'B';
  const secondRead = relations.readRelations();
  const [oldRecord, oldGraph, newRecord, newGraph] = relations.pending;
  assert.equal(oldGraph.signal.aborted, true);
  assert.equal(newGraph.lotNo, 'B');
  newRecord.resolve({ data: { lotNo: 'B', materials: [] } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(relations.record.value.lotNo, 'B');
  assert.equal(relations.busy.value, true);
  newGraph.reject(new Error('graph unavailable'));
  await secondRead;
  oldGraph.resolve({ data: { lotNo: 'A' } });
  oldRecord.resolve({ data: { lotNo: 'A' } });
  await firstRead;
  assert.equal(relations.failed.value, true);
  assert.equal(relations.record.value.lotNo, 'B');
  assert.equal(relations.graph.value, null);
  const retry = relations.readRelations();
  const trace = { lotNo: 'B', qualifiedQuantity: 8, materials: [] };
  for (const request of relations.pending.slice(4)) request.resolve({ data: trace });
  await retry;
  assert.equal(relations.failed.value, false);
  assert.equal(relations.recordsAgree.value, true);
});

test('重试期间保留同一批次的可读图谱，失败和不同批次响应均不参与一致性确认', async () => {
  const relations = createRelations();
  const firstRead = relations.readRelations();
  const verified = { lotNo: 'A', qualifiedQuantity: 10, materials: [] };
  for (const request of relations.pending.slice(0, 2)) request.resolve({ data: verified });
  await firstRead;
  assert.equal(relations.recordsAgree.value, true);

  const retry = relations.readRelations();
  assert.equal(relations.graph.value, verified);
  assert.equal(relations.recordsAgree.value, null);
  relations.pending[2].resolve({ data: { ...verified, qualifiedQuantity: 12 } });
  relations.pending[3].resolve({ data: { ...verified, lotNo: 'B' } });
  await retry;
  assert.equal(relations.failed.value, true);
  assert.equal(relations.graph.value, verified);
  assert.equal(relations.record.value.qualifiedQuantity, 12);
  assert.equal(relations.recordsAgree.value, null);
});

test('关系核对接受行序和数字格式差异，并识别同一物料批次重复用料的数量变化', () => {
  const relations = createRelations();
  const base = { lotNo: 'C', workOrderNo: 'W', status: 'STORED', qualifiedQuantity: 12 };
  const line = { batchNo: 'MAT', usedQuantity: '1.0000', source: 'APPROVED_REPORT' };
  relations.record.value = { ...base, materials: [line, { ...line, usedQuantity: 3 }] };
  relations.graph.value = { ...base, materials: [{ ...line, usedQuantity: 3 }, { ...line, usedQuantity: 1 }] };
  assert.equal(relations.recordsAgree.value, true);
  relations.graph.value.materials[1].usedQuantity = 2;
  assert.equal(relations.recordsAgree.value, false);
  assert.equal(relations.record.value.materials[0].usedQuantity, '1.0000');
});
