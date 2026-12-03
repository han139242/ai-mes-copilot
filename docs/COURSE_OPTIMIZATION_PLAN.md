# AI-MES Copilot 课程优化实施与可视化验收计划

计划实施结果见[逐项验收清单](TEACHER_REQUIREMENTS_CHECKLIST.md)，现场按[完整演示流程](COURSE_TEACHER_WALKTHROUGH.md)操作。下文的项目基线来自实施前核对。

核对日期为 2026 年 11 月 29 日。实施基线为 `AI-MES-Copilot` 本地 `main` 的 `18e8d4a` 及现有工作区改动。同级 `XiaoXueQi` 是较早的台灯 MES 工程。以下步骤针对当前 PC 端和后端，微信小程序按仓库定位作为历史版本。计划以台灯末工序报工审核为核心演示场景，串起业务写入、消息投递、批次追溯和大屏更新。项目已有的台灯 MES、私有 RAG、AGE 知识图谱、人脸和 Dify 继续按各自的现有验收入口验证。 [项目现状](../PROJECT_STATUS.md) · [老师要求逐项清单](TEACHER_REQUIREMENTS_CHECKLIST.md) · [现有演示指南](TEACHER_DEMO.md)

## 老师要求和当前基线

| 来源 | 实施范围 |
| --- | --- |
| 总课件《专业工程实训 4-3》p2、p4–8 | RMI、异步消息、Web Service、微服务与容器云化、缓存、读写分离、负载、UI、页面和数据压缩、日志与服务器瓶颈分析。 |
| 9.24 p1、9.26 p1、10.8 p1 | 热点数据入缓存服务器、业务读缓存、修改后更新；MySQL 主从复制和应用写主读从；多个 Tomcat 部署同一系统、Nginx 三种算法和多用户验证。 |
| 10.10 p1 | Neo4j 原课件列为选做。按全覆盖目标实施安装、部分业务数据迁移和混合读写。 |
| 10.15 p1、10.17 p1 | 实时大屏、统计图、尽量用地图。大屏采用专题推荐的 Vue 和 ECharts，总纲 JavaFX 用一个独立只读客户端覆盖。Java 组件必做 Log4j/Log4j2、POI、Jackson/Fastson，计划用 Jackson。每人两项扩展组件及竞赛海报、视频均纳入。 |
| 老师群聊截图、评分目录《答辩评分》p2–8 | 现场可用 Docker Desktop、Navicat、网址和开发者工具。现有评分材料还包含真实业务闭环、大屏至少 4 个有效图表、自动刷新、文档对应、15 分钟演示和 5 分钟问答。本轮是否沿用原评分权重待以老师通知为准。 |

- **已有可复用能力。** Spring Boot / MyBatis 承担业务和权限，Vue / ECharts 已有大屏和通用组件，Java 已有通知 Outbox、Jackson 以及通过 EasyExcel 间接使用 POI 的导出。Python 私有服务、PostgreSQL AGE 与 Dify 支持另一条 AI 教学链路。
- **需补齐的关键链路。** 当前源码未定位 RMI、SOAP、MES RabbitMQ 或 Nginx 多实例部署。归属鉴权的 Redis 使用及进程内缓存尚未覆盖热点业务缓存三步。大屏业务数据每 60 秒 HTTP 轮询，尚无大屏 WebSocket。现有图谱取数于私有资料，业务 MySQL 到图数据库的迁移链待补。Java 当前日志后端是 Logback，Log4j2 待接入。
- **本轮复查。** 阶段 2 预检 4/6 通过。MySQL 3307、PostgreSQL 55432 的 TCP 端口可达，8089 鉴权探测返回 401，8091 健康接口返回 200。5181 的前端及代理均连接失败。Docker Desktop 中有私有 PostgreSQL 和 6 个 Dify 容器，当前 MES Java、Vue、业务 MySQL 的容器部署与云端入口待实现及验证。3306、3307 各有监听，源码只配置一个阶段 2 MySQL 数据源，主从复制状态待建立及验收。
- **先解决运行容量。** 本机可见内存约 15.6 GiB，检查时可用约 0.7 GiB。先保持独立演示环境稳定，实测单组和整栈资源，再安排同机或云端联测。已存在的代码改动应在实施前记录并保全，现有阶段 2 数据目录和 Docker 卷使用现有维护方式。 [预检脚本](../scripts/test-stage2-demo.ps1) · [当前运行说明](SETUP.md)

