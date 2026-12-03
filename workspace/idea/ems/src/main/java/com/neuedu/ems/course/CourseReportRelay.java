package com.neuedu.ems.course;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.core.MessageDeliveryMode;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.rabbit.connection.CorrelationData;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.TimeUnit;

@Component
@ConditionalOnProperty(name = "mes.course.events.worker", havingValue = "true")
class CourseReportRelay {
    private static final Logger LOGGER = LoggerFactory.getLogger(CourseReportRelay.class);
    private static final int[] RETRY_DELAYS_SECONDS = {10, 20, 40, 80, 160, 300};
    private final JdbcTemplate jdbc;
    private final RabbitTemplate rabbit;

    CourseReportRelay(JdbcTemplate jdbc, RabbitTemplate rabbit) {
        this.jdbc = jdbc;
        this.rabbit = rabbit;
    }

    @Scheduled(fixedDelayString = "${mes.course.events.relay-interval-ms:1000}")
    void publishDueReports() {
        List<Pending> rows = jdbc.query("""
                SELECT event_id, report_id, payload, attempts
                  FROM course_report_outbox
                 WHERE state IN ('PENDING','SENDING','FAILED') AND due_at <= CURRENT_TIMESTAMP(3)
                 ORDER BY due_at, event_id LIMIT 20
                """, (row, index) -> new Pending(row.getString(1), row.getLong(2), row.getString(3), row.getInt(4)));
        for (Pending row : rows) {
            if (Thread.currentThread().isInterrupted()) {
                return;
            }
            String lease = UUID.randomUUID().toString();
            int claimed = jdbc.update("""
                    UPDATE course_report_outbox
                       SET state='SENDING', due_at=TIMESTAMPADD(SECOND,30,CURRENT_TIMESTAMP(3)),
                           lease_id=?, attempts=attempts+1
                     WHERE event_id=? AND state IN ('PENDING','SENDING','FAILED') AND due_at <= CURRENT_TIMESTAMP(3)
                    """, lease, row.id());
            if (claimed == 1) {
                publish(row, lease);
            }
        }
    }

    private void publish(Pending row, String lease) {
        try {
            CorrelationData correlation = new CorrelationData(lease);
            MessageProperties properties = new MessageProperties();
            properties.setContentType(MessageProperties.CONTENT_TYPE_JSON);
            properties.setContentEncoding(StandardCharsets.UTF_8.name());
            properties.setMessageId(row.id());
            properties.setDeliveryMode(MessageDeliveryMode.PERSISTENT);
            rabbit.send(CourseRabbitTopology.EXCHANGE, CourseRabbitTopology.APPROVED,
                    new org.springframework.amqp.core.Message(row.payload().getBytes(StandardCharsets.UTF_8), properties),
                    correlation);
            var confirmation = correlation.getFuture().get(4, TimeUnit.SECONDS);
            if (!confirmation.isAck() || correlation.getReturned() != null) {
                throw new IllegalStateException("RabbitMQ did not confirm routing");
            }
            int updated = jdbc.update("""
                    UPDATE course_report_outbox SET state='SENT', published_at=CURRENT_TIMESTAMP(3), lease_id=NULL
                     WHERE event_id=? AND lease_id=?
                    """, row.id(), lease);
            if (updated == 1) {
                LOGGER.info("course-mq state=published eventId={} reportId={}", row.id(), row.reportId());
            }
        } catch (InterruptedException interrupt) {
            Thread.currentThread().interrupt();
        } catch (Exception failure) {
            int delaySeconds = RETRY_DELAYS_SECONDS[Math.clamp(row.attempts(), 0, RETRY_DELAYS_SECONDS.length - 1)];
            int updated = jdbc.update("""
                    UPDATE course_report_outbox
                       SET state='PENDING', due_at=TIMESTAMPADD(SECOND,?,CURRENT_TIMESTAMP(3)), lease_id=NULL
                     WHERE event_id=? AND lease_id=?
                    """, delaySeconds, row.id(), lease);
            if (updated == 1) {
                LOGGER.warn("course-mq state=PENDING eventId={} attempts={} retryInSeconds={} error={}",
                        row.id(), row.attempts() + 1, delaySeconds, failure.getClass().getSimpleName());
            }
        }
    }

    private record Pending(String id, long reportId, String payload, int attempts) { }
}
