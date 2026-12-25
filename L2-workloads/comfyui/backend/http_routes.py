# Copyright (c) 2026 PotterWhite
#
# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:
#
# The above copyright notice and this permission notice shall be included in
# all copies or substantial portions of the Software.
#
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.
#
"""Same-origin JSON API used by the v0.4 browser client.

The route layer is deliberately thin: validation and durable state live in
BatchService/comfy_batch, while ComfyUI's aiohttp server exposes one port.
"""

from __future__ import annotations

import asyncio
import json
import math
import os
import re
from pathlib import Path

try:  # Normal package import (backend.* or custom_nodes.comfyui_docker_bff.*).
    from . import comfy_batch
except ImportError:  # ComfyUI may load a directory __init__ as a top-level module.
    import comfy_batch


class NotFoundError(ValueError):
    pass


class BatchService:
    def __init__(
        self,
        *,
        workflow_root: str | Path | None = None,
        db_path: str | Path | None = None,
        comfy_url: str | None = None,
        client: comfy_batch.ComfyClient | None = None,
        version: str | None = None,
    ):
        default_root = Path(__file__).resolve().parent.parent
        self.root = Path(os.environ.get("COMFY_PREPARE_HOME", default_root)).resolve()
        self.workflow_root = Path(
            workflow_root
            or os.environ.get("COMFY_WORKFLOW_ROOT")
            or (self.root / "client" / "workflows")
        ).resolve()
        self.db_path = db_path or os.environ.get(
            "COMFY_LEDGER_DB", "data/tracking/ledger.sqlite3"
        )
        self.version = (
            version if version is not None else os.environ.get("COMFY_APP_VERSION", "")
        ).strip() or None
        self.client = client or comfy_batch.ComfyClient(
            comfy_url or os.environ.get("COMFY_URL", "http://127.0.0.1:8188")
        )

    def _ledger(self) -> comfy_batch.Ledger:
        return comfy_batch.Ledger(self.db_path)

    def _resolve_workflow_file(self, base: Path, value: str) -> Path:
        candidate = (base / value).resolve()
        allowed_roots = [self.root, self.workflow_root]
        if not any(candidate.is_relative_to(root) for root in allowed_roots):
            raise ValueError("workflow path leaves the bundled workflow root")
        if not candidate.is_file():
            raise ValueError(f"workflow file not found: {value}")
        return candidate

    def _entries(self) -> list[dict]:
        index_path = self.workflow_root / "index.json"
        index = json.loads(index_path.read_text(encoding="utf-8"))
        result = []
        for item in index.get("workflows", []):
            definition_path = self._resolve_workflow_file(
                self.workflow_root, item["definition"]
            )
            definition = json.loads(definition_path.read_text(encoding="utf-8"))
            template_path = self._resolve_workflow_file(
                definition_path.parent, item["template"]
            )
            ui_path = None
            if item.get("uiWorkflow"):
                ui_path = self._resolve_workflow_file(
                    definition_path.parent, item["uiWorkflow"]
                )
            result.append({
                "definition": definition,
                "template_path": template_path,
                "ui_path": ui_path,
            })
        return result

    def _entry(self, workflow_id: str) -> dict:
        for entry in self._entries():
            if entry["definition"].get("id") == workflow_id:
                return entry
        raise NotFoundError(f"unknown workflow: {workflow_id}")

    def workflows(self) -> list[dict]:
        return [entry["definition"] for entry in self._entries()]

    def health(self) -> dict:
        ledger = self._ledger()
        try:
            ledger.conn.execute("SELECT 1").fetchone()
        finally:
            ledger.close()
        return {"ok": True, "schemaVersion": 1, "version": self.version}

    @staticmethod
    def _check_binding(template: dict, field: str, binding: dict) -> None:
        node_id = binding.get("node")
        input_name = binding.get("input")
        node = template.get(node_id)
        if not node:
            raise ValueError(f"workflow is missing {field} node {node_id}")
        if binding.get("classType") and node.get("class_type") != binding["classType"]:
            raise ValueError(f"node {node_id} has an unexpected class type")
        if input_name not in node.get("inputs", {}):
            raise ValueError(f"workflow is missing {node_id}.inputs.{input_name}")

    @staticmethod
    def _validate_value(field: str, value: object, binding: dict, definition: dict) -> object:
        expected = binding.get("type")
        if expected == "string":
            if not isinstance(value, str):
                raise ValueError(f"{field} must be a string")
            value = value.strip() if field in {"prompt", "samQuery"} else value
            max_length = binding.get("maxLength")
            if field in {"prompt", "samQuery"}:
                max_length = max_length or definition.get("promptMaxLength")
                if field == "prompt" and not max_length:
                    max_length = 20000
            if max_length and len(value) > max_length:
                raise ValueError(f"{field} exceeds {max_length} characters")
        elif expected == "boolean":
            if not isinstance(value, bool):
                raise ValueError(f"{field} must be a boolean")
        elif expected == "number":
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise ValueError(f"{field} must be a number")
        elif expected == "integer":
            if isinstance(value, bool) or not isinstance(value, int):
                raise ValueError(f"{field} must be an integer")
        else:
            raise ValueError(f"binding {field} must declare a supported type")

        options = binding.get("options")
        if options is not None and value not in options:
            raise ValueError(f"{field} is not an allowed value")
        return value

    def _register_inputs(
        self,
        *,
        ledger: comfy_batch.Ledger,
        definition: dict,
        template: dict,
        inputs: object,
        parent_asset_id: str | None,
    ) -> tuple[dict[str, object], list[tuple[str, str]]]:
        if inputs is None:
            inputs = {}
        if not isinstance(inputs, dict):
            raise ValueError("inputs must be an object")
        input_specs = definition.get("inputs", {})
        unknown = set(inputs) - set(input_specs)
        if unknown:
            raise ValueError(f"unknown input slots: {', '.join(sorted(unknown))}")

        overrides: dict[str, object] = {}
        registered: list[tuple[str, str]] = []
        for name, spec in input_specs.items():
            reference = inputs.get(name)
            if reference is None:
                if spec.get("required", True):
                    raise ValueError(f"missing required input: {name}")
                continue
            if not isinstance(reference, dict):
                raise ValueError(f"input {name} must be an object")

            if reference.get("assetId"):
                asset = ledger.find_asset(str(reference["assetId"]))
                if not asset or asset.get("type") != "input":
                    raise ValueError(f"input {name} references an unknown input asset")
            elif reference.get("upload"):
                upload = reference["upload"]
                if not isinstance(upload, dict) or not upload.get("name"):
                    raise ValueError(f"input {name} has an invalid upload descriptor")
                if upload.get("type", "input") != "input":
                    raise ValueError(f"input {name} must be a ComfyUI input upload")
                image = {
                    "filename": str(upload["name"]),
                    "subfolder": str(upload.get("subfolder") or ""),
                    "type": "input",
                }
                content = self.client.view_image(image)
                max_bytes = int(spec.get("maxBytes", 30 * 1024 * 1024))
                if not content or len(content) > max_bytes:
                    raise ValueError(f"input {name} is empty or exceeds {max_bytes} bytes")
                role = spec.get("role", name)
                asset_id = ledger.add_asset(
                    kind=role,
                    filename=image["filename"],
                    subfolder=image["subfolder"],
                    asset_type="input",
                    parent_id=parent_asset_id if parent_asset_id and role in {"source", "mask"} else None,
                    content=content,
                )
                asset = ledger.find_asset(asset_id)
            else:
                raise ValueError(f"input {name} needs assetId or upload")

            node_id = spec["node"]
            input_name = spec["input"]
            node = template.get(node_id)
            if not node:
                raise ValueError(f"input {name} references missing node {node_id}")
            if spec.get("classType") and node.get("class_type") != spec["classType"]:
                raise ValueError(f"input {name} has an unexpected node class")
            if input_name not in node.get("inputs", {}):
                raise ValueError(f"input {name} references missing {node_id}.inputs.{input_name}")
            reference_name = asset["filename"]
            if asset.get("subfolder"):
                reference_name = f"{asset['subfolder']}/{reference_name}"
            overrides[f"{node_id}.{input_name}"] = reference_name
            registered.append((asset["id"], spec.get("role", name)))
        return overrides, registered

    def submit(
        self, payload: object, *, extra_metadata: dict | None = None,
        _allow_single: bool = False,
    ) -> dict:
        if not isinstance(payload, dict):
            raise ValueError("request body must be a JSON object")
        workflow_id = payload.get("workflowId")
        if not isinstance(workflow_id, str):
            raise ValueError("workflowId is required")
        entry = self._entry(workflow_id)
        definition = entry["definition"]
        template_bytes = entry["template_path"].read_bytes()
        template = json.loads(template_bytes)

        values = payload.get("values", {})
        if not isinstance(values, dict):
            raise ValueError("values must be an object")
        bindings = definition.get("bindings", {})
        unknown = set(values) - set(bindings) - {"seed"}
        if unknown:
            raise ValueError(f"unknown workflow fields: {', '.join(sorted(unknown))}")
        for field, binding in bindings.items():
            self._check_binding(template, field, binding)

        normalized_values = {}
        for field, binding in bindings.items():
            if field == "seed":
                continue
            if field in values:
                raw_value = values[field]
            elif "default" in binding:
                raw_value = binding["default"]
            else:
                continue
            normalized_values[field] = self._validate_value(
                field, raw_value, binding, definition
            )
        for field in definition.get("requiredFields", []):
            if field == "seed":
                continue
            if field not in normalized_values:
                raise ValueError(f"missing required field: {field}")
            if normalized_values[field] == "":
                raise ValueError(f"{field} must not be blank")

        candidates = definition.get("candidates", {"min": 1, "max": 1, "default": 1})
        count = payload.get("count", candidates.get("default", 1))
        if isinstance(count, bool) or not isinstance(count, int):
            raise ValueError("count must be an integer")
        single_override = _allow_single and count == 1
        if not candidates["min"] <= count <= candidates["max"] and not single_override:
            raise ValueError(
                f"count must be between {candidates['min']} and {candidates['max']}"
            )

        ratio = payload.get("ratio", definition.get("defaults", {}).get("ratio"))
        if ratio is not None:
            if definition.get("resolutionMode") != "dimensions":
                raise ValueError("this workflow does not expose ratio controls")
            if not isinstance(ratio, str) or not re.fullmatch(r"\d+:\d+", ratio):
                raise ValueError("ratio must look like 16:9")
            allowed_ratios = definition.get("ratioOptions")
            if allowed_ratios is not None and ratio not in allowed_ratios:
                raise ValueError("ratio is not an allowed value")
        megapixels = payload.get(
            "megapixels", definition.get("defaults", {}).get("megapixels")
        )
        if definition.get("resolutionMode") == "dimensions":
            options = definition.get("resolutionMegapixelOptions", [])
            if isinstance(megapixels, bool) or not isinstance(megapixels, (int, float)):
                raise ValueError("megapixels must be a number")
            if megapixels not in options:
                raise ValueError("megapixels is not an allowed value")
        elif megapixels is not None:
            raise ValueError("megapixels must be supplied in values for this workflow")

        seed = None
        seed_target = None
        if "seed" in bindings:
            raw_seed = values.get("seed")
            if raw_seed is not None:
                if isinstance(raw_seed, bool) or not isinstance(raw_seed, int):
                    raise ValueError("seed must be an integer")
                if not 0 <= raw_seed <= 2**53 - count:
                    raise ValueError("seed is outside the safe integer range or leaves no room for candidates")
                seed = raw_seed
            binding = bindings["seed"]
            seed_target = f"{binding['node']}.{binding['input']}"
        elif "seed" in values:
            raise ValueError("this workflow has no seed control")

        parent_asset_id = payload.get("parentAssetId")
        if parent_asset_id is not None and not isinstance(parent_asset_id, str):
            raise ValueError("parentAssetId must be a string")

        ledger = self._ledger()
        try:
            if parent_asset_id and not ledger.find_asset(parent_asset_id):
                raise ValueError("parentAssetId references an unknown asset")
            input_overrides, registered = self._register_inputs(
                ledger=ledger,
                definition=definition,
                template=template,
                inputs=payload.get("inputs"),
                parent_asset_id=parent_asset_id,
            )
            overrides = {}
            for field, value in normalized_values.items():
                if field == "megapixels" and definition.get("resolutionMode") == "dimensions":
                    continue
                binding = bindings[field]
                overrides[f"{binding['node']}.{binding['input']}"] = value
            overrides.update(input_overrides)
            result = comfy_batch.submit_batch(
                self.client,
                ledger,
                workflow_id=workflow_id,
                template_path=entry["template_path"],
                ui_workflow_path=entry["ui_path"],
                count=count,
                seed=seed,
                seed_node=seed_target,
                ratio=ratio,
                megapixels=megapixels if definition.get("resolutionMode") == "dimensions" else None,
                overrides=overrides,
                registered_assets=registered,
                parent_asset_id=parent_asset_id,
                metadata={
                    "formValues": values,
                    "ratio": ratio,
                    "megapixels": megapixels,
                    **(extra_metadata or {}),
                },
            )
            return self._batch_view(ledger, result["batch"])
        finally:
            ledger.close()

    @staticmethod
    def _job_view(ledger: comfy_batch.Ledger, job: dict) -> dict:
        job = dict(job)
        job["assets"] = ledger.assets_for_job(job["id"])
        job["outputs"] = (job.get("result") or {}).get("outputs", [])
        return job

    def _batch_view(self, ledger: comfy_batch.Ledger, batch_id: str) -> dict:
        row = ledger.conn.execute("SELECT * FROM batches WHERE id=?", (batch_id,)).fetchone()
        if not row:
            raise NotFoundError(f"unknown batch: {batch_id}")
        batch = dict(row)
        batch["metadata"] = json.loads(batch.pop("metadata_json"))
        batch["jobs"] = [
            self._job_view(ledger, job) for job in ledger.jobs_for_batch(batch_id)
        ]
        return batch

    def list_batches(self) -> list[dict]:
        ledger = self._ledger()
        try:
            return ledger.list_batches(limit=40)
        finally:
            ledger.close()

    def get_batch(self, batch_id: str) -> dict:
        ledger = self._ledger()
        try:
            batch = self._batch_view(ledger, batch_id)
            try:
                comfy_batch.sync_batch(self.client, ledger, batch_id)
                batch = self._batch_view(ledger, batch_id)
            except comfy_batch.ComfyError as error:
                batch["syncError"] = str(error)
            return batch
        finally:
            ledger.close()

    def retry(self, job_id: int) -> dict:
        ledger = self._ledger()
        try:
            job = comfy_batch.retry_job(self.client, ledger, job_id)
            return self._job_view(ledger, ledger.get_job(job["id"]))
        finally:
            ledger.close()

    def regenerate(self, job_id: int, payload: object) -> dict:
        """Re-run one generated result at a higher native resolution.

        This is a fresh generation, not an upscale of the selected pixels.
        """
        if not isinstance(payload, dict):
            raise ValueError("request body must be a JSON object")
        result_asset_id = payload.get("resultAssetId")
        target_megapixels = payload.get("megapixels")
        if not isinstance(result_asset_id, str) or not result_asset_id:
            raise ValueError("resultAssetId is required")
        if isinstance(target_megapixels, bool) or not isinstance(target_megapixels, (int, float)):
            raise ValueError("megapixels must be a number")

        ledger = self._ledger()
        try:
            job = ledger.get_job(job_id)
            if not job:
                raise NotFoundError(f"unknown job: {job_id}")
            if job.get("status") != "succeeded":
                raise ValueError("只能对已成功的结果生成高清版")
            batch_row = ledger.conn.execute(
                "SELECT * FROM batches WHERE id=?", (job["batch_id"],)
            ).fetchone()
            if not batch_row:
                raise NotFoundError(f"unknown batch for job: {job_id}")
            workflow_id = batch_row["workflow_id"]
            entry = self._entry(workflow_id)
            definition = entry["definition"]
            template = json.loads(entry["template_path"].read_bytes())
            bindings = definition.get("bindings", {})
            if definition.get("mode") not in {"t2i", "edit", "mask"} or "seed" not in bindings:
                raise ValueError("这个工作流没有可重生成的 seed 与分辨率参数")
            if definition.get("resolutionMode") == "dimensions":
                options = definition.get("resolutionMegapixelOptions", [])
                megapixels_binding = None
            elif definition.get("resolutionMode") == "dynamic-megapixels":
                megapixels_binding = bindings.get("megapixels")
                options = (megapixels_binding or {}).get("options", [])
            else:
                raise ValueError("这个工作流不支持高清重生成")
            if target_megapixels not in options:
                raise ValueError("megapixels is not an allowed value")

            assets = ledger.assets_for_job(job_id)
            selected_result = next((
                asset for asset in assets
                if asset["id"] == result_asset_id and asset["role"] == "result"
            ), None)
            if not selected_result:
                raise ValueError("resultAssetId is not a result of this job")

            overrides = job.get("params", {}).get("overrides") or {}
            if definition.get("resolutionMode") == "dimensions":
                dimensions = job.get("params", {}).get("dimensions")
                if not isinstance(dimensions, list) or len(dimensions) != 3:
                    raise ValueError("原任务缺少可重算的尺寸信息")
                current_megapixels = float(dimensions[1] * dimensions[2]) / 1_000_000
            else:
                target = f"{megapixels_binding['node']}.{megapixels_binding['input']}"
                raw_current = overrides.get(target, megapixels_binding.get("default"))
                if isinstance(raw_current, bool) or not isinstance(raw_current, (int, float)):
                    raise ValueError("原任务缺少可重算的分辨率信息")
                current_megapixels = float(raw_current)
            if float(target_megapixels) <= current_megapixels + 1e-9:
                raise ValueError("高清重生成必须选择比原任务更高的总像素")

            values: dict[str, object] = {}
            for field, binding in bindings.items():
                if field == "seed":
                    continue
                if definition.get("resolutionMode") == "dimensions" and field == "megapixels":
                    continue
                target = f"{binding['node']}.{binding['input']}"
                if target in overrides:
                    values[field] = overrides[target]
                elif "default" in binding:
                    values[field] = binding["default"]
            seed = job.get("params", {}).get("seed")
            if isinstance(seed, bool) or not isinstance(seed, int):
                raise ValueError("原任务缺少可复用的 seed")
            values["seed"] = seed
            if definition.get("resolutionMode") == "dynamic-megapixels":
                values["megapixels"] = target_megapixels

            inputs = {}
            for name, spec in definition.get("inputs", {}).items():
                role = spec.get("role", name)
                asset = next((
                    candidate for candidate in assets
                    if candidate["role"] == role and candidate.get("type") == "input"
                ), None)
                if not asset:
                    if spec.get("required", True):
                        raise ValueError(f"原任务缺少输入资产：{name}")
                    continue
                inputs[name] = {"assetId": asset["id"]}

            submit_payload: dict[str, object] = {
                "workflowId": workflow_id,
                "count": 1,
                "values": values,
                "inputs": inputs,
                "parentAssetId": result_asset_id,
            }
            if definition.get("resolutionMode") == "dimensions":
                _, width, height = dimensions
                stored_metadata = json.loads(batch_row["metadata_json"] or "{}")
                allowed_ratios = definition.get("ratioOptions") or []
                ratio = stored_metadata.get("ratio")
                if ratio not in allowed_ratios:
                    actual_ratio = int(width) / int(height)
                    ratio = min(
                        allowed_ratios,
                        key=lambda option: abs(math.log(
                            actual_ratio / (int(option.split(":")[0]) / int(option.split(":")[1]))
                        )),
                    ) if allowed_ratios else None
                submit_payload.update({
                    "megapixels": target_megapixels,
                })
                if ratio is not None:
                    submit_payload["ratio"] = ratio
            return self.submit(
                submit_payload,
                extra_metadata={
                    "regeneratedFromJobId": job_id,
                    "regenerationResultAssetId": result_asset_id,
                    "regenerationTargetMegapixels": target_megapixels,
                },
                _allow_single=True,
            )
        finally:
            ledger.close()

    def promote(self, payload: object) -> dict:
        if not isinstance(payload, dict):
            raise ValueError("request body must be a JSON object")
        prompt_id = payload.get("promptId")
        node_id = payload.get("nodeId")
        index = payload.get("index", 0)
        if not isinstance(prompt_id, str) or not isinstance(node_id, str):
            raise ValueError("promptId and nodeId are required")
        if isinstance(index, bool) or not isinstance(index, int) or index < 0:
            raise ValueError("index must be a non-negative integer")
        ledger = self._ledger()
        try:
            return comfy_batch.promote_output(
                self.client, ledger,
                prompt_id=prompt_id, node_id=node_id, index=index,
            )
        finally:
            ledger.close()

    def lineage(self, asset_id: str) -> list[dict]:
        ledger = self._ledger()
        try:
            if not ledger.find_asset(asset_id):
                raise NotFoundError(f"unknown asset: {asset_id}")
            return ledger.lineage(asset_id)
        finally:
            ledger.close()


