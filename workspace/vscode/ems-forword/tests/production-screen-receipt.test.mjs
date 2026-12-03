import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

// Exercise the view's actual event and HTTP snapshot handlers without approving a report or opening a socket.
const view = readFileSync(new URL('../src/pages/big-screen/production.vue', import.meta.url), 'utf8');
const events = view.slice(view.indexOf('function queueCourseRefresh('), view.indexOf('const scheduleStatusMeta'));
const quantity = view.slice(view.indexOf('const quantityFormat'), view.indexOf('function formatPercent('));
const start = Date.parse('2026-12-02T08:00:00+08:00');

function createScreen() {
  let time = start;
  let scheduled = 0;
  class Clock extends Date {
    constructor(...parts) { super(...(parts.length ? parts : [time])); }
  }
  const state = {
    Date: Clock, screenDisposed: false, connectionEpoch: 0,
    factoryDay: new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }),
    factoryTime: new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', timeStyle: 'medium' }),
    reportReceipt: { value: null }, loading: { value: false },
    seenReportIds: new Set(), pendingReports: new Map(), lastQuantitySnapshot: null, beforeReports: null,
    liveRefreshPending: false, liveRefreshTimer: null,
    window: { clearTimeout() {}, setTimeout() { return ++scheduled; } },
  };
  vm.runInNewContext(quantity + events, state);
  return {
    state,
    tick(ms) { time += ms; },
    push(id, recordedAt = time) {
      state.queueCourseRefresh({ type: 'report-approved', eventId: id, recordedAt: new Date(recordedAt).toISOString() });
    },
    read(quantity, ids = [...state.pendingReports.keys()], epoch = 0) {
      const response = quantity === undefined ? { status: 'rejected' }
        : { status: 'fulfilled', value: { data: { todayQualifiedQuantity: quantity } } };
      state.applyQuantitySnapshot(response, state.factoryDay.format(time), epoch, ids);
    },
    get receipt() { return state.reportReceipt.value; },
    get scheduled() { return scheduled; },
  };
}

test('重复报工只刷新一次，差值来自前后两次成功的汇总读取', () => {
  const s = createScreen();
  s.read(12); s.tick(1000); s.push('a'); s.push('a'); s.read(22);
  assert.equal(s.scheduled, 1);
  assert.equal(s.receipt.signedDelta, '+10');
  assert.equal(s.receipt.count, 1);
  s.tick(1000); s.push('b'); s.read(22);
  assert.equal(s.receipt, null);
});

test('请求在途时到达另一笔报工，合并后才展示同一段增量', () => {
  const s = createScreen();
  s.read(3); s.tick(1000); s.push('a'); s.tick(500); s.push('b');
  s.read(8, ['a']); assert.equal(s.receipt, null);
  s.read(11, ['a', 'b']);
  assert.deepEqual([s.receipt.before, s.receipt.after, s.receipt.count], [3, 11, 2]);
});

test('首次请求、失败间隔、迟到消息及旧连接的响应都不生成回执', () => {
  const s = createScreen();
  s.push('first'); s.read(12); assert.equal(s.receipt, null);
  s.tick(1000); s.push('failed'); s.read(undefined); s.read(30); assert.equal(s.receipt, null);
  s.tick(1000); s.push('late', start); s.read(35); assert.equal(s.receipt, null);
  s.tick(1000); s.push('old'); s.state.connectionEpoch = 1; s.read(40, ['old'], 0); assert.equal(s.receipt, null);
});

test('跨上海业务日的基线不产生增量', () => {
  const s = createScreen();
  s.read(90); s.tick(86400000); s.push('new-day'); s.read(13);
  assert.equal(s.receipt, null);
});

test('不足一位小数的实际增量保留到业务数量精度', () => {
  const s = createScreen();
  s.read(0); s.tick(1000); s.push('fraction'); s.read('0.0001');
  assert.equal(s.receipt.signedDelta, '+0.0001');
});
