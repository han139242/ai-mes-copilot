"""Publish the ten approved synthetic examples in the isolated Stage 2 demo administrator library."""
import argparse
from dataclasses import replace
import hashlib
import json
import os
from pathlib import Path
import uuid

import httpx

from assistant.config import Settings
from assistant.database import Databases
from assistant.job_policy import assert_sources, load_policy, save_policy
from assistant.knowledge import Knowledge
from assistant.security import Journal

STAGE2_ORIGIN = "http://127.0.0.1:5181"
STAGE2_ROOT = Path("D:/AI-MES-Stage2/data")
DEMO_ORIGINALS = {
    "合成示例-01-product.md": "01-product.md",
    "合成示例-02-inspection.md": "02-inspection.md",
}


def digest(content):
    return hashlib.sha256(content).hexdigest()


def load_bundle(directory):
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8"))
    entries = manifest.get("files", [])
    if manifest.get("synthetic") is not True or len(entries) != 10:
        raise ValueError("Expected the approved ten-source synthetic manifest")
    directory = (directory / "上传这10份").resolve()
    sources = {}
    for entry in entries:
        name = entry["name"]
        path = (directory / name).resolve()
        if (Path(name).name != name or not path.is_relative_to(directory)
                or path.suffix not in {".md", ".txt", ".docx", ".pdf", ".xlsx"}
                or name in DEMO_ORIGINALS or name in sources):
            raise ValueError("Invalid or duplicate synthetic filename")
        content = path.read_bytes()
        if digest(content) != entry["sha256"]:
            raise ValueError("Synthetic bundle hash mismatch")
        sources[name] = content
    return sources


def versions(listing):
    return {doc["name"]: (doc["id"], doc["version"], doc["hash"]) for doc in listing["documents"]}


def original_sources(current):
    references = Path(__file__).resolve().parents[1] / "examples" / "lamp-demo"
    originals = {}
    for name, filename in DEMO_ORIGINALS.items():
        content = (references / filename).read_bytes()
        allowed = {digest(content), digest(content.replace(b"\r\n", b"\n"))}
        row = current.get(name)
        if not row or row[1] != 1 or row[2] not in allowed:
            raise ValueError("An existing administrator file is not an exact original synthetic fixture")
        originals[name] = row[2]
    return originals


def authenticate(password):
    with httpx.Client(base_url=STAGE2_ORIGIN, timeout=40, trust_env=False) as client:
        response = client.post("/api/auth/login", json={"username": "admin", "password": password})
        response.raise_for_status()
        token = response.json().get("token")
        if not isinstance(token, str) or not token:
            raise RuntimeError("Stage 2 demo authentication failed")
        client.headers["Authorization"] = "Bearer " + token
        user = client.get("/api/auth/info").raise_for_status().json().get("data", {})
        if user.get("userId") != 1:
            raise RuntimeError("Stage 2 rehearsal administrator identity did not match")
        response = client.post("/api/ai/private/dispatch", json={"action": "documents.list", "payload": {}})
        listing = response.raise_for_status().json().get("data")
        if not isinstance(listing, dict):
            raise RuntimeError("Stage 2 rehearsal administrator private library not accessible")
        return user["userId"], listing


def bound_policy(settings, journal, max_new_calls):
    before = journal.status(0, include_calls=False)["used"]
    ceiling = before + max_new_calls
    if settings.llm_limit:
        ceiling = min(ceiling, settings.llm_limit)
    if ceiling <= before:
        raise RuntimeError("No model calls remain under the existing local ceiling")
    return before, ceiling


def print_json(value):
    print(json.dumps(value, ensure_ascii=False, default=str), flush=True)


def assert_original_bytes(db, settings, uid, expected):
    for row in db.execute("SELECT name,path FROM documents WHERE NOT deleted").fetchall():
        if row["name"] in expected:
            path = Path(row["path"]).resolve()
            if not path.is_relative_to(settings.user_dir(uid).resolve()) or digest(path.read_bytes()) != expected[row["name"]]:
                raise RuntimeError("A pre-existing synthetic original failed its file hash check")


