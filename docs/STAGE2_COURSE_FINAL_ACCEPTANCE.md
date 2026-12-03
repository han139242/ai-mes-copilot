# 5181 实训收口验收

课堂从 [台灯 MES](http://127.0.0.1:5181/) 进入。最新实测记录集中在本机 `D:/AI-MES-Stage2/evidence/20261203-course-finish/`，此前的独立课程实例和 12 月 2 日实测按各自时间归档。

## 当前发布核对

正式入口 `5181` 已运行生产静态资源、同版双 Tomcat 和独立 worker，`5443` 为本机 HTTPS 入口。三方核对覆盖 118 张原业务表。停写期间合并旧库独有的 111 条记录，复验确认保留了新库的备场记录，冲突与未合并旧记录均为 0。原 MySQL `3307` 仍保存在本机。生产写入切换到 GTID 主库 `3357`，原 PostgreSQL `55432` 继续服务私有助手。

发布记录位于 `5181-confirmed-release.json`，逐表迁移留痕位于 `5181-transactional-cutover.json`。候选证据仍按原入口标注，正式复验以 `5181` 记录为准。

| 核对项 | 本轮实测 | 定位 |
| --- | --- | --- |
| 前端与运行环境 | 前端全量 314 项通过，本轮目标文件 ESLint 零错误。Vite 构建产物由 Nginx 提供，开发资源路径返回 404。双 Tomcat 与 worker 使用同一镜像。 | `candidate-final-smoke.json` 和 `D:/AI-MES-Stage2/validation/visual-20261202/` |
| 原生读写分离 | 3357 为 MySQL 主库 351，3358 为只读从库 352，I/O 和 SQL 线程均运行，延迟 0 秒。工单、入库、批次的普通分页在正式入口实测走 352 → 351 → 352，强一致读取走 351。 | `5181-native-fallback.json` 和 `D:/AI-MES-Stage2/evidence/stage2-native-candidate-20261203.json` |
| 应用负载均衡 | 轮询命中 A/B。持有一条 A 节点 WebSocket 后的短请求由 B 节点承接。三种 Docker 来源分别走各自稳定的 IP 哈希节点。 | `5418-native-load-balancing.json` |
| 班次与组件复用 | JavaFX 界面、CSV、RMI 接口和 MySQL 直接查询，均返回 12 月 3 日 08:00–12:00 上午班、工位 WS-FG-01 的 3 笔、合格 30 件、不良 0 件。 | `20261203-091042029-5181-javafx/` |
| 压缩与加密 | 5443 HTTPS 通过证书链和主机名校验，使用原账号连接 WSS。静态 JS、CSS 和业务 JSON 解压后与原内容逐字节一致。 | `5181-production-wss.json`、`5181-final/stage2-operations.json` |
| 质量闭环聚合 | 正式 5181 使用 293 条有效样本，日期窗内由旧分页的 199 条修正为 279 条。60 次一组，p50 为 23.23 → 17.68 ms，p95 为 37.94 → 27.34 ms，未压缩响应中位数为 72,837 → 95 字节。每次由 2 条 SQL 和 201 行降为 1 条 SQL 和 1 行，临时样本已清理。 | `5181-final/t13-quality.json` |
| 私有助手和 Dify | 隔离环境离线跑完 158 项测试。原私有库只读核对为 12 份资料、73 条向量、1 个人脸模板、1 份 AGE 图谱。正式 5181 实点两条规则分支均为 0 Token，候选故障演练验证可查看上次回执及重试。 | `private-original-aggregates.json`、`python-private-integration-models.log`，及前端 `final/dify-film/formal-dify-receipts.json` |
| 课程业务样本 | L200 基准批次 `C569-LP-20261203-004` 已终检入库，合格 10 件。同一工单有 7 批用料，网页展示 3 批自制、4 批外购。录制报工 `C569-WR-20261203-018` 经正式网页审核，1.289 秒内大屏从 100 更新到 110，趋势当天柱同步更新。新批次 `C569-LP-20261203-011` 已生成，待终检。教师预留单 `C569-WR-20261203-027` 仍待审。 | `approval-5181-complete.json`、`approval-5181-complete.soap.xml`、`5181-proof-correlated.log` |

后端全量 Maven 打包通过，1205 通过、1 项历史 C3 追溯夹具条件未满足而跳过。12 月 3 日的 L200 追溯已另在正式入口按其真实批次验证。

正式浏览器已用 `1920×1080`、`1440×900`、`1280×720` 和 `390×844` 复拍七组页面。旧知识库地址自动转到当前页面。实测的 109 个路由模块均能加载，最终的浏览器资源和控制台检查均为零错误。

[离线答辩总览](<D:/AI-MES-Stage2/deliverables/20261203-5181-course-final/index.html>) · [正式交付 ZIP](<D:/AI-MES-Stage2/deliverables/20261203-5181-course-final.zip>)

## 复验命令

正式入口发布指针就位后，在仓库根目录运行以下命令。备场只接受已校验的 Stage 2 GTID 主库，在写演练单据前完成本地备份。保留给课堂的待审单独立于审核验证样本。

```powershell
pwsh -NoProfile -File scripts/start-stage2.ps1 -NoCloud -Open
pwsh -NoProfile -File scripts/prepare-stage2-course.ps1 -Scenario all -Apply
pwsh -NoProfile -File scripts/verify-stage2-course.ps1 -Check operations -RequireMaterials -EvidenceDirectory 'D:/AI-MES-Stage2/evidence/classroom-runtime'
```

质量闭环性能采样使用标记明确的临时数据。当前脚本要求没有活动的不合格单，适用于隔离验证库或满足该条件的本地课设运行环境。

```powershell
pwsh -NoProfile -File scripts/verify-stage2-course.ps1 -Check quality -EvidenceDirectory 'D:/AI-MES-Stage2/evidence/classroom-runtime'
```

公网云主机、新版 CodeArts 扫描权限、真人刷脸和答辩当天人员操作由相应环境与本人提供。Linux 配置与部署步骤见 [Linux 部署文档](../services/stage2-operations/production/linux/README.md)。
