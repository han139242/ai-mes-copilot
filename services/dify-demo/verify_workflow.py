"""Run the exported validator, AI parser, fail-branch, and templates offline."""

import json
import re
from pathlib import Path

import yaml

try:
    from jinja2 import Environment, StrictUndefined
except ImportError:  # pragma: no cover - stdlib fallback when jinja2 is absent
    Environment = None
    StrictUndefined = None


ROOT = Path(__file__).resolve().parent
DSL = yaml.safe_load((ROOT / "workflow.yml").read_text(encoding="utf-8"))
GRAPH = DSL["workflow"]["graph"]
NODES = {node["id"]: node["data"] for node in GRAPH["nodes"]}
LINKS = {(edge["source"], edge["sourceHandle"]): edge["target"] for edge in GRAPH["edges"]}


def eval_code(node_id, values):
    node = NODES[node_id]
    kwargs = {
        variable["variable"]: values[source][name]
        for variable in node["variables"]
        for source, name in [variable["value_selector"]]
    }
    ns = {}
    exec(compile(node["code"], f"workflow.yml Code node {node_id}", "exec"), ns)
    out = ns["main"](**kwargs)
    assert set(out) == set(node["outputs"])
    return out


def eval_template(node_id, values):
    node = NODES[node_id]
    kwargs = {
        variable["variable"]: values[source][name]
        for variable in node["variables"]
        for source, name in [variable["value_selector"]]
    }
    if Environment is not None:
        return {"output": Environment(undefined=StrictUndefined).from_string(node["template"]).render(kwargs)}

    def replace(match):
        key = match.group(1).strip()
        if key not in kwargs:
            raise KeyError(f"Undefined template variable {key!r} in node {node_id}")
        return str(kwargs[key])

    return {"output": re.sub(r"\{\{\s*([^}]+?)\s*\}\}", replace, node["template"])}


def eval_if(node_id, values):
    branch = NODES[node_id]
    case, = branch["cases"]
    condition, = case["conditions"]
    source, output_name = condition["variable_selector"]
    assert condition["comparison_operator"] == "is"
    arm = case["case_id"] if values[source][output_name] == condition["value"] else "false"
    return LINKS[node_id, arm]


def run_sample(inputs, *, http_result=None, http_fail=False):
    start = NODES["1000000000001"]
    input_names = {field["variable"] for field in start["variables"]}
    assert inputs.keys() <= input_names
    values = {
        "1000000000001": {
            field["variable"]: inputs.get(field["variable"], field.get("default", ""))
            for field in start["variables"]
        }
    }
    values["1000000000002"] = eval_code("1000000000002", values)
    next_id = eval_if("1000000000003", values)
    if NODES[next_id]["type"] == "if-else":
        next_id = eval_if(next_id, values)

    if NODES[next_id]["type"] == "http-request":
        assert NODES[next_id]["error_strategy"] == "fail-branch"
        assert "{{#env.DEEPSEEK_API_KEY#}}" in NODES[next_id]["authorization"]["config"]["api_key"]
        if http_fail:
            fallback_id = LINKS[next_id, "fail-branch"]
            values[fallback_id] = eval_template(fallback_id, values)
            terminal_id = fallback_id
        else:
            values[next_id] = http_result or {
                "status_code": 200,
                "body": json.dumps({
                    "model": "deepseek-flash",
                    "usage": {"total_tokens": 256},
                    "choices": [{"message": {"content": "### 1. 根因研判要点\n检查 DRV-07 驱动板批次与 PROC-DIM 接线。"}}],
                }, ensure_ascii=False),
            }
            parser_id = LINKS[next_id, "source"]
            values[parser_id] = eval_code(parser_id, values)
            terminal_id = parser_id
    else:
        values[next_id] = eval_template(next_id, values)
        terminal_id = next_id

    aggregate_id = LINKS[terminal_id, "source"]
    assert NODES[aggregate_id]["type"] == "variable-aggregator"
    assert [terminal_id, "output"] in NODES[aggregate_id]["variables"]
    values[aggregate_id] = {"output": values[terminal_id]["output"]}

    end_id = LINKS[aggregate_id, "source"]
    end = NODES[end_id]
    return {
        field["variable"]: values[node_id][name]
        for field in end["outputs"]
        for node_id, name in [field["value_selector"]]
    }


def load_sample(name):
    return json.loads((ROOT / f"{name}-input.json").read_text(encoding="utf-8"))["inputs"]


