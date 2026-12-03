package com.neuedu.ems.course.viewer;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.time.LocalDate;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

final class ShiftApi {
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(4)).build();
    private final ObjectMapper json = new ObjectMapper();
    private final URI base;

    ShiftApi(String address) {
        base = URI.create(address);
        var scheme = base.getScheme();
        var host = base.getHost();
        boolean loopback = "127.0.0.1".equals(host) || "localhost".equals(host);
        if (host == null || base.getUserInfo() != null || base.getQuery() != null || base.getFragment() != null
                || !("https".equals(scheme) || "http".equals(scheme) && loopback)) {
            throw new IllegalArgumentException("请使用本机 HTTP 或 HTTPS 演示地址");
        }
    }

    String login(String account, String password) throws IOException, InterruptedException {
        var request = request("/api/auth/login")
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(Map.of("username", account, "password", password))));
        var credentials = read(request);
        var token = credentials.path("token").asText();
        if (token.isBlank()) throw new IOException("登录未返回会话");
        return token;
    }

    Options options(String token) throws IOException, InterruptedException {
        var result = read(authorized("/api/dashboard/course-rmi-options", token)).path("data");
        return new Options(LocalDate.parse(result.path("date").asText()), choices(result.path("stations")), choices(result.path("shifts")));
    }

    JsonNode shift(String token, LocalDate date, long station, long shift) throws IOException, InterruptedException {
        return read(authorized("/api/dashboard/course-rmi?date=" + date + "&stationId=" + station + "&shiftId=" + shift, token)).path("data");
    }

    private HttpRequest.Builder request(String path) {
        return HttpRequest.newBuilder(base.resolve(path)).timeout(Duration.ofSeconds(8));
    }

    private HttpRequest.Builder authorized(String path, String token) {
        return request(path).header("Authorization", "Bearer " + token).GET();
    }

    private JsonNode read(HttpRequest.Builder request) throws IOException, InterruptedException {
        var response = client.send(request.build(), HttpResponse.BodyHandlers.ofString());
        if (response.statusCode() == 401) throw new IOException("账号或会话无效，请重新登录");
        if (response.statusCode() == 403) throw new IOException("当前账号没有查询权限");
        if (response.statusCode() != 200) throw new IOException("教学服务暂不可用，HTTP " + response.statusCode());
        var body = json.readTree(response.body());
        if (body.path("code").asInt() != 200) throw new IOException(body.path("msg").asText("教学服务暂不可用"));
        return body;
    }

    private static List<Choice> choices(JsonNode values) {
        var choices = new ArrayList<Choice>();
        choices.add(new Choice(0, "自动匹配"));
        for (var item : values) choices.add(new Choice(item.path("id").asLong(), item.path("name").asText()));
        return choices;
    }

    record Choice(long id, String name) {
        @Override public String toString() { return name; }
    }

    record Options(LocalDate date, List<Choice> stations, List<Choice> shifts) { }
}
