package com.neuedu.ems.course;

import com.neuedu.ems.service.impl.sys.TokenRevocationService;
import com.neuedu.ems.service.sys.PermissionService;
import com.neuedu.ems.util.JwtUtil;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.slf4j.MDC;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.ws.server.endpoint.annotation.Endpoint;
import org.springframework.ws.server.endpoint.annotation.PayloadRoot;
import org.springframework.ws.server.endpoint.annotation.RequestPayload;
import org.springframework.ws.server.endpoint.annotation.ResponsePayload;
import org.springframework.ws.transport.context.TransportContextHolder;
import org.springframework.ws.transport.http.HttpServletConnection;
import org.springframework.xml.transform.StringSource;
import org.w3c.dom.Element;

import javax.xml.transform.Source;

@Endpoint
@ConditionalOnProperty(name = "mes.course.rpc.server", havingValue = "true")
class CourseSoapEndpoint {
    static final String TRACE_PERMISSION = "trace:product-lot:trace";
    static final String INTERNAL_HEADER = "X-Course-Service-Key";
    private static final Logger LOGGER = LoggerFactory.getLogger(CourseSoapEndpoint.class);
    private final CourseRpcAuth auth;
    private final CourseTraceSource source;
    private final JwtUtil jwt;
    private final PermissionService permissions;
    private final TokenRevocationService revocations;

    CourseSoapEndpoint(CourseRpcAuth auth, CourseTraceSource source, JwtUtil jwt,
                       PermissionService permissions, TokenRevocationService revocations) {
        this.auth = auth;
        this.source = source;
        this.jwt = jwt;
        this.permissions = permissions;
        this.revocations = revocations;
    }

    @PayloadRoot(namespace = CourseSoapConfiguration.NAMESPACE, localPart = "GetBatchTraceRequest")
    @ResponsePayload
    public Source trace(@RequestPayload Element request) {
        verifyCaller();
        String lotNo = CourseSoapXml.field(request, "lotNo");
        if (lotNo.isBlank() || lotNo.length() > 64) {
            throw new IllegalArgumentException("INVALID_LOT_NUMBER");
        }
        var trace = source.byNumber(lotNo);
        if (trace == null) {
            throw new IllegalArgumentException("LOT_NOT_FOUND");
        }
        var payload = new StringBuilder("<GetBatchTraceResponse xmlns=\"")
                .append(CourseSoapConfiguration.NAMESPACE).append("\">");
        CourseSoapXml.add(payload, "lotNo", trace.lotNo());
        CourseSoapXml.add(payload, "workOrderNo", trace.workOrderNo());
        CourseSoapXml.add(payload, "productName", trace.productName());
        CourseSoapXml.add(payload, "status", trace.status());
        CourseSoapXml.add(payload, "qualifiedQuantity", CourseSoapXml.decimal(trace.qualifiedQuantity()));
        for (var material : trace.materials()) {
            payload.append("<material>");
            CourseSoapXml.add(payload, "batchNo", material.batchNo());
            CourseSoapXml.add(payload, "materialName", material.materialName());
            CourseSoapXml.add(payload, "usedQuantity", CourseSoapXml.decimal(material.usedQuantity()));
            CourseSoapXml.add(payload, "source", material.source());
            payload.append("</material>");
        }
        LOGGER.info("course-soap request={} lot={} materials={}", MDC.get("requestId"), lotNo, trace.materials().size());
        return new StringSource(payload.append("</GetBatchTraceResponse>").toString());
    }

    private void verifyCaller() {
        var connection = (HttpServletConnection) TransportContextHolder.getTransportContext().getConnection();
        var request = connection.getHttpServletRequest();
        if (auth.matches(request.getHeader(INTERNAL_HEADER))) {
            return;
        }
        var token = jwt.extractTokenFromHeader(request.getHeader("Authorization"));
        if (token == null || !jwt.validateToken(token) || revocations.isRevoked(token)) {
            throw new IllegalArgumentException("AUTHENTICATION_REQUIRED");
        }
        Long userId;
        try {
            userId = jwt.getUserIdFromToken(token);
        } catch (Exception failure) {
            throw new IllegalArgumentException("AUTHENTICATION_REQUIRED");
        }
        var owner = permissions.getContext(userId);
        if (owner == null || !owner.hasPermission(TRACE_PERMISSION)) {
            throw new IllegalArgumentException("TRACE_PERMISSION_REQUIRED");
        }
    }
}
