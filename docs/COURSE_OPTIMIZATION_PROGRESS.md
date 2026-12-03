# 课程优化实施与验收记录

2026 年 11 月 29 日，基线 `18e8d4a`，本地分支 `feat/course-optimization`。原工作区改动的补丁和文件副本已保留，课程开发与新教学库在独立路径进行。

## 12 月 1 日台账读库复核

在 Ego 浏览器打开三张业务台账，按 HTTP 请求号核对实际执行分页的数据库实例，并在每页表格找到对应记录。对同一单号传 `consistentRead=true` 后，均由主库 101 返回相同记录。以下数量取自 21:28 的独立教学库。

| 业务页 | 实际表格中的单号 | 分页合计 | 常规分页 | 强一致回读 |
| --- | --- | ---: | --- | --- |
| 生产工单 | `C4-WO-20261201-008` | 24 | 从库 102 | 主库 101 |
| 仓储入库单 | `C4-IN-20261129-003` | 111 | 从库 102 | 主库 101 |
| 成品批次 | `C4-LP-20261201-005` | 20 | 从库 102 | 主库 101 |

工单和入库单的分页服务均只执行筛选、计数和分页查询。单条详情和业务办理保留原有主库路径。资源页保存后需要重新读取已提交状态，重试也沿用主库，后续普通翻页恢复读从。三类页面的对应回归见[资源页测试](../workspace/vscode/ems-forword/tests/shared-workflow-state.test.mjs)，可按[实测 JSON](../workspace/vscode/ems-forword/public/course-evidence/cluster.json)内的六个请求号查询应用日志。

## 首轮已验证

| 对应项 | 本轮结果 |
| --- | --- |
| P0 演示环境 | 原阶段 2 前端 5181 已恢复，启动预检 6/6。课程环境独立通过 5281 访问，管理员和质检员均实际登录。 |
| T04 本机容器化 | Vue/Nginx、同版 Tomcat A/B、后台 worker、MySQL 主从、Redis、Memcached、RabbitMQ 实际运行。 |
| T05 产品下拉缓存 | 应用 A/B 联测得到 `MISS → HIT → 写主库 → MISS 新版本`。验证后恢复原产品名。 |
| T06 MySQL 主从 | 主库 101、从库 102，复制线程均运行。产品修改和报工审核写主，批次分页读从。停止教学从库 SQL 线程后，分页仍能读主，测试后恢复线程。 |
| T07 负载均衡 | 轮询认证请求按 A/B 交替。最少连接试验保持 B 上的一个 SSE 长连接，8 次短读均到 A。IP 哈希在 4 个真实网段上各重复 4 次，网段内稳定且实际覆盖 A/B。已注销令牌在两个实例均返回 401。 |
| T02、T12、T14 | 正常报工审核发布 RabbitMQ 事件，按同一 ID 关联主库、消息确认、消费和播报记录。重复投递仍只保留一条记录，暂停 worker 后有事件留在 Outbox，恢复后自动消费。启用了 Log4j2 标准输出和滚动文件。POI 导出的报工编号 `C4-WR-20261129-002` 明细与汇总都核对为合格 10 件。 |
| T10 HTTP 压缩 | 入口 JS 由 1,110,655 字节降至 404,478 字节，固定产品列表 JSON 由 2,281 字节降至 583 字节。比较使用同一网关、工件和请求，分别指定 `identity` 与 `gzip`。 |

L200 教学订单已通过正式业务接口完成采购、生产、检验和成品入库。主库和从库均查到整机批次 `C4-LP-20261129-004` 为 `STORED`、合格 10 件，来源报工为 `C4-WR-20261129-009`。此次演练共审核 9 笔报工，9 个事件已发布且 9 个已消费。

大屏现有查询的性能基线已记录。四个现有看板 API 各测试 20 次顺序请求，汇总接口 p95 为 109.14 ms，生产趋势 p95 为 138.95 ms。环境、样本和其他接口数据留在本机证据目录，后续用于同条件复测。

前端当前基线 298 项测试通过，Vite 生产构建完成。Java 鉴权、注销和报工相关测试 34 项通过，打包以及本地 Docker 启动完成。前端测试初跑发现现有测试按 LF 查找组件代码，工作树采用 LF 后重跑通过，相关源文件没有内容改动。

## 第二轮真实业务验收

