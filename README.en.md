# AI-MES Copilot

> **v2.0.0 (2026-12-04)**: Intelligent dimmable lamp manufacturing execution system (L100 / L200) powered by a distributed high-availability architecture, real-time HTTP/WebSocket telemetry HUD, shopfloor digital twin, Neo4j/SOAP batch lineage, and private RAG / GraphRAG / Dify workflows.

[Chinese Version (简体中文)](README.md) · [Interactive Architecture Diagram (Archify)](docs/architecture/mes-architecture-interactive.html) · [Final Acceptance (Chinese)](docs/STAGE2_COURSE_FINAL_ACCEPTANCE.md) · [Checklist (Chinese)](docs/TEACHER_REQUIREMENTS_CHECKLIST.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/badge/Release-v2.0.0-0ea5e9.svg)](CHANGELOG.md)
[![Frontend Tests](https://img.shields.io/badge/Frontend%20Tests-319%20Passed-16a34a.svg)](docs/VERIFICATION.md)

**Run end-to-end dimmable lamp manufacturing workflows (`Sales Order → Production Plan → Work Order → Dispatch → Work Report → Inspection → Inbound → Traceability → Shipment`), inspect live inventory and operational orders via natural language, verify private manufacturing documents with source citations, and observe distributed cluster routing in real time.**

[Setup](docs/SETUP.en.md) · [Capabilities](docs/FEATURES.en.md) · [Classroom Demo (Chinese)](docs/TEACHER_DEMO.md) · [Verification (Chinese)](docs/VERIFICATION.md)

---

## v2.0.0 Highlights & Live Showcase

| Capability Pillar | Implementation & UX Highlights |
| --- | --- |
| **Distributed High-Availability Stack** | Caddy TLS (`5443`) + Nginx LB (`5181`) across dual Spring Boot nodes (`app-a` / `app-b`); native MySQL 8.0 GTID master-slave read/write splitting (`351` source / `352` replica); Memcached + Redis; RabbitMQ event bus + Worker projection. |
| **Live Architecture Telemetry HUD** | Toggleable drawer (`Alt+Shift+A` or top-bar trigger) capturing real HTTP response headers (`X-MES-Instance`, `X-Course-DB-Route`/`Server`, `X-Course-Cache`, `X-Request-ID`) and WebSocket status, plus a 4-step read-only load-balancing probe. |
| **Control-Room Screen & Shopfloor Twin** | Dark & light production big screen with smooth `ScreenMetric` transitions and live WebSocket receipts; interactive `ShopfloorTopology` (`Head` / `Arm` / `Base` component lines converging to final assembly) with a slide-over workstation inspector. |
| **Dual-Verified Batch Lineage** | Cross-checks `Neo4j` graph relations against `SOAP` batch records, with interactive material path highlighting, `In-House` vs `Purchased` badges, and direct drill-down to Work Orders / Material Batches / Final Inspections. |
| **RMI / JavaFX & Dify Workflow** | Spring RMI + JavaFX client for shift output queries; 11-node Dify QC workflow verified locally across both 0-token rule-only and AI reasoning branches. |
| **Private RAG, GraphRAG & Face Auth** | FastAPI + per-user isolated PostgreSQL (`pgvector` + `Apache AGE`) + LightRAG; local YuNet / SFace face verification integrated into JWT auth. |

### Live Captures (`2026-12-04` at `1440×900`)

#### 1. Production Cockpit & Real-Time Architecture HUD
| Production Overview Cockpit | Real-Time Architecture Telemetry HUD |
| --- | --- |
| ![Production Overview Cockpit](docs/images/dashboard-cockpit.png) | ![Real-Time Architecture Telemetry HUD](docs/images/architecture-hud.png) |

#### 2. Control-Room Big Screen & Shopfloor Digital Twin
| Control-Room Big Screen (Dark Mode) | Shopfloor Topology & Station Inspector |
| --- | --- |
| ![Control-Room Big Screen](docs/images/production-screen.png) | ![Shopfloor Digital Twin](docs/images/shopfloor-digital-twin.png) |

#### 3. Interactive Batch Lineage & 1440px Wide Table Polish
| Neo4j ↔ SOAP Batch Lineage | 1440px Work-Report Table (Zero Clipping) |
| --- | --- |
| ![Batch Lineage Graph](docs/images/lot-lineage-graph.png) | ![Work Reports Wide Table](docs/images/work-reports-1440.png) |

---

## AI Capabilities

| Capability | What it does |
|---|---|
| Business queries | Selects permission-aware tools to read live inventory, orders, production and quality data; returns structured tables, charts and next steps. |
| Business actions | Produces a structured plan, checks prerequisites, prepares a preview, waits for human confirmation, executes through domain services and reads back the result. |
| Private document RAG | Supports PDF, DOCX, XLSX, TXT and Markdown; retrieves local Chinese embeddings via `pgvector` and returns versioned source references. |
| GraphRAG and fusion | Uses LightRAG and Apache AGE to traverse relationships across product, material, process and inspection documents backed by original excerpts. |
| Graph exploration | Displays interactive product comparison (`L100` vs `L200`), change impact analysis (`ECO-L100-02`), filters and source previews. |
| Dify QC workflow | 11-node conditional workflow checking evidence completeness with a 0-token fast path and DeepSeek reasoning fallback (`docs/STAGE2_DIFY.md`). |
| Review worksheets | Saves answers and source snapshots, separates human review notes, and hands verified drafts back to the business assistant. |

The business catalog exposes **20 query/analysis tools and 19 direct action workflows**. See [Capabilities](docs/FEATURES.en.md) for full behavior details.

![Business AI workbench](docs/images/ai-workbench.png)

*Historical demonstration capture; figures reflect the sample data used at capture time.*

---

## System & AI Architecture

> Open the source-backed **[Offline Interactive Architecture Diagram (Archify)](docs/architecture/mes-architecture-interactive.html)** to explore every service node, edge, and linked repository line range.

```mermaid
flowchart TB
    U["Browser (1440×900 / Mobile)"] --> C["Caddy HTTPS 5443 / Nginx HTTP 5181"]
    C -->|Load Balanced + gzip| APP["Dual Spring Boot Nodes: app-a / app-b (8088)"]
    APP -->|Writes & Consistent Reads| M1[("MySQL 8.0 Primary · Server 351 (GTID)")]
    M1 -->|Async Replication| M2[("MySQL 8.0 Replica · Server 352 (Read-Only)")]
    APP -->|Replica Read Routing| M2
    APP --> MC["Memcached + Redis Cache / Session State"]
    APP -->|Domain Events| MQ["RabbitMQ + Worker Projection"]
    MQ --> N4[("Neo4j Lineage Graph")]
    APP -->|SOAP / RMI| EXT["SOAP Traceability / RMI Shift Viewer & JavaFX"]
    C -->|/ai/dify| DF["Dify 11-Node QC Workflow (8296/8297)"]
    APP -->|Signed Identity| K["FastAPI Private Knowledge & Face Service (8091)"]
    K --> PG[("Isolated Per-User PostgreSQL (pgvector + Apache AGE)")]
```

Live operational questions query MySQL and respect primary/replica routing; document questions query the current user's isolated PostgreSQL store (`pgvector` + `Apache AGE`). Models interpret intent and organize language, while deterministic application services enforce permissions, state transitions, and transactions. See the [architecture walkthrough](docs/AI_ARCHITECTURE.md) for sequence diagrams and implementation details.

---

## Classroom Manufacturing Scenario

```text
L100 Lamp → DRV-07 Driver Board → PROC-DIM Dimming Assembly → QC-DIM-01 Inspection Spec
```

Full MES flow: Purchasing → incoming inspection → component production / picking → line-side transfer → final assembly & work reporting → piece-level inspection → finished-goods inbound → outgoing inspection → shipment. The [sample collection](services/private-assistant/examples/lamp-showcase/README.md) provides ten synthetic documents across five formats and [24 retrieval checks](services/private-assistant/examples/lamp-showcase/questions.json).

---

## Run & Verify

```powershell
git clone https://github.com/han139242/ai-mes-copilot.git
Set-Location ai-mes-copilot
```

- [Base MES setup](docs/SETUP.en.md): JDK 21, Node.js 24, MySQL 8.
- [Private-service setup](services/private-assistant/README.md): Python 3.12, PostgreSQL (`pgvector` + `Apache AGE`), local embeddings.
- [Verification records](docs/VERIFICATION.md) & [Stage 2 requirements](docs/STAGE2_FINAL_RELEASE.md).

Run the frontend test suite and production build:

```powershell
Push-Location workspace/vscode/ems-forword
npm ci
npm test
npm run build
Pop-Location
```

- **Verified Baseline (`2026-12-04`)**: `319 / 319` frontend tests pass (`npm test`); Stage 2 containerized deployment serves HTTP `5181` and HTTPS `5443` across `app-a` and `app-b`, with isolated private assistant (`8091`), PostgreSQL (`55432`), and local Dify (`8296`/`8297`).
- **Scope & Boundaries**: Secrets, API keys, runtime databases, and face templates are excluded from source control. Both 0-token rule and AI branches of the Dify workflow were verified on the local isolated Dify stack (`docs/STAGE2_DIFY.md`); external cloud hosting and CodeArts platform re-scan items are tracked in [the acceptance checklist](docs/TEACHER_REQUIREMENTS_CHECKLIST.md).

---

## Source Layout

```text
workspace/idea/ems/            Spring Boot backend: MES domain services, Business AI, RMI/SOAP, telemetry headers
workspace/vscode/ems-forword/  Vue 3 frontend: dashboard, big screen, shopfloor digital twin, telemetry HUD, AI workbench
services/private-assistant/   Python FastAPI: private RAG / GraphRAG, YuNet/SFace face auth, synthetic samples
services/stage2-operations/   Nginx / Caddy gateway, dual-node compose, RabbitMQ projection worker, live verifiers
services/dify-demo/           Dify 11-node QC workflow DSL, inputs and offline checks
scripts/                      Startup, MySQL GTID failover/replication, release build/publish & rehearsal scripts
docs/                         Architecture diagrams, live screenshots, teacher guides and dated verification records
workspace/vx/                 Retained historical WeChat mini-program
```

[Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md) · [Legacy scope](docs/LEGACY.md) · [Third-party notices](services/private-assistant/THIRD_PARTY_NOTICES.md)

---

## Contributors & License

Thanks to [@han139242](https://github.com/han139242), [@AnHC-00](https://github.com/AnHC-00), and [@zengjingye](https://github.com/zengjingye). See [contributors](CONTRIBUTORS.md).

Original project code is licensed under the [MIT License](LICENSE). Third-party components retain their own licenses and copyright notices.
