package com.neuedu.ems.course;

import org.springframework.amqp.core.Queue;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.amqp.core.Binding;
import org.springframework.amqp.core.BindingBuilder;
import org.springframework.amqp.core.TopicExchange;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpStatus;
import org.springframework.http.server.ServerHttpRequest;
import org.springframework.http.server.ServerHttpResponse;
import org.springframework.web.socket.WebSocketHandler;
import org.springframework.web.socket.config.annotation.EnableWebSocket;
import org.springframework.web.socket.config.annotation.WebSocketConfigurer;
import org.springframework.web.socket.config.annotation.WebSocketHandlerRegistry;
import org.springframework.web.socket.server.HandshakeInterceptor;
import org.springframework.web.util.UriComponentsBuilder;

import java.util.Map;

@Configuration(proxyBeanMethods = false)
@EnableWebSocket
@ConditionalOnProperty(name = "mes.course.live.enabled", havingValue = "true")
class CourseLiveConfiguration implements WebSocketConfigurer {
    private final CourseLiveTickets tickets;
    private final CourseLiveSocket socket;

    CourseLiveConfiguration(CourseLiveTickets tickets, CourseLiveSocket socket) {
        this.tickets = tickets;
        this.socket = socket;
    }

    @Override
    public void registerWebSocketHandlers(WebSocketHandlerRegistry registry) {
        registry.addHandler(socket, "/api/dashboard/course-live").addInterceptors(new CourseHandshake());
    }

    @Bean
    Queue courseLiveQueue(@Value("${mes.course.instance}") String instance) {
        return new Queue("course.mes.live." + instance, false, false, true);
    }

    @Bean
    Binding courseLiveBinding(@Qualifier("courseLiveQueue") Queue courseLiveQueue) {
        return BindingBuilder.bind(courseLiveQueue).to(new TopicExchange(CourseRabbitTopology.EXCHANGE)).with(CourseRabbitTopology.APPROVED);
    }

    @Bean
    Binding courseDashboardBinding(@Qualifier("courseLiveQueue") Queue courseLiveQueue) {
        return BindingBuilder.bind(courseLiveQueue).to(new TopicExchange(CourseRabbitTopology.EXCHANGE)).with("dashboard.*");
    }

    private class CourseHandshake implements HandshakeInterceptor {
        @Override
        public boolean beforeHandshake(ServerHttpRequest request, ServerHttpResponse response,
                                       WebSocketHandler handler, Map<String, Object> attributes) {
            try {
                String ticket = UriComponentsBuilder.fromUri(request.getURI()).build().getQueryParams().getFirst("ticket");
                var token = tickets.consume(ticket);
                if (token == null) {
                    response.setStatusCode(HttpStatus.UNAUTHORIZED);
                    return false;
                }
                attributes.put(CourseLiveSocket.TOKEN, token);
                return true;
            } catch (RuntimeException failure) {
                response.setStatusCode(HttpStatus.SERVICE_UNAVAILABLE);
                return false;
            }
        }

        @Override
        public void afterHandshake(ServerHttpRequest request, ServerHttpResponse response,
                                   WebSocketHandler handler, Exception failure) { }
    }
}