| 对应项 | 本机教学库实测 | 证据文件 |
| --- | --- | --- |
| T01 Java RMI | 应用远程调用独立 worker，`WS-FG-01` 台灯教学下午班返回已审核报工 2 笔、合格 20 件、不良 0 件，按同工位及时间窗与 MySQL 对照一致。 | `course-services-verified.json`、`course-rmi-mysql-crosscheck.json` |
| T03 SOAP | WSDL 和原生 SOAP 调用均返回 HTTP 200。批次 `C4-LP-20261129-004` 已入库、合格 10 件、用料 7 条。不存在的批次返回 SOAP Fault，未登录请求返回 401。 | `course-soap-wsdl.xml`、`course-soap-success.xml`、`course-services-verified.json` |
| T08 Neo4j | 从 MySQL 投影历史批次 `C4-LP-20261129-004`，审核真实报工后自动投影新增批次 `C4-LP-20261129-008`。直接查询 Neo4j，两批各有 7 条用料关系和 7 个唯一来源。 | `course-neo4j-relationship-counts.json`、`course-services-verified.json` |
| T09 WebSocket | 审核 `C4-WR-20261129-018` 后，A/B 收到同一事件，浏览器大屏合格产量由 70 变为 80 件，从发起审核到指标刷新用时 1,085 ms。实测断线重连和票据重复使用拒绝。真实质检提交与设备状态变动收到相应事件，设备状态随后恢复。 | `course-browser-live-verified.json`、`course-secondary-events-verified.json`、`course-live-board-after-audit.png` |

最终版本前端 298 项测试和生产构建通过，Java 专项 67 项测试通过。桌面与手机在浏览器中实测。验收证据位于本机 `D:/AI-MES-Course/evidence`，现场操作见 [教师演示卡](COURSE_TEACHER_LIVE_DEMO.md)。此次延迟是一次本机业务样本。

## 全清单复查与正式彩排

| 核验项 | 最后一轮实测 | 证据文件 |
| --- | --- | --- |
| 同单据业务闭环 | 从正常业务页面审核 `C4-WR-20261129-036`，主库 101 写入，副本 102 可见，两节点收到同一事件，大屏 140 → 150，用时 1,502 ms。图库出现新批次 `C4-LP-20261129-015` 与 7 条用料关系，该批终检后入库。另验销售出库单 `C4-SI-20261129-001` 合格出库 10 件，其明细按 FIFO 选中较早批次 `C4-LP-20261129-004`。 | `course-full-rehearsal.json`、`course-full-rehearsal-event.log`、`course-final-mysql-check.txt`、`course-final-shipment-evidence.json` |
| T09、T11 车间示意与 JavaFX | 车间共 18 个工位，桌面和手机均显示实际台账。实测 `WS-ARM-01` 的设备变更后约 129 ms 更新颜色，测试后已恢复。原生 JavaFX 同一班次为 3 笔、合格 30 件，导出 CSV 可核对同窗统计。工单、入库两个页面打开详情，产品必填校验、全屏、明暗和断线后保留上次数据已验证。 | `course-final-ui.json`、`course-javafx.json`、`course-javafx-shift.csv` |
| T13 实测性能 | 同一环境在 293 条活动记录上交替测量两个接口，各 6 次预热、60 次顺序实测。原分页路径只得到 199 条，数据库聚合与全表对账为 279 条。p50 27.42 → 17.25 ms，p95 40.57 → 26.89 ms，未压缩响应 72,560 → 95 B。MySQL 每次统计由 2 条语句、返回 201 行，改为 1 条语句、返回 1 行。临时样本已自动移除并确认。 | `course-quality-closure-ab.json` |
| T14 和 Dify 加分 | 依据历史原始提交核对三位组员各两项 Java 组件实例。公开试用页和本机接口复跑 Dify 齐全、缺项两条分支，分别执行 7、6 个节点，模型用量均为 0。 | [个人组件复用](COURSE_COMPONENT_CONTRIBUTIONS.md)、`course-components-tests.log`、`course-dify-bonus.json` |
| T15 展示 | 教师可点击总览、A3 海报、分章 MP4 与现场说明均已准备。现场独立待审单 `C4-WR-20261129-027` 经主从核对为待审，数量 10 件。 | [教师现场流程](COURSE_TEACHER_WALKTHROUGH.md) · [总览](<D:/AI-MES-Course/delivery/index.html>) |

前端测试 298 项通过，后端业务和成员组件专项分别通过 80 项与 98 项。目标前端文件的本地 ESLint 为 0 错误。旧版 CodeArts 扫描整改留存，本轮平台复扫待账号。云端准备了 HTTPS 部署编排与接入层，本机验证范围见 [HTTPS 部署](../services/course-demo/CLOUD_DEPLOYMENT.md)。外网云主机当前未提供。

[启动和验收](../services/course-demo/README.md) · [T01–T15 实施计划](COURSE_OPTIMIZATION_PLAN.md)
