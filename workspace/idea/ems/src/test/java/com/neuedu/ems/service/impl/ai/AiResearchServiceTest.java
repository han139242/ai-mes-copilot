package com.neuedu.ems.service.impl.ai;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.neuedu.ems.common.AuthorizationContext;
import com.neuedu.ems.entity.ai.AiQueryResult;
import com.neuedu.ems.mapper.ai.AiDataQueryMapper;
import com.neuedu.ems.service.ai.AiReadOnlyQueryService;
import com.neuedu.ems.service.mdm.BomExpansionService;
import com.neuedu.ems.vo.mdm.BomExpansion;
import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

class AiResearchServiceTest {
    private static final Map<String, Object> WORKBENCH = Map.of("source", "ai-workbench");
    private static final Map<String, Object> WORKBENCH_WITH_WEB = Map.of("source", "ai-workbench", "webSearch", true);
    private static final Map<String, Object> PUBLIC_WORKBENCH = Map.of("source", "ai-workbench-public", "webSearch", true);
    private static final long UID = 42L;
    private static final String DRIVER_REVIEW = "L100 想换一块驱动板，看看会影响哪些工序和检验";
    private final AiReadOnlyQueryService resources = mock(AiReadOnlyQueryService.class);
    private final AiDataQueryMapper mapper = mock(AiDataQueryMapper.class);
    private final BomExpansionService expansion = mock(BomExpansionService.class);
    private final PrivateAssistantClient assistant = mock(PrivateAssistantClient.class);
    private final AiResearchService service = new AiResearchService(resources, mapper, expansion, assistant, new ObjectMapper());
    private final AuthorizationContext owner = new AuthorizationContext(UID, 10L, 2L, "ALL",
            Set.of("SUPER_ADMIN"), Set.of(), Set.of());

    @Test
    void greetingAndOrdinaryMesUseNoSearch() {
        var greeting = answer("你好！", owner, WORKBENCH_WITH_WEB);
        assertThat(greeting).containsEntry("intent", "greeting");
        assertThat(answer("查一下成品仓库存", owner, WORKBENCH_WITH_WEB)).isNull();
        assertThat(answer("查看当前库存，不联网", owner, WORKBENCH_WITH_WEB)).isNull();
        assertThat(answer("下达工单 WO-20261121-005，再参考厂商资料", owner, WORKBENCH_WITH_WEB)).isNull();
        assertThat(answer(DRIVER_REVIEW, owner, Map.of("source", "ai-dock"))).isNull();
        verifyNoInteractions(resources, mapper, expansion, assistant);
    }

    @Test
    void explicitPublicSearchUsesOnlyTheSanitizedPublicQueryAndShowsProviderNotices() {
        String query = "LED 调光器公开技术指南";
        String notice = "部分公开页面暂时无法读取，已保留链接";
        String url = "https://example.org/lighting";
        var expectedRequest = Map.<String, Object>of("topic", "public", "publicQuery", query, "localQuery", "");
        when(assistant.call(UID, "research.evidence", expectedRequest)).thenReturn(Map.of(
                "publicSources", List.of(Map.of("id", "W1", "title", "调光器技术指南", "url", url,
                        "site", "Example", "excerpt", "核对调光方式与额定输出。", "date", "", "readable", false)),
                "privateSources", List.of(), "checks", List.of(), "notices", List.of(notice)));

        var response = answer("请联网搜索  LED  调光器公开技术指南 ", owner, PUBLIC_WORKBENCH);

        assertThat(response).containsEntry("intent", "public_research");
        assertThat(response.get("answer").toString()).contains("[W1]", notice).doesNotContain("[M1]", "[K1]");
        assertThat(response.get("blocks")).isEqualTo(List.of(Map.of(
                "type", "research", "query", query, "notices", List.of(notice),
                "sources", List.of(Map.of("kind", "web", "id", "W1", "name", "调光器技术指南",
                        "url", url, "site", "Example", "date", "", "text", "核对调光方式与额定输出。")))));
        verify(assistant).call(UID, "research.evidence", expectedRequest);
        verifyNoInteractions(resources, mapper, expansion);
    }

