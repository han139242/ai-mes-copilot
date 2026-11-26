"""Real local embeddings and PG vectors. Cloud extraction/generation is never invoked here."""
import os
import uuid
from pathlib import Path
from contextlib import contextmanager

import pytest

from assistant.answers import business_intent, graph_citations, merge_citations, route
from assistant.config import Settings
from assistant.database import Databases
from assistant.knowledge import Knowledge
from assistant.llm import ContentFiltered
from assistant.vectors import pieces_to_chunks


def test_locator_survives_every_local_chunk():
    chunks = pieces_to_chunks([{"locator":"检验!A4:C4","text":"台灯装配与检验"*200}])
    assert len(chunks)>3
    assert all(c["locator"]=="检验!A4:C4" and len(c["text"])<=240 for c in chunks)


@pytest.mark.skipif(os.environ.get("PRIVATE_INTEGRATION") != "1", reason="requires dedicated PostgreSQL")
def test_exact_identifier_recovers_past_dense_limit_and_excludes_stale_chunks(monkeypatch):
    import numpy as np
    from assistant import vectors

    settings = Settings(llm_url="", llm_key="", llm_model="")
    dbs = Databases(settings)
    uid = 215_000_000_000 + int(uuid.uuid4().hex[:8], 16)
    dbs.ensure(uid)
    kb = Knowledge(settings, dbs)
    active = kb.upload(uid, "合成编号.txt", "DRV-07 精确目标".encode())
    stale = kb.upload(uid, "旧版合成编号.txt", "DRV-07 已撤销".encode())
    decoy = kb.upload(uid, "近似编号.txt", "DRV-070 干扰编号，L900 的检验码为 TEST-900".encode())
    model = settings.embedding_model
    close = "[" + ",".join(["1", "0"] + ["0"] * (settings.embedding_dim - 2)) + "]"
    distant = "[" + ",".join(["0", "1"] + ["0"] * (settings.embedding_dim - 2)) + "]"
    monkeypatch.setattr(vectors, "embed", lambda *args, **kwargs: np.array([[1] + [0] * (settings.embedding_dim - 1)]))
    with dbs.connect(uid) as db:
        for item, texts, embedding, current in (
            (active, ["DRV-07 精确目标"], distant, True),
            (stale, ["DRV-07 已撤销"], close, False),
            (decoy, ["DRV-070 干扰编号，L900 的检验码为 TEST-900"] * 41, close, True),
        ):
            doc = db.execute("SELECT hash,name FROM documents WHERE id=%s", (item["id"],)).fetchone()
            db.execute("UPDATE documents SET vector_version=1,active_hash=hash,active_name=name,deleted=%s WHERE id=%s",
                       (not current, item["id"]))
            for i, value in enumerate(texts):
                db.execute("""INSERT INTO knowledge_chunks
                    (id,document_id,document_version,document_hash,locator,content,embedding,model)
                    VALUES (%s,%s,1,%s,%s,%s,%s::vector,%s)""",
                    (f"{item['id']}-{i}", item["id"], doc["hash"], "行 1", value, embedding, model))
    result = kb.vectors.retrieve(uid, "DRV-07 是什么？", limit=1)
    assert [(row["documentId"], row.get("retrieval")) for row in result] == [(active["id"], "identifier")]
    requested = {"documentId": active["id"], "version": 1}
    assert kb.ask(uid, "L900 的检验码是什么？", "rag", session="same")["citations"]
    scoped = kb.ask(uid, "DRV-07 是什么？", "fusion", session="same", source_scope=requested)
    assert scoped["sourceScope"]["documentId"] == active["id"]
    assert scoped["sourceScope"]["name"] == "合成编号.txt"
    assert scoped["mode"] == "rag" and not scoped["graphEvidence"]["relationships"]
    assert {row["documentId"] for row in scoped["citations"]} == {active["id"]}
    missed = kb.ask(uid, "L900 的检验码是什么？", "auto", session="same", source_scope=requested)
    assert not missed["citations"] and not missed["generated"]
    assert "所选资料中没有找到" in missed["answer"]


