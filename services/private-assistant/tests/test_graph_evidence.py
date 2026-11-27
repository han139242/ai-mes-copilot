from contextlib import contextmanager
from types import SimpleNamespace

import pytest

from assistant.config import Settings
from assistant.graph_evidence import citation_bound_relationships, supported_graph_context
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
    assert answer['graphEvidence']['relationships'][0]['citationChunkIds'] == {'S1': ['active-1']}
    assert [row['entity_name'] for row in answer['graphEvidence']['entities']] == ['L100']
    assert seen_context == [answer['graphEvidence']]


def test_each_citation_keeps_its_verified_chunks_including_a_shared_chunk():
    first = {'id': 'S1', 'documentId': 'manual', 'version': 1, 'hash': 'active',
             'locator': '第 5 行', 'text': 'L100 使用 DRV-07。', 'chunkId': 'local-representative'}
    second = {**first, 'id': 'S2', 'locator': '第 7 行', 'text': 'L100 仍使用 DRV-07。'}
    relation = {'src_id': 'L100', 'tgt_id': 'DRV-07', 'source_id': 'cited<SEP>other<SEP>shared<SEP>old'}
    graph_rows = [
        {**first, 'chunkId': 'cited'}, {**first, 'chunkId': 'shared'},
        {**second, 'chunkId': 'other'}, {**second, 'chunkId': 'shared'},
        {**first, 'chunkId': 'old', 'version': 0},
    ]
    result = supported_graph_context({'relationships': [relation]}, graph_rows, [first, second])
    assert result['relationships'] == [{
        **relation, 'citationIds': ['S1', 'S2'],
        'citationChunkIds': {'S1': ['cited', 'shared'], 'S2': ['other', 'shared']},
    }]


def test_published_relationships_are_limited_to_exact_current_excerpts():
    citation = {'id': 'S1', 'documentId': 'a' * 32, 'version': 2, 'hash': 'b' * 64,
                'name': '变更评审.md', 'locator': '行 5', 'text': 'L100 使用 DRV-07。'}
    other = {**citation, 'id': 'S2', 'locator': '行 8', 'text': '另请对照 DRV-08。'}
    current_path = f"{citation['documentId']}:v2:{citation['hash']}:变更评审.md"
    chunks = [
        {'chunk_id': 'current', 'file_path': current_path,
         'content': '【来源定位：行 5】\nL100 使用 DRV-07。\n【来源定位：行 8】\n另请对照 DRV-08。'},
        {'chunk_id': 'old', 'file_path': current_path.replace(':v2:', ':v1:'),
         'content': '【来源定位：行 5】\nL100 使用 DRV-07。'},
    ]
    rows = [
        {'src_id': 'L100', 'tgt_id': 'DRV-07', 'source_id': 'old<SEP>current'},
        {'src_id': 'L100', 'tgt_id': 'DRV-08', 'source_id': 'current'},
        {'src_id': 'L100', 'tgt_id': 'DRV-07', 'source_id': 'old'},
    ]
    assert citation_bound_relationships(rows, chunks, [citation, other]) == [{
        'src_id': 'L100', 'tgt_id': 'DRV-07', 'source_id': 'current', 'citationIds': ['S1'],
        'citationChunkIds': {'S1': ['current']}, 'citationBound': True,
    }]