    @Test
    void forcedBusinessAndPublicRequestsWithoutOptInNeverUseEvidenceSearch() {
        String question = "联网搜索公开的 LED 装配标准";
        assertThat(answer(question, owner, Map.of("source", "ai-workbench-business", "webSearch", true))).isNull();
        assertThat(answer(question, owner, Map.of("source", "ai-workbench-public")))
                .containsEntry("intent", "public_research");
        verifyNoInteractions(resources, mapper, expansion, assistant);
    }

    @Test
    void explicitPublicSearchRejectsLiveMesQueriesInternalDocumentsAndWrites() {
        for (String question : List.of("联网搜索工单 WO-20261121-005",
                "创建一张生产工单", "删除这张工单", "查询当前在制工单",
                "搜索公司内部文档", "只查内部的灯具资料")) {
            var response = answer(question, owner, PUBLIC_WORKBENCH);
            assertThat(response).as(question).containsEntry("intent", "public_research");
            assertThat(response.get("answer").toString()).as(question).contains("MES 业务");
        }
        verifyNoInteractions(resources, mapper, expansion, assistant);
    }

    @Test
    void reviewCombinesLiveBomAndCitedWebEvidenceWithoutCopyingPrivateExcerpts() {
        stubBom();
        when(assistant.call(eq(UID), eq("research.evidence"), any())).thenReturn(Map.of(
                "publicSources", List.of(Map.of("id", "W1", "title", "调光器兼容性", "url", "https://example.org/led",
                        "site", "Example", "excerpt", "核对调光器兼容表。", "date", "", "readable", false)),
                "privateSources", List.of(Map.of("id", "K1", "documentId", "a".repeat(32), "name", "用户文档",
                        "locator", "行 7", "version", 2, "hash", "b".repeat(64), "text", "本人原文只从私有库读取")),
                "checks", List.of(Map.of("text", "对照厂商兼容表核对调光器。", "sources", List.of("W1"))),
                "notices", List.of()));

        var answer = answer(DRIVER_REVIEW + "，工单 WO-20261121-005", owner, WORKBENCH_WITH_WEB);
        assertThat(answer.get("answer").toString())
                .contains("BOM-L100 · V2", "驱动板（DRV-A）", "[M1]", "[K1]", "[W1]")
                .doesNotContain("本人原文只从私有库读取");
        assertThat(answer.get("blocks").toString())
                .contains("/mdm/bom-explorer", "bomId=8", "https://example.org/led")
                .doesNotContain("本人原文只从私有库读取", "用户文档");
        verify(assistant).call(UID, "research.evidence", Map.of(
                "topic", "driver_review",
                "publicQuery", "LED 调光驱动器 更换 选型 厂商数据手册 输出电流 调光接口 兼容性",
                "localQuery", "L100 驱动板 候选变更 评审 生效物料 工序 检验 版本"
        ));
    }

    @Test
    void publicOutageDoesNotHideLiveBom() {
        stubBom();
        when(assistant.call(eq(UID), eq("research.evidence"), any())).thenThrow(new IllegalStateException());
        var answer = answer(DRIVER_REVIEW, owner, WORKBENCH_WITH_WEB);
        assertThat(answer.get("answer").toString()).contains("驱动板（DRV-A）", "[M1]", "未能读取补充资料");
    }

    @Test
    void driverReviewWithoutWebUsesInternalEvidence() {
        stubBom();
        when(assistant.call(eq(UID), eq("research.evidence"), any())).thenReturn(Map.of(
                "publicSources", List.of(), "privateSources", List.of(), "checks", List.of(), "notices", List.of()));
        assertThat(answer(DRIVER_REVIEW, owner, WORKBENCH).get("answer").toString()).contains("[M1]");
        verify(assistant).call(UID, "research.evidence", Map.of(
                "topic", "driver_review", "publicQuery", "",
                "localQuery", "L100 驱动板 候选变更 评审 生效物料 工序 检验 版本"));
    }

