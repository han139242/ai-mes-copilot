package com.neuedu.ems.course;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

@Component
@ConditionalOnProperty(name = "mes.course.rpc.enabled", havingValue = "true")
class CourseRpcAuth {
    private final String secret;

    CourseRpcAuth(@Value("${mes.course.rpc.secret}") String secret) {
        if (secret.length() < 32) {
            throw new IllegalArgumentException("Course RPC needs an independent secret");
        }
        this.secret = secret;
    }

    String secret() {
        return secret;
    }

    boolean matches(String candidate) {
        return candidate != null && MessageDigest.isEqual(candidate.getBytes(StandardCharsets.UTF_8),
                secret.getBytes(StandardCharsets.UTF_8));
    }
}
