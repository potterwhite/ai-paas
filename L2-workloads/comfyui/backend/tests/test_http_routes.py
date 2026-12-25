import asyncio
import os
import sys
import tempfile
import unittest
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import patch

from backend.http_routes import BatchService, register_routes
from backend.tests.test_comfy_batch import FakeComfyClient


class BatchServiceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.client = FakeComfyClient()
        self.service = BatchService(
            db_path=Path(self.temp.name) / "ledger.sqlite3",
            client=self.client,
        )

    def tearDown(self):
        self.temp.cleanup()

    def upload(self, name):
        return {"upload": {"name": name, "subfolder": "", "type": "input"}}

    def test_health_reports_image_version_from_runtime_environment(self):
        with patch.dict(os.environ, {"COMFY_APP_VERSION": "0.4.1"}):
            service = BatchService(
                db_path=Path(self.temp.name) / "version-ledger.sqlite3",
                client=self.client,
            )
        self.assertEqual(service.health()["version"], "0.4.1")

    def test_health_omits_absent_image_version(self):
        with patch.dict(os.environ, {}, clear=True):
            service = BatchService(
                db_path=Path(self.temp.name) / "version-less-ledger.sqlite3",
                client=self.client,
            )
        self.assertIsNone(service.health()["version"])

    def test_workflow_registry_exposes_all_modes(self):
        workflows = self.service.workflows()
        self.assertEqual(
            {item["id"] for item in workflows},
            {"h3-t2i", "h3-image-edit", "h3-mask-repair", "sam3-text-mask", "image-composite"},
        )
        t2i = next(item for item in workflows if item["id"] == "h3-t2i")
        self.assertNotIn("negativePrompt", t2i["bindings"])

    def test_t2i_batch_applies_ratio_resolution_and_consecutive_seeds(self):
        batch = self.service.submit({
            "workflowId": "h3-t2i",
            "count": 4,
            "ratio": "16:9",
            "megapixels": 2,
            "values": {"prompt": "a red apple", "seed": 100},
        })
        self.assertEqual(len(batch["jobs"]), 4)
        self.assertEqual(
            [job["params"]["seed"] for job in batch["jobs"]], [100, 101, 102, 103]
        )
        for prompt in self.client.prompts:
            self.assertEqual(prompt["43"]["inputs"]["value"], "a red apple")
            self.assertEqual(prompt["32"]["inputs"]["width"] % 32, 0)
            self.assertEqual(prompt["32"]["inputs"]["height"] % 32, 0)
        stored = self.service.get_batch(batch["id"])
        self.assertEqual(len(stored["jobs"]), 4)
        self.assertEqual(stored["jobs"][0]["prompt"], self.client.prompts[0])

    def test_mask_batch_records_source_and_mask_assets(self):
        batch = self.service.submit({
            "workflowId": "h3-mask-repair",
            "count": 2,
            "values": {
                "prompt": "repair the wheel",
                "promptExpansion": False,
                "megapixels": 8,
                "seed": 50,
                "maskModeExternal": True,
                "colorStrength": 0.5,
            },
            "inputs": {
                "source": self.upload("original.png"),
                "mask": self.upload("mask.png"),
            },
        })
        self.assertEqual(len(batch["jobs"]), 2)
        prompt = self.client.prompts[0]
        self.assertEqual(prompt["45"]["inputs"]["image"], "original.png")
        self.assertEqual(prompt["71"]["inputs"]["image"], "mask.png")
        self.assertEqual(prompt["78"]["inputs"]["value"], True)
        self.assertEqual(prompt["56"]["inputs"]["resize_type.megapixels"], 8)
        roles = {asset["role"] for asset in batch["jobs"][0]["assets"]}
        self.assertEqual(roles, {"source", "mask"})
        self.assertTrue(all(asset["sha256"] for asset in batch["jobs"][0]["assets"]))

    def test_binding_defaults_apply_to_direct_api_submissions(self):
        self.service.submit({
            "workflowId": "h3-mask-repair",
            "count": 2,
            "values": {"prompt": "repair the wheel", "seed": 50},
            "inputs": {
                "source": self.upload("original.png"),
                "mask": self.upload("mask.png"),
            },
        })
        prompt = self.client.prompts[0]
        self.assertEqual(prompt["78"]["inputs"]["value"], True)
        self.assertEqual(prompt["61"]["inputs"]["value"], True)
        self.assertEqual(prompt["85"]["inputs"]["strength"], 0.5)
        self.assertEqual(prompt["56"]["inputs"]["resize_type.megapixels"], 4)

    def complete_job(self, job):
        self.client.histories[job["prompt_id"]] = {
            "status": {"completed": True, "status_str": "success"},
            "outputs": {
                "9": {"images": [{
                    "filename": f"result-{job['id']}.png",
                    "subfolder": "",
                    "type": "output",
                }]},
            },
        }

    def test_hd_regeneration_reuses_inputs_and_seed_at_a_higher_native_resolution(self):
        batch = self.service.submit({
            "workflowId": "h3-mask-repair",
            "count": 2,
            "values": {
                "prompt": "repair the wheel",
                "promptExpansion": False,
                "megapixels": 4,
                "seed": 50,
                "maskModeExternal": True,
                "colorStrength": 0.25,
            },
            "inputs": {
                "source": self.upload("original.png"),
                "mask": self.upload("mask.png"),
            },
        })
        for job in batch["jobs"]:
            self.complete_job(job)
        synced = self.service.get_batch(batch["id"])
        selected = synced["jobs"][1]
        result_asset = next(
            asset for asset in selected["assets"] if asset["role"] == "result"
        )
        regenerated = self.service.regenerate(selected["id"], {
            "megapixels": 8,
            "resultAssetId": result_asset["id"],
        })

        self.assertEqual(regenerated["workflow_id"], "h3-mask-repair")
        self.assertEqual(regenerated["metadata"]["regeneratedFromJobId"], selected["id"])
        self.assertEqual(regenerated["metadata"]["regenerationTargetMegapixels"], 8)
        self.assertEqual(len(regenerated["jobs"]), 1)
        job = regenerated["jobs"][0]
        self.assertEqual(job["params"]["seed"], selected["params"]["seed"])
        self.assertEqual(job["parent_asset_id"], result_asset["id"])
        prompt = self.client.prompts[-1]
        self.assertEqual(prompt["56"]["inputs"]["resize_type.megapixels"], 8)
        self.assertEqual(prompt["61"]["inputs"]["value"], False)
        self.assertEqual(prompt["85"]["inputs"]["strength"], 0.25)
        self.assertEqual(prompt["45"]["inputs"]["image"], "original.png")
        self.assertEqual(prompt["71"]["inputs"]["image"], "mask.png")
        roles = {asset["role"] for asset in job["assets"]}
        self.assertTrue({"source", "mask"} <= roles)

        with self.assertRaises(ValueError):
            self.service.regenerate(selected["id"], {
                "megapixels": 4,
                "resultAssetId": result_asset["id"],
            })

    def test_hd_regeneration_for_t2i_preserves_ratio_and_selected_seed(self):
        batch = self.service.submit({
            "workflowId": "h3-t2i",
            "count": 4,
            "ratio": "16:9",
            "megapixels": 4,
            "values": {"prompt": "a red apple", "seed": 100},
        })
        for job in batch["jobs"]:
            self.complete_job(job)
        synced = self.service.get_batch(batch["id"])
        selected = synced["jobs"][2]
        result_asset = next(
            asset for asset in selected["assets"] if asset["role"] == "result"
        )
        old_width = selected["prompt"]["32"]["inputs"]["width"]
        old_height = selected["prompt"]["32"]["inputs"]["height"]
        regenerated = self.service.regenerate(selected["id"], {
            "megapixels": 8,
            "resultAssetId": result_asset["id"],
        })
        job = regenerated["jobs"][0]
        prompt = self.client.prompts[-1]
        self.assertEqual(job["params"]["seed"], 102)
        self.assertEqual(job["parent_asset_id"], result_asset["id"])
        self.assertGreater(prompt["32"]["inputs"]["width"] * prompt["32"]["inputs"]["height"],
                           old_width * old_height)
        new_ratio = prompt["32"]["inputs"]["width"] / prompt["32"]["inputs"]["height"]
        self.assertAlmostEqual(new_ratio, 16 / 9, delta=0.03)

        with self.assertRaises(ValueError):
            self.service.regenerate(selected["id"], {
                "megapixels": 4,
                "resultAssetId": result_asset["id"],
            })

    def test_hd_regeneration_rejects_non_generative_workflows(self):
        sam = self.service.submit({
            "workflowId": "sam3-text-mask",
            "values": {"samQuery": "wheel"},
            "inputs": {"source": self.upload("car.png")},
        })
        job = sam["jobs"][0]
        self.complete_job(job)
        synced = self.service.get_batch(sam["id"])
        job = synced["jobs"][0]
        result_asset = next(
            asset for asset in job["assets"] if asset["role"] == "result"
        )
        with self.assertRaises(ValueError):
            self.service.regenerate(job["id"], {
                "megapixels": 8,
                "resultAssetId": result_asset["id"],
            })

    def test_sam_preview_and_standalone_composite_need_no_seed(self):
        sam = self.service.submit({
            "workflowId": "sam3-text-mask",
            "values": {"samQuery": "wheel"},
            "inputs": {"source": self.upload("car.png")},
        })
        self.assertEqual(len(sam["jobs"]), 1)
        self.assertEqual(self.client.prompts[-1]["82"]["inputs"]["text"], "wheel")
        self.assertIsNone(sam["jobs"][0]["params"]["seed"])

        composite = self.service.submit({
            "workflowId": "image-composite",
            "values": {"colorStrength": 0},
            "inputs": {
                "source": self.upload("original.png"),
                "candidate": self.upload("candidate.png"),
                "mask": self.upload("mask.png"),
            },
        })
        self.assertEqual(len(composite["jobs"]), 1)
        prompt = self.client.prompts[-1]
        self.assertEqual(prompt["12"]["inputs"]["strength"], 0)
        self.assertEqual(prompt["8"]["inputs"]["destination"], ["1", 0])
        self.assertEqual(composite["jobs"][0]["parent_asset_id"], next(
            asset["id"] for asset in composite["jobs"][0]["assets"]
            if asset["role"] == "candidate"
        ))

    def test_existing_input_asset_avoids_reupload_and_preserves_lineage(self):
        first = self.service.submit({
            "workflowId": "h3-mask-repair",
            "count": 2,
            "values": {
                "prompt": "repair", "promptExpansion": True, "megapixels": 4,
                "seed": 1, "maskModeExternal": True, "colorStrength": 0.5,
            },
            "inputs": {
                "source": self.upload("original.png"),
                "mask": self.upload("mask.png"),
            },
        })
        source = next(
            asset for asset in first["jobs"][0]["assets"] if asset["role"] == "source"
        )
        second = self.service.submit({
            "workflowId": "h3-image-edit",
            "count": 1,
            "values": {"prompt": "continue", "promptExpansion": True, "megapixels": 4, "seed": 9},
            "inputs": {"source": {"assetId": source["id"]}},
            "parentAssetId": source["id"],
        })
        self.assertEqual(self.client.prompts[-1]["45"]["inputs"]["image"], "original.png")
        self.assertEqual(second["jobs"][0]["parent_asset_id"], source["id"])
        self.assertEqual(self.service.lineage(source["id"])[0]["id"], source["id"])

    def test_unknown_fields_and_invalid_counts_are_rejected(self):
        with self.assertRaises(ValueError):
            self.service.submit({
                "workflowId": "h3-t2i",
                "values": {"prompt": "x", "negativePrompt": "car"},
            })
        with self.assertRaises(ValueError):
            self.service.submit({
                "workflowId": "h3-t2i",
                "count": 3,
                "megapixels": 4,
                "values": {"prompt": "x", "seed": 1},
            })
        with self.assertRaises(ValueError):
            self.service.submit({
                "workflowId": "h3-mask-repair",
                "count": 2,
                "values": {"prompt": "x", "seed": 1},
                "inputs": {},
            })
        with self.assertRaises(ValueError):
            self.service.submit({
                "workflowId": "h3-t2i",
                "count": 4,
                "ratio": "1000000:1",
                "megapixels": 4,
                "values": {"prompt": "x", "seed": 1},
            })
        with self.assertRaises(ValueError):
            self.service.submit({
                "workflowId": "sam3-text-mask",
                "values": {"samQuery": "x" * 2001},
                "inputs": {"source": self.upload("car.png")},
            })


class ClientEntryRouteTests(unittest.TestCase):
    def test_client_directory_urls_serve_index(self):
        with tempfile.TemporaryDirectory() as temp:
            index = Path(temp) / "client" / "index.html"
            index.parent.mkdir()
            index.write_text("<!doctype html>", encoding="utf-8")
            handlers = {}

            class FakeRoutes:
                def get(self, path):
                    def register(handler):
                        handlers[path] = handler
                        return handler
                    return register

                def post(self, path):
                    return lambda handler: handler

            class FakeFileResponse:
                def __init__(self, path):
                    self.path = Path(path)

            server = SimpleNamespace(web_root=temp, routes=FakeRoutes())
            aiohttp_module = ModuleType("aiohttp")
            aiohttp_module.web = SimpleNamespace(FileResponse=FakeFileResponse)
            server_module = ModuleType("server")
            server_module.PromptServer = SimpleNamespace(instance=server)

            with patch.dict(sys.modules, {
                "aiohttp": aiohttp_module,
                "server": server_module,
            }):
                register_routes()

            for path in ("/client", "/client/"):
                self.assertIn(path, handlers)
                response = asyncio.run(handlers[path](None))
                self.assertEqual(response.path, index)


if __name__ == "__main__":
    unittest.main()
