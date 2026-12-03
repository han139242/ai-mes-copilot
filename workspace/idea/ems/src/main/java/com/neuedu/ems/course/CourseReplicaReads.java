package com.neuedu.ems.course;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.dao.DataAccessException;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.TransactionException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.function.Supplier;

@Component
public class CourseReplicaReads {
    private static final Logger LOGGER = LoggerFactory.getLogger(CourseReplicaReads.class);

    private final ObjectProvider<CourseDataSource> dataSource;
    private final ObjectProvider<PlatformTransactionManager> transactions;
    private final JdbcTemplate jdbc;
    private final boolean projection;
    private final String sourceUuid;
    private final int expectedServerId;

    public CourseReplicaReads(ObjectProvider<CourseDataSource> dataSource,
                              ObjectProvider<PlatformTransactionManager> transactions,
                              JdbcTemplate jdbc,
                              @Value("${mes.course.replica.mode:native}") String mode,
                              @Value("${mes.course.replica.source-uuid:}") String sourceUuid,
                              @Value("${mes.course.replica.expected-server-id:0}") int expectedServerId) {
        this.dataSource = dataSource;
        this.transactions = transactions;
        this.jdbc = jdbc;
        if (!mode.equals("native") && !mode.equals("projection")) {
            throw new IllegalArgumentException("Unknown replica verification mode");
        }
        this.projection = mode.equals("projection");
        this.sourceUuid = sourceUuid;
        int configuredId = this.projection && expectedServerId == 0 ? 349 : expectedServerId;
        if (this.projection && (sourceUuid.isBlank() || configuredId <= 1)) {
            throw new IllegalArgumentException("Projection requires a source UUID and a distinct positive read server ID");
        }
        if (!this.projection && (sourceUuid.isBlank() != (expectedServerId == 0) || expectedServerId < 0)) {
            throw new IllegalArgumentException("Native verification requires both the source UUID and expected read server ID");
        }
        this.expectedServerId = configuredId;
    }

    public <T> T readPage(String action, boolean consistentRead, Supplier<T> query) {
        CourseDataSource router = dataSource.getIfAvailable();
        if (router == null || !router.canRouteRead()) {
            return query.get();
        }

        TransactionTemplate readTransaction = new TransactionTemplate(transactions.getObject());
        readTransaction.setReadOnly(true);
        readTransaction.setTimeout(5);
        if (consistentRead) {
            return readPrimary(action, "primary", readTransaction, query);
        }
        try {
            var read = router.onReplica(() -> readTransaction.execute(status -> {
                Integer serverId = verifiedReplicaId();
                if (serverId == null) {
                    throw new DataAccessResourceFailureException("MySQL replica is not ready");
                }
                T result = query.get();
                return new ReplicaResult<>(serverId, result);
            }));
            CourseRequestFilter.recordReadRoute("replica", read.serverId());
            LOGGER.info("course-db action={} route=replica serverId={}", action, read.serverId());
            return read.value();
        } catch (DataAccessException | TransactionException failure) {
            LOGGER.warn("course-db action={} route=primary fallback={}", action, failure.getClass().getSimpleName());
            return readPrimary(action, "primary-fallback", readTransaction, query);
        }
    }

    private Integer verifiedReplicaId() {
        try {
            if (projection) {
                return jdbc.query("""
                        SELECT @@server_id FROM course_replica_watermark
                         WHERE id=1 AND source_uuid=? AND source_schema=DATABASE()
                           AND @@read_only=1 AND @@server_id=?
                           AND checked_at BETWEEN UTC_TIMESTAMP(6) - INTERVAL 15 SECOND AND UTC_TIMESTAMP(6)
                        """, result -> result.next() ? result.getInt(1) : null, sourceUuid, expectedServerId);
            }
            if (!sourceUuid.isBlank()) {
                return jdbc.query("""
                        SELECT @@server_id
                          FROM performance_schema.replication_connection_status c
                          JOIN performance_schema.replication_applier_status a USING (channel_name)
                          JOIN performance_schema.replication_connection_configuration cfg USING (channel_name)
                         WHERE c.channel_name = '' AND c.service_state='ON' AND a.service_state='ON'
                           AND c.source_uuid=? AND @@server_id=? AND @@GLOBAL.gtid_mode='ON'
                           AND cfg.auto_position=1 AND @@read_only=1 AND @@super_read_only=1
                           AND c.last_error_number=0
                           AND NOT EXISTS (SELECT 1 FROM performance_schema.replication_applier_status_by_worker w
                                            WHERE w.channel_name=c.channel_name AND w.last_error_number<>0)
                        """, result -> result.next() ? result.getInt(1) : null, sourceUuid, expectedServerId);
            }
            return jdbc.query("""
                    SELECT @@server_id
                      FROM performance_schema.replication_connection_status c
                      JOIN performance_schema.replication_applier_status a USING (channel_name)
                     WHERE c.channel_name = '' AND c.service_state = 'ON' AND a.service_state = 'ON'
                       AND @@read_only AND @@super_read_only
                    """, result -> result.next() ? result.getInt(1) : null);
        } catch (DataAccessException failure) {
            throw new DataAccessResourceFailureException("Could not verify replica readiness", failure);
        }
    }

    private <T> T readPrimary(String action, String route, TransactionTemplate readTransaction, Supplier<T> query) {
        var read = readTransaction.execute(status ->
                new ReplicaResult<>(jdbc.queryForObject("SELECT @@server_id", Integer.class), query.get()));
        CourseRequestFilter.recordReadRoute(route, read.serverId());
        LOGGER.info("course-db action={} route={} serverId={}", action, route, read.serverId());
        return read.value();
    }

    private record ReplicaResult<T>(int serverId, T value) {}
}
