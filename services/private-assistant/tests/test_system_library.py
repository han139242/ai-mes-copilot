import os
import uuid

import numpy as np
import pytest

from assistant import system_library
from assistant.config import Settings
from assistant.database import Databases
from assistant.knowledge import Knowledge
from assistant.review_notes import ReviewNotes


def test_system_source_identity_tracks_content_and_preview_uses_exact_locator():
    text = "# 查同批终检\n\n在物料批次按批号打开用料去向，再核对同批逐件终检。"
    document = system_library.SystemDocument.create("test/sop.md", "sop.md", "系统与操作", text.encode())
    changed = system_library.SystemDocument.create("test/sop.md", "sop.md", "系统与操作", (text + " 核对工单。").encode())
    assert document.id != changed.id
    piece = next(piece for piece in document.pieces if "物料批次" in piece["text"])
    source = document.cite(piece)
    preview = system_library.resolve([document], source["documentId"], source["version"]).preview(source["locator"])
    assert preview["hash"] == source["hash"] and piece in preview["pieces"]
    with pytest.raises(ValueError, match="已变化"):
        system_library.resolve([changed], source["documentId"], source["version"])


def test_trace_question_cites_instructions_instead_of_the_demo_question(monkeypatch):
    monkeypatch.setattr(system_library, "embed", lambda settings, texts, **kwargs: np.zeros((len(texts), 2)))
    documents = system_library.repo_sources()
    question = "系统资料中，怎样正查物料批次的去向，并核对关联成品批的实际用料和逐件终检？"
    citations = system_library.retrieve(Settings(), question, documents)
    guide = next(doc for doc in documents if doc.name == "SYSTEM_KNOWLEDGE.md")
    instructions = citations[:2]
    assert len(instructions) == 2 and all(citation["documentId"] == guide.id for citation in instructions)
    assert any(all(word in citation["text"] for word in ("追查批次去向", "核对用料与终检", "记录 ID"))
               for citation in instructions)
    assert any("检验结果明细" in citation["text"] and "过程检验" in citation["text"] for citation in instructions)
    assert all(question not in citation["text"] for citation in citations)
    for citation in instructions:
        assert guide.preview(citation["locator"])["pieces"][0]["text"] == citation["text"]


@pytest.mark.skipif(os.environ.get("PRIVATE_INTEGRATION") != "1", reason="requires the isolated Stage 2 database")
def test_system_rag_scopes_references_and_keeps_private_index_separate():
    settings = Settings(llm_url="", llm_key="", llm_model="")
    dbs = Databases(settings)
    uid = 11_000_000 + int(uuid.uuid4().hex[:8], 16)
    dbs.ensure(uid)
    knowledge = Knowledge(settings, dbs)
    catalog = system_library.catalog(settings, uid)
    guide = next(doc for doc in catalog if doc.name == "SYSTEM_KNOWLEDGE.md")
    assert len(catalog) >= 30
    assert not knowledge.listing(uid)["documents"]
    question = "在物料批次页面怎样追查原料去向并核对逐件终检？"
    result = knowledge.ask(uid, question, "rag", "systems-check", library="system",
                           source_scope={"documentId": guide.id, "version": 1})
    assert result["mode"] == "rag" and result["library"] == "system" and result["citations"]
    assert all(row["documentId"] == guide.id for row in result["citations"])
    source = result["citations"][0]
    assert knowledge.preview(uid, source["documentId"], source["version"], source["locator"])["pieces"]
    assert ReviewNotes(dbs).add(uid, {"historyId": result["historyId"]})["fresh"]
    whole_library = knowledge.ask(uid, question, "rag", "all-systems-check", library="system")
    assert whole_library["citations"] and all(row["documentId"].startswith("sys-") for row in whole_library["citations"])
    assert not knowledge.ask(uid, question, "rag", "private-check")["citations"]
    with pytest.raises(ValueError, match="已变化"):
        knowledge.ask(uid, question, "rag", library="system", source_scope={"documentId": guide.id, "version": 2})
