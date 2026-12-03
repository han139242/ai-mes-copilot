package com.neuedu.ems.course;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;

@Component
@ConditionalOnProperty(name = "mes.course.graph.sync", havingValue = "true")
class CourseGraphProjection {
    private static final Logger LOGGER = LoggerFactory.getLogger(CourseGraphProjection.class);
    private static final int BATCH = 24;
    private final JdbcTemplate jdbc;
    private final CourseGraphStore graph;
    private final CourseTraceSource source;
    private final ObjectMapper json;
    private long cursor;
    private boolean initialized;

    CourseGraphProjection(JdbcTemplate jdbc, CourseGraphStore graph, CourseTraceSource source, ObjectMapper json) {
        this.jdbc = jdbc;
        this.graph = graph;
        this.source = source;
        this.json = json;
    }

    @RabbitListener(queues = CourseRabbitTopology.GRAPH_QUEUE)
    public synchronized void onApproval(byte[] body) throws IOException {
        var report = json.readValue(body, CourseReportEvent.class);
        if (report.version() != CourseReportEvent.CURRENT_VERSION || report.reportId() <= 0) {
            throw new org.springframework.amqp.AmqpRejectAndDontRequeueException("Unsupported report event");
        }
        initializeSchema();
        for (Long lot : jdbc.queryForList("""
                SELECT product_lot_id FROM trace_product_lot WHERE source_report_id=? AND deleted_flag=0
                """, Long.class, report.reportId())) {
            sync(lot, report.eventId());
        }
    }

    @Scheduled(initialDelay = 1500, fixedDelay = 12000)
    synchronized void reconcile() {
        try {
            initializeSchema();
            var lots = jdbc.queryForList("""
                    SELECT product_lot_id FROM trace_product_lot
                     WHERE product_lot_id > ? ORDER BY product_lot_id LIMIT ?
                    """, Long.class, cursor, BATCH);
            for (long id : lots) {
                sync(id, "reconcile");
                cursor = id;
            }
            if (lots.size() < BATCH) {
                cursor = 0;
            }
        } catch (Exception failure) {
            LOGGER.warn("course-graph reconciliation deferred: {}", failure.getMessage());
        }
    }

    private void initializeSchema() {
        if (!initialized) {
            graph.ensureConstraints();
            initialized = true;
        }
    }

    private void sync(long id, String trigger) throws IOException {
        var lot = source.byId(id);
        if (lot == null) {
            graph.removeLot(id);
            return;
        }
        String fingerprint = fingerprint(json.writeValueAsBytes(lot));
        if (!fingerprint.equals(graph.fingerprint(id))) {
            graph.project(lot, fingerprint);
            LOGGER.info("course-graph synced lot={} materials={} trigger={}", lot.lotNo(), lot.materials().size(), trigger);
        }
    }

    private static String fingerprint(byte[] body) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(body));
        } catch (NoSuchAlgorithmException failure) {
            throw new IllegalStateException("SHA-256 unavailable", failure);
        }
    }
}
