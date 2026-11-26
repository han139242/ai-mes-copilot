import assert from 'node:assert/strict';
import test from 'node:test';
import { webUrl, workbenchWebEvidence } from '../src/utils/workbench-web-evidence.js';

test('web evidence keeps original source metadata and matches only rendered answer references', () => {
  const research = {
    sources: [
      { kind: 'document', id: 'S1', name: '内部检验规程' },
      {
        kind: 'web',
        id: 'W1',
        name: '驱动器使用指南',
        site: '厂商资料',
        url: 'https://device.example/guide?part=37#compatibility',
        date: '2026-09-01',
        text: '兼容性请查对应型号的调光规格。',
      },
      { kind: 'web', id: 'W2', url: 'http://search.example/reference', accessedAt: '2026-10-01T09:00:00Z' },
    ],
  };
  const answer = [
    '**核对兼容性** [W1] [S1]',
    '',
    '1. 复查调光规格 [W1]',
    '',
    '```',
    '字面编号 [W2]',
    '```',
    '',
    '[W2]',
  ].join('\n');
  const [first, second, extra] = workbenchWebEvidence(research, answer).sources;

  assert.deepEqual(first, {
    id: 'W1',
    title: '驱动器使用指南',
    url: research.sources[1].url,
    href: research.sources[1].url,
    host: 'device.example',
    site: '厂商资料',
    date: '2026-09-01',
    accessedAt: '',
    excerpt: '兼容性请查对应型号的调光规格。',
    passages: ['核对兼容性 [W1] [S1]', '复查调光规格 [W1]'],
  });
  assert.equal(second.title, 'search.example');
  assert.equal(second.accessedAt, '2026-10-01T09:00:00Z');
  assert.equal(second.excerpt, '');
  assert.deepEqual(second.passages, []);
  assert.equal(extra, undefined);
  assert.deepEqual(workbenchWebEvidence(null, ''), { query: '', notices: [], sources: [] });
  assert.deepEqual(workbenchWebEvidence({ sources: {} }, '').sources, []);
});

test('web evidence never exposes an actionable or displayed URL for unsafe sources', () => {
  const unsafe = [
    'javascript:alert(1)',
    'data:text/html,demo',
    'file:///C:/test.html',
    '//www.example.com',
    'https://name:secret@example.com/content',
    'invalid',
  ];
  assert.ok(unsafe.every((value) => webUrl(value) === null));
  const rows = workbenchWebEvidence({ sources: unsafe.map((url) => ({ kind: 'web', url })) }, '').sources;
  assert.ok(rows.every(({ href, url, host }) => href === null && url === '' && host === ''));
});

test('web evidence shows the actual search phrase and unique nonempty server notices', () => {
  const evidence = workbenchWebEvidence(
    {
      type: 'research',
      query: 'IEC 测量规范',
      notices: ['联网工具暂不可用', '联网工具暂不可用', '', null],
      sources: [],
    },
    '',
  );
  assert.deepEqual(evidence, {
    query: 'IEC 测量规范',
    notices: ['联网工具暂不可用'],
    sources: [],
  });
});
