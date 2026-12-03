import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../src/pages/mfg/shift-output.vue', import.meta.url), 'utf8');
const script = source
  .split('<script setup>')[1]
  .split('</script>')[0]
  .replace(/^import .+;\r?$/gm, '');

function setup(stationId) {
  const pending = [];
  const context = {
    ref: (value) => ({ value }),
    computed: (prepare) => ({
      get value() {
        return prepare();
      },
    }),
    onBeforeUnmount: () => {},
    onMounted: () => {},
    useRoute: () => ({ query: { stationId } }),
    useCourseLive: () => ({ state: { value: 'idle' } }),
    isNavigationPathAccessible: () => false,
    hasPermission: () => true,
    getCourseShift: (query) => new Promise((resolve, reject) => pending.push({ query, resolve, reject })),
    getCourseShiftOptions: async () => ({
      data: { date: '2026-11-27', stations: [{ id: 7, name: '测试工位' }], shifts: [] },
    }),
  };
  vm.runInNewContext(
    script +
      '\nglobalThis.shiftPage = { date, shift, shiftError, shiftUpdatedAt, draftChanged, loadOptions, applyFilters, readShift, qualifiedPercent };',
    context,
  );
  return { ...context.shiftPage, pending };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('工位直达带入当前工位，最近报工恢复自动匹配；零产量没有合格率', async () => {
  const page = setup('7');
  await page.loadOptions();
  assert.equal(page.pending[0].query.stationId, 7);
  page.pending[0].resolve({ data: { qualifiedQuantity: 0, defectQuantity: 0 } });
  await flush();
  assert.equal(page.qualifiedPercent.value, null);
  await page.loadOptions(true);
  assert.equal(page.pending[1].query.stationId, undefined);
  page.pending[1].resolve({ data: { qualifiedQuantity: 8, defectQuantity: 2 } });
  await flush();
  assert.equal(page.qualifiedPercent.value, 80);
});

test('实时提示读取已应用条件，修改日期后只有主动查询才换范围', async () => {
  const page = setup();
  await page.loadOptions();
  page.date.value = '2026-12-02';
  assert.equal(page.draftChanged.value, true);
  void page.readShift();
  page.pending[0].resolve({ data: { reportCount: 1 } });
  await flush();
  assert.equal(page.pending[1].query.date, '2026-11-27');
  page.pending[1].resolve({ data: { reportCount: 2 } });
  await flush();
  assert.equal(page.shift.value.reportCount, 2);
  page.applyFilters();
  assert.equal(page.pending[2].query.date, '2026-12-02');
  assert.equal(page.shift.value, null);
  page.pending[2].resolve({ data: { reportCount: 0 } });
  await flush();
  assert.equal(page.shift.value.reportCount, 0);
});

test('刷新失败保留同一范围的上次结果与时间戳', async () => {
  const page = setup();
  await page.loadOptions();
  page.pending[0].resolve({ data: { reportCount: 1 } });
  await flush();
  const updatedAt = page.shiftUpdatedAt.value;
  const refreshed = page.readShift();
  page.pending[1].reject(new Error('transport failure'));
  await refreshed;
  assert.equal(page.shift.value.reportCount, 1);
  assert.equal(page.shiftUpdatedAt.value, updatedAt);
  assert.equal(page.shiftError.value, '暂时无法读取班次产量');
});
