package com.neuedu.ems.course;

import com.fasterxml.jackson.databind.ObjectMapper;
import jakarta.annotation.PostConstruct;
import jakarta.annotation.PreDestroy;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import java.io.ObjectInputFilter;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.rmi.RemoteException;
import java.rmi.registry.LocateRegistry;
import java.rmi.registry.Registry;
import java.rmi.server.UnicastRemoteObject;
import java.rmi.server.RMIServerSocketFactory;
import java.time.LocalDate;

@Component
@ConditionalOnProperty(name = "mes.course.rpc.server", havingValue = "true")
class CourseRmiServer implements CourseShiftRemote {
    static final String NAME = "mes-course-shift-statistics";
    private static final Logger LOGGER = LoggerFactory.getLogger(CourseRmiServer.class);
    private final CourseRpcAuth auth;
    private final CourseShiftStatistics statistics;
    private final ObjectMapper json;
    private final int registryPort;
    private final int servicePort;
    private final String bindAddress;
    private Registry registry;

    CourseRmiServer(CourseRpcAuth auth, CourseShiftStatistics statistics, ObjectMapper json,
                    @Value("${mes.course.rmi.registry-port:1099}") int registryPort,
                    @Value("${mes.course.rmi.service-port:1100}") int servicePort,
                    @Value("${mes.course.rmi.bind-address:}") String bindAddress) {
        this.auth = auth;
        this.statistics = statistics;
        this.json = json;
        this.registryPort = registryPort;
        this.servicePort = servicePort;
        this.bindAddress = bindAddress;
    }

    @PostConstruct
    void bind() throws RemoteException {
        var sockets = new CourseRmiSocketFactory();
        RMIServerSocketFactory listener = bindAddress.isBlank() ? null :
                port -> new ServerSocket(port, 50, InetAddress.getByName(bindAddress));
        registry = LocateRegistry.createRegistry(registryPort, sockets, listener);
        var filter = ObjectInputFilter.Config.createFilter("maxdepth=5;maxrefs=24;maxbytes=8192;java.lang.String;!*");
        registry.rebind(NAME, UnicastRemoteObject.exportObject(this, servicePort, sockets, listener, filter));
        LOGGER.info("course-rmi registry={} binding={}", registryPort, NAME);
    }

    @Override
    public String query(String credential, String date, long stationId, long shiftId, String requestId)
            throws RemoteException {
        if (!auth.matches(credential)) {
            throw new RemoteException("Service authentication required");
        }
        try {
            var result = statistics.read(LocalDate.parse(date), stationId, shiftId);
            LOGGER.info("course-rmi request={} station={} shift={} reports={}",
                    requestId, result.station().id(), result.shift().id(), result.reportCount());
            return json.writeValueAsString(result);
        } catch (Exception failure) {
            LOGGER.warn("course-rmi request={} rejected={}", requestId, failure.getClass().getSimpleName());
            throw new RemoteException("Shift statistics unavailable");
        }
    }

    @PreDestroy
    void close() throws RemoteException {
        if (registry != null) {
            UnicastRemoteObject.unexportObject(registry, true);
            UnicastRemoteObject.unexportObject(this, true);
        }
    }
}
