package com.neuedu.ems.course;

import com.zaxxer.hikari.HikariDataSource;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.boot.autoconfigure.jdbc.DataSourceProperties;
import org.springframework.boot.context.properties.bind.Bindable;
import org.springframework.boot.context.properties.bind.Binder;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;
import org.springframework.util.Assert;

@Configuration(proxyBeanMethods = false)
@ConditionalOnProperty(name = "mes.course.replica.enabled", havingValue = "true")
class CourseDataSourceConfig {
    @Bean
    CourseDataSource dataSource(DataSourceProperties properties, Environment environment,
                                @Value("${mes.course.replica.url}") String url,
                                @Value("${mes.course.replica.username}") String username,
                                @Value("${mes.course.replica.password}") String password) {
        Assert.hasText(url, "mes.course.replica.url is required");
        Assert.hasText(username, "mes.course.replica.username is required");
        Assert.state(!url.equals(properties.determineUrl()), "Replica and primary each need a distinct JDBC URL");

        HikariDataSource primary = properties.initializeDataSourceBuilder().type(HikariDataSource.class).build();
        Binder.get(environment).bind("spring.datasource.hikari", Bindable.ofInstance(primary));

        HikariDataSource replica = new HikariDataSource();
        replica.setPoolName("CourseReplicaPool");
        replica.setJdbcUrl(url);
        replica.setUsername(username);
        replica.setPassword(password);
        replica.setReadOnly(true);
        replica.setMaximumPoolSize(4);
        replica.setMinimumIdle(0);
        replica.setConnectionTimeout(900);
        replica.setValidationTimeout(500);
        replica.setInitializationFailTimeout(-1);
        return new CourseDataSource(primary, replica);
    }
}