@pytest.mark.skipif(os.environ.get("PRIVATE_INTEGRATION") != "1", reason="requires dedicated PostgreSQL")
def test_deeper_document_candidates_fill_the_pool_without_leaving_the_active_version(monkeypatch):
    import numpy as np
    from assistant import vectors

    settings = Settings(llm_url="", llm_key="", llm_model="")
    dbs = Databases(settings)
    uid = 216_000_000_000 + int(uuid.uuid4().hex[:8], 16)
    dbs.ensure(uid)
    kb = Knowledge(settings, dbs)
    monkeypatch.setattr(vectors, "embed", lambda *args, **kwargs: np.eye(1, settings.embedding_dim))
    examples = (
        ("重复点检记录.txt", "检查工位夹具的外观", 41, (1, 0), 1),
        ("检验规范.txt", "规范要求先检查绝缘，再测亮度", 1, (0.8, 0.6), 1),
        ("停用规范.txt", "已经停用的检查规则", 1, (0.9, 0.44), 0),
    )
    document_ids = [kb.upload(uid, name, content.encode())["id"] for name, content, *_ in examples]
    with dbs.connect(uid) as db:
        for document_id, (_, content, count, coordinates, version) in zip(document_ids, examples):
            row = db.execute("SELECT hash FROM documents WHERE id=%s", (document_id,)).fetchone()
            db.execute("UPDATE documents SET vector_version=1,active_hash=hash,active_name=name WHERE id=%s",
                       (document_id,))
            vector = str([*coordinates, *([0] * (settings.embedding_dim - 2))])
            for i in range(count):
                db.execute("""INSERT INTO knowledge_chunks
                    (id,document_id,document_version,document_hash,locator,content,embedding,model)
                    VALUES (%s,%s,%s,%s,%s,%s,%s::vector,%s)""",
                    (f"{document_id}-{i:02}", document_id, version, row["hash"], f"行 {i + 1}",
                     content, vector, settings.embedding_model))
    dominant, relevant, stale = document_ids
    result = kb.vectors.retrieve(uid, "台灯检验规范有哪些？")
    assert len([row for row in result if row["documentId"] == dominant]) == 3
    assert relevant in {row["documentId"] for row in result}
    assert stale not in {row["documentId"] for row in result}

    with dbs.connect(uid) as db:
        scope = kb.resolve_source_scope(db, {"documentId": dominant, "version": 1})
    scoped = kb.vectors.retrieve(uid, "台灯检验规范有哪些？", source_scope=scope)
    assert len(scoped) == 3 and {row["documentId"] for row in scoped} == {dominant}