    @Test
    void addsCitedPublicAdviceWithoutReplacingBusinessResults() {
        var stockTable = Map.of("type", "table", "rows", List.of(List.of("驱动板", 12)));
        var base = Map.<String, Object>of("answer", "成品仓库存 12 件。", "intent", "inventory_stock",
                "blocks", List.of(stockTable), "actions", List.of(Map.of("code", "warehouse")));
        when(assistant.call(eq(UID), eq("research.evidence"), any())).thenReturn(Map.of(
                "publicSources", List.of(Map.of("id", "W1", "title", "库存补货参考", "url", "https://example.org/stock",
                        "site", "Example", "excerpt", "按供应周期计算补货点。", "date", "", "readable", false)),
                "privateSources", List.of(), "checks", List.of(),
                "notices", List.of()));

        var answer = service.answerIfNeeded("查成品仓库存 WO-20261121-005，再参考行业做法给补货建议", List.of(),
                WORKBENCH_WITH_WEB, owner, UID, System.currentTimeMillis(), question -> {
                    assertThat(question).isEqualTo("查成品仓库存 WO-20261121-005");
                    return base;
                });

        assertThat(answer).containsEntry("intent", "inventory_stock").containsEntry("actions", base.get("actions"));
        assertThat(answer.get("answer").toString()).contains("成品仓库存 12 件。", "公开资料补充", "[W1]");
        assertThat(answer.get("blocks").toString()).contains(stockTable.toString(), "https://example.org/stock");
        verify(assistant).call(UID, "research.evidence", Map.of(
                "topic", "public", "publicQuery", "制造业 库存 参考行业做法给补货建议", "localQuery", ""));
    }

    @Test
    void publicEvidenceFailureKeepsTheBusinessResults() {
        when(assistant.call(eq(UID), eq("research.evidence"), any())).thenThrow(new IllegalStateException());
        var answer = service.answerIfNeeded("查本周不良，并联网查找 LED 装配质量指南", List.of(), WORKBENCH_WITH_WEB,
                owner, UID, System.currentTimeMillis(), question -> Map.of("answer", "本周检验不良 3 件。"));
        assertThat(answer.get("answer").toString()).contains("本周检验不良 3 件。", "未能读取补充资料");
    }

    @Test
    void restrictedUsersCanReviewSourcesWithoutReadingBom() {
        var restricted = new AuthorizationContext(UID, 10L, 2L, "SELF",
                Set.of(), Set.of("ai:assistant:use"), Set.of());
        when(assistant.call(eq(UID), eq("research.evidence"), any())).thenReturn(Map.of(
                "publicSources", List.of(), "privateSources", List.of(), "checks", List.of(), "notices", List.of()));
        var answer = answer(DRIVER_REVIEW + "，不要联网", restricted, WORKBENCH_WITH_WEB);
        assertThat(answer.get("answer").toString()).contains("未取得该产品的 BOM 记录").doesNotContain("[M1]");
        verifyNoInteractions(resources, mapper, expansion);
        verify(assistant).call(UID, "research.evidence", Map.of(
                "topic", "driver_review", "publicQuery", "",
                "localQuery", "L100 驱动板 候选变更 评审 生效物料 工序 检验 版本"
        ));
    }

    private Map<String, Object> answer(String question, AuthorizationContext authorization, Map<String, Object> context) {
        return service.answerIfNeeded(question, List.of(), context, authorization, UID, System.currentTimeMillis(), ignored -> {
            throw new AssertionError("This question should not use the mixed research route");
        });
    }

    private void stubBom() {
        var products = new AiQueryResult("产品", "", List.of(), List.of(
                Map.of("productId", 3L, "productCode", "LAMP-BASE-L100", "productModel", "BASE-L100"),
                Map.of("productId", 4L, "productCode", "LAMP-L100", "productModel", "L100")), List.of());
        when(resources.query("mdm_product", Map.of("keyword", "L100"), owner)).thenReturn(products);
        when(mapper.selectReleasedBom(eq(4L), any(LocalDate.class))).thenReturn(Map.of("bomId", 8L));
        var bom = mock(BomExpansion.class);
        when(bom.bomCode()).thenReturn("BOM-L100");
        when(bom.bomVersion()).thenReturn("V2");
        when(bom.grossMaterials()).thenReturn(List.of(new BomExpansion.Demand(1L, "DRV-A", "驱动板",
                "RAW", "片", "", BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE, BigDecimal.ONE)));
        when(expansion.expand(eq(8L), eq(BigDecimal.ONE), any(LocalDate.class), eq(false))).thenReturn(bom);
    }
}
