# 阶段 2 Dify 编排演示

「台灯质检异常证据核对」把台灯 MES 中查到的资料依据整理给质检员复核。课堂案例选用 L100 台灯、持续闪烁 FLICKER-31、驱动板 DRV-07 和检验规范 QC-DIM-01。Dify 根据登记信息与已核对的原文引用，给出复核清单或待补资料。课堂试用采用两套合成样例，放行结论由质检员在原 MES 确认。[检验规范](../services/private-assistant/examples/lamp-showcase/04-调光检验规范.md) · [异常排查资料](../services/private-assistant/examples/lamp-showcase/05-闪烁故障排查.md)

## 本机直接试用

在本机 5181 的左侧导航「**Dify 质检工作流**」进入 [MES 演练页](http://127.0.0.1:5181/#/ai/dify)。页面通过课堂工作流的匿名访问权限运行，并将执行结果和节点轨迹显示在 MES。也可直接访问 [Dify 公开试用页](http://dify.localhost:8296/workflow/dF5sUE5q0sbib290)。其他环境可配置 `VITE_DIFY_DEMO_URL` 提供使用独立主机名的公开试用地址。修改编排时，在 Dify Studio 登录有编辑权限的课堂账号。

页面展示全部 7 个业务输入字段（可留空使用预设，也可现场手工修改演示参数校验），并提供 3 套课堂预设：

1. 运行「**依据齐全 · 本地规则（0 Token）**」，核对工单、批次、原文引用与复核清单。
2. 运行「**待补资料 · 拦截缺项**」，确认条件节点列出「物料批次」和 `05-闪烁故障排查.md@v1:7,9` 两项缺失，保留异常。
3. 要展示模型分支时，运行「**依据齐全 · AI 深度研判**」。该按钮使用固定合成样例。Dify 将逐行核对过的原文与合成观察发给 DeepSeek，运行异常时沿 `fail-branch` 降级。自填表单在本地规则分支核对。
4. 展开「查看本轮 Dify 节点执行轨迹」，按顺序说明登记校验、资料门槛、AI 或规则分支、汇合与输出。整个编排有 11 个节点，每轮经过其中一条实际路径。

> 密钥安全说明：源码仓库中的 [workflow.yml](../services/dify-demo/workflow.yml) 仅保留空的 `DEEPSEEK_API_KEY` 占位环境变量（`value: ''`）；实际密钥仅注入本机 Dify 加密环境变量表，绝不写入 Git 或明文输出。

## 导入与演示

1. 在本机 Dify 1.20.0 Studio 选择创建应用，再从 DSL 文件导入 [workflow.yml](../services/dify-demo/workflow.yml)。识别为 Workflow 后打开编排画布。导入版本为 0.7.0，所有节点均为 Dify 内置组件。[Dify 1.20.0 发布记录](https://github.com/langgenius/dify/releases/tag/1.20.0) · [DSL 版本定义](https://github.com/langgenius/dify/blob/1.20.0/api/constants/dsl_version.py)
2. 点击测试运行，在「课堂样例」中选择一项。下表给出两套样例实际传入条件校验的内容。代码节点使用本机沙箱，流程运行无需模型账号或密钥。[Dify 代码节点](https://docs.dify.ai/en/self-host/use-dify/nodes/code)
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

本机调用工作流时，可传 `{"inputs":{"sample":"依据齐全"}}` 或 `{"inputs":{"sample":"待补资料"}}`。自填登记信息走接口，沿用现有[齐全样例 JSON](../services/dify-demo/ready-input.json)与[缺项样例 JSON](../services/dify-demo/missing-input.json)的格式。传入登记字段时，流程核对所传内容。引用编号按文件名、版本和行号填写，每行一条。

应用导入请求使用本机管理员现有会话，`POST /console/api/apps/imports` 的 `mode` 填 `yaml-content`，`yaml_content` 填 YAML 文件全文。以返回的应用 ID 请求 `POST /console/api/apps/{app_id}/workflows/draft/run`，检查 SSE 的 `workflow_finished` 事件中 `data.status` 和 `data.outputs`。输出的 `report` 为完整中文报告，`status` 为可供程序判断的状态码。[Dify Draft Run 接口源码](https://github.com/langgenius/dify/blob/1.20.0/api/controllers/console/app/workflow.py) · [导入参数定义](https://github.com/langgenius/dify/blob/1.20.0/api/services/entities/dsl_entities.py)

## 关键节点

| 节点 | 实现 |
|---|---|
| 选择样例或填写核对资料 | 试用页选择一套合成样例。接口也可接收产品、异常、工单、批次、档位、现场观察和引用编号。 |
| 核对登记项与原文引用 | 检查教学案例范围与登记项，按完整编号核对两处版本引用。误用 L200 或填写 v10 会进入待补分支。 |
| 资料齐全 | Dify 原生 IF/ELSE 根据状态选取对应结果模板。 |
| 汇合与输出 | 输出状态和中文报告。缺项清单包含在报告内，工作流节点的执行详情保留单独的缺项数据。 |

引用编号由操作者从 MES 原文确认。运行时校验录入格式和教学案例对应关系，资料的真实性及放行结论继续由质检员确认。

## 离线检查

在已有 PyYAML 和 Jinja2 的 Python 环境运行 `python -X utf8 services/dify-demo/verify_workflow.py`。该检查加载实际 DSL 中的校验代码、分支和模板，覆盖默认样例、两项预设、自填样例、错型号和错版本。课堂可出示 Studio 或已发布试用页的实际运行结果。

## 本机真实运行

2026-11-23 在独立的 Dify 1.20.0 教学实例导入工作流。两个样例通过 Draft Run 真实执行，均返回 `succeeded`，各完成 6 个节点，模型 token 均为 0。

| 样例 | Dify 输出 | 复核结果 |
|---|---|---|
| 依据齐全 | `READY_FOR_REVIEW` | 回显工单和批次，报告引用 QC-DIM-01 及 FLICKER-31 的教学依据，并要求复测确认。 |
| 缺批次与一份引用 | `NEEDS_EVIDENCE` | 报告列出「物料批次」和「05-闪烁故障排查.md」来源，保留异常。 |

本机运行目录为 `D:/AI-MES-Stage2/dify-classroom`。该实例的前端为回环端口 8296，控制台 API 为回环端口 8297，使用自己的 PostgreSQL、Redis、代码沙箱和存储卷。合成登录信息保存在运行目录的 `classroom-access.json`，Draft Run 结果保存在 `runtime-verification.json`。

已发布的试用页完成匿名访问验收。页面返回 HTTP 200，站点类型为 Workflow，使用 WebApp 的匿名会话运行两条样例均成功，模型 token 均为 0。发布版证据保存在运行目录的 `webapp-verification.json`。

2026-11-25 再验收已发布试用页。未登录的独立会话收到 HTTP 200，两条合成样例分别返回 `READY_FOR_REVIEW` 和 `NEEDS_EVIDENCE`，模型 token 均为 0。齐全报告回显演练工单与批次，缺项报告列出物料批次和具体的闪烁排查引用。复验记录保存在 `webapp-reverification-20261125.json`。

2026-11-26 在原试用页更新课堂样例。匿名访问 HTTP 200，默认、两项预设及两份原接口样例均运行成功，模型 token 均为 0。缺项报告只列一次物料批次和闪烁故障排查引用，状态码仍可读取。复验记录保存在运行目录的 `demo-polish-verification-20261126.json`。

2026-11-27 升级为 10 节点 **AI 增强混合编排**（保留原试用页地址 `http://dify.localhost:8296/workflow/dF5sUE5q0sbib290` 不变），全部 7 个业务字段恢复可见，并注入本机加密 `DEEPSEEK_API_KEY` 完成全链路实测：

| 预设模式 | Dify 执行状态 | 输出 `status` | 实测耗时 | 验证结果 |
|---|---|---|---|---|
| 依据齐全 · AI 深度研判 | `succeeded` | `READY_FOR_REVIEW` | ~1.7 s | 成功调用 `deepseek-flash` 返回结构化中文质检研判报告，含 DRV-07 / QC-DIM-01 / 复测步骤 |
| 待补资料 · 拦截缺项 | `succeeded` | `NEEDS_EVIDENCE` | ~0.18 s | 准确拦截并列出缺少的「物料批次」和 `05-闪烁故障排查.md@v1:7,9` |
| 依据齐全 · 本地规则（0 Token） | `succeeded` | `READY_FOR_REVIEW` | ~0.19 s | 纯确定性规则输出标准复核清单，0 Token 消耗 |
| 网络不可达模拟（`fail-branch`） | `partial-succeeded` | `READY_FOR_REVIEW` | ~0.6 s | 自动切换至「自动降级 · 本地复核清单」节点，保障现场演示零报错 |

2026-11-28 在同一课堂应用发布原文校对与匿名演练修订。公开试用页 HTTP 200，匿名会话的默认本地规则和待补资料分别运行 7、6 个节点，返回 `READY_FOR_REVIEW`、`NEEDS_EVIDENCE`，两轮模型用量均为 0。固定合成样例的 AI 分支、断网和 HTTP 异常分支通过离线检查。本轮线上验证使用本地规则和缺项两条路径。
