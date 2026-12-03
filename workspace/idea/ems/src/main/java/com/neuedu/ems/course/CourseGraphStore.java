package com.neuedu.ems.course;

import com.fasterxml.jackson.databind.JsonNode;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.client.JdkClientHttpRequestFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.client.RestClient;

import java.net.http.HttpClient;
import java.time.Duration;
import java.util.List;
import java.util.Map;

@Component
@ConditionalOnProperty(name = "mes.course.graph.enabled", havingValue = "true")
class CourseGraphStore {
    private final RestClient http;

    CourseGraphStore(@Value("${mes.course.graph.url}") String url,
                     @Value("${mes.course.graph.password}") String password) {
        var client = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(3)).build();
        var factory = new JdkClientHttpRequestFactory(client);
        factory.setReadTimeout(Duration.ofSeconds(10));
        this.http = RestClient.builder().baseUrl(url).requestFactory(factory)
                .defaultHeaders(headers -> headers.setBasicAuth("neo4j", password)).build();
    }

    void ensureConstraints() {
        execute(List.of(
                new Statement("CREATE CONSTRAINT course_lot_id IF NOT EXISTS FOR (n:ProductLot) REQUIRE n.sourceId IS UNIQUE"),
                new Statement("CREATE CONSTRAINT course_order_id IF NOT EXISTS FOR (n:WorkOrder) REQUIRE n.sourceId IS UNIQUE"),
                new Statement("CREATE CONSTRAINT course_material_id IF NOT EXISTS FOR (n:MaterialBatch) REQUIRE n.sourceId IS UNIQUE"),
                new Statement("CREATE INDEX course_lot_no IF NOT EXISTS FOR (n:ProductLot) ON (n.lotNo)")));
    }

    void project(CourseTraceSource.Trace lot, String fingerprint) {
        Map<String, Object> parameters = Map.of("lot", lot, "fingerprint", fingerprint,
                "projectedAt", java.time.Instant.now().toString());
        execute(List.of(new Statement("""
                MERGE (p:ProductLot {sourceId:$lot.id})
                SET p.lotNo=$lot.lotNo, p.status=$lot.status, p.productCode=$lot.productCode,
                    p.productName=$lot.productName, p.qualifiedQuantity=$lot.qualifiedQuantity,
                    p.sourceFingerprint=$fingerprint, p.projectedAt=$projectedAt
                WITH p
                OPTIONAL MATCH (p)-[existing:USED_BATCH|PRODUCED_BY]->()
                DELETE existing
                """, parameters), new Statement("""
                MATCH (p:ProductLot {sourceId:$lot.id})
                MERGE (w:WorkOrder {sourceId:$lot.workOrderId})
                SET w.workOrderNo=$lot.workOrderNo
                MERGE (p)-[:PRODUCED_BY]->(w)
                WITH p
                UNWIND $lot.materials AS item
                MERGE (m:MaterialBatch {sourceId:item.batchId})
                SET m.batchNo=item.batchNo, m.materialCode=item.materialCode, m.materialName=item.materialName
                MERGE (p)-[u:USED_BATCH {usageId:item.usageId}]->(m)
                SET u.usedQuantity=item.usedQuantity, u.source=item.source
                """, parameters)));
    }

    void removeLot(long lotId) {
        execute(List.of(new Statement("MATCH (p:ProductLot {sourceId:$id}) DETACH DELETE p", Map.of("id", lotId))));
    }

    String fingerprint(long lotId) {
        var row = firstRow(new Statement("""
                MATCH (p:ProductLot {sourceId:$id}) RETURN p.sourceFingerprint
                """, Map.of("id", lotId)));
        return row == null ? null : row.get(0).asText();
    }

    JsonNode trace(String lotNo) {
        var row = firstRow(new Statement("""
                MATCH (p:ProductLot {lotNo:$lotNo})-[:PRODUCED_BY]->(w:WorkOrder)
                OPTIONAL MATCH (p)-[edge:USED_BATCH]->(m:MaterialBatch)
                WITH p,w,edge,m ORDER BY edge.usageId
                WITH p,w,collect(m{.batchNo,.materialCode,.materialName, usageId:edge.usageId,
                        usedQuantity:edge.usedQuantity, source:edge.source}) AS materials
                RETURN {lotNo:p.lotNo, status:p.status, qualifiedQuantity:p.qualifiedQuantity,
                        productName:p.productName, productCode:p.productCode, workOrderNo:w.workOrderNo,
                        projectedAt:p.projectedAt, materials:materials}
                """, Map.of("lotNo", lotNo)));
        return row == null ? null : row.get(0);
    }

    private JsonNode firstRow(Statement query) {
        JsonNode data = execute(List.of(query)).path("results").path(0).path("data");
        return data.isEmpty() ? null : data.path(0).path("row");
    }

    private JsonNode execute(List<Statement> statements) {
        JsonNode body = http.post().uri("/db/neo4j/tx/commit")
                .contentType(org.springframework.http.MediaType.APPLICATION_JSON).body(Map.of("statements", statements)).retrieve().body(JsonNode.class);
        if (body == null || !body.path("errors").isArray() || !body.path("errors").isEmpty()) {
            throw new IllegalStateException("Neo4j transaction failed: " +
                    (body == null ? "EMPTY" : body.path("errors").path(0).path("code").asText("INVALID")));
        }
        return body;
    }

    private record Statement(String statement, Map<String, Object> parameters) {
        Statement(String statement) { this(statement, Map.of()); }
    }
}
