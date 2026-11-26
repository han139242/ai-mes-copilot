import json
from types import SimpleNamespace

from assistant import research


def test_private_snippets_stay_out_of_the_public_prompt(monkeypatch):
    recorded = {}

    def search(settings, query, confirmed):
        recorded["query"] = query
        assert confirmed is True
        return {"results": [{"title": "厂商调光手册", "excerpt": "安装前核对兼容性。"}]}

    async def complete(settings, purpose, prompt, system_prompt):
        recorded["prompt"] = json.loads(prompt)
        return '{"checks":[{"text":"核对兼容性。","sources":["W1"]}]}'

    def retrieve(uid, question, limit):
        assert uid == 12
        assert "只有本人可见" in question
        return [{"documentId": "a"*32, "name": "内部资料", "version": 1, "hash": "b"*64,
                 "locator": "行 9", "text": "只有本人可见的原文内容"}]

    monkeypatch.setattr(research.deepseek, "search", search)
    monkeypatch.setattr(research.llm, "complete", complete)
    knowledge = SimpleNamespace(vectors=SimpleNamespace(retrieve=retrieve))
    result = research.evidence(SimpleNamespace(tools_ready=True), knowledge, 12, {
        "topic": "driver_review",
        "publicQuery": "调光驱动 厂商兼容表",
        "localQuery": "只有本人可见的内部提问",
    })

    assert recorded["query"] == "调光驱动 厂商兼容表"
    assert "只有本人可见" not in str(recorded["prompt"])
    assert result["checks"] == [{"text": "核对兼容性。", "sources": ["W1"]}]
    assert result["privateSources"][0]["id"] == "K1"


def test_checks_reject_unknown_references_and_numbers_missing_from_the_excerpt():
    public = [{"id": "W1", "excerpt": "厂商将 350mA 与 700mA 规格分别列出。"}]
    result = research.parse_checks("""```json
    {"checks":[
      {"text":"需核对候选件是 350mA 还是 700mA。","sources":["W1"]},
      {"text":"可换成 450mA。","sources":["W1"]},
      {"text":"另有一项依据。","sources":["W5"]}
    ]}
    ```""", public)
    assert result == [{"text": "需核对候选件是 350mA 还是 700mA。", "sources": ["W1"]}]


def test_failed_search_still_returns_local_sources(monkeypatch):
    def fail(*args):
        raise research.deepseek.ToolFailure("暂不可用")

    monkeypatch.setattr(research.deepseek, "search", fail)
    local = [{"documentId": "a"*32, "name": "作业指导书", "version": 2, "hash": "b"*64,
              "locator": "段落 3", "text": "调光工序结束后需复测。"}]
    knowledge = SimpleNamespace(vectors=SimpleNamespace(retrieve=lambda *args, **kwargs: local))
    result = research.evidence(SimpleNamespace(tools_ready=True), knowledge, 48, {
        "topic": "troubleshooting", "publicQuery": "调光闪烁", "localQuery": "L100 调光闪烁",
    })
    assert result["privateSources"][0]["version"] == 2
    assert result["checks"] == []
    assert result["notices"] == ["这次未能取得公开网页"]
