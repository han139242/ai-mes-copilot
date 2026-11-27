"""Local, read-only sources for the system catalog. Account uploads stay separate."""
import base64
from collections import Counter
from dataclasses import dataclass
from functools import lru_cache
import hashlib
import logging
import math
from pathlib import Path
import re

import numpy as np

from .ontology import missing_identifiers, is_comparison
from .parsing import parse_file
from .vectors import embed, pieces_to_chunks


REPO = Path(__file__).resolve().parents[3]
GUIDE = "docs/SYSTEM_KNOWLEDGE.md"
CONTENT_GROUPS = {
    "系统与操作": (
        GUIDE, "README.md", "PRODUCT.md", "docs/FEATURES.md", "docs/TEACHER_DEMO.md",
        "docs/STAGE2_DEMO.md", "docs/AI_USABILITY.md",
    ),
    "架构与部署": (
        "docs/AI_ARCHITECTURE.md", "docs/SETUP.md", "docs/STAGE2_IMPLEMENTATION.md",
        "services/private-assistant/README.md", "docs/DEEPSEEK_APPLICATION_20261114.md",
        "docs/FACE_AUTO_CAPTURE.md", "docs/UI_DESIGN.md", "docs/CODE_QUALITY.md",
    ),
    "迭代与验收": (
        "CHANGELOG.md", "docs/STAGE2_PLAN.md", "docs/STAGE2_FINAL_RELEASE.md",
        "docs/STAGE2_ACCEPTANCE.md", "docs/VERIFICATION.md", "docs/STAGE2_MODULE_POLISH_20261121.md",
        "docs/STAGE2_SHOWCASE.md", "docs/AI_MES_RESEARCH_20261113.md", "docs/INTERACTION_REFINEMENT.md",
        "docs/EXPERIENCE_REFINEMENT_20261110.md", "docs/FRONTEND_EXPERIENCE_20261111.md",
        "docs/PC_SYSTEM_ITERATION_20261115.md", "docs/PC_COLLABORATIVE_REVIEW_20261115.md",
    ),
    "合成示例": tuple(f"services/private-assistant/examples/lamp-showcase/{name}.md" for name in (
        "01-产品型号说明", "02-产品物料清单", "03-装配操作指引", "04-调光检验规范",
        "05-闪烁故障排查", "06-设备点检说明", "07-来料与库位规则", "08-驱动板变更评审",
        "09-岗位使用指引", "10-异常追溯与交接",
    )),
}
LOCAL_REPORTS = {
    "智能调光台灯MES软件需求规格说明书.docx": "软件需求规格说明书",
    "智能调光台灯MES系统设计说明书.docx": "系统设计说明书",
}
logger = logging.getLogger(__name__)
WORD_RUNS = re.compile(r"[\u3400-\u9fff]+|[a-z0-9]+(?:[-_.][a-z0-9]+)*")
DEMO_GUIDES = {"TEACHER_DEMO.md", "STAGE2_DEMO.md"}
EXAMPLE_QUESTION = re.compile(r"(?:试问|可以问|直接问|示例问题|提问示例)[^。！？?]*[？?]")
STOP_TERMS = set(("台灯 MES 系统 什么 哪些 如何 怎么 有哪些 请问 告诉 给我 看看 一下 "
                  "具体 说明 当前 现在 可以 是什么 要求 资料 内容 有没有 之间 关系 相关").lower().split())


@dataclass(frozen=True)
class SystemDocument:
    id: str
    name: str
    title: str
    category: str
    digest: str
    content: bytes
    pieces: tuple

    @classmethod
    def create(cls, origin, name, category, content, title=None):
        pieces = tuple(parse_file(name, content))
        digest = hashlib.sha256(content).hexdigest()
        # A different source revision has a different ID. Old citations cannot
        # inadvertently open new text at the same locator.
        identity = hashlib.sha256(f"{origin}:{digest}".encode()).hexdigest()[:32]
        if not title:
            title = next((piece["text"][2:].strip() for piece in pieces if piece["text"].startswith("# ")), name)
        return cls(f"sys-{identity}", name, title, category, digest, content, pieces)

    def metadata(self):
        return {
            "id": self.id, "name": self.title, "active_name": self.title, "filename": self.name, "category": self.category,
            "hash": self.digest, "active_hash": self.digest, "version": 1, "vector_version": 1,
            "vector_state": "ready", "deleted": False, "library": "system",
        }

    def cite(self, piece):
        return {
            "documentId": self.id, "name": self.title, "version": 1, "hash": self.digest,
            "locator": piece["locator"], "text": piece["text"], "category": self.category,
        }

    def preview(self, locator=None, around=None):
        if locator:
            pieces = [piece for piece in self.pieces if piece["locator"] == locator]
        elif around:
            index = next((i for i, piece in enumerate(self.pieces) if piece["locator"] == around), None)
            pieces = [] if index is None else self.pieces[max(0, index-3):index+4]
        else:
            pieces = self.pieces[:200]
        return {**self.metadata(), "total": len(self.pieces), "pieces": pieces,
                "active": True, "publication": "active"}

    def download(self):
        return {"name": self.name, "content": base64.b64encode(self.content).decode("ascii")}


