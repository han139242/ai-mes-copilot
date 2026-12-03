param(
    [Parameter(Mandatory=$true)][ValidateSet('app-a','app-b','worker')][string]$Node,
    [Parameter(Mandatory=$true)][string]$RuntimeDirectory
)
$ErrorActionPreference = 'Stop'
$secretsPath = Join-Path $RuntimeDirectory 'operations\.env'
if (-not (Test-Path -LiteralPath $secretsPath -PathType Leaf)) { throw 'Stage2 operations credentials are missing.' }
$values = @{}
foreach ($line in [IO.File]::ReadAllLines($secretsPath)) {
    if ($line -match '^\s*(OPS_[A-Z0-9_]+)\s*=(.*)$') {
        $key = $Matches[1]
        $value = $Matches[2].Trim()
        if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or
                                      ($value.StartsWith("'") -and $value.EndsWith("'")))) {
            $value = $value.Substring(1, $value.Length - 2)
        }
        $values[$key] = $value
    }
}
foreach ($key in 'OPS_RABBIT_PASSWORD','OPS_NEO4J_PASSWORD','OPS_RPC_SECRET','OPS_JWT_SECRET') {
    if (-not $values[$key]) { throw ("Missing Stage2 operations setting " + $key) }
}
if ([Text.Encoding]::UTF8.GetByteCount($values['OPS_JWT_SECRET']) -lt 32) {
    throw 'Stage2 operations JWT key must be at least 32 bytes.'
}
$env:JWT_SECRET = $values['OPS_JWT_SECRET']
$isWorker = $Node -eq 'worker'
$port = @{ 'app-a' = 8189; 'app-b' = 8190; 'worker' = 8191 }[$Node]
$env:SERVER_PORT = [string]$port
$env:SERVER_FORWARD_HEADERS_STRATEGY = 'framework'
$env:MES_COURSE_INSTANCE = $Node
$env:LOGGING_CONFIG = 'classpath:course-log4j2.xml'
$env:COURSE_LOG_DIR = Join-Path $RuntimeDirectory 'logs\operations'
$env:SPRING_DATA_REDIS_HOST = '127.0.0.1'
$env:SPRING_DATA_REDIS_PORT = '56395'
$env:MES_COURSE_AUTH_REQUIRE_SHARED_REVOCATION = 'true'
$env:MES_COURSE_CACHE_ENABLED = 'true'
$env:MES_COURSE_CACHE_HOST = '127.0.0.1'
$env:MES_COURSE_CACHE_PORT = '51212'
$env:MES_COURSE_RPC_ENABLED = 'true'
$env:MES_COURSE_RPC_SECRET = $values['OPS_RPC_SECRET']
$env:MES_COURSE_RPC_SERVER = $isWorker.ToString().ToLowerInvariant()
$env:MES_COURSE_RMI_HOST = '127.0.0.1'
$env:MES_COURSE_RMI_BIND_ADDRESS = '127.0.0.1'
$env:MES_COURSE_RMI_REGISTRY_PORT = '11099'
$env:MES_COURSE_RMI_SERVICE_PORT = '11100'
$env:MES_COURSE_SOAP_URL = 'http://127.0.0.1:8191/course-soap/'
$env:MES_COURSE_EXPORT_ENABLED = 'true'
$env:MES_COURSE_GRAPH_ENABLED = 'true'
$env:MES_COURSE_GRAPH_URL = 'http://127.0.0.1:58474'
$env:MES_COURSE_GRAPH_PASSWORD = $values['OPS_NEO4J_PASSWORD']
$env:MES_COURSE_GRAPH_SYNC = $isWorker.ToString().ToLowerInvariant()
$env:MES_COURSE_EVENTS_ENABLED = 'true'
$env:MES_COURSE_EVENTS_WORKER = $isWorker.ToString().ToLowerInvariant()
$env:MES_COURSE_LIVE_ENABLED = (-not $isWorker).ToString().ToLowerInvariant()
$env:SPRING_RABBITMQ_HOST = '127.0.0.1'
$env:SPRING_RABBITMQ_PORT = '55672'
$env:SPRING_RABBITMQ_USERNAME = 'stage2_ops'
$env:SPRING_RABBITMQ_PASSWORD = $values['OPS_RABBIT_PASSWORD']
$env:SPRING_RABBITMQ_PUBLISHER_CONFIRM_TYPE = 'correlated'
$env:SPRING_RABBITMQ_PUBLISHER_RETURNS = 'true'
$env:SPRING_RABBITMQ_TEMPLATE_MANDATORY = 'true'
$env:SPRING_RABBITMQ_CONNECTION_TIMEOUT = '2s'
$env:SPRING_RABBITMQ_LISTENER_SIMPLE_DEFAULT_REQUEUE_REJECTED = 'false'
$env:SPRING_RABBITMQ_LISTENER_SIMPLE_RETRY_ENABLED = 'true'
$env:SPRING_RABBITMQ_LISTENER_SIMPLE_RETRY_MAX_ATTEMPTS = '3'
$env:MES_COURSE_REPLICA_ENABLED = 'false'
if (-not $isWorker -and $values['OPS_REPLICA_ENABLED'] -eq 'true') {
    . (Join-Path $PSScriptRoot 'load-stage2-projection.ps1') -RuntimeDirectory $RuntimeDirectory
}
# The original 8089 service runs the original scheduled scans. These nodes own only the new event and graph jobs.
foreach ($key in 'MES_NOTIFICATION_SCHEDULING_ENABLED','MES_ALERT_SCHEDULING_ENABLED','MES_ANOMALY_SCHEDULING_ENABLED','MES_AUTOMATION_SCHEDULING_ENABLED','MES_TASK_SCHEDULING_ENABLED') {
    [Environment]::SetEnvironmentVariable($key, 'false', 'Process')
}
$env:DB_POOL_MIN_IDLE = '0'
$env:DB_POOL_MAX_SIZE = '5'