def register_routes() -> None:
    from aiohttp import web
    from server import PromptServer

    server = PromptServer.instance
    if getattr(server, "_comfyui_docker_bff_registered", False):
        return
    service = BatchService()
    routes = server.routes
    client_index = Path(getattr(server, "web_root", "")) / "client" / "index.html"

    async def client_entry(request):
        # aiohttp's static route does not turn /client/ into index.html and
        # returns 403 for the directory. Register both clean entry URLs before
        # the upstream '/' static catch-all.
        if not client_index.is_file():
            return web.Response(status=404, text="AIGC client is not installed")
        return web.FileResponse(client_index)

    for path in ("/client", "/client/"):
        routes.get(path)(client_entry)

    async def run_json(method, *args):
        try:
            result = await asyncio.to_thread(method, *args)
            return web.json_response(result)
        except NotFoundError as error:
            status = 404
            message = str(error)
        except ValueError as error:
            status = 400
            message = str(error)
        except comfy_batch.ComfyError as error:
            status = 502
            message = str(error)
        except (OSError, RuntimeError) as error:
            status = 500
            message = str(error)
        return web.json_response({"error": {"message": message}}, status=status)

    @routes.get("/client-api/v1/health")
    async def health(request):
        return await run_json(service.health)

    @routes.get("/client-api/v1/workflows")
    async def workflows(request):
        return await run_json(service.workflows)

    @routes.get("/client-api/v1/batches")
    async def batches(request):
        return await run_json(service.list_batches)

    @routes.get("/client-api/v1/batches/{batch_id}")
    async def batch(request):
        return await run_json(service.get_batch, request.match_info["batch_id"])

    @routes.post("/client-api/v1/batches")
    async def submit_batch(request):
        try:
            payload = await request.json()
        except Exception:
            return web.json_response({"error": {"message": "invalid JSON body"}}, status=400)
        return await run_json(service.submit, payload)

    @routes.post("/client-api/v1/jobs/{job_id}/retry")
    async def retry_job(request):
        try:
            job_id = int(request.match_info["job_id"])
        except ValueError:
            return web.json_response({"error": {"message": "invalid job id"}}, status=400)
        return await run_json(service.retry, job_id)

    @routes.post("/client-api/v1/jobs/{job_id}/regenerate")
    async def regenerate_job(request):
        try:
            job_id = int(request.match_info["job_id"])
        except ValueError:
            return web.json_response({"error": {"message": "invalid job id"}}, status=400)
        try:
            payload = await request.json()
        except Exception:
            return web.json_response({"error": {"message": "invalid JSON body"}}, status=400)
        return await run_json(service.regenerate, job_id, payload)

    @routes.post("/client-api/v1/outputs/promote")
    async def promote_output(request):
        try:
            payload = await request.json()
        except Exception:
            return web.json_response({"error": {"message": "invalid JSON body"}}, status=400)
        return await run_json(service.promote, payload)

    @routes.get("/client-api/v1/assets/{asset_id}/lineage")
    async def asset_lineage(request):
        return await run_json(service.lineage, request.match_info["asset_id"])

    server._comfyui_docker_bff_registered = True
