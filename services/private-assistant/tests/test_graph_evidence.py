from contextlib import contextmanager
from types import SimpleNamespace

import pytest

from assistant.config import Settings
from assistant.knowledge import Knowledge


@pytest.mark.parametrize('mode', ['graph', 'fusion'])
def test_graph_context_links_only_to_excerpts_actually_used_in_the_answer(monkeypatch, tmp_path, mode):
    document_id = 'a' * 32
    digest = 'b' * 64
    pieces = [{'locator': '行 1', 'text': 'L100 使用驱动板 DRV-07。'}]
    pieces.extend({'locator': f'行 {i}', 'text': f'检验说明 {i}。'} for i in range(2, 12))
    document = {'id': document_id, 'hash': digest, 'version': 2, 'name': '装配记录.md', 'pieces': pieces}
    local = [{**pieces[0], 'documentId': document_id, 'version': 2, 'hash': digest, 'name': document['name'],
              'chunkId': 'local-vector-id', 'retrieval': 'vector'}]
    source = f'{document_id}:v2:{digest}:装配记录.md'
    chunks = [{'chunk_id': f'active-{i}', 'file_path': source,
               'content': f"【来源定位：{piece['locator']}】\n{piece['text']}"}
              for i, piece in enumerate(pieces, start=1)]
    chunks.append({'chunk_id': 'old', 'file_path': f'{document_id}:v1:{digest}:装配记录.md',
                   'content': chunks[0]['content']})
    chunks.append({'chunk_id': 'incorrect-locator', 'file_path': source,
                   'content': '【来源定位：行 99】\nL100 使用驱动板 DRV-99。'})
    graph = {'chunks': chunks, 'entities': [
        {'entity_name': 'L100', 'source_id': 'active-1'},
        {'entity_name': 'DRV-99', 'source_id': 'incorrect-locator'},
    ], 'relationships': [
        {'src_id': 'L100', 'tgt_id': 'DRV-07', 'source_id': 'old<SEP>active-1<SEP>active-1'},
        {'src_id': 'L100', 'tgt_id': 'QC-11', 'source_id': 'active-11'},
        {'src_id': 'L100', 'tgt_id': 'DRV-OLD', 'source_id': 'old'},
        {'src_id': 'L100', 'tgt_id': 'DRV-99', 'source_id': 'incorrect-locator'},
        {'src_id': 'L100', 'tgt_id': 'DRV-070', 'source_id': 'active-1'},
    ]}
    state = {'generation': 'gtest', 'graph_revision': 1, 'revision': 1, 'answer_revision': 1,
             'model_consent': False, 'preferences': {}}

    class Database:
        def execute(self, sql, parameters=None):
            if 'FROM private_state' in sql:
                return SimpleNamespace(fetchone=lambda: state)
            if 'FROM history' in sql or 'SELECT name,version,vector_version' in sql:
                return SimpleNamespace(fetchall=lambda: [])
            if 'active_name AS name' in sql:
                return SimpleNamespace(fetchall=lambda: [document])
            raise AssertionError(f'Unexpected database operation: {sql}')

    class Databases:
        @contextmanager
        def connect(self, uid):
            assert uid == 123
            yield Database()

    knowledge = Knowledge(Settings(root=tmp_path, llm_url='', llm_key='', llm_model=''), Databases())
    monkeypatch.setattr(knowledge.vectors, 'retrieve', lambda uid, question: local)
    monkeypatch.setattr(knowledge, 'worker', lambda *args, **kwargs: {'data': graph})
    monkeypatch.setattr(knowledge, 'remember', lambda uid, question, session, state, result: result)
    seen_context = []

    def recorded_generate(settings, uid, question, citations, state, history, graph_data, context, authorize=None):
        seen_context.append(graph_data)
        return {'answer': 'L100 使用驱动板 DRV-07 [S1]', 'generated': False}

    monkeypatch.setattr('assistant.knowledge.generate', recorded_generate)
    answer = knowledge.ask(123, 'L100 的关联是什么？', mode)

    assert answer['mode'] == mode
    assert len(answer['citations']) == 10
    assert answer['citations'][0]['locator'] == '行 1'
    if mode == 'fusion':
        assert answer['citations'][0]['chunkId'] == 'local-vector-id'
    assert [row['tgt_id'] for row in answer['graphEvidence']['relationships']] == ['DRV-07']
    assert answer['graphEvidence']['relationships'][0]['citationIds'] == ['S1']
    assert [row['entity_name'] for row in answer['graphEvidence']['entities']] == ['L100']
    assert seen_context == [answer['graphEvidence']]
