import os
import uuid

import pytest

from assistant.config import Settings
from assistant.database import Databases
from assistant.knowledge import Knowledge


@pytest.mark.skipif(os.environ.get('PRIVATE_INTEGRATION') != '1', reason='requires dedicated private PostgreSQL')
def test_cached_graph_can_be_browsed_without_an_embedding_model(tmp_path, monkeypatch):
    root = tmp_path / 'isolated' / 'data'
    monkeypatch.setenv('PRIVATE_ASSISTANT_ROOT', str(root))
    monkeypatch.setenv('HF_HUB_OFFLINE', '1')
    settings = Settings()
    databases = Databases(settings)
    owner = 1_200_000_000 + int(uuid.uuid4().hex[:7], 16)
    other = owner + 1
    databases.ensure(owner)
    databases.ensure(other)
    knowledge = Knowledge(settings, databases)

    # Match the published LightRAG graph namespace and labels using the user's normal role.
    with databases.connect(owner) as db:
        db.execute('SET search_path=ag_catalog,"$user",public')
        db.execute("SELECT create_graph('gprobe_chunk_entity_relation')")
        db.execute("""SELECT * FROM cypher('gprobe_chunk_entity_relation', $$
            CREATE (:base {entity_id:'L100',entity_type:'产品'})-[:DIRECTED {keywords:'采用'}]->
              (:base {entity_id:'DRV-07',entity_type:'物料'})-[:DIRECTED {keywords:'用于'}]->
              (:base {entity_id:'PROC-DIM',entity_type:'工序'})
            $$) AS (result agtype)""")
        db.execute("UPDATE private_state SET generation='gprobe',graph_revision=revision+1,revision=revision+1 WHERE id=1")
    with databases.connect(other) as db:
        db.execute('SET search_path=ag_catalog,"$user",public')
        db.execute("SELECT create_graph('gprobe_chunk_entity_relation')")
        db.execute("""SELECT * FROM cypher('gprobe_chunk_entity_relation', $$
            CREATE (:base {entity_id:'L200',entity_type:'产品'})
            $$) AS (result agtype)""")
        db.execute("UPDATE private_state SET generation='gprobe',graph_revision=revision+1,revision=revision+1 WHERE id=1")

    assert not (root.parent / 'models' / 'embedding').exists()
    whole = knowledge.graph(owner)
    assert whole['ready'] and len(whole['edges']) == 2 and not whole['is_truncated']
    assert {node['properties']['entity_id'] for node in whole['nodes']} == {'L100', 'DRV-07', 'PROC-DIM'}
    assert {edge['properties']['keywords'] for edge in whole['edges']} == {'采用', '用于'}
    focused = knowledge.graph(owner, 'L100')
    assert {node['properties']['entity_id'] for node in focused['nodes']} == {'L100', 'DRV-07', 'PROC-DIM'}
    separate = knowledge.graph(other)
    assert separate['ready'] and not separate['edges']
    assert [node['properties']['entity_id'] for node in separate['nodes']] == ['L200']


