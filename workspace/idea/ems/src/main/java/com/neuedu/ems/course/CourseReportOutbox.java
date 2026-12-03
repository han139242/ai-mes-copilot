package com.neuedu.ems.course;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.Instant;
import java.util.UUID;

@Component
@ConditionalOnProperty(name = "mes.course.events.enabled", havingValue = "true")
public class CourseReportOutbox {
    private static final Logger LOGGER = LoggerFactory.getLogger(CourseReportOutbox.class);
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;

    CourseReportOutbox(JdbcTemplate jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    public void recordApproval(long reportId, String reportNo, long workOrderId) {
        if (!TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new IllegalStateException("Report and outbox must commit together");
        }
        var event = new CourseReportEvent(CourseReportEvent.CURRENT_VERSION, UUID.randomUUID().toString(),
                reportId, reportNo, workOrderId, Instant.now());
        try {
            jdbc.update("""
                    INSERT INTO course_report_outbox(event_id, report_id, payload, due_at)
                    VALUES (?, ?, ?, CURRENT_TIMESTAMP(3))
                    """, event.eventId(), event.reportId(), json.writeValueAsString(event));
            LOGGER.info("course-db action=report-approval route=primary serverId={} reportId={} eventId={}",
                    jdbc.queryForObject("SELECT @@server_id", Integer.class), event.reportId(), event.eventId());
        } catch (JsonProcessingException error) {
            throw new IllegalStateException("Cannot serialize the report event", error);
        }
    }
}
