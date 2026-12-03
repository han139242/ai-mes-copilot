package com.neuedu.ems.course;

import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.amqp.core.Message;
import org.springframework.amqp.rabbit.connection.CorrelationData;
import org.springframework.amqp.rabbit.core.RabbitTemplate;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;

import java.sql.ResultSet;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class CourseReportRelayTest {
    @ParameterizedTest
    @CsvSource({"0,10","4,160","5,300","100,300"})
    @SuppressWarnings("unchecked")
    void oldOrNewPendingEventSurvivesBrokerOutageAndPublishesWithOriginalId(int attempts, int expectedDelay) throws Exception {
        var jdbc = mock(JdbcTemplate.class);
        var rabbit = mock(RabbitTemplate.class);
        var row = mock(ResultSet.class);
        when(row.getString(1)).thenReturn("report-event-1");
        when(row.getLong(2)).thenReturn(44L);
        when(row.getString(3)).thenReturn("{}");
        when(row.getInt(4)).thenReturn(attempts);
        when(jdbc.query(contains("'FAILED'"), any(RowMapper.class))).thenAnswer(call ->
                List.of(call.<RowMapper<?>>getArgument(1).mapRow(row, 0)));
        when(jdbc.update(anyString(),any(Object[].class))).thenReturn(1);
        var sends = new AtomicInteger();
        doAnswer(call -> {
            var message = call.<Message>getArgument(2);
            assertEquals("report-event-1", message.getMessageProperties().getMessageId());
            boolean ok = sends.incrementAndGet() == 2;
            call.<CorrelationData>getArgument(3).getFuture().complete(new CorrelationData.Confirm(ok, ok ? null : "offline"));
            return null;
        }).when(rabbit).send(eq(CourseRabbitTopology.EXCHANGE),eq(CourseRabbitTopology.APPROVED),
                any(Message.class),any(CorrelationData.class));
        var relay = new CourseReportRelay(jdbc, rabbit);
        relay.publishDueReports();
        verify(jdbc).update(contains("SET state='PENDING'"),eq(expectedDelay),eq("report-event-1"),anyString());
        relay.publishDueReports();
        verify(jdbc,times(2)).update(contains("AND state IN ('PENDING','SENDING','FAILED')"),anyString(),eq("report-event-1"));
        verify(jdbc).update(contains("SET state='SENT'"),eq("report-event-1"),anyString());
        assertEquals(2,sends.get());
    }
}