## 实施方案

| 方案 | 收益 | 成本和维护负担 |
| --- | --- | --- |
| 最大限度复用现有组件 | 用 Redis 示范业务缓存，用独立 AGE 图承载业务追溯。新基础设施较少。 | 需确认 Neo4j 题里的安装和迁移表述允许等价工具。共享基础设施带来资源、运维隔离和课堂解释成本。 |
| **现有 MES 增量改造并采用课件工具，推荐** | 复用真实业务、权限及大屏。新增 Memcached、Neo4j、RabbitMQ、MySQL 主从和 Nginx，每个课件动作都有对应入口。 | 新增若干容器和监控项。按独立部署配置管理，先让主链完成，再集成图谱和大屏。同一个独立 Java 服务可共用 RMI 与 SOAP 的运行容器，保留两套真实协议调用。 |
| 全量拆分业务微服务 | 模块可独立发布，适于后续确有独立扩容需求的系统。 | 改变库存、报工、质检等事务边界，回归面最大，需要长期维护分布式一致性和多条发布链。 |

推荐方案以 MySQL 主库保存业务事实。普通可容忍短延迟的列表读从库，报工提交后的实时大屏统计读主库。Neo4j 保存可重建的业务追溯关系，AGE 继续用于本人资料。所有服务使用同一批可重复准备的合成教学数据。

```mermaid
flowchart LR
    User[教师和演示账号] --> Nginx[Nginx 统一入口和 Vue 大屏]
    Nginx --> Api[同版 Tomcat 实例 A 与 B]
    Api -->|事务写和实时统计| Primary[(MySQL 主库)]
    Api -->|指定列表读| Replica[(MySQL 从库)]
    Primary -->|GTID 复制| Replica
    Api -->|热点产品选项| Cache[(Memcached)]
    Api -->|RMI 与 SOAP| Service[独立 Java 业务服务]
    Primary -->|读取已提交 Outbox| Relay[Outbox 发布进程]
    Relay -->|投递并核对确认| Rabbit[RabbitMQ]
    Rabbit -->|投递追溯事件| Consumer[追溯消费者]
    Consumer -->|更新批次关系| Graph[(Neo4j)]
    Rabbit -->|分别广播给 A 与 B| Api
    Api -->|业务图查询| Graph
    Api -->|认证后的 WebSocket| Nginx
```

## T01–T15 逐项实施和验收

### T01 Java RMI 远程对象访问

在车间概览增加有权限的「查询当班产量」入口。独立 Java 服务注册只读远程对象，复用现有生产统计口径。MES 客户端通过 Registry 查找和调用，传日期、班次和经验证的工位范围，返回有限字段的统计结果。把远程调用地址、超时和服务不可用反馈放进部署配置。RMI 仅在应用网络开放。

**验收**　在两个进程中查看 Registry 服务和 MES 客户端。现场选择已知工位和班次，显示同一请求号、服务端执行日志和实际产量，对照原报工汇总。用隔离环境临时停服务验证错误反馈。 [现有看板入口](../workspace/idea/ems/src/main/java/com/neuedu/ems/controller/dashboard/DashboardController.java)

### T02 RabbitMQ 业务消息队列

在 `auditWorkReport` 的审批通过分支记录业务事件，和报工结果同一事务提交。借鉴现有通知 Outbox 的领取和重试方式，单独发布报工事件，避免同一通知走两套投递链。使用固定事件 ID、版本、报工单号和服务时间。发布确认并核对路由成功后更新 Outbox，消费执行业务后确认消息，使用持久化幂等记录防止重复处理，耗尽重试进入待复核队列。首个消费者写一条异步报工审核播报记录，后续由独立订阅对接图库、大屏。

