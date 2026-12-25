import hashlib
import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / "assets" / "workflows"
API_WORKFLOWS = WORKFLOWS / "api"
CANVAS_BY_API = {
    "minimax_h3_text_to_image.prompt.json": "1_t2i_文生图.json",
    "minimax_h3_inpaint_composite.prompt.json": "4_edit_局部修复.json",
    "minimax_h3_sam3_inpaint.prompt.json": "6_edit_文字选区并修复.json",
    "sam3_text_mask.prompt.json": "3_edit_文字选区.json",
    "image_composite_masked.prompt.json": "5_edit_独立区域合成.json",
}


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


class WorkflowAssetTests(unittest.TestCase):
    def test_manifest_covers_every_canvas_and_matches_bytes(self):
        rows = []
        for line in (ROOT / "manifests" / "assets.tsv").read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            columns = line.split("\t")
            self.assertEqual(len(columns), 6)
            if columns[0] == "workflow" and columns[1] == "bundled":
                rows.append(columns)

        declared = {row[3] for row in rows}
        actual = {path.name for path in WORKFLOWS.glob("*.json")}
        self.assertEqual(declared, actual)
        prefixes = sorted(int(name.split("_", 1)[0]) for name in declared)
        self.assertEqual(prefixes, list(range(1, len(rows) + 1)))
        ordered_rows = sorted(rows, key=lambda row: int(row[3].split("_", 1)[0]))
        groups = [row[3].split("_", 2)[1] for row in ordered_rows]
        self.assertEqual(groups, ["t2i"] + ["edit"] * 5)
        for row in rows:
            path = WORKFLOWS / row[3]
            data = path.read_bytes()
            self.assertEqual(len(data), int(row[4]), row[3])
            self.assertEqual(hashlib.sha256(data).hexdigest(), row[5], row[3])

        rename_path = ROOT / "manifests" / "renamed-workflows.tsv"
        for line in rename_path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            columns = line.split("\t")
            self.assertEqual(len(columns), 3)
            self.assertNotIn(columns[1], declared, "old name must not be reinstalled")
            self.assertIn(columns[2], declared, "rename target must be installed")

    def test_client_names_match_installed_comfyui_canvas_names(self):
        index_path = ROOT / "client" / "workflows" / "index.json"
        index = read_json(index_path)
        for position, item in enumerate(index["workflows"], start=1):
            with self.subTest(workflow=item["id"]):
                definition_path = index_path.parent / item["definition"]
                definition = read_json(definition_path)
                display_name = definition["name"]
                expected_group = "t2i" if position == 1 else "edit"
                self.assertRegex(display_name, rf"^{position}_{expected_group}_")

                ui_path = (index_path.parent / item["uiWorkflow"]).resolve()
                self.assertTrue(ui_path.is_file(), ui_path)
                canvas_stem = ui_path.name.removesuffix(".json").removesuffix(".ui")
                canvas_name = f"{canvas_stem}.json"
                self.assertEqual(canvas_name, f"{display_name}.json")
                self.assertTrue((WORKFLOWS / canvas_name).is_file(), canvas_name)

    def test_save_image_nodes_include_required_filename_prefix(self):
        api_paths = sorted(API_WORKFLOWS.glob("*.prompt.json"))
        api_paths.append(ROOT / "client" / "workflows" / "h3-image-edit.prompt.json")
        for api_path in api_paths:
            prompt = read_json(api_path)
            for node_id, node in prompt.items():
                if node["class_type"] != "SaveImage":
                    continue
                with self.subTest(workflow=api_path.name, node=node_id):
                    self.assertIn("images", node["inputs"])
                    self.assertTrue(node["inputs"].get("filename_prefix"))

    def test_every_api_template_matches_its_canvas_graph(self):
        api_paths = sorted(API_WORKFLOWS.glob("*.prompt.json"))
        self.assertGreaterEqual(len(api_paths), 3)
        for api_path in api_paths:
            with self.subTest(workflow=api_path.name):
                prompt = read_json(api_path)
                canvas_path = WORKFLOWS / CANVAS_BY_API[api_path.name]
                self.assertTrue(canvas_path.exists(), canvas_path)
                canvas = read_json(canvas_path)
                nodes = {str(node["id"]): node for node in canvas["nodes"]}
                links = {link[0]: link for link in canvas["links"]}

                for link in canvas["links"]:
                    self.assertEqual(len(link), 6)
                    link_id, origin, origin_slot, target, target_slot, link_type = link
                    origin_node = nodes[str(origin)]
                    target_node = nodes[str(target)]
                    self.assertLess(origin_slot, len(origin_node.get("outputs", [])))
                    self.assertLess(target_slot, len(target_node.get("inputs", [])))
                    self.assertIn(
                        link_id, origin_node["outputs"][origin_slot].get("links") or [],
                    )
                    self.assertEqual(target_node["inputs"][target_slot]["link"], link_id)
                    target_type = target_node["inputs"][target_slot]["type"]
                    allowed_types = target_type.split(",")
                    self.assertTrue(
                        link_type in allowed_types or target_type in {"*", "COMFY_MATCHTYPE_V3"},
                        f"link {link_id}: {link_type} not accepted by {target_type}",
                    )

                for node in canvas["nodes"]:
                    for slot_index, input_slot in enumerate(node.get("inputs", [])):
                        link_id = input_slot.get("link")
                        if link_id is None:
                            continue
                        self.assertIn(link_id, links)
                        link = links[link_id]
                        self.assertEqual(link[3], node["id"])
                        self.assertEqual(link[4], slot_index)

                for node_id, api_node in prompt.items():
                    self.assertIn(node_id, nodes)
                    canvas_node = nodes[node_id]
                    self.assertEqual(api_node["class_type"], canvas_node["type"])
                    for input_name, value in api_node["inputs"].items():
                        self.assertFalse(
                            isinstance(value, dict),
                            f"{node_id}.{input_name} must use flattened API keys",
                        )
                        if not (
                            isinstance(value, list) and len(value) == 2
                            and isinstance(value[0], str)
                        ):
                            continue
                        canvas_input = next(
                            (slot for slot in canvas_node.get("inputs", [])
                             if slot["name"] == input_name),
                            None,
                        )
                        self.assertIsNotNone(
                            canvas_input,
                            f"{api_path.name}: {node_id}.{input_name} missing canvas slot",
                        )
                        link = links.get(canvas_input["link"])
                        self.assertIsNotNone(link)
                        self.assertEqual(str(link[1]), value[0])
                        self.assertEqual(link[2], value[1])

    def test_h3_inpaint_uses_manual_or_external_mask_and_composites(self):
        prompt = read_json(API_WORKFLOWS / "minimax_h3_inpaint_composite.prompt.json")
        self.assertEqual(prompt["71"]["class_type"], "LoadImageMask")
        self.assertEqual(prompt["72"]["inputs"]["mask"], ["77", 0])
        self.assertEqual(prompt["77"]["inputs"]["on_false"], ["45", 1])
        self.assertEqual(prompt["77"]["inputs"]["on_true"], ["71", 0])
        self.assertEqual(prompt["74"]["class_type"], "ImageBlur")
        self.assertEqual(prompt["75"]["inputs"]["channel"], "red")
        self.assertEqual(prompt["76"]["inputs"]["destination"], ["45", 0])
        self.assertEqual(prompt["76"]["inputs"]["source"], ["85", 0])
        self.assertEqual(prompt["85"]["class_type"], "ColorTransfer")
        self.assertEqual(prompt["85"]["inputs"]["image_target"], ["42", 0])
        self.assertEqual(prompt["85"]["inputs"]["image_ref"], ["45", 0])
        self.assertEqual(prompt["76"]["inputs"]["mask"], ["75", 0])
        self.assertTrue(prompt["76"]["inputs"]["resize_source"])
        self.assertEqual(prompt["9"]["inputs"]["images"], ["76", 0])
        self.assertEqual(prompt["38"]["class_type"], "KSampler")

    def test_sam3_workflow_can_fall_back_to_manual_or_external_mask(self):
        prompt = read_json(API_WORKFLOWS / "minimax_h3_sam3_inpaint.prompt.json")
        self.assertEqual(prompt["80"]["class_type"], "SAM3_Detect")
        self.assertEqual(prompt["80"]["inputs"]["image"], ["45", 0])
        self.assertEqual(prompt["80"]["inputs"]["conditioning"], ["82", 0])
        self.assertEqual(prompt["81"]["inputs"]["ckpt_name"], "sam3.1_multiplex_fp16.safetensors")
        self.assertEqual(prompt["83"]["inputs"]["on_false"], ["77", 0])
        self.assertEqual(prompt["83"]["inputs"]["on_true"], ["80", 0])
        self.assertEqual(prompt["72"]["inputs"]["mask"], ["83", 0])
        self.assertEqual(prompt["76"]["inputs"]["mask"], ["75", 0])

    def test_standalone_composite_needs_no_sampler(self):
        prompt = read_json(API_WORKFLOWS / "image_composite_masked.prompt.json")
        self.assertFalse(any(
            node["class_type"] == "KSampler" for node in prompt.values()
        ))
        self.assertEqual(prompt["8"]["inputs"]["destination"], ["1", 0])
        self.assertEqual(prompt["8"]["inputs"]["source"], ["12", 0])
        self.assertEqual(prompt["12"]["inputs"]["image_target"], ["2", 0])
        self.assertEqual(prompt["12"]["inputs"]["image_ref"], ["1", 0])
        self.assertEqual(prompt["8"]["inputs"]["mask"], ["7", 0])
        self.assertEqual(prompt["9"]["inputs"]["images"], ["8", 0])


if __name__ == "__main__":
    unittest.main()
