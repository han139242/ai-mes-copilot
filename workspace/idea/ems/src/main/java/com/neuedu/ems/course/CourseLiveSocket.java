package com.neuedu.ems.course;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.rabbit.annotation.RabbitListener;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;
import org.springframework.web.socket.CloseStatus;
import org.springframework.web.socket.PingMessage;
import org.springframework.web.socket.TextMessage;
import org.springframework.web.socket.WebSocketMessage;
import org.springframework.web.socket.WebSocketSession;
import org.springframework.web.socket.handler.ConcurrentWebSocketSessionDecorator;
import org.springframework.web.socket.handler.TextWebSocketHandler;

import java.io.IOException;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

@Component
@ConditionalOnProperty(name = "mes.course.live.enabled", havingValue = "true")
class CourseLiveSocket extends TextWebSocketHandler {
    static final String TOKEN = "course.live.token";
    private static final Logger LOGGER = LoggerFactory.getLogger(CourseLiveSocket.class);
    private final Map<String, WebSocketSession> clients = new ConcurrentHashMap<>();
    private final CourseLiveTickets tickets;
    private final ObjectMapper json;
    private final String instance;

    CourseLiveSocket(CourseLiveTickets tickets, ObjectMapper json,
                     @Value("${mes.course.instance:mes}") String instance) {
        this.tickets = tickets;
        this.json = json;
        this.instance = instance;
    }

    @Override
    public void afterConnectionEstablished(WebSocketSession session) throws IOException {
        var connection = new ConcurrentWebSocketSessionDecorator(session, 2000, 16384);
        clients.put(session.getId(), connection);
        send(connection, new TextMessage(json.writeValueAsString(Map.of(
                "type", "connected", "instance", instance))));
    }

    @Override
    protected void handleTextMessage(WebSocketSession session, TextMessage message) {
        close(session, CloseStatus.POLICY_VIOLATION);
    }

    @Override
    public void handleTransportError(WebSocketSession session, Throwable failure) {
        close(session, CloseStatus.SERVER_ERROR);
    }

    @Override
    public void afterConnectionClosed(WebSocketSession session, CloseStatus status) {
        clients.remove(session.getId());
    }

    @RabbitListener(queues = "course.mes.live.${mes.course.instance}")
    public void broadcast(Message wire) throws IOException {
        String routingKey = wire.getMessageProperties().getReceivedRoutingKey();
        String type;
        String eventId;
        String recordedAt;
        if (CourseRabbitTopology.APPROVED.equals(routingKey)) {
            var event = json.readValue(wire.getBody(), CourseReportEvent.class);
            if (event.version() != CourseReportEvent.CURRENT_VERSION) {
                return;
            }
            type = "report-approved";
            eventId = event.eventId();
            recordedAt = event.auditedAt().toString();
        } else {
            type = switch (routingKey) {
                case "dashboard.quality" -> "quality-changed";
                case "dashboard.equipment" -> "equipment-changed";
                default -> null;
            };
            if (type == null) {
                return;
            }
            var event = json.readValue(wire.getBody(), CourseDashboardChanges.Signal.class);
            eventId = event.eventId();
            recordedAt = event.recordedAt().toString();
        }
        var message = new TextMessage(json.writeValueAsString(Map.of(
                "type", type, "instance", instance, "eventId", eventId, "recordedAt", recordedAt)));
        clients.values().forEach(client -> send(client, message));
        LOGGER.info("course-live instance={} type={} eventId={} viewers={}", instance, type, eventId, clients.size());
    }

    @Scheduled(fixedDelay = 15000)
    void heartbeat() {
        clients.values().forEach(client -> send(client, new PingMessage()));
    }

    private void send(WebSocketSession client, WebSocketMessage<?> message) {
        try {
            if (tickets.canView((String) client.getAttributes().get(TOKEN))) {
                client.sendMessage(message);
            } else {
                close(client, CloseStatus.POLICY_VIOLATION);
            }
        } catch (RuntimeException | IOException failure) {
            close(client, CloseStatus.SERVER_ERROR);
        }
    }

    private void close(WebSocketSession client, CloseStatus status) {
        clients.remove(client.getId());
        try {
            client.close(status);
        } catch (IOException ignored) {
            // The transport is already unavailable.
        }
    }
}
