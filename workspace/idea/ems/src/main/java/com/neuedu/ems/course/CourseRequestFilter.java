package com.neuedu.ems.course;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.core.Ordered;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

import java.io.IOException;
import java.util.UUID;

@Component
@Order(Ordered.HIGHEST_PRECEDENCE + 10)
@ConditionalOnProperty(name = "mes.course.instance")
class CourseRequestFilter extends OncePerRequestFilter {
    private final String instance;

    CourseRequestFilter(@Value("${mes.course.instance}") String instance) {
        this.instance = instance;
    }

    // Only a course request reaching the authorized business operation has an outcome.
    // Background jobs and non-course servlet requests must not expose these headers.
    static void recordCache(String outcome, Long revision) {
        var response = courseResponse();
        if (response != null) {
            response.setHeader("X-Course-Cache", outcome);
            if (revision != null) response.setHeader("X-Course-Revision", revision.toString());
        }
    }

    static void recordReadRoute(String route, Integer serverId) {
        var response = courseResponse();
        if (response != null) {
            response.setHeader("X-Course-DB-Route", route);
            if (serverId != null) response.setHeader("X-Course-DB-Server", serverId.toString());
        }
    }

    private static HttpServletResponse courseResponse() {
        if (MDC.get("instance") != null
                && RequestContextHolder.getRequestAttributes() instanceof ServletRequestAttributes context) {
            return context.getResponse();
        }
        return null;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain)
            throws ServletException, IOException {
        String upstreamId = request.getHeader("X-Request-ID");
        String requestId = upstreamId != null && upstreamId.matches("[a-zA-Z0-9_-]{1,64}")
                ? upstreamId : UUID.randomUUID().toString();
        response.setHeader("X-Request-ID", requestId);
        response.setHeader("X-MES-Instance", instance);
        try (MDC.MDCCloseable ignored = MDC.putCloseable("requestId", requestId);
             MDC.MDCCloseable ignoredInstance = MDC.putCloseable("instance", instance)) {
            chain.doFilter(request, response);
        }
    }
}
