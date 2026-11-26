# 阶段 2 三模块开源对标与验证

2026-11-21 · 对照本轮起点 `8be8db0`

对应老师课件的三个正式任务：人脸识别登录、私有 RAG 问答、GraphRAG 与图谱可视化。业务基线取台灯 L100/L200 的资料和工艺，使用独立的 PostgreSQL、MySQL 和合成账号验证。 [教师要求对照](STAGE2_FINAL_RELEASE.md#教师要求逐项对照)

## 源码对标

仓库星数为 2026-11-21 GitHub 的近似快照。部署规模使用上游配置或文档口径。实际行为对照中的台灯场景在本地复现。

| 方向 | 仓库、实现和规模 | 适配到台灯 MES |
| --- | --- | --- |
| 人脸特征 | OpenCV Zoo 约 1.1k stars。SFace 先对齐人脸，再提取特征，并区分余弦与 L2 度量；YuNet 和 SFace 可运行在同一进程。仓库 Apache-2.0，YuNet 模型 MIT，SFace 模型 Apache-2.0。 [SFace 实现](https://github.com/opencv/opencv_zoo/blob/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_recognition_sface/sface.py#L20-L58) | 复用现有模型，一次解码同时服务于像素校验和本地推理。判断阈值沿用项目现有配置，真人样本用于另行评估。 |
| 人脸输入与浏览器 | CompreFace 约 8.4k stars，Apache-2.0。默认编排包含 PostgreSQL、管理、API、前端、推理五个服务，API 在推理前校验上传。Jitsi 本地媒体代码订阅设备停止事件。 [CompreFace 输入与测试](https://github.com/exadel-inc/CompreFace/blob/d3a324aff0504b010c9f076e9a43a1fd6a50cc5c/java/api/src/test/java/com/exadel/frs/core/trainservice/validation/ImageExtensionValidatorTest.java#L45-L83) · [部署组成](https://github.com/exadel-inc/CompreFace/blob/d3a324aff0504b010c9f076e9a43a1fd6a50cc5c/docker-compose.yml#L6-L81) · [Jitsi 停止事件](https://github.com/jitsi/lib-jitsi-meet/blob/634c8a4988b0fb080a501b90edecdb64274770ee/modules/RTC/JitsiLocalTrack.ts#L121-L140) | 减少坏图进入推理，设备断开、授权时切到后台或读帧失败时回收采集，并给出可操作的重试提示。沿用 MES 登录账号和私有模板存储。 |
| RAG 召回与引用 | RAGFlow 约 94.5k stars，Apache-2.0。词项、向量混合召回保留文档过滤，并逐句匹配引用。v0.22.1 文档的部署起点为 4 核、16 GB 内存、50 GB 磁盘。Haystack 约 27.1k stars，Apache-2.0，其 DocumentJoiner 合并去重后才截断。 [RAGFlow 检索](https://github.com/infiniflow/ragflow/blob/v0.22.1/rag/nlp/search.py#L120-L245) · [部署要求](https://github.com/infiniflow/ragflow/blob/v0.22.1/README.md#L144-L153) · [Haystack 合并实现](https://github.com/deepset-ai/haystack/blob/85b8d4e0b8332a60002c3e06972386476fba6b7a/haystack/components/joiners/document_joiner.py#L165-L210) | 前 40 条已被高分片段占满且引用仍不足时，在同一权限、有效版本和相似度条件下，按文件限量补取，再走现有重排。 |
| 问答连续性与原文 | LlamaIndex 的会话引擎先把追问表示为独立检索问题。Open WebUI 约 159.2k stars，使用仓库自有许可，引用对话框通过文件 ID 与页码打开原文。RAGFlow 的文档管理把解析进度、失败和重试分别呈现。 [LlamaIndex 续问实现](https://github.com/run-llama/llama_index/blob/main/llama-index-core/llama_index/core/chat_engine/condense_question.py#L121-L193) · [Open WebUI 引用对话框](https://github.com/open-webui/open-webui/blob/0666e59d26a4d056e0bacee41742486badd71cf8/src/lib/components/chat/Messages/Citations/CitationModal.svelte) · [RAGFlow 解析状态](https://github.com/infiniflow/ragflow/blob/91c702e86be3dcb3cabc9f6d81e485d02241bef8/web/src/pages/dataset/dataset/use-run-document.ts) | 以当前用户同一会话、已显示且仍有效的上一条答复为依据，补上唯一编号。资料列表明确显示问答使用哪一版，新版处理状态单独呈现。 |
| GraphRAG 查证 | LightRAG 约 40.8k stars，MIT，关系 `source_id` 与对应的文本块 ID 一起返回，AGE 图可独立读取。Microsoft GraphRAG 约 36.7k stars，MIT，在本地检索中区分候选关系和实际进入上下文的关系。 [LightRAG 来源映射](https://github.com/HKUDS/LightRAG/blob/28ff1b05f2ac3f3e6fa14dd2cd33656579bd0c9c/lightrag/utils.py#L6900-L6946) · [LightRAG AGE 取图](https://github.com/HKUDS/LightRAG/blob/28ff1b05f2ac3f3e6fa14dd2cd33656579bd0c9c/lightrag/kg/postgres_impl.py#L9007-L9027) · [Microsoft GraphRAG 上下文](https://github.com/microsoft/graphrag/blob/34b2b67ae4601ad0b47bcd179fbe3f2a23aa0857/packages/graphrag/graphrag/query/structured_search/local_search/mixed_context.py#L306-L375) | 以实际列给用户的引用核对关联线索，并检查版本和显式编号。浏览已发布图谱直接读取当前账号 AGE 图。 |
| 图谱探索 | Neo4j GraphRAG for Python 约 1.3k stars。向量检索先找起点，再用 Cypher 扩展有范围的关系。最短路径支持在计算前应用条件。 [VectorCypherRetriever](https://github.com/neo4j/neo4j-graphrag-python/blob/b6a9c06417d2fe504f7fa4761de2fef875c2e297/src/neo4j_graphrag/retrievers/vector.py#L320-L429) · [最短路径筛选](https://neo4j.com/docs/cypher-manual/current/patterns/shortest-paths/) | 在当前子图、最多六段内，优先找每段都能定位到原文的最短路径。逐段核对时，原文在图谱页打开。 |

本轮采用的是这些项目的实现思路，改动使用仓库已有依赖。身份、PostgreSQL 用户库、图谱代际与引用通过现有网关和存储关联。

## 台灯场景对照

| 场景 | 改前复现 | 改后验收 |
| --- | --- | --- |
| 摄像头和模板 | 权限等待时切后台，迟到的设备授权会继续采集；录入与重置并行时，重置可能先完成，随后模板才被写回。最终三帧共解码六次。 | 过期会话释放摄像头，失败提示区分断开、坏图和环境问题。正面通过预检后绑定到本次提交，录入和重置遵守同一串行顺序，最终三帧各解码一次。 |
| RAG 候选 | 41 条同文件的相似片段占满候选，另一份有效检验规范没出现。 | 保留这份长资料的关键引用，并补到另一份检验规范。 [真实库回归](../services/private-assistant/tests/test_retrieval_lifecycle.py) |
| RAG 指代与版本 | 空会话的“这块驱动板”得到两个型号的内容；已取消等待的隐藏答复还可成为后续依据；迟到的旧预览能把已生效的版本写回待处理。 | 缺少唯一主体时请求说明，明确编号可直接检索。新请求仅按可见历史接续。资料处理和原文预览同步显示生效版，另有正在处理的版本时可直接查当前问答原文。 [页面回归](../workspace/vscode/ems-forword/tests/knowledge-interaction-races.test.mjs) |
| 图谱证据与路径 | 缺少嵌入模型时已发布图也打不开；证据不足的直连会抢占有完整证据的三段路径；同一资料修订重建时，迟到的旧图能显示为当前。 | 浏览实际 AGE 图不需要加载嵌入模型。过期或定位不符的证据退出候选，用户可保留原路径逐段核对。发布新代际后旧响应作废。 [图谱回归](../services/private-assistant/tests/test_graph_read.py) · [引用回归](../services/private-assistant/tests/test_graph_evidence.py) |

## 交付验证

| 检查 | 实际结果 |
| --- | --- |
| 私有助手 | **143 项通过，0 跳过**。使用独立 PostgreSQL，覆盖 pgvector、AGE、人脸模板、本地模型和身份隔离。通过并发反例核对资料列表的同一事务快照、迟到原文与图谱代际。 |
| 离线知识评测 | **80/80**，六份合成原件覆盖 PDF、DOCX、XLSX、TXT、MD 五种格式。真实云模型请求 **0 次**。 |
| PC 前端 | **229 项通过**，生产构建成功。浏览器实查人脸登录入口与返回、两账号隔离、问答版本从 v1 更新到 v2。 |
| 图谱页面 | L100 到 QC-DIM-01 显示三段有原文的关系，跳到 v2 的第 201 行并高亮。桌面 1440px 并排读图和原文，390px 可切回原路径并恢复焦点。只有文件线索的路径提示缺口，暂不可带线索提问。 |
| Java 网关与打包 | **955 项通过，220 项按既有测试条件跳过，0 失败**，打包成功。人脸网关 14 项、私有助手网关 6 项均执行并通过。 |

独立代码复核发现的指代遗漏、旧原文覆盖、图谱代际变化、长文原文位置和列表快照不一致，均有定向用例复现与复测。浏览器使用合成账号和资料，模型调用记录为 0。

### 交互复验

- **刷脸登录。** 390×668 窗口中，改前操作提示在摄像头画面下方并超出了弹窗可见区。改后提示和倒计时在画面上方，三个动作的进度也能直接看到。320×568 窗口的提示和返回密码入口可见。用合成视频实测设备缺失后立即重试、采集中断后释放设备、Esc 回到刷脸按钮。
- **RAG 原文。** 附近原文和下载放在阅读区上方，短文无需滚动找按钮。长文从第 201 行进入后，能读取同份原件同一版本的第 195 至 201 行，键盘切换保留焦点。关闭资料后回到原按钮，已输入的提问草稿保留。
- **图谱。** 390×668 窗口的路径结果从首屏外移到首屏内，图谱与阅读的窄屏工具栏聚焦当前任务。1440×900 窗口并排查看路径与图谱，也可并排看图谱与原文。按 Esc 退出原文、返回路径和清除选择时，焦点都回到对应控件。桌面抽查原文、返回按钮和版本信息的文字对比度为 10.83:1、5.81:1、5.57:1。

该轮前端 232 项、独立 PostgreSQL 下的私有助手 143 项通过，前端生产构建成功。浏览器的摄像头交互使用合成视频和设备错误模拟。

## 复测入口

- 私有服务在[部署与验证说明](../services/private-assistant/README.md)的独立 PostgreSQL 配置下运行 `python -m pytest -q`。设置 `PRIVATE_INTEGRATION=1` 才会执行真实 pgvector、AGE、账号隔离与模板存储测试。保留无云配置。
- 直接使用合成资料运行 `python scripts/evaluate_offline.py --output <本地结果目录>`。这一组 80 题覆盖单文档、跨文档、MES 分流、版本生命周期、追问和隔离。
- PC 前端使用 `npm test` 和 `npm run build`。Java 使用独立 MySQL 并执行 `mvnw.cmd -B package`，按既有测试的数据库条件执行符合环境的用例。
- 人脸实测仍需记录两位自愿参与者的登录耗时、弱光和错误人脸表现。本轮能验证输入、摄像头生命周期和模板并发处理。真实云模型的生成效果需要使用获准的合成资料实测。
