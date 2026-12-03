package com.neuedu.ems.course;

import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.neuedu.ems.entity.mdm.MdmProduct;
import net.spy.memcached.MemcachedClient;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.dao.DataAccessResourceFailureException;
import org.springframework.dao.EmptyResultDataAccessException;
import org.springframework.dao.QueryTimeoutException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.ResultSetExtractor;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;

import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class CourseReadResilienceTest {
    private static final String SOURCE = "7335a9de-ff39-49ed-b272-62c75151d73a";
    private final JdbcTemplate jdbc = mock(JdbcTemplate.class);

    @SuppressWarnings("unchecked")
    private CourseReplicaReads projection(Integer verifiedId) {
        return replica("projection", 349, verifiedId);
    }

    @SuppressWarnings("unchecked")
    private CourseReplicaReads replica(String mode, int expectedId, Integer verifiedId) {
        CourseDataSource router = mock(CourseDataSource.class);
        ObjectProvider<CourseDataSource> sources = mock(ObjectProvider.class);
        ObjectProvider<PlatformTransactionManager> transactions = mock(ObjectProvider.class);
        PlatformTransactionManager manager = mock(PlatformTransactionManager.class);
        when(sources.getIfAvailable()).thenReturn(router);
        when(router.canRouteRead()).thenReturn(true);
        when(router.onReplica(any())).thenAnswer(call -> call.<Supplier<?>>getArgument(0).get());
        when(transactions.getObject()).thenReturn(manager);
        when(manager.getTransaction(any())).thenAnswer(call -> new SimpleTransactionStatus());
        doReturn(verifiedId).when(jdbc).query(contains("@@server_id=?"),any(ResultSetExtractor.class),eq(SOURCE),eq(expectedId));
        when(jdbc.queryForObject("SELECT @@server_id", Integer.class)).thenReturn(1);
        return new CourseReplicaReads(sources, transactions, jdbc, mode, SOURCE, expectedId);
    }

    @Test void nativeChecksTheSourceChannelAndExpectedReadServerBeforeRouting() {
        var reads = replica("native", 352, 352);
        assertEquals("replica page", reads.readPage("trace-page", false, () -> "replica page"));
        verify(jdbc).query(argThat((String sql) -> sql.contains("c.source_uuid=?")
                && sql.contains("@@server_id=?") && sql.contains("cfg.auto_position=1")
                && sql.contains("@@GLOBAL.gtid_mode='ON'") && sql.contains("@@super_read_only=1")
                && sql.contains("c.service_state='ON'") && sql.contains("a.service_state='ON'")),
                any(ResultSetExtractor.class), eq(SOURCE), eq(352));
        verify(jdbc, never()).queryForObject("SELECT @@server_id", Integer.class);
    }

    @Test void nativeIdentityOrThreadMismatchUsesPrimaryOnly() {
        var reads = replica("native", 352, null);
        assertEquals(1, reads.readPage("trace-page", false, () -> 1));
        verify(jdbc).queryForObject("SELECT @@server_id", Integer.class);
        assertThrows(IllegalArgumentException.class, () -> new CourseReplicaReads(null, null, jdbc, "native", "", 352));
        assertThrows(IllegalArgumentException.class, () -> new CourseReplicaReads(null, null, jdbc, "native", SOURCE, 0));
    }

    @Test void actualPageTimeoutRetriesPrimaryOnceAfterSuccessfulWatermark() {
        var reads = projection(349);
        AtomicInteger attempts = new AtomicInteger();
        String result = reads.readPage("work-order-page", false, () -> {
            if (attempts.getAndIncrement() == 0) throw new QueryTimeoutException("projection read timed out");
            return "primary page";
        });
        assertEquals("primary page", result);
        assertEquals(2, attempts.get());
        verify(jdbc).queryForObject("SELECT @@server_id", Integer.class);
    }

    @Test void wrongProjectionIdentityFallsBackBeforeRunningBusinessQuery() {
        var reads = projection(null);
        AtomicInteger calls = new AtomicInteger();
        assertEquals(1, reads.readPage("trace-page", false, calls::incrementAndGet));
        verify(jdbc).query(contains("@@server_id=?"),any(ResultSetExtractor.class),eq(SOURCE),eq(349));
        verify(jdbc).queryForObject("SELECT @@server_id", Integer.class);
    }

    @Test void businessFailureDoesNotRetryAndPrimaryFailureEscapesOnce() {
        var reads = projection(349);
        var denied = new IllegalArgumentException("invalid filter");
        assertSame(denied, assertThrows(IllegalArgumentException.class,
                () -> reads.readPage("trace-page", false, () -> { throw denied; })));
        verify(jdbc,never()).queryForObject("SELECT @@server_id", Integer.class);
        AtomicInteger attempts = new AtomicInteger();
        assertThrows(QueryTimeoutException.class, () -> reads.readPage("trace-page", false, () -> {
            attempts.incrementAndGet();
            throw new QueryTimeoutException("timeout");
        }));
        assertEquals(2, attempts.get());
    }

    @Test void missingOrUnavailableCacheRevisionReadsProductsAndNeverFillsUnknownRevision() throws Exception {
        var supplierPage = new Page<MdmProduct>(1, 200, 5);
        when(jdbc.queryForObject("SELECT revision FROM course_product_cache WHERE id=1", Long.class))
                .thenThrow(new EmptyResultDataAccessException(1))
                .thenThrow(new DataAccessResourceFailureException("metadata unavailable"))
                .thenReturn(null);
        try (var clients = mockConstruction(MemcachedClient.class)) {
            var cache = new CourseProductCache(jdbc, new ObjectMapper(), "127.0.0.1", 11211);
            for (int i = 0; i < 3; i++) assertSame(supplierPage, cache.getOptions(() -> supplierPage));
            verifyNoInteractions(clients.constructed().getFirst());
        }
    }
}