@pytest.mark.skipif(os.environ.get("PRIVATE_INTEGRATION") != "1", reason="requires dedicated PostgreSQL and local models")
def test_scoped_followup_stays_with_visible_subject_and_published_version():
    settings = Settings(llm_url="", llm_key="", llm_model="")
    dbs = Databases(settings)
    uid = 220_000_000_000 + int(uuid.uuid4().hex[:8], 16)
    dbs.ensure(uid)
    kb = Knowledge(settings, dbs)
    content = "L100 的示例检验码为 SKY-731。\nL200 的示例检验码为 CLOUD-928。"
    document = kb.upload(uid, "合成型号与检验码.txt", content.encode())
    other = kb.upload(uid, "另一份合成说明.txt", "L100 的示例检验码为 OTHER-345。".encode())
    for item in (document, other):
        kb.rebuild(uid, item["jobId"])
    scope = {"documentId": document["id"], "version": 1}
    separate = {"documentId": other["id"], "version": 1}
    latest = kb.ask(uid, "L100 的示例检验码是什么？", "rag", session="scoped", source_scope=scope)
    assert any("SKY-731" in citation["text"] for citation in latest["citations"])

    def ask(question="那它的示例检验码是什么？", current=scope, session="scoped"):
        return kb.ask(uid, question, "rag", session=session, source_scope=current)

    def clarify(result):
        assert result["needsSubject"] is True
        assert not result["citations"] and not result["generated"] and not result.get("followupTarget")

    following = ask(current={**scope, "previousHistoryId": latest["historyId"]})
    assert following["followupTarget"] == "L100"
    assert any("SKY-731" in citation["text"] for citation in following["citations"])
    assert all("CLOUD-928" not in citation["text"] for citation in following["citations"])
    assert {row["hash"] for row in following["citations"]} == {following["sourceScope"]["hash"]}
    assert ask("该型号的示例检验码是什么？")["followupTarget"] == "L100"

    clarify(ask(session="new-session"))
    clarify(ask(current={**scope, "previousHistoryId": None}))
    anchor = ask("请核对 L200 的示例检验码")
    assert ask()["followupTarget"] == "L200"
    clarify(ask(current={**scope, "previousHistoryId": anchor["historyId"]}))
    assert ask("比较 L100 和 L200 的检验码")["citations"]
    clarify(ask())
    assert ask("L100 的示例检验码是什么？")["citations"]
    clarify(ask(current=separate))
    clarify(ask())

    latest = ask("L100 的示例检验码是什么？")
    updated = kb.upload(uid, "合成型号与检验码.txt", content.replace("SKY-731", "SKY-742").encode(), document["id"])
    kb.rebuild(uid, updated["jobId"])
    with pytest.raises(ValueError, match="已不可用"):
        ask(current={**scope, "previousHistoryId": latest["historyId"]})
    published = {**scope, "version": 2}
    clarify(ask(current=published))
    fresh = ask("L100 的示例检验码是什么？", current=published)
    result = ask(current={**published, "previousHistoryId": fresh["historyId"]})
    assert result["followupTarget"] == "L100"
    assert any("SKY-742" in citation["text"] for citation in result["citations"])
    assert all(citation["version"] == 2 and "SKY-731" not in citation["text"] for citation in result["citations"])


@pytest.mark.skipif(os.environ.get("PRIVATE_INTEGRATION") != "1", reason="requires dedicated PostgreSQL and local models")
def test_all_sources_followup_requires_one_current_grounded_subject(monkeypatch):
    settings = Settings(llm_url="", llm_key="", llm_model="")
    dbs = Databases(settings)
    uid = 221_000_000_000 + int(uuid.uuid4().hex[:8], 16)
    dbs.ensure(uid)
    kb = Knowledge(settings, dbs)
    content = "L100 的示例检验码为 SKY-731。\nL200 的示例检验码为 CLOUD-928。"
    document = kb.upload(uid, "合成全库检验码.txt", content.encode())
    kb.rebuild(uid, document["jobId"])
    queries = []
    retrieve = kb.vectors.retrieve

    def capture_query(uid, question, **kwargs):
        queries.append(question)
        return retrieve(uid, question, **kwargs)

    monkeypatch.setattr(kb.vectors, "retrieve", capture_query)
    reference = "它的示例检验码是什么？"

    def check_clarification(session):
        before = len(queries)
        result = kb.ask(uid, reference, "rag", session=session)
        assert result.get("needsSubject") and not result["citations"] and not result["generated"]
        assert len(queries) == before

    check_clarification("empty")
    compare = kb.ask(uid, "比较 L100 和 L200 的检验码", "rag", session="multi")
    assert compare["citations"]
    check_clarification("multi")
    assert kb.ask(uid, "L100 的示例检验码是什么？", "rag", session="valid")["citations"]
    following = kb.ask(uid, reference, "rag", session="valid")
    assert following["followupTarget"] == "L100" and queries[-1] == f"L100；{reference}"
    assert any("SKY-731" in row["text"] for row in following["citations"])
    assert all("CLOUD-928" not in row["text"] for row in following["citations"])
    assert kb.ask(uid, "L200 的示例检验码是什么？", "rag", session="stale")["citations"]
    updated = kb.upload(uid, "合成全库检验码.txt", content.replace("CLOUD-928", "CLOUD-929").encode(),
                        document["id"])
    kb.rebuild(uid, updated["jobId"])
    check_clarification("stale")
    fresh = kb.ask(uid, "L200 的示例检验码是什么？", "rag", session="stale")
    assert any("CLOUD-929" in row["text"] and row["version"] == 2 for row in fresh["citations"])


