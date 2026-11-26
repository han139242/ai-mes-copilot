# 阶段 2 Dify 编排演示

「台灯质检异常证据核对」把台灯 MES 已查到的资料依据交给质检员复核。课堂案例使用 L100、持续闪烁 FLICKER-31、驱动板 DRV-07 和检验规范 QC-DIM-01。操作者在 MES 中打开引用原文，核对文件名、版本和行号后把引用填入流程。Dify 校验引用编号及现场登记是否齐全，输出一份可用于人工复核的报告。流程使用合成数据，业务确认留在原 MES。[检验规范](../services/private-assistant/examples/lamp-showcase/04-调光检验规范.md) · [异常排查资料](../services/private-assistant/examples/lamp-showcase/05-闪烁故障排查.md)

## 本机直接试用

打开已发布的 [Dify 试用页](http://127.0.0.1:8296/workflow/dF5sUE5q0sbib290)，按下方样例表填写并运行。试用页无需 Studio 账号，仅可在这台电脑上访问。演示编排节点及运行路径时，使用 [Studio 画布](http://127.0.0.1:8296/app/edafeec0-9af9-48f1-82a8-f6b64d7e5794/workflow)。

## 导入与演示

1. 在本机 Dify 1.20.0 Studio 选择创建应用，再从 DSL 文件导入 [workflow.yml](../services/dify-demo/workflow.yml)。识别为 Workflow 后打开编排画布。导入版本为 0.7.0，所有节点均为 Dify 内置组件。[Dify 1.20.0 发布记录](https://github.com/langgenius/dify/releases/tag/1.20.0) · [DSL 版本定义](https://github.com/langgenius/dify/blob/1.20.0/api/constants/dsl_version.py)
2. 点击测试运行，按下表填写。引用字段每行填写一个完整编号，保留版本和行号。推荐先跑齐全样例，再清空物料批次并删除第二行引用，观察原生条件节点走向另一支路。代码节点使用本机沙箱，流程运行无需模型账号或密钥。[Dify 代码节点](https://docs.dify.ai/en/self-host/use-dify/nodes/code)
3. 对照条件节点的执行路径和输出状态。可交质检复核时检查报告是否回显工单、实录观察与来源。待补资料时核对缺项是否具体，并保留异常状态。

| 输入 | 齐全样例 | 缺项样例 |
|---|---|---|
| 产品型号 | L100 | L100 |
| 异常编号 | FLICKER-31 | FLICKER-31 |
| 工单号 | WO-DEMO-20261123-01 | WO-DEMO-20261123-01 |
| 物料批次 | LOT-DEMO-DRV07-01 | 留空 |
| 发生档位 | 中 | 中 |
| 实际观察 | 调至中档后持续闪烁，已记录发生时间，尚未复测。 | 同齐全样例 |
| 已核对的引用 | `04-调光检验规范.md@v1:7,9,11` 换行 `05-闪烁故障排查.md@v1:7,9` | 只填写第一行 |
| 预期分支 | IF，`READY_FOR_REVIEW`，输出复核清单 | ELSE，`NEEDS_EVIDENCE`，提示补物料批次和闪烁排查原文 |

[齐全样例 JSON](../services/dify-demo/ready-input.json)和[缺项样例 JSON](../services/dify-demo/missing-input.json)可直接用于 Studio Draft Run 请求体。应用导入请求使用本机管理员现有会话，`POST /console/api/apps/imports` 的 `mode` 填 `yaml-content`，`yaml_content` 填 YAML 文件全文。以返回的应用 ID 请求 `POST /console/api/apps/{app_id}/workflows/draft/run`，检查 SSE 的 `workflow_finished` 事件中 `data.status` 和 `data.outputs`。两次运行均须成功，且输出状态分别对应上表两条分支。[Dify Draft Run 接口源码](https://github.com/langgenius/dify/blob/1.20.0/api/controllers/console/app/workflow.py) · [导入参数定义](https://github.com/langgenius/dify/blob/1.20.0/api/services/entities/dsl_entities.py)

## 关键节点

| 节点 | 实现 |
|---|---|
| 填写异常与原文依据 | 操作者录入产品、异常、工单、批次、档位、现场观察和已打开原文的引用编号。 |
| 校验范围、登记项和引用 | 检查教学案例范围与必填登记项，按完整编号核对两处版本引用。误用 L200 或填写 v10 会进入待补分支。 |
| 资料齐全 | Dify 原生 IF/ELSE 根据状态选取对应结果模板。 |
| 汇合与输出 | 输出状态、中文复核报告和缺项清单，可复制到课堂演示的工作单。 |

引用编号由操作者从 MES 原文确认。运行时校验录入格式和教学案例对应关系，资料的真实性及放行结论继续由质检员确认。

## 离线检查

在已有 PyYAML 和 Jinja2 的 Python 环境运行 `python -X utf8 services/dify-demo/verify_workflow.py`。该检查加载实际 DSL 中的校验代码、分支与模板，覆盖齐全、缺项、错型号和错版本。课堂可出示 Studio 或已发布试用页的实际运行结果。

## 本机真实运行

2026-11-23 在独立的 Dify 1.20.0 教学实例导入工作流。两个样例通过 Draft Run 真实执行，均返回 `succeeded`，各完成 6 个节点，模型 token 均为 0。

| 样例 | Dify 输出 | 复核结果 |
|---|---|---|
| 依据齐全 | `READY_FOR_REVIEW` | 回显工单和批次，报告引用 QC-DIM-01 及 FLICKER-31 的教学依据，并要求复测确认。 |
| 缺批次与一份引用 | `NEEDS_EVIDENCE` | 报告列出「物料批次」和「05-闪烁故障排查.md」来源，保留异常。 |

本机运行目录为 `D:/AI-MES-Stage2/dify-classroom`。该实例的前端为回环端口 8296，控制台 API 为回环端口 8297，使用自己的 PostgreSQL、Redis、代码沙箱和存储卷。合成登录信息保存在运行目录的 `classroom-access.json`，Draft Run 结果保存在 `runtime-verification.json`。

已发布的试用页完成匿名访问验收。页面返回 HTTP 200，站点类型为 Workflow，使用 WebApp 的匿名会话运行两条样例均成功，模型 token 均为 0。发布版证据保存在运行目录的 `webapp-verification.json`。

2026-11-25 再验收已发布试用页。未登录的独立会话收到 HTTP 200，两条合成样例分别返回 `READY_FOR_REVIEW` 和 `NEEDS_EVIDENCE`，模型 token 均为 0。齐全报告回显演练工单与批次，缺项报告列出物料批次和具体的闪烁排查引用。复验记录保存在 `webapp-reverification-20261125.json`。
