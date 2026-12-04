# AI-MES Copilot

> **v2.0.0（2026-12-04）**：智能调光台灯 L100 / L200 制造执行系统（MES）× 分布式高可用架构 × 全局实况架构透视 HUD × 产线数字孪生 × 私有 RAG / GraphRAG / Dify 质检工作流。

[本地访问入口 (`5181`)](http://127.0.0.1:5181/) · [离线交互架构图](docs/architecture/mes-architecture-interactive.html) · [本轮收口验收](docs/STAGE2_COURSE_FINAL_ACCEPTANCE.md) · [教师现场演示](docs/COURSE_TEACHER_LIVE_DEMO.md) · [逐项核对](docs/TEACHER_REQUIREMENTS_CHECKLIST.md) · [English](README.en.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Release](https://img.shields.io/badge/Release-v2.0.0-0ea5e9.svg)](CHANGELOG.md)
[![Frontend Tests](https://img.shields.io/badge/Frontend%20Tests-319%20Passed-16a34a.svg)](docs/VERIFICATION.md)

**在智能调光台灯制造场景里，实现“订单 → 工单 → 派工 → 报工 → 逐件质检 → 入库 → 追溯 → 发货”完整闭环；并通过自然语言查库存工单、溯源工艺文档，结合双实例、MySQL 主从与异步事件驱动实时看板。**

[教师演示指南](docs/TEACHER_DEMO.md) · [教师现场流程](docs/COURSE_TEACHER_WALKTHROUGH.md) · [配置与启动](docs/SETUP.md) · [功能目录](docs/FEATURES.md) · [验证记录](docs/VERIFICATION.md) · [项目情况概述](PROJECT_STATUS.md)

---

## v2.0.0 核心亮点与界面实景

| 核心模块 | 关键技术与升级体验 |
| --- | --- |
| **高可用分布式 MES 底座** | Caddy HTTPS(`5443`) + Nginx(`5181`) 负载均衡转发双 Spring Boot 实例（`app-a` / `app-b`）；MySQL 8.0 GTID 主从读写分离（`351` 主 / `352` 从）；Memcached + Redis 缓存；RabbitMQ 异步事件 + Worker 投影。 |
| **全局可开关「架构透视 HUD」** | 顶栏按钮或快捷键 `Alt+Shift+A` 一键呼出，直接采集真实响应头（`X-MES-Instance`、`X-Course-DB-Route`/`Server`、`X-Course-Cache`、`X-Request-ID`）与 WebSocket 心跳；内置 4 次只读探针实时演示双实例轮询、主从分流与缓存命中。 |
| **车间工位数字孪生与大屏** | 深/浅双色控制室大屏配平滑数字跃迁与 WebSocket 回执；车间拓扑支持「灯头 / 灯臂 / 控制底座组件线 → 整机总装测试线」动态流向与侧滑工位详情检视抽屉。 |
| **全链路批次血缘交互核对** | `Neo4j` 关系图与 `SOAP` 批次记录双源校验，支持悬停/点击用料路径高亮、`自制组件` vs `外购入料` 区分与一键穿透至工单 / 物料批次 / 终检单。 |
| **RMI / JavaFX 与 Dify 闭环** | Spring RMI + JavaFX 独立客户端支持班次产量查询；Dify 11 节点质检工作流已在本机独立环境实测验证 `0 Token` 规则分支与 AI 研判分支。 |
| **私有 RAG / GraphRAG / 人脸** | FastAPI + PostgreSQL (`pgvector` + `Apache AGE`) + LightRAG 实现用户级隔离检索与变更影响研判；本地 YuNet / SFace 人脸识别衔接原 JWT 认证流程。 |

### 实机界面一览（2026-12-04 · 1440×900 实测截图）

#### 1. 生产概览驾驶舱 & 全局「架构透视 HUD」
> 首页 6 项核心 KPI 均支持穿透跳转，配合「架构透视 HUD」以真实响应头展示 `app-a`/`app-b` 网关分流、MySQL `351`/`352` 读写路由、Memcached `HIT/MISS` 与毫秒级单行请求追踪流水。

| 生产概览驾驶舱 | 实时架构透视 HUD（真实 Header 与 4 次只读探针） |
| --- | --- |
| ![生产概览驾驶舱](docs/images/dashboard-cockpit.png) | ![全局架构透视 HUD](docs/images/architecture-hud.png) |

#### 2. 智能车间管控大屏 & 产线数字孪生
> 深色控制室模式实时反映排期甘特、7 日趋势与工位状态变化；车间工位视图呈现组件线汇入总装线的动态流向及右侧工位详情检视面板。

| 控制室生产管控大屏 | 车间工位产线数字孪生 |
| --- | --- |
| ![控制室生产管控大屏](docs/images/production-screen.png) | ![车间工位数字孪生](docs/images/shopfloor-digital-twin.png) |

#### 3. 批次用料血缘核对 & 1440px 生产报工宽表
> 批次追溯抽屉高亮展示选中物料与成品的完整血缘并比对 SOAP 记录；生产报工宽表在 1440px 桌面视口下实现 `审核状态` 与固定 `操作` 列零重叠、零裁切。

| Neo4j ↔ SOAP 批次血缘核对 | 1440px 生产报工零遮挡宽表 |
| --- | --- |
| ![批次血缘核对](docs/images/lot-lineage-graph.png) | ![1440px 生产报工宽表](docs/images/work-reports-1440.png) |

---

## AI 能做什么

| 能力 | 使用示例 | 实现方式 |
|---|---|---|
| **业务查询与分析** | “哪些物料低于安全库存？”“工单还缺什么开工条件？” | 从受权限控制的能力目录选择工具，查询当前业务数据，返回结论、表格、图表和下一步 |
| **业务办理** | 创建订单、排产、生成工单、领料、报工、入库和发货 | 结构化计划 → 校验与预览 → 用户确认 → 领域服务执行 → 回查 |
| **私有文档 RAG** | “L100 当前生效的驱动板是什么？” | 本地中文嵌入与 pgvector 检索，结合有效原文生成带文件、版本和位置的答复 |
| **GraphRAG 与融合问答** | “驱动板、装配工序和检验规范怎样关联？” | LightRAG 抽取实体关系，AGE 保存图谱，关联检索与文档证据共同支持回答 |
| **制造知识图谱** | 在产品全景比较 L100、L200，在变更研判核对 ECO-L100-02 | 根据已发布资料组织产品、物料、工序与检验关系，点选实体与连线可核对原文并展开关联 |
| **Dify 质检编排** | 质检证据核对（完整则免模型直出 / 缺项降级 AI 研判） | 独立容器化 Dify 工作流，11 节点条件路由与流式输出，支持 0-token 规则分支 |
| **研判工作单与多轮** | 保存结论、人工核对与导出交接稿 | 私有历史、岗位偏好，工作台与浮窗共用草稿 |

业务能力目录含 **20 项查询分析、19 项直接办理**。知识检索、图谱、工作单和 Dify 编排均保持权限与来源可追溯，具体行为见[功能目录](docs/FEATURES.md)。

![AI 工作台：业务问答、表格与来源](docs/images/ai-workbench.png)

*业务工作台历史演示截图，图中数量为当时的演示数据。*

---

## 系统与 AI 架构

> 推荐直接下载查看基于仓库源码生成的 **[离线交互式架构总览图（Archify）](docs/architecture/mes-architecture-interactive.html)**，支持组件点击溯源与关系高亮。

```mermaid
flowchart TB
    U["浏览器 (1440×900 / 移动端)"] --> C["Caddy HTTPS 5443 / Nginx HTTP 5181"]
    C -->|等权均衡 + gzip| APP["Spring Boot 双实例 app-a / app-b (8088)"]
    APP -->|写 / 强一致读| M1[("MySQL 8.0 主库 · Server 351 (GTID)")]
    M1 -->|异步复制| M2[("MySQL 8.0 从库 · Server 352 (只读)")]
    APP -->|读写分离路由| M2
    APP --> MC["Memcached + Redis 缓存 / 分布式态"]
    APP -->|事件投递| MQ["RabbitMQ + Worker 投影"]
    MQ --> N4[("Neo4j 批次用料图谱")]
    APP -->|SOAP / RMI| EXT["SOAP 追溯 / RMI 班次看板 & JavaFX"]
    C -->|/ai/dify| DF["Dify 11 节点质检工作流 (8296/8297)"]
    APP -->|签名身份| K["FastAPI 私有知识与人脸服务 (8091)"]
    K --> PG[("每用户独立 PostgreSQL (pgvector + Apache AGE)")]
```

**两条事实线各司其职**：实时订单、库存与报工统计来自 MySQL 业务库及主从路由；工艺规范与变更研判来自个人隔离的 PostgreSQL (`pgvector` + `Apache AGE`)。模型负责理解意图与组织语言，应用代码严格把关权限、状态机、事务与引用校验。

更多架构细节见 **[AI 架构详解](docs/AI_ARCHITECTURE.md)** 与 **[Dify 演示说明](docs/STAGE2_DIFY.md)**。

---

## 完整业务链路与教学样例

```text
采购来料 → 来料检验 → 组件生产 / 领用 → 领料转线边 → 整机总装与报工 → 逐件检验 → 成品入库 → 出货检验 → 销售发货
```

系统保留多层 BOM、父子工单、线边库存成对移转、逐件检验、八阶段订单进度、预警与多步任务；配套 [10 份台灯关联资料](services/private-assistant/examples/lamp-showcase/README.md)（PDF / DOCX / XLSX / TXT / MD）及 [24 个核对问题](services/private-assistant/examples/lamp-showcase/questions.json)（**均为合成教学样例**）。

```text
L100 产品 → DRV-07 驱动板 → PROC-DIM 调光装配 → QC-DIM-01 检验规范
```

---

## 运行与验证

```powershell
git clone https://github.com/han139242/ai-mes-copilot.git
Set-Location ai-mes-copilot
```

| 场景 | 入口文档 |
|---|---|
| 基础 MES（JDK 21、Node.js 24、MySQL 8） | [配置与启动](docs/SETUP.md) |
| RAG / GraphRAG（Python 3.12、PostgreSQL、模型缓存） | [私有知识服务部署](services/private-assistant/README.md) |
| Stage 2 一体化生产容器与演示验收 | [本轮收口验收](docs/STAGE2_COURSE_FINAL_ACCEPTANCE.md) · [教师现场演示](docs/COURSE_TEACHER_LIVE_DEMO.md) |
| 教师要求逐项核对与验证记录 | [逐项核对](docs/TEACHER_REQUIREMENTS_CHECKLIST.md) · [验证说明](docs/VERIFICATION.md) · [阶段 2 要求对照](docs/STAGE2_FINAL_RELEASE.md) |

前端测试与构建验证（Windows PowerShell / Node.js 24）：

```powershell
Push-Location workspace/vscode/ems-forword
npm ci
npm test
npm run build
Pop-Location
```

- **本版实测基线（2026-12-04）**：前端 `npm test` **`319 / 319` 全部通过**，关键改动文件 ESLint `0 Error`；Stage 2 全容器化发布入口为 HTTP `5181` / HTTPS `5443`（私有知识服务 `8091`、独立 PostgreSQL `55432`、Dify `8296`/`8297`）。
- **边界说明**：数据库口令、模型密钥、人脸模板与运行时数据均不纳入源码仓库；外部独立云主机部署与新版 CodeArts 平台复扫按实际待验条件单独记录在 [逐项核对](docs/TEACHER_REQUIREMENTS_CHECKLIST.md) 中；Dify 演示与人脸实机边界见 [Dify 演示](docs/STAGE2_DIFY.md) 与 [人脸说明](docs/FACE_AUTO_CAPTURE.md)。

---

## 代码与文档结构

```text
workspace/idea/ems/            Spring Boot 后端：MES 领域服务、业务 AI、RMI/SOAP、Header 遥测与集成测试
workspace/vscode/ems-forword/  Vue 3 前端：驾驶舱、控制室大屏、工位数字孪生、架构透视 HUD、AI 工作台
services/private-assistant/   Python 服务：私有 RAG / GraphRAG、YuNet/SFace 人脸与合成资料
services/stage2-operations/   Nginx / Caddy 网关、双实例编排、RabbitMQ Worker 投影与验收探针
services/dify-demo/           Dify 11 节点质检工作流 DSL、合成样例与离线验证
scripts/                      环境启动、MySQL GTID 主从运维、静默打包发布与演练脚本
docs/                         架构图、截图、教师演示手册与分轮验收记录
workspace/vx/                 保留的历史微信小程序代码
```

- [AI 架构详解](docs/AI_ARCHITECTURE.md) · [阶段 2 实现](docs/STAGE2_IMPLEMENTATION.md) · [开源参考](docs/STAGE2_REFERENCES.md)
- [版本记录](CHANGELOG.md) · [贡献指南](CONTRIBUTING.md) · [历史代码边界](docs/LEGACY.md)

---

## 贡献与许可

感谢 [@han139242](https://github.com/han139242)、[@AnHC-00](https://github.com/AnHC-00)、[@zengjingye](https://github.com/zengjingye)。成员署名见[贡献者说明](CONTRIBUTORS.md)。

原创代码采用 [MIT License](LICENSE)，第三方依赖保留各自版权和许可证。欢迎通过 Issue 反馈问题或通过 Pull Request 改进。
