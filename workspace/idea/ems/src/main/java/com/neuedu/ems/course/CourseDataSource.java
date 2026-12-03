package com.neuedu.ems.course;

import com.zaxxer.hikari.HikariDataSource;
import org.springframework.jdbc.datasource.lookup.AbstractRoutingDataSource;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import java.util.Map;
import java.util.function.Supplier;

final class CourseDataSource extends AbstractRoutingDataSource implements AutoCloseable {
    private final HikariDataSource primary;
    private final HikariDataSource replica;
    private final ThreadLocal<Boolean> useReplica = new ThreadLocal<>();

    CourseDataSource(HikariDataSource primary, HikariDataSource replica) {
        this.primary = primary;
        this.replica = replica;
        setDefaultTargetDataSource(primary);
        setTargetDataSources(Map.of(Boolean.TRUE, replica));
    }

    boolean canRouteRead() {
        return !Boolean.TRUE.equals(useReplica.get())
                && !TransactionSynchronizationManager.isActualTransactionActive()
                && !TransactionSynchronizationManager.hasResource(this);
    }

    <T> T onReplica(Supplier<T> query) {
        useReplica.set(true);
        try {
            return query.get();
        } finally {
            useReplica.remove();
        }
    }

    @Override
    protected Object determineCurrentLookupKey() {
        return useReplica.get();
    }

    @Override
    public void close() {
        try {
            replica.close();
        } finally {
            primary.close();
        }
    }
}
