package com.neuedu.ems.course;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import org.springframework.web.server.ResponseStatusException;

import java.rmi.registry.LocateRegistry;
import java.time.LocalDate;

@Component
@ConditionalOnProperty(name = "mes.course.rpc.enabled", havingValue = "true")
class CourseRmiClient {
    private static final Logger LOGGER = LoggerFactory.getLogger(CourseRmiClient.class);
    private final String host;
    private final int registryPort;
    private final CourseRpcAuth auth;
    private final ObjectMapper json;

    CourseRmiClient(@Value("${mes.course.rmi.host:worker}") String host,
                    @Value("${mes.course.rmi.registry-port:1099}") int registryPort,
                    CourseRpcAuth auth, ObjectMapper json) {
        this.host = host;
        this.registryPort = registryPort;
        this.auth = auth;
        this.json = json;
    }

    JsonNode read(LocalDate date, long stationId, long shiftId) {
        try {
            var registry = LocateRegistry.getRegistry(host, registryPort, new CourseRmiSocketFactory());
            var remote = (CourseShiftRemote) registry.lookup(CourseRmiServer.NAME);
            return json.readTree(remote.query(auth.secret(), date.toString(), stationId, shiftId, MDC.get("requestId")));
        } catch (Exception failure) {
            LOGGER.warn("course-rmi unavailable station={} shift={} failure={}", stationId, shiftId,
                    failure.getClass().getSimpleName());
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "工位统计 RMI 服务暂不可用");
        }
    }
}
