# 个人 Java 组件复用证据

以下从旧仓库 `XiaoXueQi` 的原始提交追到当前实现。署名以仓库贡献者名单和提交作者为依据，选用三类必做组件以外的实例。当前课堂可用正常业务与专项测试复查。记录说明每人的具体使用，最终个人认定以老师现场抽查为准。

| 组员 | 扩展组件 | 原始提交与实际调用 | 给老师看什么 |
| --- | --- | --- | --- |
| `han139242` | MyBatis-Plus | `5db6537` 的 `BomEditGuard` 使用 `QueryWrapper` 查 BOM 引用约束。 | BOM 被引用时保留业务约束，查看 `BomEditGuardTest` 的合法/阻断断言。 |
| `han139242` | Spring Transaction | `31f8dec` 的 `AiCommandServiceImpl` 使用 `TransactionTemplate` 包装 Agent 预览确认后的业务事务。 | 实际业务执行入口的事务边界和 `AiCommandServiceImplTest`。 |
| `AnHC-00` | MyBatis-Plus | `2874fe3` 的 `StockComponentSupplyService` 使用 `LambdaQueryWrapper` 查询可用组件供给。 | 组件供给与根工单的关系，打开已实测教学工单及原查询代码。 |
| `AnHC-00` | JUnit 5 | `e69096d` 的 `BusinessNumberServiceTest` 使用 `@Test` 校验业务短单号。 | 课堂单据编号及对应计数、日期和异常边界的测试输出。 |
| `zengjingye` | Spring MVC SSE | `7195265` 的 `AlertStreamService` 使用 `SseEmitter` 管理预警订阅。 | 从实际 SSE 连接检查 `connected` 帧，区分预警 SSE 和生产大屏 WebSocket。 |
| `zengjingye` | Mockito | `cd9db67` 的 `ComponentCapacityServiceTest` 使用 `@Mock` 和 `MockitoAnnotations` 隔离资源查询。 | 日历排程、产线及组件补货边界对应的专项回归。 |

本轮额外加入 **Apache Commons CSV**，在 JavaFX 班次产量窗导出含 UTF-8 BOM 的 CSV。可核查同一个班次的工位、时间窗、报工数、合格量和不良量。此例作为课程团队演示，个人记录使用上表已查证的提交。

涉及不同作者的原提交保存在同级 `XiaoXueQi` 仓库。当前仓库的相关文件可按表中的类名定位。运行测试时使用独立库或 Mock，不连接正式业务数据。

2026 年 12 月 1 日逐行核对了六个本地 Git 提交的作者、补丁中实际新增的组件调用，以及课程源码中保留的同一调用。六项均通过。四项位于业务源码，JUnit 5 与 Mockito 两项位于测试源码。完整提交号、原新增行和当前代码位置见[逐项核对记录](<D:/AI-MES-Course/evidence/20261201-component-git.json>)。

若老师按生产业务代码抽查，三位组员均可以展示两项运行时组件。第一位组员沿用表中两项，其余两位可选择下面的业务实例作为第二项。

| 组员 | 组件与原始提交 | 课堂查看的业务行为 |
| --- | --- | --- |
| AnHC-00 | Spring JDBC，`2874fe3` | [组件供给服务](../workspace/idea/ems/src/main/java/com/neuedu/ems/service/mfg/StockComponentSupplyService.java)通过 `JdbcTemplate.queryForObject` 读取已锁定库存，调用 `jdbc.update` 更新工单物料的预留数量。 |
| zengjingye | MyBatis-Plus，`cd9db67` | [组件产能服务](../workspace/idea/ems/src/main/java/com/neuedu/ems/service/mfg/ComponentCapacityService.java)通过 `LambdaQueryWrapper<ProcessRouteItem>` 筛选工艺路线的工序，参与补货排程的产能测算。 |
