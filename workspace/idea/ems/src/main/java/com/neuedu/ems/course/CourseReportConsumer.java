package com.neuedu.ems.course;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.AmqpRejectAndDontRequeueException;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Transactional;

import java.io.IOException;
import java.util.Objects;

@Component
@ConditionalOnProperty(name = "mes.course.events.worker", havingValue = "true")
class CourseReportConsumer {
    private static final Logger LOGGER = LoggerFactory.getLogger(CourseReportConsumer.class);
    private final JdbcTemplate jdbc;
    private final ObjectMapper json;

    CourseReportConsumer(JdbcTemplate jdbc, ObjectMapper json) {
        this.jdbc = jdbc;
        this.json = json;
    }

    @RabbitListener(queues = CourseRabbitTopology.REPORTS_QUEUE)
    @Transactional
    public void recordNotification(Message message) {
        CourseReportEvent event = read(message);
        jdbc.update("""
                INSERT INTO course_report_notice(event_id, report_id, processed_at)
                VALUES (?, ?, CURRENT_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE event_id=event_id
                """, event.eventId(), event.reportId());
        LOGGER.info("course-mq state=processed eventId={} reportId={}", event.eventId(), event.reportId());
    }

    private CourseReportEvent read(Message message) {
        try {
            var event = json.readValue(message.getBody(), CourseReportEvent.class);
            if (event.version() != CourseReportEvent.CURRENT_VERSION || event.reportId() <= 0
                    || event.auditedAt() == null || event.eventId() == null
                    || !Objects.equals(event.eventId(), message.getMessageProperties().getMessageId())) {
                throw new AmqpRejectAndDontRequeueException("Invalid or unsupported course report event");
            }
            return event;
        } catch (IOException error) {
            throw new AmqpRejectAndDontRequeueException("Invalid report event JSON", error);
        }
    }
}