def publish(args):
    if not args.allow_model or args.max_new_calls <= 0:
        raise ValueError("Explicit model permission and a positive new-call ceiling are required")
    password = os.environ.get("MES_GATEWAY_TEST_PASSWORD")
    if not password:
        raise RuntimeError("Demo authorization must be provided through MES_GATEWAY_TEST_PASSWORD")
    sources = load_bundle(args.bundle)
    uid, remote_listing = authenticate(password)
    settings = Settings()
    if settings.root.resolve() != STAGE2_ROOT.resolve() or settings.pg_host != "127.0.0.1" or settings.pg_port != 55432:
        raise RuntimeError("Only the isolated Stage 2 runtime is supported")
    settings.validate()
    if not all((settings.llm_url, settings.llm_key, settings.llm_model, remote_listing.get("modelConfigured"))):
        raise RuntimeError("The Stage 2 model is unavailable")
    journal = Journal(settings.root / "requests.sqlite3")
    dbs = Databases(settings)
    knowledge = Knowledge(settings, dbs)
    before = journal.status(0, include_calls=False)["used"]
    with dbs.index_lease(uid) as acquired:
        if not acquired:
            raise RuntimeError("Another administrator index job is already active")
        initial = knowledge.listing(uid)
        existing = versions(initial)
        if existing != versions(remote_listing) or not initial["model_consent"] or not initial["graph_enabled"]:
            raise RuntimeError("Stage 2 account, model consent, or automatic graph configuration did not match")
        originals = original_sources(existing)
        expected = {**originals, **{name: digest(content) for name, content in sources.items()}}
        if len(existing) != len(initial["documents"]) or any(expected.get(name) != row[2] for name, row in existing.items()):
            raise RuntimeError("Other or duplicate sources exist; nothing was uploaded")
        with dbs.connect(uid) as db:
            db.execute("SET TRANSACTION READ ONLY")
            assert_original_bytes(db, settings, uid, {name: row[2] for name, row in existing.items()})
        missing = [name for name in sources if name not in existing]
        print_json({"uid": uid, "preservedOriginals": len(originals), "missingBundleFiles": len(missing),
                    "existingGraphReady": initial["graphReady"], "checkOnly": args.check_only})
        if args.check_only:
            return
        job = None
        if missing or not initial["graphReady"]:
            before, ceiling = bound_policy(settings, journal, args.max_new_calls)
            for name in missing:
                knowledge.upload(uid, name, sources[name], validation_policy={"sources": expected, "ceiling": ceiling})
            with dbs.locked(uid) as db:
                rows = db.execute("SELECT name,hash FROM documents WHERE NOT deleted").fetchall()
                assert_sources({"sources": expected}, rows)
                state = db.execute("SELECT * FROM private_state WHERE id=1").fetchone()
                if not state["model_consent"] or not state["graph_enabled"]:
                    raise RuntimeError("Stage 2 model consent changed before indexing")
                if not knowledge.graph_ready(state):
                    job = knowledge.queue(db)
                    grant = load_policy(settings, uid, job)
                    if grant is None:
                        save_policy(settings, uid, job, expected, ceiling)
                    elif grant["sources"] != expected or not 0 < grant["ceiling"] <= ceiling:
                        raise RuntimeError("Existing graph grant has different source hashes or exceeds this call ceiling")
            if job:
                # Subprocesses also inherit the signed per-job budget through worker.py.
                bounded = Knowledge(replace(settings, llm_limit=ceiling), dbs)
                print_json({"indexedSources": len(expected), "jobId": job, "maxNewCalls": args.max_new_calls})
                bounded._rebuild(uid, job, "g" + uuid.uuid4().hex[:20])

        current = knowledge.listing(uid)
        current_versions = versions(current)
        with dbs.connect(uid) as db:
            db.execute("SET TRANSACTION READ ONLY")
            assert_original_bytes(db, settings, uid, expected)
            profile = db.execute("SELECT reused_extractions FROM graph_profiles WHERE generation=%s",
                                 (current["generation"],)).fetchone()
            chunks = db.execute("SELECT DISTINCT file_path FROM lightrag_doc_chunks WHERE workspace=%s",
                                (current["generation"],)).fetchall()
        source_versions = [
            {"name": name, "id": key, "version": version, "hash": sha}
            for name, (key, version, sha) in sorted(current_versions.items())
        ]
        indexed = {row["file_path"] for row in chunks}
        versions_present = all(f"{row['id']}:v{row['version']}:{row['hash']}:{row['name']}" in indexed
                               for row in source_versions)
        unchanged = all(current_versions.get(name) == row for name, row in existing.items())
        vectors_ready = all(doc["vector_state"] == "ready" and doc["vector_version"] == doc["version"]
                            for doc in current["documents"])
        graph = knowledge.graph(uid)
        after = journal.status(0, include_calls=False)["used"]
        latest = current["jobs"][0] if current["jobs"] else {}
        report = {
            "uid": uid, "origin": STAGE2_ORIGIN, "bundleFiles": len(sources), "uploadedThisRun": len(missing),
            "preservedOriginals": len(originals), "existingUploadsUnchanged": unchanged,
            "preferencesUnchanged": all(current[key] == initial[key] for key in ("model_consent", "graph_enabled", "preferences")),
            "documents": len(current["documents"]), "vectorsReady": vectors_ready,
            "graphReady": current["graphReady"], "revision": current["revision"], "graphRevision": current["graph_revision"],
            "sourceVersionsVerifiedInGraph": versions_present, "sourceVersions": source_versions,
            "nodes": len(graph.get("nodes", [])), "edges": len(graph.get("edges", [])),
            "jobId": job or latest.get("id"), "jobState": latest.get("state"), "graphState": latest.get("graph_state"),
            "generation": current["generation"],
            "beforeModelCalls": before, "afterModelCalls": after, "newModelCalls": after - before,
            "maxNewCalls": args.max_new_calls, "reusedExtractions": (profile or {}).get("reused_extractions"),
        }
    args.output.mkdir(parents=True, exist_ok=True)
    (args.output / "live-results.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print_json({key: value for key, value in report.items() if key != "sourceVersions"})
    if not (current["graphReady"] and vectors_ready and versions_present and unchanged
            and report["preferencesUnchanged"] and len(current_versions) == len(expected)):
        raise RuntimeError("Publication could not be verified; all completed uploads remain available for safe retry")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--bundle", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--allow-model", action="store_true")
    parser.add_argument("--max-new-calls", type=int, required=True)
    parser.add_argument("--check-only", action="store_true")
    publish(parser.parse_args())


if __name__ == "__main__":
    main()
