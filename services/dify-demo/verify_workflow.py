"""Run the exported validator and templates offline to check the demo fixtures."""

import json
from pathlib import Path

import yaml
from jinja2 import Environment, StrictUndefined


ROOT = Path(__file__).resolve().parent
DSL = yaml.safe_load((ROOT / "workflow.yml").read_text(encoding="utf-8"))
GRAPH = DSL["workflow"]["graph"]
NODES = {node["id"]: node["data"] for node in GRAPH["nodes"]}
NODE_TYPES = {node_type: [] for node_type in ("start", "code", "if-else", "template-transform", "variable-aggregator", "end")}
for node_id, node in NODES.items():
    NODE_TYPES[node["type"]].append(node_id)


def one(node_type):
    node_id, = NODE_TYPES[node_type]
    return node_id, NODES[node_id]


def run_sample(inputs):
    start_id, start = one("start")
    code_id, code = one("code")
    branch_id, branch = one("if-else")
    aggregate_id, aggregate = one("variable-aggregator")
    _, end = one("end")
    graph_links = {(edge["source"], edge["sourceHandle"]): edge["target"] for edge in GRAPH["edges"]}
    input_names = {field["variable"] for field in start["variables"]}
    assert inputs.keys() <= input_names
    values = {start_id: {key: inputs.get(key, "") for key in input_names}}

    def node_inputs(node):
        return {variable["variable"]: values[source][name]
                for variable in node["variables"]
                for source, name in [variable["value_selector"]]}

    evaluator = {}
    exec(compile(code["code"], "workflow.yml Code node", "exec"), evaluator)
    values[code_id] = evaluator["main"](**node_inputs(code))
    assert set(values[code_id]) == set(code["outputs"])

    case, = branch["cases"]
    condition, = case["conditions"]
    source, output_name = condition["variable_selector"]
    assert condition["comparison_operator"] == "is"
    arm = case["case_id"] if values[source][output_name] == condition["value"] else "false"
    template_id = graph_links[branch_id, arm]
    assert graph_links[template_id, "source"] == aggregate_id
    template = NODES[template_id]
    rendered = Environment(undefined=StrictUndefined).from_string(template["template"]).render(node_inputs(template))
    assert [template_id, "output"] in aggregate["variables"]
    values[aggregate_id] = {"output": rendered}
    return {field["variable"]: values[node_id][name]
            for field in end["outputs"]
            for node_id, name in [field["value_selector"]]}


def load_sample(name):
    return json.loads((ROOT / f"{name}-input.json").read_text(encoding="utf-8"))["inputs"]


def main():
    assert DSL["app"]["mode"] == "workflow"
    assert DSL["dependencies"] == []
    ready_input = load_sample("ready")
    ready = run_sample(ready_input)
    assert ready["status"] == "READY_FOR_REVIEW"
    assert ready_input["work_order"] in ready["report"]
    assert ready_input["material_lot"] in ready["report"]
    assert "DRV-07" in ready["report"] and "质检复核" in ready["report"]
    assert ready["missing_evidence"] == ""

    missing = run_sample(load_sample("missing"))
    assert missing["status"] == "NEEDS_EVIDENCE"
    assert "物料批次" in missing["report"] and "05-闪烁故障排查.md" in missing["report"]
    assert "保留异常" in missing["report"] and "DRV-07" not in missing["report"]

    wrong_product = run_sample(dict(ready_input, product="L200"))
    assert wrong_product["status"] == "NEEDS_EVIDENCE"
    assert "适用范围" in wrong_product["report"]
    wrong_version = run_sample(dict(ready_input, evidence=ready_input["evidence"].replace("@v1:", "@v10:")))
    assert wrong_version["status"] == "NEEDS_EVIDENCE"
    assert "04-调光检验规范.md" in wrong_version["report"]
    print("4 offline DSL checks passed: complete, incomplete, wrong product, wrong version")


if __name__ == "__main__":
    main()