@pytest.mark.skipif(os.environ.get("PRIVATE_INTEGRATION") != "1", reason="requires dedicated PostgreSQL and local models")
def test_domain_references_clarify_without_one_subject_but_named_questions_retrieve(monkeypatch):
    settings = Settings(llm_url="", llm_key="", llm_model="")
    dbs = Databases(settings)
    uid = 221_500_000_000 + int(uuid.uuid4().hex[:8], 16)
    dbs.ensure(uid)
    kb = Knowledge(settings, dbs)
    document = kb.upload(uid, "合成驱动板检验规范.txt", (
        "DRV-07 恒流调光版驱动板的检验规范：高档亮度 315 到 345 勒克斯。\n"
        "DRV-08 线性调光版驱动板的检验规范：高档亮度 290 到 320 勒克斯。"
    ).encode())
    kb.rebuild(uid, document["jobId"])
    queries = []
    retrieve = kb.vectors.retrieve

    def track_query(uid, question, **kwargs):
        queries.append(question)
        return retrieve(uid, question, **kwargs)

    monkeypatch.setattr(kb.vectors, "retrieve", track_query)
    comparison = kb.ask(uid, "比较 DRV-07 和 DRV-08 的检验规范", "rag", session="comparison")
    assert comparison["citations"] and not comparison["missingIdentifiers"]
    wrong = []
    for question in ("这个驱动板的检验规范是什么？", "这块驱动板呢？", "这道工序有什么要求？",
                     "这批物料需要复检吗？", "这台设备如何点检？", "刚才那个部件的规格是什么？"):
        for session, previous_id in (("empty", None), ("comparison", comparison["historyId"])):
            before = len(queries)
            answer = kb.ask(uid, question, "rag", session=session, previous_history_id=previous_id)
            if not answer.get("needsSubject") or answer["citations"] or len(queries) != before:
                wrong.append((question, session, len(answer["citations"])))
    assert not wrong

    for question in ("这块驱动板 DRV-07 的检验规范是什么？", "恒流调光版驱动板的检验规范是什么？",
                     "这个恒流调光版驱动板有什么检验要求？", "这个驱动板「恒流调光版」的检验规范是什么？"):
        answer = kb.ask(uid, question, "rag", session="comparison", previous_history_id=comparison["historyId"])
        assert queries[-1] == question and not answer.get("needsSubject")
        assert any("DRV-07" in row["text"] and "315 到 345" in row["text"] for row in answer["citations"])
    anchored = kb.ask(uid, "DRV-07 的检验规范是什么？", "rag", session="single")
    followed = kb.ask(uid, "这块驱动板呢？", "rag", session="single", previous_history_id=anchored["historyId"])
    assert followed["followupTarget"] == "DRV-07" and followed["citations"]
    assert all("DRV-08" not in row["text"] for row in followed["citations"])


@pytest.mark.skipif(os.environ.get("PRIVATE_INTEGRATION") != "1", reason="requires dedicated PostgreSQL and local models")
def test_dispatch_preserves_the_visible_all_sources_followup_anchor(monkeypatch):
    from assistant import app as private_app

    settings = Settings(llm_url="", llm_key="", llm_model="")
    dbs = Databases(settings)
    uid = 222_000_000_000 + int(uuid.uuid4().hex[:8], 16)
    dbs.ensure(uid)
    kb = Knowledge(settings, dbs)
    document = kb.upload(uid, "合成检验对照.txt",
                         "L100 示例检验码是 SKY-731。\nL200 示例检验码是 CLOUD-928。".encode())
    kb.rebuild(uid, document["jobId"])
    monkeypatch.setattr(private_app, "databases", dbs)
    monkeypatch.setattr(private_app, "knowledge", kb)

    def ask(question, session="visible", **payload):
        return private_app.dispatch(uid, "question", {"question": question, "mode": "rag", "sessionId": session,
                                                       **payload})

    visible = ask("L100 的示例检验码是什么？")
    hidden = ask("L200 的示例检验码是什么？")
    reference = "它的示例检验码呢？"
    assert visible["historyId"] < hidden["historyId"]
    assert ask(reference, previousHistoryId=None).get("needsSubject")
    result = ask(reference, previousHistoryId=visible["historyId"])
    assert result.get("followupTarget") == "L100"
    assert any("SKY-731" in row["text"] for row in result["citations"])
    assert all("CLOUD-928" not in row["text"] for row in result["citations"])
    assert ask(reference, session="another", previousHistoryId=visible["historyId"]).get("needsSubject")
    with pytest.raises(ValueError, match="上一问编号无效"):
        ask(reference, previousHistoryId=True)

    legacy = ask("L200 的示例检验码是什么？", session="legacy")
    assert legacy["citations"] and ask(reference, session="legacy").get("followupTarget") == "L200"


