package com.neuedu.ems.course;

import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;
import org.springframework.web.server.ResponseStatusException;
import org.w3c.dom.Element;
import org.w3c.dom.Node;

import java.math.BigDecimal;
import java.net.http.HttpClient;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

@Component
@ConditionalOnProperty(name = "mes.course.rpc.enabled", havingValue = "true")
class CourseSoapClient {
    private static final String SOAP = "http://schemas.xmlsoap.org/soap/envelope/";
    private final RestClient http;
    private final CourseRpcAuth auth;

    CourseSoapClient(@Value("${mes.course.soap.url}") String url, CourseRpcAuth auth) {
        var client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();
        var factory = new JdkClientHttpRequestFactory(client);
        factory.setReadTimeout(Duration.ofSeconds(4));
        this.http = RestClient.builder().baseUrl(url).requestFactory(factory).build();
        this.auth = auth;
    }

    Result read(String lotNo) {
        var request = new StringBuilder("""
                <soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
                  <soap:Body><GetBatchTraceRequest xmlns="urn:ai-mes:course:batch-trace:v1">
                """);
        CourseSoapXml.add(request, "lotNo", lotNo);
        request.append("</GetBatchTraceRequest></soap:Body></soap:Envelope>");
        try {
            var response = http.post().contentType(MediaType.TEXT_XML)
                    .header(CourseSoapEndpoint.INTERNAL_HEADER, auth.secret())
                    .header("X-Request-ID", MDC.get("requestId"))
                    .body(request.toString()).exchange((sent, received) -> ResponseEntity
                            .status(received.getStatusCode()).body(new String(received.getBody().readAllBytes(),
                                    java.nio.charset.StandardCharsets.UTF_8)));
            Element envelope = CourseSoapXml.parse(response.getBody());
            if (!SOAP.equals(envelope.getNamespaceURI()) || !"Envelope".equals(envelope.getLocalName())) {
                throw new IllegalStateException("Unexpected SOAP response");
            }
            Element body = child(envelope, SOAP, "Body");
            Element fault = child(body, SOAP, "Fault");
            if (fault != null && missingLot(fault)) {
                throw new ResponseStatusException(HttpStatus.NOT_FOUND, "未找到此批次");
            }
            Element summary = child(body, CourseSoapConfiguration.NAMESPACE, "GetBatchTraceResponse");
            if (fault != null || !response.getStatusCode().is2xxSuccessful() || summary == null) {
                throw new IllegalStateException("Unexpected SOAP response");
            }
            var rows = summary.getElementsByTagNameNS(CourseSoapConfiguration.NAMESPACE, "material");
            List<Material> materials = new ArrayList<>();
            for (int index = 0; index < rows.getLength(); index++) {
                var item = (Element) rows.item(index);
                materials.add(new Material(CourseSoapXml.field(item, "batchNo"), CourseSoapXml.field(item, "materialName"),
                        new BigDecimal(CourseSoapXml.field(item, "usedQuantity")), CourseSoapXml.field(item, "source")));
            }
            return new Result(CourseSoapXml.field(summary, "lotNo"), CourseSoapXml.field(summary, "workOrderNo"),
                    CourseSoapXml.field(summary, "productName"), CourseSoapXml.field(summary, "status"),
                    new BigDecimal(CourseSoapXml.field(summary, "qualifiedQuantity")), materials);
        } catch (ResponseStatusException failure) {
            throw failure;
        } catch (Exception failure) {
            throw new ResponseStatusException(HttpStatus.SERVICE_UNAVAILABLE, "SOAP 批次服务暂不可用");
        }
    }

    private static Element child(Element parent, String namespace, String name) {
        for (Node node = parent == null ? null : parent.getFirstChild(); node != null; node = node.getNextSibling()) {
            if (node instanceof Element element && Objects.equals(namespace, element.getNamespaceURI())
                    && name.equals(element.getLocalName())) {
                return element;
            }
        }
        return null;
    }

    private static boolean missingLot(Element fault) {
        Element reason = child(fault, null, "faultstring");
        Element code = child(fault, null, "faultcode");
        if (reason == null || code == null || !"LOT_NOT_FOUND".equals(reason.getTextContent().trim())) {
            return false;
        }
        String value = code.getTextContent().trim();
        int separator = value.indexOf(':');
        String local = value.substring(separator + 1);
        String prefix = separator < 0 ? null : value.substring(0, separator);
        return ("Server".equals(local) || "Client".equals(local)) && SOAP.equals(code.lookupNamespaceURI(prefix));
    }

    record Material(String batchNo, String materialName, BigDecimal usedQuantity, String source) { }
    record Result(String lotNo, String workOrderNo, String productName, String status, BigDecimal qualifiedQuantity,
                  List<Material> materials) { }
}
