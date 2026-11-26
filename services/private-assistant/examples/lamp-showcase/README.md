# 台灯知识演示资料

本目录提供10份相互关联的合成教学资料。所有编号、配置、步骤与关系均为演示设计，不是国家、行业或企业正式标准，不用于真实生产、检验或维修。

## 这套资料展示什么

- L100与L200有不同物料、工序、检验规范和工位，不能相互套用。
- L100可沿`DRV-07 → PROC-DIM → QC-DIM-01 → RIG-21`核对装配和检验依据。
- FLICKER-31与ERR-CH-02分别对应两个型号的异常追溯。
- ECO-L100-02明确为未批准候选变更；DRV-08不能被回答为当前生效配置。
- 资料没有提供实时库存或色温误差限值。前者应转原MES查询，后者应说明缺少依据。

每份文件对应一个主题：产品、物料表、装配、检验、故障、设备、仓储、变更、岗位和交接。Markdown为公开可审阅源稿；构建工具可输出6份MD、1份XLSX、1份DOCX、1份PDF和1份TXT。

## 构建与验收

在仓库根目录，用已有的Python文档环境运行`services/private-assistant/scripts/build_showcase.py --output <新空目录>`。需要python-docx和reportlab，以及`--font`指定的现有中文TrueType字体；不提供表格运行时则BOM保留Markdown。五格式版另提供`--node <Node路径> --packages <包含@oai/artifact-tool的node_modules路径>`。工具拒绝覆盖非空输出目录，生成manifest记录源稿和实际文件SHA-256。

使用独立私有服务环境运行：

```powershell
. .\scripts\load-stage2-environment.ps1 -NoCloud
$env:PYTHONPATH=(Join-Path (Get-Location) 'services\private-assistant')
& 'D:\AI-MES-Stage2\.venv\Scripts\python.exe' .\services\private-assistant\scripts\verify_showcase.py --bundle '<构建输出目录>' --output '<本轮证据目录>'
```

验证器只创建独立合成用户，使用本地真实向量，检查10份文件逐字节下载、24个问题的关键事实/出处、来源逐项回读及另一用户的访问隔离；它不代表生成准确率。题目及预期位于[questions.json](questions.json)。

真实建图/生成须明确授权。`activate_showcase.py`只支持预置`lamp_quality`演示账号，须先经MES登录和私有知识权限检查，且目标库必须为空或仅包含本套完全相同的文件。必须显式传`--allow-model`；2026-11-10起按维护者要求，`--max-new-calls`默认0表示不设本地次数上限，正整数可选，不再固定最多20次。每个上传任务在提交前签名绑定完整来源清单和调用策略，后台接手仍验证；部分导入不外发。旧的有限授权任务不被重跑扩大。原持久调用记录保留，仍受模型平台的余额、限流和资料处理同意约束；不支持替换其他原件、清空文件、修改本人模板或绕过MES权限。

## 在隔离管理员账号发布图谱

[管理员演练导入脚本](../../scripts/activate_showcase_admin.py)适用于 Windows 阶段 2 独立环境。使用前确认以下条件。 [部署说明](../../README.md)

- 前端代理为 `http://127.0.0.1:5181`，私有数据目录为 `D:\AI-MES-Stage2\data`，专用 PostgreSQL 为 `127.0.0.1:55432`。脚本通过 MES 登录验证演练管理员 `admin`（用户 ID 1），请使用此实例的演练口令。
- 管理员资料库已保留两份准确的 v1 合成原件。将 [01-product.md](../lamp-demo/01-product.md) 和 [02-inspection.md](../lamp-demo/02-inspection.md) 分别按原字节复制为 `合成示例-01-product.md`、`合成示例-02-inspection.md` 后上传。已有文件时先核对名称、版本与内容。脚本允许库中有同一构建包的既有文件，遇到其他文件、重名或哈希不同时会停止。
- 模型已配置，且管理员已在资料偏好里同意模型处理并开启自动建图。将 `--bundle` 指向构建输出根目录，该目录应含 `manifest.json` 和 `上传这10份` 子目录。脚本会核对十份合成资料的哈希。

在仓库根目录运行以下预检。管理员口令仅在运行期间由进程环境提供。脚本要求显式传 `--allow-model` 和正整数 `--max-new-calls`，预检只核验环境及资料，不上传或发起模型调用。

```powershell
. .\scripts\load-stage2-environment.ps1
$env:PYTHONPATH = Join-Path (Get-Location) 'services\private-assistant'
$python = 'D:\AI-MES-Stage2\.venv\Scripts\python.exe'
$bundle = Read-Host '输入合成资料构建输出根目录'
$report = Join-Path 'D:\AI-MES-Stage2\evidence' ('showcase-admin-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
$limit = [int](Read-Host '输入本轮获准的新增模型调用上限')
$check = @('--check-only')
$password = Read-Host '输入隔离演练的管理员口令' -AsSecureString
$env:MES_GATEWAY_TEST_PASSWORD = [pscredential]::new('admin', $password).GetNetworkCredential().Password
try {
    & $python .\services\private-assistant\scripts\activate_showcase_admin.py --bundle $bundle --output $report --allow-model --max-new-calls $limit @check
    if ($LASTEXITCODE -ne 0) { throw '管理员演练核验失败' }
} finally {
    Remove-Item Env:MES_GATEWAY_TEST_PASSWORD -ErrorAction SilentlyContinue
    $password.Dispose()
}
```

预检通过且已授权本轮调用后，将 `$check` 改为 `@()` 再运行。同一构建包可重跑，脚本只补缺失资料，保留原件和历史。核验报告写入指定目录的 `live-results.json`，可检查 `graphReady`、`sourceVersionsVerifiedInGraph`、`nodes`、`edges` 和 `newModelCalls`。本机管理员使用两份原样例及十份合成资料实测读取 **39 个实体、82 条关系**。新环境的数量以实际报告为准。 [课堂验收记录](../../../../docs/STAGE2_FINAL_REVIEW_20261125.md)

## 推荐展示顺序

1. 登录已按上节准备的管理员演练账号，在 AI 工作台打开「资料库」展示合成资料及格式。预置质检员演练账号也可按前述激活脚本使用自己的资料库。
2. 提问“L100当前生效的驱动板是什么”，打开引用，核对文件、版本与原文位置。
3. 选择融合，提问“L100的驱动板、装配工序和检验规范怎样关联”，查看多个原文来源和实际关系线索。
4. 从 AI 工作台打开「知识图谱 → 产品全景」，在图中定位 L100，点选节点或连线查看原文。展开直接关联后，用「收起上一步」回到原范围。切换「变更研判」核对 ECO-L100-02。
5. 提问“ECO-L100-02批准了吗，现在能换DRV-08吗”，核对“未批准”和“当前DRV-07”两个条件。
6. 提问“L100的色温误差合格限值是多少”，核对系统没有补造阈值；查询实时库存应转原业务助手。
7. 用单独临时文件演示上传、更新、下载和删除，不覆盖这套基线。切换账号，核对目录与历史隔离。

建图预先完成，现场只演示一份小文件的处理。资料更新或删除后先看任务状态，未就绪时明确区分候选和已发布版本。已有答复可以回看，但回放不能冒充现场新生成；模型、网络不可用时保留本地原文检索演示。