@pytest.mark.skipif(os.environ.get("PRIVATE_INTEGRATION") != "1", reason="requires dedicated PostgreSQL and local models")
def test_leaving_a_document_does_not_resume_an_older_all_sources_subject(monkeypatch):
    settings = Settings(llm_url="", llm_key="", llm_model="")
    dbs = Databases(settings)
    uid = 225_000_000_000 + int(uuid.uuid4().hex[:8], 16)
    dbs.ensure(uid)
    kb = Knowledge(settings, dbs)
    first = kb.upload(uid, "合成全库主题.txt", "MES-100 示例检验码为 OLD-314。".encode())
    second = kb.upload(uid, "合成单资料主题.txt", "MES-200 示例检验码为 NEW-927。".encode())
    for item in (first, second):
        kb.rebuild(uid, item["jobId"])
    assert kb.ask(uid, "MES-100 的示例检验码？", "rag")["citations"]
    assert kb.ask(uid, "MES-200 的示例检验码？", "rag",
                  source_scope={"documentId": second["id"], "version": 1})["citations"]
    queries = []
    retrieve = kb.vectors.retrieve

    def capture_query(uid, question, **kwargs):
        queries.append(question)
        return retrieve(uid, question, **kwargs)

    monkeypatch.setattr(kb.vectors, "retrieve", capture_query)
    first_reference = kb.ask(uid, "它呢？", "rag")
    print({"question": "它呢？", "retrieval_queries": queries.copy(), "answer": first_reference["answer"],
           "citation_texts": [citation["text"] for citation in first_reference["citations"]]})
    for result in (first_reference, kb.ask(uid, "它的检验码呢？", "rag")):
        assert result.get("needsSubject") and not result["citations"]
    assert not queries
    assert kb.ask(uid, "MES-200 的检验码呢？", "rag")["citations"]
    assert any("NEW-927" in citation["text"] for citation in kb.ask(uid, "它呢？", "rag")["citations"])
    assert "MES-200" in queries[-1] and "MES-100" not in queries[-1]


@pytest.mark.skipif(os.environ.get("PRIVATE_INTEGRATION") != "1", reason="requires dedicated PostgreSQL and local models")
def test_filtered_history_restores_only_status_and_does_not_supply_a_subject(monkeypatch):
    settings = Settings(llm_url="https://example.invalid", llm_key="synthetic-key", llm_model="synthetic-model")
    dbs = Databases(settings)
    uid = 230_000_000_000 + int(uuid.uuid4().hex[:8], 16)
    dbs.ensure(uid)
    kb = Knowledge(settings, dbs)
    doc = kb.upload(uid, "合成检验码.txt", "L100 的示例检验码为 SKY-731。".encode())
    kb.rebuild(uid, doc["jobId"])
    kb.preferences(uid, {"modelConsent": True})
    attempts = []

    async def refused(*args, **kwargs):
        attempts.append(True)
        raise ContentFiltered()

    monkeypatch.setattr("assistant.answers.complete", refused)
    result = kb.ask(uid, "L100 的示例检验码是什么？", "rag")
    with dbs.connect(uid) as db:
        history = db.execute("SELECT response FROM history WHERE id=%s", (result["historyId"],)).fetchone()["response"]
    assert history["filtered"] and not history["generated"]
    assert history["answer"] == "模型内容审核未通过，本次未生成回答"
    assert not history["citations"] and not history["graphEvidence"]
    followup = kb.ask(uid, "它的检验码呢？", "rag")
    assert followup.get("needsSubject") and not followup["citations"]
    assert len(attempts) == 1