@lru_cache(maxsize=1)
def repo_sources():
    documents = []
    for category, paths in CONTENT_GROUPS.items():
        for relative in paths:
            path = REPO / relative
            if not path.is_file():
                continue
            try:
                documents.append(SystemDocument.create(relative, path.name, category, path.read_bytes()))
            except (OSError, ValueError):
                logger.warning("System catalog cannot read %s", relative)
    return tuple(documents)


@lru_cache(maxsize=8)
def local_report(path, uid, modified, size):
    return SystemDocument.create(f"local:{uid}:{path.name}", path.name, "项目原件", path.read_bytes(),
                                 LOCAL_REPORTS[path.name])


def report_sources(settings, uid):
    root = settings.user_dir(uid).resolve()
    result = []
    for name in LOCAL_REPORTS:
        path = root / "system-references" / name
        try:
            if not path.is_file() or not path.resolve().is_relative_to(root):
                continue
            stat = path.stat()
            if stat.st_size <= settings.max_file_bytes:
                result.append(local_report(path, uid, stat.st_mtime_ns, stat.st_size))
        except (OSError, ValueError):
            logger.warning("Cannot read bundled project report for account %s", uid)
    return result


def catalog(settings, uid):
    return (*repo_sources(), *report_sources(settings, uid))


def resolve(documents, document_id, version):
    document = next((document for document in documents if document.id == document_id), None)
    if document is None or type(version) is not int or version != 1:
        raise ValueError("这份系统资料或引用版本已变化，请重新选择")
    return document


def terms(text):
    result = set()
    for word in WORD_RUNS.findall(text.lower()):
        if word[0].isascii():
            if len(word) > 1:
                result.add(word)
        else:
            result.update(word[index:index+length] for length in (2, 3)
                          for index in range(len(word)-length+1))
    return result - STOP_TERMS


@lru_cache(maxsize=56)
def document_chunks(document_id, pieces):
    return tuple((chunk["locator"], chunk["text"], terms(chunk["text"]))
                 for chunk in pieces_to_chunks([{"locator": loc, "text": text} for loc, text in pieces]))


def retrieve(settings, question, documents, limit=6):
    query = terms(question)
    if not query:
        return []
    hits, frequency = [], Counter()
    for doc in documents:
        pieces = tuple((piece["locator"], piece["text"]) for piece in doc.pieces)
        for locator, text, tokens in document_chunks(doc.id, pieces):
            if doc.name in DEMO_GUIDES and EXAMPLE_QUESTION.search(text):
                continue
            matched = query & tokens
            if matched:
                hits.append((doc, locator, text, matched))
                frequency.update(matched)
    if not hits:
        return []
    weight = {token: math.log1p(len(hits)/count) for token, count in frequency.items()}
    compare = is_comparison(question)

    def rank(hit):
        doc, _, text, matched = hit
        exact = len(missing_identifiers(question, [dict(text=text)]))
        if exact and not compare:
            return -1
        multiplier = 0.85 if doc.category == "迭代与验收" else 1.0
        return sum(weight[token] for token in matched) * multiplier

    ranked = [(rank(hit), hit) for hit in hits]
    candidates = sorted((entry for entry in ranked if entry[0] > 0), key=lambda entry: -entry[0])[:48]
    if not candidates:
        return []
    # Rerank only the lexical candidate pool. Full project documents never need
    # a separate model call or copy into the per-account PostgreSQL indexes.
    texts = [entry[1][2] for entry in candidates]
    try:
        vector = embed(settings, [question], query=True)[0]
        vectors = embed(settings, texts)
        similarity = vectors @ vector / np.maximum(np.linalg.norm(vectors, axis=1) * np.linalg.norm(vector), 1e-9)
    except (RuntimeError, ValueError, OSError):
        logger.warning("Local embedding unavailable for system evidence rerank")
        similarity = np.zeros(len(candidates))
    base = candidates[0][0]
    combined = sorted(zip(candidates, similarity), key=lambda row: -(0.62*row[0][0]/base + 0.38*row[1]))
    result, selected, per_doc = [], set(), Counter()
    for ((lexical, (doc, locator, text, matched)), dense) in combined:
        if lexical < 0.22*base or (len(matched) < 2 and dense < 0.52):
            continue
        fingerprint = re.sub(r"\W+", "", text).casefold()
        if fingerprint in selected or per_doc[doc.id] >= 2:
            continue
        result.append({**doc.cite({"locator": locator, "text": text}), "retrieval": "system"})
        selected.add(fingerprint)
        per_doc[doc.id] += 1
        if len(result) >= limit:
            break
    return result
