import copy
import json
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from backend import comfy_batch


def template():
    return {
        "32": {
            "class_type": "MiniMaxH3ImageConditioning",
            "inputs": {
                "prompt": ["43", 0],
                "resize_type": "scale total pixels",
                "resize_type.megapixels": 16,
            },
        },
        "38": {"class_type": "KSampler", "inputs": {"seed": 0}},
        "43": {"class_type": "PrimitiveStringMultiline", "inputs": {"value": ""}},
        "45": {"class_type": "LoadImage", "inputs": {"image": ""}},
        "9": {"class_type": "SaveImage", "inputs": {"images": ["42", 0]}},
    }


class FakeComfyClient:
    def __init__(self):
        self.prompts = []
        self.fail_on_call = set()
        self.histories = {}
        self.uploaded_bytes = []

    def upload_image(self, path):
        return {"name": f"uploaded-{Path(path).name}", "subfolder": "", "type": "input"}

    def upload_image_bytes(self, content, original_name):
        self.uploaded_bytes.append((content, original_name))
        return {"name": f"promoted-{original_name}", "subfolder": "", "type": "input"}

    def submit_prompt(self, prompt, *, ui_workflow=None, metadata=None):
        call = len(self.prompts) + 1
        self.prompts.append(copy.deepcopy(prompt))
        if call in self.fail_on_call:
            raise comfy_batch.ComfyError("simulated validation failure")
        return f"prompt-{call}"

    def history(self, prompt_id):
        return {prompt_id: self.histories.get(prompt_id, {})}

    def queue(self):
        return {"queue_running": [], "queue_pending": []}

    def view_image(self, image):
        return b"fake-png-bytes"


class BatchCoreTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.template_path = self.root / "template.prompt.json"
        self.template_path.write_text(json.dumps(template()), encoding="utf-8")
        self.client = FakeComfyClient()
        self.ledger = comfy_batch.Ledger(":memory:")

    def tearDown(self):
        self.ledger.close()
        self.temp.cleanup()

    def submit(self, **kwargs):
        arguments = {
            "workflow_id": "test-workflow",
            "template_path": self.template_path,
        }
        arguments.update(kwargs)
        return comfy_batch.submit_batch(self.client, self.ledger, **arguments)

    def test_batch_seeds_overrides_and_exact_prompts_are_persisted(self):
        result = self.submit(
            count=4,
            seed=100,
            overrides={
                "43.value": "a red apple",
                "32.resize_type.megapixels": 2,
            },
        )
        self.assertEqual(len(result["jobs"]), 4)
        self.assertEqual([job["params"]["seed"] for job in result["jobs"]], [100, 101, 102, 103])
        self.assertEqual([prompt["38"]["inputs"]["seed"] for prompt in self.client.prompts], [100, 101, 102, 103])
        for prompt in self.client.prompts:
            self.assertEqual(prompt["43"]["inputs"]["value"], "a red apple")
            self.assertEqual(prompt["32"]["inputs"]["resize_type.megapixels"], 2)
            self.assertIsInstance(prompt["32"]["inputs"]["resize_type"], str)

        stored = self.ledger.jobs_for_batch(result["batch"])
        self.assertEqual(stored[0]["prompt"], self.client.prompts[0])
        self.assertEqual(stored[0]["status"], "queued")
        self.assertEqual(stored[0]["prompt_id"], "prompt-1")
        batch = self.ledger.list_batches()[0]
        self.assertEqual(batch["workflow_id"], "test-workflow")
        self.assertEqual(batch["job_count"], 4)
        self.assertEqual(batch["workflow_version"], comfy_batch.sha256_bytes(self.template_path.read_bytes()))

    def test_upload_is_reused_and_linked_to_every_candidate(self):
        image = self.root / "source.png"
        image.write_bytes(b"source-image")
        result = self.submit(
            count=2,
            uploads=[(image, "45.image", "source")],
        )
        for prompt in self.client.prompts:
            self.assertEqual(prompt["45"]["inputs"]["image"], "uploaded-source.png")
        for job in result["jobs"]:
            assets = self.ledger.assets_for_job(job["id"])
            self.assertEqual(len(assets), 1)
            self.assertEqual(assets[0]["role"], "source")
            self.assertEqual(assets[0]["sha256"], comfy_batch.sha256_bytes(b"source-image"))
            self.assertEqual(job["parent_asset_id"], assets[0]["id"])

    def test_composite_output_descends_from_candidate_when_present(self):
        original = self.root / "original.png"
        candidate = self.root / "candidate.png"
        original.write_bytes(b"original")
        candidate.write_bytes(b"candidate")
        result = self.submit(uploads=[
            (original, "45.image", "source"),
            (candidate, "45.image", "candidate"),
        ])
        job = result["jobs"][0]
        assets = {
            asset["role"]: asset["id"]
            for asset in self.ledger.assets_for_job(job["id"])
        }
        self.assertEqual(job["parent_asset_id"], assets["candidate"])

    def test_one_submission_failure_does_not_block_other_candidates(self):
        self.client.fail_on_call = {2}
        result = self.submit(count=3, seed=7)
        self.assertEqual([job["status"] for job in result["jobs"]], ["queued", "failed", "queued"])
        self.assertIn("simulated validation failure", result["jobs"][1]["error"]["message"])
        self.assertEqual(len(self.client.prompts), 3)

    def test_sync_records_outputs_failure_and_retry_preserves_old_attempt(self):
        parent = self.ledger.add_asset(kind="result", filename="parent.png")
        result = self.submit(count=2, seed=42, parent_asset_id=parent)
        first, second = result["jobs"]
        with self.assertRaises(ValueError):
            comfy_batch.retry_job(self.client, self.ledger, first["id"])
        with self.ledger.conn:
            self.ledger.conn.execute(
                "UPDATE jobs SET queue_state='pending:2' WHERE batch_id=?",
                (result["batch"],),
            )
        self.client.histories["prompt-1"] = {
            "status": {"completed": True, "status_str": "success"},
            "outputs": {
                "9": {"images": [{
                    "filename": "candidate-1.png", "subfolder": "", "type": "output",
                }]},
            },
        }
        self.client.histories["prompt-2"] = {
            "status": {
                "status_str": "error",
                "messages": [["execution_error", {
                    "node_id": "38", "node_type": "KSampler",
                    "exception_message": "out of memory",
                }]],
            },
        }
        jobs = comfy_batch.sync_batch(self.client, self.ledger, result["batch"])
        self.assertEqual([job["status"] for job in jobs], ["succeeded", "failed"])
        self.assertTrue(all(job["queue_state"] is None for job in jobs))
        self.assertEqual(jobs[0]["result"]["outputs"][0]["filename"], "candidate-1.png")

        output_assets = self.ledger.assets_for_job(first["id"])
        self.assertEqual(output_assets[0]["parent_id"], parent)

        retried = comfy_batch.retry_job(self.client, self.ledger, second["id"])
        self.assertEqual(retried["retry_of"], second["id"])
        self.assertEqual(retried["attempt"], 2)
        self.assertEqual(retried["prompt"], second["prompt"])
        self.assertNotEqual(retried["id"], second["id"])
        self.client.histories[retried["prompt_id"]] = {
            "status": {"completed": True, "status_str": "success"},
            "outputs": {"9": {"images": [{
                "filename": "retried.png", "subfolder": "", "type": "output",
            }]}},
        }
        comfy_batch.sync_batch(self.client, self.ledger, result["batch"])
        old_failed = self.ledger.get_job(second["id"])
        self.assertEqual(old_failed["status"], "failed")
        self.assertEqual(old_failed["prompt_id"], "prompt-2")
        self.assertEqual(self.ledger.get_job(retried["id"])["status"], "succeeded")

    def test_input_asset_identity_includes_content_bytes(self):
        first = self.ledger.add_asset(
            kind="source", filename="same.png", content=b"first-version"
        )
        second = self.ledger.add_asset(
            kind="source", filename="same.png", content=b"second-version"
        )
        repeated = self.ledger.add_asset(
            kind="source", filename="same.png", content=b"first-version"
        )
        self.assertNotEqual(first, second)
        self.assertEqual(first, repeated)
        self.assertEqual(self.ledger.find_asset(first)["size"], len(b"first-version"))
        self.assertEqual(self.ledger.find_asset(second)["size"], len(b"second-version"))

    def test_missing_prompt_can_be_retried_explicitly(self):
        result = self.submit(count=1)
        job = result["jobs"][0]
        with self.ledger.conn:
            self.ledger.conn.execute(
                "UPDATE jobs SET queue_state='missing' WHERE id=?", (job["id"],)
            )
        retried = comfy_batch.retry_job(self.client, self.ledger, job["id"])
        self.assertEqual(retried["retry_of"], job["id"])
        self.assertEqual(retried["attempt"], 2)
        self.assertEqual(self.ledger.get_job(job["id"])["status"], "queued")

    def test_stale_promptless_submission_is_failed_before_sync(self):
        batch_id = self.ledger.create_batch("test-workflow", "{}")
        job_id = self.ledger.add_job(batch_id, {"9": {}}, {"seed": None})
        with self.ledger.conn:
            self.ledger.conn.execute(
                "UPDATE jobs SET updated_at=0 WHERE id=?", (job_id,)
            )
        jobs = comfy_batch.sync_batch(self.client, self.ledger, batch_id)
        self.assertEqual(jobs[0]["status"], "failed")
        self.assertIn("interrupted", jobs[0]["error"]["message"])

    def test_promote_output_creates_descendant_input_and_lineage(self):
        result = self.submit(count=1)
        job = result["jobs"][0]
        self.client.histories[job["prompt_id"]] = {
            "status": {"completed": True, "status_str": "success"},
            "outputs": {"9": {"images": [{
                "filename": "candidate.png", "subfolder": "", "type": "output",
            }]}},
        }
        comfy_batch.sync_batch(self.client, self.ledger, result["batch"])
        source = self.ledger.assets_for_job(job["id"])[0]
        # ComfyUI's in-memory history can disappear after a restart. The
        # successful job's stored output descriptor must remain sufficient.
        self.client.histories.clear()

        promoted = comfy_batch.promote_output(
            self.client, self.ledger,
            prompt_id=job["prompt_id"], node_id="9", index=0,
        )
        self.assertEqual(promoted["source_asset_id"], source["id"])
        self.assertEqual(promoted["name"], "promoted-candidate.png")
        asset = self.ledger.find_asset(promoted["asset_id"])
        self.assertEqual(asset["kind"], "input")
        self.assertEqual(asset["parent_id"], source["id"])
        roles = {item["role"] for item in self.ledger.assets_for_job(job["id"])}
        self.assertIn("promoted", roles)
        lineage = self.ledger.lineage(promoted["asset_id"])
        self.assertEqual([item["id"] for item in lineage], [asset["id"], source["id"]])

    def test_invalid_target_and_count_are_rejected_without_submission(self):
        with self.assertRaises(ValueError):
            self.submit(overrides={"9.missing": 1})
        with self.assertRaises(ValueError):
            self.submit(count=9)
        self.assertEqual(self.client.prompts, [])

    def test_dimension_controls_support_explicit_size_and_ratio(self):
        prompt = template()
        prompt["32"]["inputs"]["width"] = 2048
        prompt["32"]["inputs"]["height"] = 2048

        target = comfy_batch.resolve_dimensions(prompt, width=1536, height=1024)
        self.assertEqual(target, ("32", 1536, 1024))
        self.assertEqual(prompt["32"]["inputs"]["width"], 1536)
        self.assertEqual(prompt["32"]["inputs"]["height"], 1024)

        prompt["32"]["inputs"].update(width=2048, height=2048)
        target = comfy_batch.resolve_dimensions(
            prompt, ratio="16:9", megapixels=1, size_multiple=32
        )
        self.assertEqual(target[0], "32")
        self.assertEqual(target[1] % 32, 0)
        self.assertEqual(target[2] % 32, 0)
        self.assertAlmostEqual(target[1] / target[2], 16 / 9, delta=0.04)

        with self.assertRaises(ValueError):
            comfy_batch.resolve_dimensions(prompt, width=1024)
        with self.assertRaises(ValueError):
            comfy_batch.resolve_dimensions(prompt, ratio="bad")

    def test_single_submission_does_not_require_a_sampler(self):
        prompt = template()
        prompt.pop("38")
        self.template_path.write_text(json.dumps(prompt), encoding="utf-8")
        result = self.submit(count=1)
        self.assertIsNone(result["jobs"][0]["params"]["seed"])
        self.assertEqual(len(self.client.prompts), 1)
        with self.assertRaises(ValueError):
            self.submit(count=2)

    def test_database_reopen_preserves_jobs_and_assets(self):
        db_path = self.root / "ledger.sqlite3"
        ledger = comfy_batch.Ledger(db_path)
        batch = ledger.create_batch("persist", "abc")
        job_id = ledger.add_job(batch, template(), {"seed": 1})
        asset_id = ledger.add_asset(kind="source", filename="x.png")
        ledger.link_job_asset(job_id, asset_id, "source")
        ledger.set_prompt_id(job_id, "prompt-x")
        ledger.close()

        reopened = comfy_batch.Ledger(db_path)
        try:
            self.assertEqual(reopened.get_job(job_id)["prompt_id"], "prompt-x")
            self.assertEqual(reopened.assets_for_job(job_id)[0]["id"], asset_id)
            self.assertEqual(reopened.jobs_for_batch(batch)[0]["params"]["seed"], 1)
        finally:
            reopened.close()


class MockComfyHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def send_json(self, value, status=200):
        body = json.dumps(value).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        self.server.requests.append((self.path, self.headers.get("Content-Type"), body))
        if self.path == "/upload/image":
            self.send_json({"name": "uploaded.png", "subfolder": "", "type": "input"})
        elif self.path == "/prompt":
            payload = json.loads(body)
            self.server.prompt_payloads.append(payload)
            self.send_json({"prompt_id": "http-prompt-1", "number": 1})
        else:
            self.send_json({"error": "not found"}, 404)

    def do_GET(self):
        if self.path.startswith("/history/http-prompt-1"):
            self.send_json({"http-prompt-1": {"outputs": {}}})
        elif self.path.startswith("/view?"):
            body = b"view-bytes"
            self.send_response(200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
        else:
            self.send_json({"error": "not found"}, 404)


class ComfyHttpClientTests(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), MockComfyHandler)
        self.server.requests = []
        self.server.prompt_payloads = []
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.client = comfy_batch.ComfyClient(
            f"http://127.0.0.1:{self.server.server_port}", timeout=5
        )

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=5)

    def test_real_http_multipart_prompt_history_view_and_error_paths(self):
        with tempfile.TemporaryDirectory() as temp:
            image = Path(temp) / "source.png"
            image.write_bytes(b"png")
            uploaded = self.client.upload_image(image)
        self.assertEqual(uploaded["name"], "uploaded.png")
        upload_body = next(
            request[2] for request in self.server.requests if request[0] == "/upload/image"
        )
        self.assertIn(b'name="image"', upload_body)
        self.assertIn(b"filename=", upload_body)

        prompt_id = self.client.submit_prompt(
            {"9": {"class_type": "SaveImage", "inputs": {}}},
            ui_workflow={"nodes": []},
            metadata={"batch_id": "batch-http"},
        )
        self.assertEqual(prompt_id, "http-prompt-1")
        payload = self.server.prompt_payloads[0]
        self.assertEqual(payload["extra_data"]["extra_pnginfo"]["batch_id"], "batch-http")
        self.assertEqual(payload["extra_data"]["extra_pnginfo"]["workflow"], {"nodes": []})
        self.assertEqual(self.client.history(prompt_id)[prompt_id]["outputs"], {})
        self.assertEqual(
            self.client.view_image({"filename": "a b.png", "subfolder": "x"}),
            b"view-bytes",
        )
        with self.assertRaises(comfy_batch.ComfyError):
            self.client.get_json("/missing")


if __name__ == "__main__":
    unittest.main()
