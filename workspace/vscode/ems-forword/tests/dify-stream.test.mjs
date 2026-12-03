import assert from 'node:assert/strict';
import test from 'node:test';
import { readDifyEvents } from '../src/utils/dify-stream.js';

test('Dify 分段的中文执行轨迹仅在引擎返回完成事件时结算', async () => {
  const encoded = new TextEncoder().encode(
    ': keepalive\r\ndata: malformed\r\ndata: {"event":"node_finished","title":"已核对"}\r\ndata: {"event":"workflow_finished"}',
  );
  const body = new ReadableStream({
    start(controller) {
      for (const byte of encoded) {
        controller.enqueue(Uint8Array.of(byte));
      }
      controller.close();
    },
  });
  const seen = [];
  await readDifyEvents(body, (event) => {
    seen.push(event);
    return event.event === 'workflow_finished';
  });
  assert.deepEqual(seen, [{ event: 'node_finished', title: '已核对' }, { event: 'workflow_finished' }]);
});

test('连接中断或引擎错误不能被记成成功回执', async () => {
  const incomplete = new Response('data: {"event":"node_started"}\n');
  await assert.rejects(readDifyEvents(incomplete.body, () => false), /尚未收到完整报告/);
  const failure = new Response('data: {"event":"error","message":"不可用"}\n');
  await assert.rejects(readDifyEvents(failure.body, (event) => { throw new Error(event.message); }), /不可用/);
});