def main():
    assert DSL["app"]["mode"] == "workflow"
    assert DSL["dependencies"] == []
    env_vars = DSL["workflow"]["environment_variables"]
    assert any(v["name"] == "DEEPSEEK_API_KEY" and v["value_type"] == "secret" and v["value"] == "" for v in env_vars)
    # All 7 business inputs are visible (not hidden) for live classroom interaction.
    for field in NODES["1000000000001"]["variables"]:
        assert not field.get("hide"), f"field {field['variable']} should be visible"

    ready_input = load_sample("ready")
    ai_preset = {"sample": "依据齐全 · AI 深度研判"}
    ai_ready = run_sample(ai_preset)
    assert ai_ready["status"] == "READY_FOR_REVIEW"
    assert "DeepSeek" in ai_ready["report"] and "DRV-07" in ai_ready["report"]
    assert ready_input["work_order"] in ai_ready["report"]

    offline_ready = run_sample({"sample": "依据齐全 · 本地规则（0 Token）"})
    assert offline_ready["status"] == "READY_FOR_REVIEW"
    assert "DRV-07" in offline_ready["report"] and "质检复核" in offline_ready["report"]

    fallback_net = run_sample({"sample": "依据齐全 · AI 深度研判"}, http_fail=True)
    assert fallback_net["status"] == "READY_FOR_REVIEW"
    assert "离线自动降级" in fallback_net["report"] and "DRV-07" in fallback_net["report"]

    fallback_http = run_sample({"sample": "依据齐全 · AI 深度研判"}, http_result={"status_code": 401, "body": "{}"})
    assert fallback_http["status"] == "READY_FOR_REVIEW"
    assert "HTTP 401" in fallback_http["report"] and "DRV-07" in fallback_http["report"]

    missing = run_sample(load_sample("missing"))
    assert missing["status"] == "NEEDS_EVIDENCE"
    assert missing["report"].count("物料批次") == 1
    assert missing["report"].count("05-闪烁故障排查.md") == 1
    assert "保留异常" in missing["report"] and "DRV-07" not in missing["report"]

    assert run_sample({"sample": "待补资料 · 拦截缺项"}) == missing
    assert run_sample({}) == offline_ready
    assert run_sample(ready_input) == offline_ready

    wrong_product = run_sample(dict(ready_input, product="L200"))
    assert wrong_product["status"] == "NEEDS_EVIDENCE"
    assert "确认产品型号和异常编号" in wrong_product["report"]

    wrong_version = run_sample(dict(ready_input, evidence=ready_input["evidence"].replace("@v1:", "@v10:")))
    assert wrong_version["status"] == "NEEDS_EVIDENCE"
    assert "04-调光检验规范.md" in wrong_version["report"]

    partial_obs = run_sample({"sample": "依据齐全 · AI 深度研判", "observation": "中档闪烁且伴随轻微滋滋异响"})
    assert partial_obs["status"] == "NEEDS_EVIDENCE"
    assert "物料批次" in partial_obs["missing_evidence"] and "05-闪烁故障排查.md" in partial_obs["missing_evidence"]

    partial_prod = run_sample({"sample": "依据齐全 · AI 深度研判", "product": "L100"})
    assert partial_prod["status"] == "NEEDS_EVIDENCE"
    partial_order = run_sample({"work_order": "WO-DEMO-MANUAL-01"})
    assert partial_order["status"] == "NEEDS_EVIDENCE"
    assert "物料批次" in partial_order["missing_evidence"] and "LOT-DEMO-DRV07-01" not in partial_order["report"]

    def start_values(inputs):
        return {"1000000000001": {key: inputs.get(key, "") for key in (
            "sample", "product", "defect", "work_order", "material_lot", "observed_level", "observation", "evidence",
        )}}

    validated = eval_code("1000000000002", start_values(ai_preset))
    assert validated["use_ai"] == "true"
    for key in ready_input:
        assert eval_code("1000000000002", start_values(dict(ai_preset, **{key: ready_input[key]})))["use_ai"] == "false"
    original_context = json.loads(validated["llm_payload"])["messages"][1]["content"]
    originals = ROOT.parent / "private-assistant" / "examples" / "lamp-showcase"
    for name, lines in [("04-调光检验规范.md", [7, 9, 11]), ("05-闪烁故障排查.md", [7, 9])]:
        source = (originals / name).read_text(encoding="utf-8").splitlines()
        for line in lines:
            assert f"{name}@v1:{line}：{source[line - 1]}" in original_context

    print("Dify offline checks passed: AI preset, exact evidence, custom-field local processing, failure fallback, required fields and version guards")


if __name__ == "__main__":
    main()
