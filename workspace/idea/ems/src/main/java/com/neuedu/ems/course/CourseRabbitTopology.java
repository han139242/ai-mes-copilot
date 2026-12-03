package com.neuedu.ems.course;

import org.springframework.amqp.core.BindingBuilder;
import org.springframework.amqp.core.Declarables;
import org.springframework.amqp.core.DirectExchange;
import org.springframework.amqp.core.QueueBuilder;
import org.springframework.amqp.core.TopicExchange;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(name = "mes.course.events.enabled", havingValue = "true")
class CourseRabbitTopology {
    static final String EXCHANGE = "course.mes.events";
    static final String APPROVED = "report.approved.v1";
    static final String REPORTS_QUEUE = "course.mes.report-notifications";
    static final String GRAPH_QUEUE = "course.mes.trace-projection";
    static final String GRAPH_DEAD_QUEUE = "course.mes.trace-projection.dead";
    static final String DEAD_EXCHANGE = "course.mes.dead";
    static final String DEAD_QUEUE = "course.mes.report-notifications.dead";

    @Bean
    Declarables courseBus() {
        var events = new TopicExchange(EXCHANGE);
        var dead = new DirectExchange(DEAD_EXCHANGE);
        var queue = QueueBuilder.durable(REPORTS_QUEUE)
                .deadLetterExchange(DEAD_EXCHANGE).deadLetterRoutingKey(REPORTS_QUEUE).build();
        var deadQueue = QueueBuilder.durable(DEAD_QUEUE).build();
        var graphQueue = QueueBuilder.durable(GRAPH_QUEUE)
                .deadLetterExchange(DEAD_EXCHANGE).deadLetterRoutingKey(GRAPH_QUEUE).build();
        var graphDead = QueueBuilder.durable(GRAPH_DEAD_QUEUE).build();
        return new Declarables(events, dead, queue, deadQueue, graphQueue, graphDead,
                BindingBuilder.bind(graphQueue).to(events).with(APPROVED),
                BindingBuilder.bind(graphDead).to(dead).with(GRAPH_QUEUE),
                BindingBuilder.bind(queue).to(events).with(APPROVED),
                BindingBuilder.bind(deadQueue).to(dead).with(REPORTS_QUEUE));
    }
}