def test_explicit_mode_and_visible_fallback():
    assert route("为什么有影响","rag",True)[0]=="rag"
    assert route("驱动板换版影响哪道工序","auto",True)[0]=="fusion"
    actual,reason=route("跨文件关联","graph",False)
    assert actual=="rag" and "图谱尚未就绪" in reason


def test_live_business_handoff_preserves_document_help_and_explicit_read_only():
    assert business_intent("帮我创建一个 L100 生产订单")=="write"
    assert business_intent("只查不改，当前库存还有多少")=="read"
    assert business_intent("查询工单 WO-123 的状态")=="read"
    assert business_intent("资料中库存管理的定义是什么") is None
    assert business_intent("SOP 里如何查询设备预警") is None
    assert business_intent("不要执行，只解释创建工单需要哪些资料") is None
    assert business_intent("反查成品批次 C3-LP-20261030-001 用了哪些原料批") == "read"
    assert business_intent("文档中怎么查询成品批次 C3-LP-20261030-001 的来源") is None


def test_graph_reference_must_match_active_source_and_real_locator():
    identity="a"*32; digest="b"*64
    doc={"id":identity,"version":2,"hash":digest,"name":"标准.txt",
         "pieces":[{"locator":"行 4","text":"驱动板为 DRV-08"}]}
    chunk={"file_path":f"{identity}:v2:{digest}:标准.txt","chunk_id":"real-chunk",
           "content":"【来源定位：行 4】\n驱动板为 DRV-08"}
    assert len(graph_citations({"chunks":[chunk]},[doc]))==1
    assert not graph_citations({"chunks":[{**chunk,"file_path":f"{identity}:v1:{digest}:标准.txt"}]},[doc])
    assert not graph_citations({"chunks":[{**chunk,"content":"【来源定位：行 99】\n不存在的定位"}]},[doc])
    assert not graph_citations({"chunks":[{**chunk,"content":"【来源定位：行 4】\n凭空改成 DRV-99"}]},[doc])
    assert len(merge_citations(graph_citations({"chunks":[chunk,chunk]},[doc])))==1


