package com.neuedu.ems.service.impl.ai;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.neuedu.ems.common.AuthorizationContext;
import com.neuedu.ems.entity.ai.AiChatMessage;
import com.neuedu.ems.exception.DataScopeAccessDeniedException;
import com.neuedu.ems.mapper.ai.AiDataQueryMapper;
import com.neuedu.ems.service.ai.AiQueryAccessPolicy;
import com.neuedu.ems.service.ai.AiReadOnlyQueryService;
import com.neuedu.ems.service.mdm.BomExpansionService;
import com.neuedu.ems.vo.mdm.BomExpansion;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.math.BigDecimal;
import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Function;
import java.util.regex.Pattern;
import java.util.stream.Collectors;

/** Ground a read-only workbench answer in the records and sources available to the current user. */
@Service
public class AiResearchService {
    private static final Logger LOG = LoggerFactory.getLogger(AiResearchService.class);
    private static final Pattern GREETING = Pattern.compile(
            "^(?:你好|您好|嗨|早上好|中午好|下午好|晚上好|在吗|hello|hi)[\\s。！!？?～~]*$", Pattern.CASE_INSENSITIVE);
    private static final Pattern PRODUCT = Pattern.compile("(?<![A-Za-z0-9])L(?:100|200)(?![A-Za-z0-9])", Pattern.CASE_INSENSITIVE);
    private static final Pattern DRIVER = Pattern.compile("驱动板|驱动器|调光驱动|LED\\s*驱动", Pattern.CASE_INSENSITIVE);
    private static final Pattern REVIEW = Pattern.compile("更换|换[一块个版板]|换驱动|替代|替换|变更|选型|评审|兼容|适配|影响哪");
    private static final Pattern DIAGNOSIS = Pattern.compile("闪烁|频闪|调光异常|亮度不稳");
    private static final Pattern INVESTIGATE = Pattern.compile("排查|怎么查|怎么修|可能原因|怎么回事|复测|检查哪些");
    private static final Pattern WEB = Pattern.compile(
            "联网|上网|网上|公开资料|公开标准|公开网页|厂商资料|厂家说明|厂商手册|官网|数据手册|datasheet|(?:IEC|CIE|IEEE)\\s*\\d",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern WEB_REFERENCE = Pattern.compile(
            "行业(?:标准|规范|指南|做法|案例|经验)|(?:技术|国家|国际|现行|最新)(?:标准|规范)|厂商(?:指导|指南|建议|规格书)");
    private static final Pattern LOCAL_ONLY = Pattern.compile(
            "(?:不要|不用|别|无需|不)(?:再)?(?:联网|上网|搜索公开资料)|(?:只|仅)(?:查|用)(?:内部|系统|本地)");
    private static final Pattern CLAUSE_BOUNDARY = Pattern.compile(
            "[，,。；;！!？?\\r\\n]+|(?:然后|同时|顺便|并且?|再|以及|和|与)(?=\\s*(?:联网|上网|网上|查|搜|参考|结合|对照|公开|行业))");
    private static final Pattern MES_RECORDS = Pattern.compile(
            "库存|批次|工单|订单|排产|产能|不良|合格率|报工|检验(?:记录|结果)|出入库|在制|设备(?:状态|停机)|BOM",
            Pattern.CASE_INSENSITIVE);
    private static final Pattern RECORD_NO = Pattern.compile(
            "(?<![A-Za-z0-9])(?:[A-Za-z0-9]{1,8}-)?(?:WO|PO|WR|QI|LOT|SO|BATCH)-[A-Za-z0-9_-]+", Pattern.CASE_INSENSITIVE);
    private static final Pattern PUBLIC_MODEL = Pattern.compile(
            "(?:厂商型号|厂家型号|公开型号)\\s*[:：为是]?\\s*([A-Za-z0-9][A-Za-z0-9._-]{2,34})", Pattern.CASE_INSENSITIVE);
    private static final Pattern DRIVE_MATERIAL = Pattern.compile("驱动|控制板|调光|DRV-|DRIVER", Pattern.CASE_INSENSITIVE);
    private static final Pattern BUSINESS_WRITE = Pattern.compile(
            "(?:创建|生成).{0,6}(?:订单|工单|领料单|派工单)|下达.{0,6}(?:工单|生产订单)|安排排产|提交(?:报工|检验)|确认(?:入库|出库|发货)");
    private static final Pattern PUBLIC_SCOPE_GUARD = Pattern.compile(
            "(?:公司内部|企业内部|内网|本公司|我的资料|内部文档|内部资料|私有资料|我们(?:的|厂))"
                    + "|(?:删除|修改|更改|更新|取消|关闭).{0,10}(?:工单|订单|报工|检验|入库|出库|库存)"
                    + "|(?:当前|实时|实际|今天|本周|现在|在制).{0,18}(?:工单|订单|报工|检验记录|库存|产量|不良率)"
                    + "|(?:工单|订单|报工|检验记录|库存|产量|不良率).{0,10}(?:当前|实时|实际|今天|本周|现在)");
    private static final String DRIVER_TERMS = "LED 调光驱动器 更换 选型 厂商数据手册 输出电流 调光接口 兼容性";
    private static final String FLICKER_TERMS = "LED 调光 低亮度闪烁 排查 调光器 驱动器兼容 厂商 技术指南";

    private final AiReadOnlyQueryService resources;
    private final AiDataQueryMapper mapper;
    private final BomExpansionService bomExpansion;
    private final PrivateAssistantClient privateAssistant;
    private final ObjectMapper json;

    public AiResearchService(AiReadOnlyQueryService resources, AiDataQueryMapper mapper, BomExpansionService bomExpansion,
                             PrivateAssistantClient privateAssistant, ObjectMapper json) {
        this.resources = resources;
        this.mapper = mapper;
        this.bomExpansion = bomExpansion;
        this.privateAssistant = privateAssistant;
        this.json = json;
    }

    public Map<String, Object> answerIfNeeded(String question, List<AiChatMessage> history, Map<String, Object> context,
                                              AuthorizationContext authorization, Long userId, long startedAt,
                                              Function<String, Map<String, Object>> businessAnswer) {
        Object source = context.get("source");
        boolean legacySearch = "ai-workbench-web".equals(source);
        if (userId == null) return null;
        if ("ai-workbench-public".equals(source)) {
            return answerPublic(question, context, userId, startedAt);
        }
        if (!legacySearch && !"ai-workbench".equals(source)) return null;
        if (GREETING.matcher(question.trim()).matches()) {
            return response("你好！我可以帮你查库存、工单和批次，也能结合内外资料核对质量异常与换件评审。",
                    "greeting", List.of(), List.of("查当前库存", "L100 想换驱动板，帮我做变更评审"), startedAt);
        }
        Plan plan = plan(question, history, legacySearch || Boolean.TRUE.equals(context.get("webSearch")));
        if (plan == null) return null;
        if (!plan.businessQuestion().isBlank()) {
            return supplementBusinessAnswer(businessAnswer.apply(plan.businessQuestion()), plan, userId, startedAt);
        }

        BomFacts bom = plan.needsBom() ? readBom(plan.product(), authorization) : null;
        Evidence evidence = loadEvidence(userId, plan);
        Map<String, Object> block = researchBlock(bom, evidence, viewActions(bom, plan, authorization));
        return response(compose(plan, bom, evidence), "work_research", List.of(block), List.of(), startedAt);
    }

    private Map<String, Object> answerPublic(String question, Map<String, Object> context, Long userId, long startedAt) {
        if (!Boolean.TRUE.equals(context.get("webSearch")) || BUSINESS_WRITE.matcher(question).find()
                || LOCAL_ONLY.matcher(question).find() || RECORD_NO.matcher(question).find()
                || PUBLIC_SCOPE_GUARD.matcher(question).find()) {
            return response("公开检索适用于公开主题。含内部单据号或办理要求的问题，请在工作台选择 MES 业务。",
                    "public_research", List.of(Map.of("type", "research", "sources", List.of())), List.of(), startedAt);
        }
        Plan plan = publicPlan(question);
        if (plan == null) {
            return response("请补充要核对的公开主题或标准名称。", "public_research",
                    List.of(Map.of("type", "research", "sources", List.of())), List.of(), startedAt);
        }
        Evidence evidence = loadEvidence(userId, plan);
        Map<String, Object> block = Map.of("type", "research", "sources", collectSources(null, evidence),
                "query", plan.publicQuery(), "notices", evidence.notices());
        return response(compose(plan, null, evidence), "public_research", List.of(block), List.of(), startedAt);
    }

    private Map<String, Object> supplementBusinessAnswer(Map<String, Object> base, Plan plan, Long userId, long startedAt) {
        if (base.get("command") != null || base.get("sequence") != null) return base;
        Evidence evidence = loadEvidence(userId, plan);
        List<Object> blocks = new ArrayList<>();
        if (base.get("blocks") instanceof List<?> businessBlocks) blocks.addAll(businessBlocks);
        blocks.add(researchBlock(null, evidence, List.of()));
        Map<String, Object> answer = new LinkedHashMap<>(base);
        answer.put("answer", asText(base.get("answer")) + "\n\n### 公开资料补充\n\n" + compose(plan, null, evidence));
        answer.put("blocks", blocks);
        answer.put("elapsedMs", System.currentTimeMillis() - startedAt);
        return answer;
    }

    private static Map<String, Object> researchBlock(BomFacts bom, Evidence evidence, List<Map<String, Object>> actions) {
        return Map.of("type", "research", "sources", collectSources(bom, evidence), "actions", actions);
    }

    static Plan plan(String question, List<AiChatMessage> history, boolean webEnabled) {
        if (BUSINESS_WRITE.matcher(question).find()) return null;
        boolean localOnly = LOCAL_ONLY.matcher(question).find();
        boolean externalRequested = !localOnly && wantsPublicSources(question, webEnabled);
        if (externalRequested) {
            Plan mixedPlan = planBusinessResearch(question, webEnabled);
            if (mixedPlan != null) return mixedPlan;
        }
        String topic;
        if (DRIVER.matcher(question).find() && REVIEW.matcher(question).find()) topic = "driver_review";
        else if (DIAGNOSIS.matcher(question).find() && INVESTIGATE.matcher(question).find()) topic = "troubleshooting";
        else return externalRequested ? publicPlan(question) : null;

        String product = modelOf(question, history);
        String manufacturerModel = match(PUBLIC_MODEL, question, 1);
        boolean driverReview = "driver_review".equals(topic);
        String terms = driverReview ? DRIVER_TERMS : FLICKER_TERMS;
        String publicQuery = !localOnly && (webEnabled || externalRequested) ? (manufacturerModel + " " + terms).trim() : "";
        String localQuery = product + (driverReview
                ? " 驱动板 候选变更 评审 生效物料 工序 检验 版本"
                : " 台灯 调光 闪烁 故障排查 工艺 检验");
        return new Plan(topic, product, manufacturerModel, publicQuery, localQuery.trim(), "");
    }

    private static boolean wantsPublicSources(String text, boolean webEnabled) {
        return WEB.matcher(text).find() || (webEnabled && WEB_REFERENCE.matcher(text).find());
    }

    private static Plan planBusinessResearch(String question, boolean webEnabled) {
        List<String> internal = new ArrayList<>();
        List<String> external = new ArrayList<>();
        for (String raw : CLAUSE_BOUNDARY.split(question)) {
            String clause = raw.strip();
            if (clause.isEmpty()) continue;
            (wantsPublicSources(clause, webEnabled) ? external : internal).add(clause);
        }
        String businessQuestion = String.join("，", internal);
        String businessTopic = match(MES_RECORDS, businessQuestion, 0);
        String terms = publicQuery(String.join("，", external));
        if (businessTopic.isEmpty() || terms.isBlank()) return null;
        // Include a generic subject so a request like “参考行业做法” has useful search context.
        String publicTerms = truncate("制造业 " + businessTopic + " " + terms, 128);
        return new Plan("public", "", "", publicTerms, "", businessQuestion);
    }

    private static Plan publicPlan(String question) {
        String terms = publicQuery(question);
        return terms.isBlank() ? null : new Plan("public", "", "", terms, "", "");
    }

    private static String modelOf(String question, List<AiChatMessage> history) {
        var all = PRODUCT.matcher(question).results().map(m -> m.group().toUpperCase(Locale.ROOT)).distinct().toList();
        if (all.size() == 1) return all.get(0);
        if (!all.isEmpty() || !question.matches("(?s)^(?:那|这|它|该|刚才).*$")) return "";
        for (int i = history.size() - 1; i >= 0; i--) {
            AiChatMessage previous = history.get(i);
            if (previous == null || !"user".equals(previous.getRole()) || previous.getContent() == null) continue;
            var models = PRODUCT.matcher(previous.getContent()).results()
                    .map(m -> m.group().toUpperCase(Locale.ROOT)).distinct().toList();
            return models.size() == 1 ? models.get(0) : "";
        }
        return "";
    }

    private static String publicQuery(String question) {
        String terms = RECORD_NO.matcher(question).replaceAll(" ")
                .replaceAll("^(?:请|帮我|能不能|可以|麻烦)?\\s*(?:然后|顺便|同时|再)?\\s*(?:联网|上网|网上)?\\s*(?:帮我)?(?:搜(?:索)?|查(?:一下|一查)?|找(?:一下)?)?", "")
                .replaceAll("\\s+", " ").strip();
        return truncate(terms, 128);
    }

    private static String match(Pattern pattern, String text, int group) {
        var matcher = pattern.matcher(text);
        return matcher.find() ? matcher.group(group) : "";
    }

    private BomFacts readBom(String product, AuthorizationContext authorization) {
        if (product.isEmpty()) return new BomFacts(null, "", "补充产品型号后，可核对当前生效的 BOM。");
        if (!AiQueryAccessPolicy.allowed(authorization, "bom_requirement")) {
            return new BomFacts(null, "", "当前账号未取得该产品的 BOM 记录。");
        }
        try {
            List<Map<String, Object>> candidates = resources.query("mdm_product", Map.of("keyword", product), authorization).getRows();
            List<Map<String, Object>> exactCode = candidates.stream()
                    .filter(row -> product.equalsIgnoreCase(asText(row.get("productCode")))).toList();
            List<Map<String, Object>> exactModel = candidates.stream()
                    .filter(row -> product.equalsIgnoreCase(asText(row.get("productModel")))).toList();
            List<Map<String, Object>> exact = !exactCode.isEmpty() ? exactCode : !exactModel.isEmpty() ? exactModel : candidates.stream()
                    .filter(row -> PRODUCT.matcher(asText(row.get("productCode")) + " "
                                    + asText(row.get("productModel")) + " " + asText(row.get("productName")))
                            .results().anyMatch(match -> product.equalsIgnoreCase(match.group())))
                     .toList();
            if (exact.size() != 1 || !(exact.getFirst().get("productId") instanceof Number productId)) {
                return new BomFacts(null, "", "未定位到唯一的 " + product + " 产品记录，请核对产品编码。");
            }
            LocalDate today = LocalDate.now();
            Map<String, Object> header = mapper.selectReleasedBom(productId.longValue(), today);
            if (header == null || !(header.get("bomId") instanceof Number bomId)) {
                return new BomFacts(null, "", product + " 当前没有查到已发布且生效的 BOM。");
            }
            BomExpansion expansion = bomExpansion.expand(bomId.longValue(), BigDecimal.ONE, today, false);
            String title = product + " 生效 BOM " + expansion.bomCode() + " · " + expansion.bomVersion();
            List<BomExpansion.Demand> materials = expansion.grossMaterials() == null ? List.of() : expansion.grossMaterials();
            String parts = materials.stream()
                    .filter(row -> DRIVE_MATERIAL.matcher(asText(row.materialName()) + " " + asText(row.materialCode())).find())
                    .limit(5).map(row -> row.materialName() + "（" + row.materialCode() + "）")
                    .collect(Collectors.joining("、"));
            String detail = parts.isEmpty() ? "请在这个版本中核对现用驱动器的物料编码。" : "驱动及控制相关物料包括 " + parts + "。";
            return new BomFacts(bomId.longValue(), title, detail);
        } catch (DataScopeAccessDeniedException denied) {
            return new BomFacts(null, "", "当前账号未取得该产品的主数据，暂无法定位生效 BOM。");
        } catch (RuntimeException failure) {
            LOG.warn("Research BOM lookup unavailable: {}", failure.getClass().getSimpleName());
            return new BomFacts(null, "", "这次未能读取生效 BOM，可以稍后重新核对。");
        }
    }

    private Evidence loadEvidence(Long userId, Plan plan) {
        try {
            Object result = privateAssistant.call(userId, "research.evidence", Map.of(
                    "topic", plan.topic(), "publicQuery", plan.publicQuery(), "localQuery", plan.localQuery()));
            return json.convertValue(result, Evidence.class);
        } catch (RuntimeException failure) {
            LOG.warn("Research evidence unavailable: {}", failure.getClass().getSimpleName());
            return new Evidence(List.of(), List.of(), List.of(), List.of("这次未能读取补充资料"));
        }
    }

    private static List<Map<String, Object>> collectSources(BomFacts bom, Evidence evidence) {
        List<Map<String, Object>> sources = new ArrayList<>();
        if (bom != null && bom.id() != null) {
            sources.add(Map.of("kind", "mes", "id", "M1", "name", bom.title(), "text", bom.detail()));
        }
        evidence.privateSources().forEach(row -> sources.add(Map.of(
                "kind", "document", "id", row.id(), "documentId", row.documentId(),
                "version", row.version(), "hash", row.hash(), "locator", row.locator())));
        evidence.publicSources().forEach(row -> sources.add(Map.of(
                "kind", "web", "id", row.id(), "name", row.title(), "url", row.url(),
                "site", row.site(), "date", row.date(), "text", row.excerpt())));
        return sources;
    }

    private static List<Map<String, Object>> viewActions(BomFacts bom, Plan plan, AuthorizationContext authorization) {
        List<Map<String, Object>> actions = new ArrayList<>();
        if (bom != null && bom.id() != null) {
            String route = authorization.hasPermission("mdm:bom:expand") ? "/mdm/bom-explorer" : "/mdm/boms";
            String key = "/mdm/bom-explorer".equals(route) ? "bomId" : "focus";
            actions.add(view("research-bom", "查看生效 BOM", route, Map.of(key, bom.id())));
        }
        if (plan.isWorkTopic() && authorization.hasPermission("qms:inspection-order:view")) {
            actions.add(view("research-inspection", "核对检验记录", "/qms/inspection-orders", Map.of()));
        }
        return actions;
    }

    private static Map<String, Object> view(String code, String label, String route, Map<String, Object> params) {
        return Map.of("kind", "view", "code", code, "label", label, "route", route, "params", params);
    }

    private static String compose(Plan plan, BomFacts bom, Evidence evidence) {
        List<String> lines = new ArrayList<>();
        if ("driver_review".equals(plan.topic())) {
            lines.add("先做驱动板变更评审。把候选件和现用件的规格、接口及检验要求逐项对上，再确定试制与复测范围。");
        } else if ("troubleshooting".equals(plan.topic())) {
            lines.add("先记录发生闪烁的档位、批次和工位，再对照内部检验要求与厂商指导安排复测。");
        }
        if (bom != null) lines.add(bom.id() == null ? bom.detail() : bom.title() + "。 " + bom.detail() + " [M1]");

        if (!evidence.privateSources().isEmpty()) {
            String refs = evidence.privateSources().stream().limit(3)
                    .map(row -> "[" + row.id() + "]").collect(Collectors.joining(" "));
            lines.add("已找到可核对的内部资料，在出处中查看对应工序和检验原文。 " + refs);
            if (bom != null && bom.id() != null && evidence.privateSources().stream().anyMatch(AiResearchService::teachingExample)) {
                lines.add("内部出处包含教学样例，现用物料以生效 BOM [M1] 为准。");
            }
        } else if (plan.isWorkTopic()) {
            lines.add("内部资料中暂未定位到相关的变更记录或检验要求。");
        }
        for (Check check : evidence.checks()) {
            String refs = check.sources().stream().distinct().map(id -> "[" + id + "]").collect(Collectors.joining(" "));
            lines.add(check.text() + " " + refs);
        }
        if (evidence.checks().isEmpty() && !plan.isWorkTopic()) {
            evidence.publicSources().stream().filter(row -> !row.excerpt().isBlank()).limit(2)
                    .forEach(row -> lines.add("网页摘录：" + truncate(row.excerpt(), 240) + " [" + row.id() + "]"));
        }
        if ("driver_review".equals(plan.topic())) {
            lines.add("请核对候选件的输出参数、调光方式和接插安装，再用现行检验依据复核调光与闪烁。"
                    + (plan.manufacturerModel().isEmpty() ? "补上候选件的厂商型号后，可以继续查对应的数据手册。" : ""));
        }
        if (!evidence.notices().isEmpty()) lines.add(String.join("。", new LinkedHashSet<>(evidence.notices())) + "。");
        return lines.isEmpty() ? "这次没有找到足够依据。可以带上产品、设备型号或规范名称继续查证。" : String.join("\n\n", lines);
    }

    private static Map<String, Object> response(String answer, String intent, List<Map<String, Object>> blocks,
                                                 List<String> suggestions, long startedAt) {
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("answer", answer);
        data.put("intent", intent);
        data.put("blocks", blocks);
        data.put("suggestions", suggestions);
        data.put("model", "greeting".equals(intent) ? "RULE_ROUTER" : "WORK_RESEARCH");
        data.put("elapsedMs", System.currentTimeMillis() - startedAt);
        data.put("generatedAt", LocalDateTime.now());
        return data;
    }

    private static String asText(Object value) {
        return value == null ? "" : value.toString();
    }

    private static boolean teachingExample(PrivateSource source) {
        return asText(source.name()).matches("(?s).*(?:合成|教学|样例|示例).*")
                || asText(source.text()).startsWith("合成教学");
    }

    private static String truncate(String text, int max) {
        int count = text.codePointCount(0, text.length());
        return count <= max ? text : text.substring(0, text.offsetByCodePoints(0, max)).stripTrailing();
    }

    record Plan(String topic, String product, String manufacturerModel, String publicQuery, String localQuery,
                String businessQuestion) {
        boolean isWorkTopic() { return !"public".equals(topic); }
        boolean needsBom() { return "driver_review".equals(topic); }
    }
    record BomFacts(Long id, String title, String detail) {}
    record PrivateSource(String id, String documentId, String name, int version, String hash, String locator, String text) {}
    record PublicSource(String id, String url, String title, String site, String excerpt, String date, boolean readable) {}
    record Check(String text, List<String> sources) {}
    record Evidence(List<PrivateSource> privateSources, List<PublicSource> publicSources, List<Check> checks,
                    List<String> notices) {}
}