@pytest.mark.skipif(os.environ.get('PRIVATE_INTEGRATION') != '1', reason='requires dedicated private PostgreSQL')
def test_graph_edge_preview_reaches_a_locator_beyond_the_full_document_limit(tmp_path, monkeypatch):
    root = tmp_path / 'isolated' / 'data'
    monkeypatch.setenv('PRIVATE_ASSISTANT_ROOT', str(root))
    monkeypatch.setenv('HF_HUB_OFFLINE', '1')
    settings = Settings()
    databases = Databases(settings)
    owner = 1_500_000_000 + int(uuid.uuid4().hex[:7], 16)
    databases.ensure(owner)
    knowledge = Knowledge(settings, databases)
    original = 'PROC-DIM 的现行检查规范为 QC-DIM-01。'
    content = ('一般工艺说明。\n' * 200 + original).encode()
    document = knowledge.upload(owner, '合成装配规范.md', content)
    with databases.locked(owner) as db:
        db.execute("""UPDATE documents SET vector_state='ready',vector_version=version,
            active_name=name,active_hash=hash,active_pieces=pieces WHERE id=%s""", (document['id'],))
        row = db.execute('SELECT hash,version,name FROM documents WHERE id=%s', (document['id'],)).fetchone()
        path = f"{document['id']}:v{row['version']}:{row['hash']}:{row['name']}"
        db.execute('SET search_path=ag_catalog,"$user",public')
        db.execute("SELECT create_graph('gexample_chunk_entity_relation')")
        db.execute(f"""SELECT * FROM cypher('gexample_chunk_entity_relation', $$
            CREATE (p:base {{entity_id:'PROC-DIM',entity_type:'工序'}}),
              (q:base {{entity_id:'QC-DIM-01',entity_type:'标准'}}),
              (l:base {{entity_id:'QC-LEGACY-02',entity_type:'标准'}}),
              (o:base {{entity_id:'QC-OTHER-03',entity_type:'标准'}}),
              (f:base {{entity_id:'QC-FORGE-04',entity_type:'标准'}}),
              (p)-[:DIRECTED {{keywords:'现行检查',source_id:'chunk-current',file_path:'{path}'}}]->(q),
              (p)-[:DIRECTED {{keywords:'仅文件线索',file_path:'{path}'}}]->(l),
              (p)-[:DIRECTED {{keywords:'过期代际',source_id:'chunk-older',file_path:'{path}'}}]->(o),
              (p)-[:DIRECTED {{keywords:'错误页位',source_id:'chunk-forged',file_path:'{path}'}}]->(f)
            $$) AS (result agtype)""")
        db.execute("UPDATE private_state SET generation='gexample',graph_revision=revision WHERE id=1")

    # Initialize the pinned SDK's real tables using the normal browse process.
    assert knowledge.graph(owner)['ready']
    with databases.locked(owner) as db:
        db.execute("""INSERT INTO lightrag_doc_chunks(workspace,id,full_doc_id,content,file_path)
            VALUES ('gexample','chunk-current',%s,%s,%s), ('gretired','chunk-older',%s,%s,%s),
              ('gexample','chunk-forged',%s,%s,%s)""",
            (f"{document['id']}-v1", f'【来源定位：行 201】\n{original}', path,
             f"{document['id']}-v1", '【来源定位：行 201】\nPROC-DIM 用 QC-OTHER-03。', path,
             f"{document['id']}-v1", '【来源定位：行 201】\nPROC-DIM 用 QC-FORGE-04。', path))

    graph = knowledge.graph(owner)
    edges = {edge['properties']['keywords']: edge for edge in graph['edges']}
    source, = edges['现行检查']['sources']
    assert source['locator'] == '行 201'
    assert source['text'] == original
    assert source['version'] == 1 and source['hash'] == row['hash']
    assert all(not edges[name]['sources'] for name in ('仅文件线索', '过期代际', '错误页位'))
    assert graph['generation'] == 'gexample'
    whole = knowledge.preview(owner, document['id'], 1)
    assert whole['total'] == 201 and len(whole['pieces']) == 200
    assert all(piece['text'] != original for piece in whole['pieces'])
    selected = knowledge.preview(owner, source['documentId'], source['version'], source['locator'])
    assert selected['pieces'] == [{'locator': '行 201', 'text': original}]
    nearby = knowledge.preview(owner, source['documentId'], source['version'], around_locator=source['locator'])
    assert nearby['hash'] == selected['hash'] and nearby['version'] == selected['version']
    assert [piece['locator'] for piece in nearby['pieces']] == [f'行 {line}' for line in range(195, 202)]
    assert nearby['pieces'][-1] == selected['pieces'][0]
    missing = knowledge.preview(owner, source['documentId'], source['version'], around_locator='行 202')
    assert missing['pieces'] == []

    real_worker = knowledge.worker

    def superseded(*args, **kwargs):
        result = real_worker(*args, **kwargs)
        with databases.locked(owner) as db:
            db.execute("UPDATE private_state SET generation='gnew' WHERE id=1")
        return result

    monkeypatch.setattr(knowledge, 'worker', superseded)
    with pytest.raises(ValueError, match='重新加载图谱'):
        knowledge.graph(owner)