@pytest.mark.skipif(os.environ.get("PRIVATE_INTEGRATION")!="1",reason="requires dedicated stage2 PostgreSQL and local models")
def test_graph_failure_does_not_block_real_rag_and_update_delete_revokes_sources(monkeypatch):
    settings=Settings(llm_url="",llm_key="",llm_model="")
    dbs=Databases(settings)
    # A fresh reserved synthetic identity prevents modifying another test/user's documents.
    uid=10_000_000+int(uuid.uuid4().hex[:8],16)
    other=uid+5_000_000_000
    dbs.ensure(uid); dbs.ensure(other)
    kb=Knowledge(settings,dbs)
    kb.preferences(uid,{"modelConsent":True,"graphEnabled":True})
    def unavailable(*args,**kwargs):
        raise RuntimeError("synthetic graph outage")
    monkeypatch.setattr(kb,"worker",unavailable)
    first=kb.upload(uid,"合成台灯说明.txt","合成教学样例：L100 台灯使用 DRV-07 驱动板，装配后执行调光稳定性检查。".encode())
    kb.rebuild(uid,first["jobId"])
    listing=kb.listing(uid)
    assert listing["ragReady"] and not listing["graphReady"]
    assert listing["jobs"][0]["state"]=="partial"
    result=kb.ask(uid,"L100 使用什么驱动板","fusion")
    assert result["mode"]=="rag" and not result["generated"]
    assert any("DRV-07" in c["text"] and c["version"]==1 for c in result["citations"])
    selected = {"documentId": first["id"], "version": 1}
    assert not kb.ask(other,"L100 使用什么驱动板","rag")["citations"]
    with pytest.raises(ValueError): kb.preview(other,first["id"])
    with pytest.raises(ValueError): kb.download(other,first["id"])
    with pytest.raises(ValueError, match="已不可用"):
        kb.ask(other, "L100 使用什么驱动板", "rag", source_scope=selected)
    with pytest.raises(ValueError, match="范围无效"):
        kb.ask(uid, "L100 使用什么驱动板", "rag", source_scope={**selected, "version": True})

    update=kb.upload(uid,"合成台灯说明.txt","合成教学样例：L100 台灯改用 DRV-08 驱动板，换版后进行调光稳定性检查。".encode(),first["id"])
    pending=kb.ask(uid,"L100 使用什么驱动板","rag")
    assert pending["citations"] and all(c["version"]==1 for c in pending["citations"])
    assert "沿用已发布的旧版本" in pending["routeReason"]
    old_scope = kb.ask(uid, "L100 使用什么驱动板", "rag", source_scope=selected)
    assert old_scope["sourceScope"]["version"] == 1 and old_scope["citations"]
    with monkeypatch.context() as outage:
        outage.setattr(kb.vectors,"index",unavailable)
        kb.rebuild(uid,update["jobId"])
    retained=kb.ask(uid,"L100 使用什么驱动板","rag")
    assert retained["citations"] and all(c["version"]==1 for c in retained["citations"])
    assert kb.listing(uid)["jobs"][0]["state"]=="partial"
    kb.retry(uid,update["jobId"])
    kb.rebuild(uid,update["jobId"])
    new=kb.ask(uid,"L100 使用什么驱动板","rag")
    assert new["citations"] and all(c["version"]==2 and "DRV-07" not in c["text"] for c in new["citations"])
    with pytest.raises(ValueError, match="已不可用"):
        kb.ask(uid, "L100 使用什么驱动板", "rag", source_scope=selected)
    new_scope = kb.ask(uid, "L100 使用什么驱动板", "rag", source_scope={**selected, "version": 2})
    assert all(c["version"] == 2 and c["documentId"] == first["id"] for c in new_scope["citations"])
    assert new_scope["citations"] and new_scope["sourceScope"]["version"] == 2
    with dbs.connect(uid) as db:
        assert db.execute("SELECT count(*) AS n FROM history WHERE NOT valid").fetchone()["n"]>=1
    assert kb.preview(uid,first["id"],1)["active"] is False
    deletion=kb.delete(uid,first["id"])
    assert deletion["revoked"]
    assert not kb.ask(uid,"L100 使用什么驱动板","rag")["citations"]
    with dbs.connect(uid) as db:
        assert db.execute("SELECT count(*) AS n FROM knowledge_chunks").fetchone()["n"]==0
    with pytest.raises(ValueError): kb.download(uid,first["id"])
    assert not kb.ask(uid,"L900 这个不存在的型号用什么驱动板","rag")["citations"]


@pytest.mark.skipif(os.environ.get("PRIVATE_INTEGRATION")!="1",reason="requires dedicated stage2 PostgreSQL")
def test_missing_original_can_be_restored_and_corrupt_original_is_preserved():
    settings=Settings(llm_url="",llm_key="",llm_model="")
    dbs=Databases(settings)
    uid=10_000_000+int(uuid.uuid4().hex[:8],16)
    dbs.ensure(uid); kb=Knowledge(settings,dbs)
    content="合成资料：L200 驱动板为 DRV-09。".encode()
    first=kb.upload(uid,"合成恢复.txt",content)
    with dbs.connect(uid) as db:
        original=Path(db.execute("SELECT path FROM documents WHERE id=%s",(first["id"],)).fetchone()["path"])
    original.unlink()  # This test owns the generated original and deliberately simulates local loss.
    with pytest.raises(ValueError,match="丢失"): kb.download(uid,first["id"])
    restored=kb.upload(uid,"合成恢复.txt",content,first["id"])
    assert restored["restored"] and restored["version"]==1 and original.read_bytes()==content
    original.write_bytes(b"synthetic local corruption")
    with pytest.raises(ValueError,match="校验失败"): kb.preview(uid,first["id"])
    changed=kb.upload(uid,"合成恢复.txt",content,first["id"])
    assert changed["version"]==2 and original.read_bytes()==b"synthetic local corruption"
    assert kb.preview(uid,first["id"])["publication"]=="pending"


