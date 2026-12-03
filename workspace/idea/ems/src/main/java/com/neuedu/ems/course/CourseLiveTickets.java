package com.neuedu.ems.course;

import com.neuedu.ems.common.ResultCode;
import com.neuedu.ems.common.ResultData;
import com.neuedu.ems.service.impl.sys.TokenRevocationService;
import com.neuedu.ems.service.sys.PermissionService;
import com.neuedu.ems.util.JwtUtil;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.http.HttpStatus;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import org.springframework.web.server.ResponseStatusException;

import java.security.SecureRandom;
import java.time.Duration;
import java.util.Base64;
import java.util.Map;

@RestController
@ConditionalOnProperty(name = "mes.course.live.enabled", havingValue = "true")
class CourseLiveTickets {
    private static final Duration TTL = Duration.ofSeconds(20);
    private static final String PREFIX = "course:live:ticket:";
    private final SecureRandom random = new SecureRandom();
    private final StringRedisTemplate redis;
    private final JwtUtil jwt;
    private final PermissionService permissions;
    private final TokenRevocationService revocations;

    CourseLiveTickets(StringRedisTemplate redis, JwtUtil jwt, PermissionService permissions, TokenRevocationService revocations) {
        this.redis = redis;
        this.jwt = jwt;
        this.permissions = permissions;
        this.revocations = revocations;
    }

    @PostMapping("/api/dashboard/course-live-ticket")
    ResultData issue(@RequestHeader("Authorization") String authorization) {
        String token = jwt.extractTokenFromHeader(authorization);
        if (!canView(token)) {
            throw new ResponseStatusException(HttpStatus.FORBIDDEN, "需要生产大屏权限");
        }
        byte[] bytes = new byte[24];
        random.nextBytes(bytes);
        String ticket = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        redis.opsForValue().set(PREFIX + ticket, token, TTL);
        return ResultData.success(ResultCode.SUCCESS, Map.of("ticket", ticket, "expiresIn", TTL.toSeconds()));
    }

    String consume(String ticket) {
        if (ticket == null || !ticket.matches("[A-Za-z0-9_-]{32}")) {
            return null;
        }
        var token = redis.opsForValue().getAndDelete(PREFIX + ticket);
        return canView(token) ? token : null;
    }

    boolean canView(String token) {
        if (token == null || !jwt.validateToken(token) || revocations.isRevoked(token)) {
            return false;
        }
        Long userId;
        try {
            userId = jwt.getUserIdFromToken(token);
        } catch (Exception failure) {
            return false;
        }
        var context = permissions.getContext(userId);
        return context != null && context.hasPermission("dashboard:big-screen:view");
    }
}
