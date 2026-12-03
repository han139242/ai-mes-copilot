package com.neuedu.ems.course;

import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.http.HttpStatus;
import org.springframework.web.server.ResponseStatusException;

import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;

import static org.junit.jupiter.api.Assertions.*;

class CourseSoapClientTest {
    private static CourseSoapClient.Result read(int status, String content) throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        byte[] bytes = ("""
                <s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/">
                <s:Body>%s</s:Body></s:Envelope>
                """.formatted(content)).getBytes(StandardCharsets.UTF_8);
        server.createContext("/", exchange -> {
            try (exchange) {
                exchange.getRequestBody().readAllBytes();
                exchange.getResponseHeaders().set("Content-Type", "text/xml; charset=UTF-8");
                exchange.sendResponseHeaders(status, bytes.length);
                exchange.getResponseBody().write(bytes);
            }
        });
        server.start();
        try (var log = MDC.putCloseable("requestId", "local-soap-test")) {
            var client = new CourseSoapClient("http://127.0.0.1:" + server.getAddress().getPort(),
                    new CourseRpcAuth("local-test-only-".repeat(3)));
            return client.read("L-1");
        } finally {
            server.stop(0);
        }
    }

    @Test void legitimateBusinessTextRemainsReadable() throws Exception {
        var result = read(200, """
                <GetBatchTraceResponse xmlns="urn:ai-mes:course:batch-trace:v1">
                <lotNo>L-1</lotNo><productName>LOT_NOT_FOUND fixture</productName>
                <qualifiedQuantity>2</qualifiedQuantity></GetBatchTraceResponse>
                """);
        assertEquals("L-1", result.lotNo());
        assertEquals("LOT_NOT_FOUND fixture", result.productName());
    }

    @Test void exactMissingLotFaultKeeps404AndUnrelatedFaultsDoNotBecome404() {
        var fault = "<s:Fault><faultcode>s:Server</faultcode><faultstring>%s</faultstring></s:Fault>";
        var absent = assertThrows(ResponseStatusException.class, () -> read(500, fault.formatted("LOT_NOT_FOUND")));
        assertEquals(HttpStatus.NOT_FOUND, absent.getStatusCode());
        var unavailable = assertThrows(ResponseStatusException.class,
                () -> read(500, fault.formatted("Upstream connection failed for LOT_NOT_FOUND")));
        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, unavailable.getStatusCode());
        var unexpectedCode = assertThrows(ResponseStatusException.class,
                () -> read(500, fault.formatted("LOT_NOT_FOUND").replace("s:Server", "s:VersionMismatch")));
        assertEquals(HttpStatus.SERVICE_UNAVAILABLE, unexpectedCode.getStatusCode());
    }
}