@pytest.mark.skipif(os.environ.get("PRIVATE_INTEGRATION")!="1",reason="requires dedicated stage2 PostgreSQL and local models")
def test_task_lock_contention_is_retryable_instead_of_stuck_running(monkeypatch):
    settings=Settings(llm_url="",llm_key="",llm_model="")
    dbs=Databases(settings); uid=10_000_000+int(uuid.uuid4().hex[:8],16)
    dbs.ensure(uid); kb=Knowledge(settings,dbs)
    first=kb.upload(uid,"合成锁竞争.txt","合成台灯 L100 使用 DRV-07。".encode())
    kb.rebuild(uid,first["jobId"])
    with dbs.locked(uid) as db: job=kb.queue(db)
    acquire=dbs.locked; counter={"n":0}
    @contextmanager
    def competing_lock(user):
        counter["n"]+=1
        if counter["n"]==2: raise ValueError("合成锁竞争")
        with acquire(user) as db: yield db
    with monkeypatch.context() as patch:
        patch.setattr(dbs,"locked",competing_lock)
        kb.rebuild(uid,job)
    with dbs.connect(uid) as db:
        assert db.execute("SELECT state FROM jobs WHERE id=%s",(job,)).fetchone()["state"]=="failed"
    kb.retry(uid,job); kb.rebuild(uid,job)
    assert kb.listing(uid)["ragReady"]


@pytest.mark.skipif(os.environ.get("PRIVATE_INTEGRATION") != "1", reason="requires dedicated PostgreSQL")
def test_a_graph_answer_cannot_be_saved_after_its_generation_changes():
    settings = Settings(llm_url="", llm_key="", llm_model="")
    databases = Databases(settings)
    uid = 225_000_000_000 + int(uuid.uuid4().hex[:8], 16)
    databases.ensure(uid)
    knowledge = Knowledge(settings, databases)
    with databases.locked(uid) as db:
        state = db.execute(
            "UPDATE private_state SET generation='old' WHERE id=1 RETURNING *"
        ).fetchone()
        db.execute("UPDATE private_state SET generation='new' WHERE id=1")

    with pytest.raises(ValueError, match="图谱已更新"):
        knowledge.remember(uid, "L100 的工序关系", "graph-session", state, {"mode": "fusion"})
    assert knowledge.remember(uid, "L100 的检验规范", "rag-session", state, {"mode": "rag"})["historyId"]


@pytest.mark.skipif(os.environ.get("PRIVATE_INTEGRATION") != "1", reason="requires dedicated PostgreSQL")
def test_listing_reads_document_publication_and_catalog_revision_from_the_same_snapshot(monkeypatch):
    settings = Settings(llm_url="", llm_key="", llm_model="")
    databases = Databases(settings)
    uid = 226_000_000_000 + int(uuid.uuid4().hex[:8], 16)
    databases.ensure(uid)
    knowledge = Knowledge(settings, databases)
    first = knowledge.upload(uid, "图纸.txt", "当前版本".encode())
    with databases.locked(uid) as db:
        db.execute("UPDATE documents SET vector_version=1,active_hash=hash,active_name=name")
        db.execute("UPDATE private_state SET answer_revision=1 WHERE id=1")
    knowledge.upload(uid, "图纸.txt", "待发布版本".encode(), first["id"])
    connect = databases.connect

    @contextmanager
    def publish_during_listing(user):
        with connect(user) as db:
            class Reader:
                def execute(self, sql, *args):
                    rows = db.execute(sql, *args)
                    if "FROM documents WHERE NOT deleted ORDER BY created DESC" in sql:
                        with connect(user) as writer:
                            writer.execute("UPDATE documents SET vector_version=2,active_hash=hash")
                            writer.execute("UPDATE private_state SET answer_revision=2 WHERE id=1")
                    return rows
            yield Reader()

    with monkeypatch.context() as patch:
        patch.setattr(databases, "connect", publish_during_listing)
        before = knowledge.listing(uid)
    assert before["documents"][0]["vector_version"] == before["answer_revision"] == 1
    after = knowledge.listing(uid)
    assert after["documents"][0]["vector_version"] == after["answer_revision"] == 2
