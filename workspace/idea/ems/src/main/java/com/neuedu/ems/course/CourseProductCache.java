package com.neuedu.ems.course;

import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.neuedu.ems.entity.mdm.MdmProduct;
import net.spy.memcached.CachedData;
import net.spy.memcached.ConnectionFactoryBuilder;
import net.spy.memcached.FailureMode;
import net.spy.memcached.MemcachedClient;
import net.spy.memcached.transcoders.Transcoder;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Component;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import jakarta.annotation.PreDestroy;
import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.function.Supplier;

@Component
@ConditionalOnProperty(name = "mes.course.cache.enabled", havingValue = "true")
public class CourseProductCache {
    private static final Logger LOGGER = LoggerFactory.getLogger(CourseProductCache.class);
    private static final int OPTIONS_SIZE = 200;
    private static final int TTL_SECONDS = 60;
    private static final String KEY_PREFIX = "course:product-options:v1:";
    private static final Transcoder<String> STRINGS = new Transcoder<>() {
        public boolean asyncDecode(CachedData data) { return false; }
        public int getMaxSize() { return CachedData.MAX_SIZE; }
        public CachedData encode(String value) {
            return new CachedData(0, value.getBytes(StandardCharsets.UTF_8), getMaxSize());
        }
        public String decode(CachedData data) {
            if (data.getFlags() != 0) {
                return null;
            }
            return new String(data.getData(), StandardCharsets.UTF_8);
        }
    };

    private final JdbcTemplate jdbc;
    private final ObjectMapper json;
    private final MemcachedClient client;

    CourseProductCache(JdbcTemplate jdbc, ObjectMapper json,
                       @Value("${mes.course.cache.host}") String host,
                       @Value("${mes.course.cache.port:11211}") int port) throws IOException {
        this.jdbc = jdbc;
        this.json = json;
        var factory = new ConnectionFactoryBuilder()
                .setDaemon(true)
                .setFailureMode(FailureMode.Cancel)
                .setOpTimeout(250)
                .build();
        this.client = new MemcachedClient(factory, List.of(new InetSocketAddress(host, port)));
    }

    public Page<MdmProduct> getOptions(Supplier<Page<MdmProduct>> fromPrimary) {
        if (TransactionSynchronizationManager.isActualTransactionActive()) {
            CourseRequestFilter.recordCache("BYPASS", null);
            return fromPrimary.get();
        }
        // The revision and catalog edits commit together. Races can only populate an older key.
        Long revision;
        try {
            revision = jdbc.queryForObject("SELECT revision FROM course_product_cache WHERE id=1", Long.class);
        } catch (DataAccessException failure) {
            CourseRequestFilter.recordCache("BYPASS", null);
            LOGGER.warn("course-cache action=product-options result=BYPASS reason=revision-unavailable cause={}",
                    failure.getClass().getSimpleName());
            return fromPrimary.get();
        }
        if (revision == null || revision < 1) {
            CourseRequestFilter.recordCache("BYPASS", null);
            LOGGER.warn("course-cache action=product-options result=BYPASS reason=invalid-revision");
            return fromPrimary.get();
        }
        String key = KEY_PREFIX + revision;
        try {
            String cached = client.get(key, STRINGS);
            if (cached != null) {
                ProductPage data = json.readValue(cached, ProductPage.class);
                Page<MdmProduct> page = new Page<>(1, OPTIONS_SIZE, data.total());
                page.setRecords(data.records());
                CourseRequestFilter.recordCache("HIT", revision);
                LOGGER.info("course-cache action=product-options result=HIT revision={}", revision);
                return page;
            }
        } catch (RuntimeException | JsonProcessingException failure) {
            CourseRequestFilter.recordCache("BYPASS", revision);
            LOGGER.warn("course-cache action=product-options result=BYPASS revision={}", revision);
            return fromPrimary.get();
        }

        Page<MdmProduct> page = fromPrimary.get();
        boolean stored = false;
        try {
            String value = json.writeValueAsString(new ProductPage(page.getTotal(), page.getRecords()));
            stored = Boolean.TRUE.equals(client.set(key, TTL_SECONDS, value, STRINGS).get(250, TimeUnit.MILLISECONDS));
        } catch (InterruptedException interrupt) {
            Thread.currentThread().interrupt();
        } catch (RuntimeException | JsonProcessingException | ExecutionException | TimeoutException failure) {
            LOGGER.warn("course-cache write failed revision={} cause={}", revision, failure.getClass().getSimpleName());
        }
        String outcome = stored ? "MISS" : "WRITE_FAILED";
        CourseRequestFilter.recordCache(outcome, revision);
        LOGGER.info("course-cache action=product-options result={} revision={}", outcome, revision);
        return page;
    }

    public void invalidateAfterProductChange() {
        if (jdbc.update("UPDATE course_product_cache SET revision=revision+1 WHERE id=1") != 1) {
            throw new IllegalStateException("Product cache revision row is missing");
        }
        LOGGER.info("course-db action=product-catalog-write route=primary serverId={}",
                jdbc.queryForObject("SELECT @@server_id", Integer.class));
    }

    @PreDestroy
    void close() {
        client.shutdown();
    }

    private record ProductPage(long total, List<MdmProduct> records) { }
}
