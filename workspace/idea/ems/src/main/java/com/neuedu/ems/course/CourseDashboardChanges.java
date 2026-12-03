package com.neuedu.ems.course;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.core.MessageProperties;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.time.Instant;
import java.util.UUID;

@Component
@ConditionalOnProperty(name = "mes.course.events.enabled", havingValue = "true")
public class CourseDashboardChanges {
    private static final Logger LOGGER = LoggerFactory.getLogger(CourseDashboardChanges.class);
    private final RabbitTemplate broker;
    private final ObjectMapper json;

    CourseDashboardChanges(RabbitTemplate broker, ObjectMapper json) {
        this.broker = broker;
        this.json = json;
    }

    public void qualityCompleted(long inspectionId) {
        afterCommit("quality", inspectionId);
    }

    public void equipmentUpdated(long equipmentId) {
        afterCommit("equipment", equipmentId);
    }

    private void afterCommit(String section, long sourceId) {
        if (TransactionSynchronizationManager.isSynchronizationActive()) {
            TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                @Override
                public void afterCommit() {
                    publish(section, sourceId);
                }
            });
        } else {
            publish(section, sourceId);
        }
    }

    private void publish(String section, long sourceId) {
        var event = new Signal(UUID.randomUUID().toString(), Instant.now());
        try {
            MessageProperties headers = new MessageProperties();
            headers.setContentType(MessageProperties.CONTENT_TYPE_JSON);
            headers.setMessageId(event.eventId());
            broker.send(CourseRabbitTopology.EXCHANGE, "dashboard." + section,
                    new Message(json.writeValueAsBytes(event), headers));
            LOGGER.info("course-dashboard section={} sourceId={} eventId={}", section, sourceId, event.eventId());
        } catch (Exception failure) {
            LOGGER.warn("course-dashboard section={} sourceId={} deferred to regular refresh", section, sourceId);
        }
    }

    record Signal(String eventId, Instant recordedAt) { }
}