**验收**　审核当天末工序报工，在 RabbitMQ Management 查看同一事件对应发布及消费，在 MES 打开播报记录。保留一次暂停消费后积压和恢复的证据，重放同一事件后播报仍只有一条，主业务库存流水始终按原事务处理。 [现有报工实现](../workspace/idea/ems/src/main/java/com/neuedu/ems/service/impl/mfg/MfgWorkReportServiceImpl.java#L416) · [现有 Outbox](../workspace/idea/ems/src/main/java/com/neuedu/ems/service/impl/sys/NotificationOutboxProcessor.java) · [RabbitMQ 确认机制](https://www.rabbitmq.com/docs/confirms)

### T03 SOAP Web Service

用 Spring-WS 定义批次追溯摘要的 XSD 和 WSDL，将接口部署在独立 Java 服务的 Tomcat 中。复用现有批次追溯聚合，先交付产品批次、工单、用料批次摘要；MES 在既有业务权限入口增加「核对外部追溯接口」。实现批次不存在、越权、超时等可识别的错误。课件推荐 Tomcat，SOAP/WSDL 是本计划采用的课堂举证方式。

**验收**　打开内部 WSDL 地址，用接口工具提交有效批次号并查看 SOAP 响应，再从 MES 入口调用，核对两端请求号、批次号和响应字段。错误场景验证有界响应。 [现有追溯入口](../workspace/idea/ems/src/main/java/com/neuedu/ems/controller/trace/TraceProductLotController.java#L128) · [Spring SOAP Web Service](https://spring.io/guides/gs/producing-web-service/)

### T04 微服务、Docker 和云化

新增独立课程 Compose 目录和固定镜像版本。先构建 Vue 生产包与 Spring Boot 镜像，引入独立 Java 服务和教学数据库的健康检查、持久卷、导入和复位脚本，再加入双实例与各中间件。拆分 Compose 配置以便按模块开发、完整集成和演练。选用小组可以使用的云主机或教学云环境，从同一版本和合成数据复建，设置 HTTPS 教师访问入口，数据库与管理端口走私有网络。云主机额度、访问权限和可用外网环境在 P0 落实。

**验收**　Docker Desktop 展示 MES 应用、网关、业务数据库和服务容器的镜像、健康及绑定，浏览器操作能用访问日志追到对应容器。云端在第二个入口用教师演示账号完成同一业务场景，记录版本和云部署证据。在本地隔离环境验证应用重建后业务数据仍可按卷恢复。 [已有数据库 Compose](../services/private-assistant/deploy/compose.yaml)

### T05 业务热点缓存

先观察常用表单的请求频率，优先选工单和生产计划都会读取的产品选项。固定权限和字段口径，使用 Memcached 缓存最小 DTO。首次请求从主库读取、填充缓存，后续请求共享命中。产品新增、改名和停用在事务提交后失效，下一次查询从主库刷新。用缓存代际隔离并发的旧回填，配置 TTL 和短超时。缓存故障时查主库，持久记录失败失效任务，恢复使用缓存前补做失效或切换命名空间。保留权限校验和前端选项刷新路径。

**验收**　用两个浏览器会话观测后端 MISS、SQL、缓存写入和 HIT，在 Network 确认两次请求实际到达后端。从 MES 修改同一产品名，再从另一会话读取新值。在 Memcached 统计和应用日志核对命中，记录同等请求量下的数据库读取次数，并验证停缓存后的正常读取。 [产品服务](../workspace/idea/ems/src/main/java/com/neuedu/ems/service/impl/mdm/MdmProductServiceImpl.java) · [前端下拉选项](../workspace/vscode/ems-forword/src/utils/resource-options.js)

### T06 MySQL 主从与应用读写分离

在独立实例部署 MySQL 主从，使用同版本、各自唯一的实例标识和持久卷，由一致快照初始化，再启用 GTID 复制。副本配置只读及受限查询账号。应用建立两个连接池，默认主库，明确标记首个只读列表，例如批次分页，由事务取连接前确定路由。报工审核、锁定查询、库存扣减、鉴权和写后立即读取保持在主库。监测复制线程、实际延迟和错误，配置只读查询降级与恢复策略。

**验收**　Navicat 同时打开主、从连接，核对主从身份、只读属性和 `SHOW REPLICA STATUS`。在 MES 审核一笔写入，展示该记录复制到从库的实测延迟；再触发批次分页，由应用连接身份、请求日志证明读从。短时暂停副本只在独立演练环境执行，展示可见的降级和恢复。 [当前数据源](../workspace/idea/ems/src/main/resources/application.properties#L7) · [MySQL GTID 复制](https://dev.mysql.com/doc/refman/8.4/en/replication-gtids-howto.html) · [复制状态字段](https://dev.mysql.com/doc/refman/8.4/en/show-replica-status.html)

### T07 两个 Tomcat 与 Nginx 三种算法

部署同一镜像的 Spring Boot 内嵌 Tomcat A/B，向 Nginx 注册两个上游。核对 JWT 配置、文件访问和监听器。两实例使用独立于 Dify 的 MES Redis 共享注销状态，撤销状态无法核验时拒绝需要鉴权的请求，恢复后回归跨节点注销。将各类扫描、任务恢复、Outbox 投递固定交给一个受控 worker，或落实实测的独占机制。实现轮询、`least_conn`、`ip_hash` 三份可校验配置，可一键切换并回到默认配置。实例名通过演示期间可见的 Nginx 日志或响应信息提供。

**验收**　浏览器和多账号脚本访问同一个网址。轮询展示请求分到 A/B。最少连接数保持一路受控、只读的长请求占用，观察新请求所选节点。IP 哈希使用实际不同来源网段，从 Nginx 源地址与上游日志验证同源稳定，准备足够来源用于区分两节点。再验证跨节点注销、多用户权限和停一实例后的读服务恢复。 [Nginx 负载均衡](https://nginx.org/en/docs/http/load_balancing.html) · [现有撤销服务](../workspace/idea/ems/src/main/java/com/neuedu/ems/service/impl/sys/TokenRevocationService.java)

### T08 Neo4j 业务迁移与混合读写

新建教学 Neo4j，首批迁移 `trace_product_lot`、`trace_material_usage` 及关联工单、物料批次的最小字段。用业务 ID 定义唯一性约束和关系标识。先批量导入、计数及抽样，再由报工事件按受影响批次覆盖更新，支持重复导入、撤回或更正、失败重放和对账。MySQL 写入成功后再异步更新图，MES 在批次追溯增加明确的图查询入口，并显示同步状态；图库不可用时可继续查看原业务明细。

**验收**　在 Navicat 选一笔源记录，到 Neo4j Browser 展开产品批次、工单和投入物料批次，回到 MES 查看同一追溯图。再从业务端产生新批次，展示 MySQL、RabbitMQ 和 Neo4j 中相同编号的增量结果；重复同步后无重复节点和关系。 [现有追溯聚合](../workspace/idea/ems/src/main/java/com/neuedu/ems/service/impl/trace/TraceProductLotServiceImpl.java#L147) · [Neo4j MERGE 与约束](https://neo4j.com/docs/cypher-manual/current/clauses/merge/)

### T09 实时大屏和地图

沿用 `/#/big-screen/production` 与 `MesChart`，逐个校对产量趋势、质量、设备状态、生产排期至少 4 个有效图表。先加已审核的末工序报工事件，再接质量、设备的代表性业务事件；事件只提示受影响板块和版本，大屏通过授权 API 读取可信快照。RabbitMQ 为每个 MES 节点广播事件，两个节点各向本机 WebSocket 会话发送通知。加短时身份凭据、心跳、重连刷新、定时回补、事件合并及加载中补刷。实时统计读主库，界面显示数据更新时间和断线状态。地图优先用已核验的车间、产线、工位位置。地理位置不足时，以真实车间拓扑制作明确标注的平面示意，用真实工位状态着色。

总纲单列的 JavaFX 用极简独立桌面端覆盖。复用同一授权统计 API、账号权限和业务口径，只交付可启动的班次产量图与更新时间。若老师确认 Web 大屏即可覆盖总纲框架要求，可以省去这条桌面交付。

**验收**　两窗口打开报工审核页和大屏。在已备好当日末工序、带用料批次的报工上点击审核，DevTools 查看 WebSocket 帧，旁边的今日产量和趋势自动按已知数量变化，和原单据时间对上。录下断网恢复、另一实例连接和工位颜色变化。先以独立环境提交到画面 p95 不超过 3 秒为工程目标，依据首轮联测调整并报告实际延迟。用 JavaFX 打开同一班次的图表，对照同一接口数值和权限。 [现有大屏](../workspace/vscode/ems-forword/src/pages/big-screen/production.vue#L957) · [Nginx WebSocket 代理](https://nginx.org/en/docs/http/websocket.html)

### T10 页面与数据压缩

在 Nginx 实际入口交付 Vite 生产产物。为 HTML、JS、CSS 和适合压缩的真实 JSON 响应配置 gzip，按响应类型和大小设定条件。先记录当前产物及请求瀑布，按测量决定是否延后加载大屏图表模块。保留未压缩对照路径或使用同 URL 的 `identity` 编码请求。长连接、已压缩文件、登录与私有敏感内容使用各自策略。

**验收**　DevTools Network 禁用浏览器缓存，分别查看生产静态资源和 JSON 的 `Content-Encoding`、传输大小和资源大小。用同一响应内容对比压缩前后字节数，留存页面和接口两份记录。 [Nginx gzip 配置](https://nginx.org/en/docs/http/ngx_http_gzip_module.html)

### T11 UI 与前端组件复用

沿用桌面和大屏设计。先在工单与仓库入库单验证共用筛选、字段表单、输入校验及保存反馈，按复现问题修正空态、失败恢复和窄屏可达性。确认首页、大屏和 AI 运营监控使用同一图表组件。保留登录权限、未保存提示和现有知识图谱拖拽相关改动，使用当前工作区执行页面回归。

**验收**　两种资源页现场完成筛选、编辑和一次错误纠正，再切换首页与大屏查看共用图表行为。展示相同组件的代码引用及桌面、投影比例、窄屏实测画面。 [MesChart](../workspace/vscode/ems-forword/src/components/chart/MesChart.vue) · [资源字段组件](../workspace/vscode/ems-forword/src/components/business/ResourceField.vue)

### T12 Log4j2、运行状态与故障诊断

将 Java 实际日志后端迁到 Log4j2，核对依赖树、启动日志与打包结果，避免多个日志实现同时绑定。配置滚动日志、容器标准输出及日志字段，贯穿请求 ID、实例、单据、事件和阶段耗时。记录 MySQL 复制状态、缓存命中率、RabbitMQ 待处理量和 WebSocket 连接；需登录的管理入口仅供演练使用。日志字段排除令牌和私有内容。

**验收**　从同一 MES 报工操作查到 Nginx、Java、消费者的时间线。在独立环境暂时暂停一个消费者，从积压指标与日志确定受影响环节，再恢复消费并确认数据回补。演示正常日志、真实异常、定位和恢复四个动作。 [项目 Maven 配置](../workspace/idea/ems/pom.xml)

### T13 服务器瓶颈和优化对照

P0 保存固定教学数据、访问量、账号及查询时间窗。首选测量大屏的统计请求，现有一次完整刷新会触发 10 个 HTTP 请求，排期和质量闭环还存在从第一页数据估算的路径。先用瀑布、SQL 次数和 p95 定位耗时占比。若数据支持，将翻页列表取回后计数改为服务端按日期和状态聚合，并用超过 200 条的数据对账。若实测主要瓶颈是数据库查询，先用执行计划和资源数据定位具体 SQL，再选择索引或查询优化。

**验收**　在相同版本的部署骨架上做单项 A/B，固定入口、数据库节点数、压缩、缓存、数据量、机器、并发、预热和时长，仅切换被测优化。报告请求数、传输字节、SQL 次数、p50、p95、吞吐、错误率和 CPU/内存中与结论有关的指标。保留原始记录，图表同时给出统计结果正确性和测试范围。 [大屏数据装载](../workspace/vscode/ems-forword/src/pages/big-screen/production.vue#L739) · [现有统计服务](../workspace/idea/ems/src/main/java/com/neuedu/ems/service/impl/dashboard/DashboardServiceImpl.java#L89)

### T14 三类 Java 组件与每人两项扩展

Log4j2 复用 T12 的真实日志。选择报工追溯 Excel 使用 POI API 直接生成明细和统计工作表，用 POI 读回核对类型和公式结果，保留其他 EasyExcel 导出路径。Jackson 用于实际报工消息的 JSON 序列化与反序列化，覆盖日期及不兼容版本校验。每位组员领取至少两个有真实用途的额外组件，按代码、提交和实际输出记入清单。候选包括 Commons CSV 的性能记录导出、Commons IO 的合成文件读入、Guava 的受限刷新频率等，按分到的真实工作采用。

**验收**　老师能分别看到日志输出、现场打开且数值可与单据对上的 XLSX、同一事件的 JSON 和消费结果。逐位组员能打开自己两个扩展组件的实际入口，并解释使用位置与可观察效果。 [现有报工导出入口](../workspace/idea/ems/src/main/java/com/neuedu/ems/controller/mfg/MfgWorkReportController.java#L193) · [现有导出工具](../workspace/idea/ems/src/main/java/com/neuedu/ems/util/ExcelExportUtil.java#L74)

### T15 海报、讲解视频和展示入口

海报围绕台灯业务、架构、一个实际报工场景和两组实测图表。讲解视频录制真实操作并按 T 编号分章节，保留看得清的工具窗口和对应运行输出。答辩入口准备一页可点击索引，按 T01–T15 连接真实网址、工具窗口指引、已核验截图和视频章节。统一用同一演示数据版本和可显示的证据状态。

**验收**　离线打开可交付海报和视频，在投影比例下核对字、图和声音。索引能在 10 秒内找到抽查项。视频按录制时间、运行版本和画面标明回放来源。现有评分材料的录像回退按对应项 ×0.8 计，若本轮沿用，主方案仍需现场运行。 [现有材料和证据清单](TEACHER_REQUIREMENTS_CHECKLIST.md)

## 开发顺序与完成条件

组员人数和截止日未提供，先按四个可并行职责和相对阶段安排。日数为起步估算，同一阶段多条线并行；P0 后按可用主机和人员调整。

| 阶段 | 工作安排 | 进入下一阶段的条件 |
| --- | --- | --- |
| P0，约半天至 1 天 | 保存现有改动并以隔离分支起工。恢复 5181，重跑预检，确认两个角色可登录。冻结一套合成数据，准备当日末工序报工、用料和设备；保存 T13 基线，核实云资源、课时和演示机工具。 | 被测版本、数据、前端、后端及演练账号可定位。独立环境能从备份恢复，首轮性能数据已留存。 |
| P1，约 2–3 天，可并行 | 部署组完成 T04 骨架和 T06 主从；后端组开发 T01–T03 和 T05；界面组梳理 T09 图表和 T11 操作；验收组建立事件及请求证据格式，推进 T12 与 T14。 | 单实例跑通真实报工及缓存、RMI、SOAP、MQ 的单项证据；Navicat 能证实复制与应用数据源。 |
| P2，约 2–3 天 | 接双 Tomcat、三种 Nginx 配置和 gzip。接 Neo4j 迁移、WebSocket 广播和大屏 API，完成 JavaFX 单屏。验证同一报工事件在两个应用节点、看板和图库的结果。分别验证跨节点注销、消息重试、权限、主从延迟和故障恢复。 | 报工事务提交、消息消费、图谱同步、大屏刷新可用同一报工号串证。云端用同一版本完成可达的教学演练。 |
| P3，约 1–2 天 | 对照实测瓶颈推进 T13，完成 Java 组件逐人记录、课件项抽查、海报和视频。安排一次完整现场流程，另做一次故障恢复与回放排练。 | T01–T15 子项都有实际状态和证据。必要失败完成修复复测；云端或其他受阻项登记实际限制。 |

职责建议由部署与数据库、Java 与异步、前端与可视化、验收与材料四条线归口，人数不足时按依赖合并。每人扩展组件记录归实际作者。关键路径依次是**恢复基线 → 报工提交及事件 → 图同步与双实例推送 → 同单据联测 → 答辩录制**。基线测量在优化前完成。至少保留一次课前从可恢复快照重跑的成功记录。

## 老师现场看到的操作

建议按已有评分材料的 15 分钟演示安排，另预留 5 分钟问答。下表是课程优化专场走法，以合成演示工单的末工序报工为主线，前置库存、领料及后续入库发货按当前版本预置可复查单据。如果老师沿用原评分的四档逐级演示，改按基础功能与文档抽查、原料入库到发货库存闭环、智能体三类随机查询及手查、大屏与加分项组织现场。流程优化准备同口径前后对比，自动化可用现有「末工序报工审核 → 自动生成待检批次和成品检验单 → 质检员处理」链路现场展示。T01–T15 证据索引用于逐项抽查，时长以正式通知为准。

| 时间 | 给老师看的实际动作 | 对应证据 |
| --- | --- | --- |
| 00:00–02:00 | 登录台灯 MES，打开演示工单及库存链路，再切 Docker Desktop 和云端网址。 | 真实业务入口、两台同版 Tomcat、数据库和中间件容器状态、云端版本。T04、T11。 |
| 02:00–05:30 | 保持大屏窗口，审核末工序报工。看 RabbitMQ 发布消费、Navicat 同单主从数据、DevTools 消息帧和产量变化。再打开 MES 批次列表核对读从，切换 JavaFX 只读图。 | 报工单号、事件 ID、写主与读从的连接身份、实际复制和刷新耗时、两端图表口径。T02、T06、T09。 |
| 05:30–08:00 | 从刚生成的产品批次查 Neo4j，用同一批次查 SOAP 响应；打开班次产量演示 RMI。 | 图节点关系、WSDL 与 SOAP 请求、RMI 独立进程的请求日志。T01、T03、T08。 |
| 08:00–11:00 | 读取产品选项两次、修改产品名后再读。用预置多用户流量运行一次三策略对照，切到 Network 检查压缩。 | MISS/HIT/新值、真实上游节点分配、压缩和未压缩字节数。T05、T07、T10。 |
| 11:00–13:30 | 用报工号查 Log4j2 日志和已录的故障恢复时间线，展示性能对照、报工 Excel、JSON 与组员组件入口。 | 真实日志、诊断依据、同条件对照、组件调用和输出。T12、T13、T14。 |
| 13:30–15:00 | 打开海报、视频章节索引及现有 AI 功能入口供抽查。 | 答辩产物与逐项证据索引。T15。 |

每项证据记录日期、提交号、镜像、环境、账号角色、输入、预期结果、实际结果及证据路径，优先保留同一单据号或请求号。清单上的「通过」须同时有系统内业务动作与可核对的运行结果。截图用于定位，现场展示使用真实服务，回放仅覆盖对应历史操作。阶段 2 的人脸本人验收、资料权限隔离和 Dify 等继续按原终验材料核对。 [阶段 2 终验记录](STAGE2_FINAL_REVIEW_20261125.md)
