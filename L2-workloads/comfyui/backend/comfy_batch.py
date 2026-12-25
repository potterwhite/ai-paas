#!/usr/bin/env python3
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
"""Batch submission and durable job lineage for ComfyUI workflows.

This module intentionally has no third-party dependencies. The ComfyUI route
layer in http_routes.py exposes it to the same-origin browser client.
"""

from __future__ import annotations

import argparse
import copy
import hashlib
import json
import mimetypes
import math
import os
import secrets
import sqlite3
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from pathlib import Path

ACTIVE_STATUSES = {"submitting", "queued", "running"}
TERMINAL_STATUSES = {"succeeded", "failed"}


class ComfyError(RuntimeError):
    pass


def utc_now() -> float:
    return time.time()


def canonical_json(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def parse_target(target: str) -> tuple[str, str]:
    node_id, separator, input_name = target.partition(".")
    if not separator or not node_id or not input_name:
        raise ValueError(f"expected NODE.INPUT, got {target!r}")
    return node_id, input_name


def parse_value(raw: str) -> object:
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return raw


def apply_overrides(prompt: dict, overrides: dict[str, object]) -> dict:
    result = copy.deepcopy(prompt)
    for target, value in overrides.items():
        node_id, input_name = parse_target(target)
        if node_id not in result:
            raise ValueError(f"workflow has no node {node_id}")
        inputs = result[node_id].setdefault("inputs", {})
        if input_name not in inputs:
            raise ValueError(f"workflow node {node_id} has no input {input_name}")
        inputs[input_name] = value
    return result


def find_seed_target(prompt: dict) -> str:
    candidates = [
        node_id for node_id, node in prompt.items()
        if node.get("class_type") == "KSampler" and "seed" in node.get("inputs", {})
    ]
    if len(candidates) != 1:
        raise ValueError(
            "use --seed-node NODE.seed; expected exactly one KSampler, "
            f"found {len(candidates)}"
        )
    return f"{candidates[0]}.seed"


def find_size_target(prompt: dict) -> str:
    candidates = [
        node_id for node_id, node in prompt.items()
        if isinstance(node.get("inputs", {}).get("width"), int)
        and not isinstance(node["inputs"]["width"], bool)
        and isinstance(node["inputs"].get("height"), int)
        and not isinstance(node["inputs"]["height"], bool)
    ]
    if len(candidates) != 1:
        raise ValueError(
            "use --size-node NODE; expected one node with numeric width/height, "
            f"found {len(candidates)}"
        )
    return candidates[0]


def resolve_dimensions(
    prompt: dict,
    *,
    width: int | None = None,
    height: int | None = None,
    ratio: str | None = None,
    megapixels: float | None = None,
    size_node: str | None = None,
    size_multiple: int = 32,
) -> tuple[str, int, int] | None:
    explicit = width is not None or height is not None
    if explicit and (width is None or height is None):
        raise ValueError("--width and --height must be supplied together")
    if explicit and (ratio is not None or megapixels is not None):
        raise ValueError("--width/--height cannot be combined with --ratio or --megapixels")
    if not explicit and ratio is None and megapixels is None:
        return None
    if size_multiple < 1:
        raise ValueError("--size-multiple must be at least 1")

    node_id = size_node or find_size_target(prompt)
    if node_id not in prompt:
        raise ValueError(f"workflow has no size node {node_id}")
    inputs = prompt[node_id].get("inputs", {})
    if "width" not in inputs or "height" not in inputs:
        raise ValueError(f"node {node_id} has no width/height inputs")

    if explicit:
        new_width, new_height = width, height
    else:
        current_width = inputs["width"]
        current_height = inputs["height"]
        if not isinstance(current_width, int) or not isinstance(current_height, int):
            raise ValueError(
                f"node {node_id} width/height are linked; use --size-node with "
                "--width and --height for an explicit override"
            )
        ratio_width, ratio_height = current_width, current_height
        if ratio is not None:
            try:
                ratio_width, ratio_height = (int(part) for part in ratio.split(":", 1))
            except (ValueError, TypeError) as error:
                raise ValueError("--ratio must look like 16:9") from error
            if ratio_width <= 0 or ratio_height <= 0:
                raise ValueError("--ratio values must be positive")
        area = (
            megapixels * 1_000_000 if megapixels is not None
            else current_width * current_height
        )
        if area <= 0:
            raise ValueError("--megapixels must be positive")
        exact_height = math.sqrt(area * ratio_height / ratio_width)
        if size_multiple > 1:
            new_height = max(size_multiple, round(exact_height / size_multiple) * size_multiple)
            aligned_width = new_height * ratio_width / ratio_height
            new_width = max(size_multiple, round(aligned_width / size_multiple) * size_multiple)
        else:
            new_height = max(1, round(exact_height))
            new_width = max(1, round(new_height * ratio_width / ratio_height))

    if new_width <= 0 or new_height <= 0:
        raise ValueError("width and height must be positive")
    inputs["width"] = new_width
    inputs["height"] = new_height
    return node_id, new_width, new_height


class ComfyClient:
    def __init__(self, base_url: str, timeout: float = 30.0):
        self.base_url = base_url.rstrip("/")
        self.timeout = timeout
        self.client_id = str(uuid.uuid4())

    def _request(
        self,
        path: str,
        *,
        method: str = "GET",
        data: bytes | None = None,
        headers: dict[str, str] | None = None,
    ) -> bytes:
        request = urllib.request.Request(
            f"{self.base_url}{path}",
            data=data,
            method=method,
            headers=headers or {},
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            body = error.read().decode("utf-8", errors="replace")[:4000]
            raise ComfyError(f"ComfyUI HTTP {error.code}: {body}") from error
        except (urllib.error.URLError, TimeoutError, OSError) as error:
            raise ComfyError(f"cannot reach ComfyUI: {error}") from error

    def get_json(self, path: str) -> object:
        raw = self._request(path)
        try:
            return json.loads(raw)
        except json.JSONDecodeError as error:
            raise ComfyError(f"invalid JSON from {path}") from error

    def post_json(self, path: str, payload: object) -> object:
        raw = self._request(
            path,
            method="POST",
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )
        return json.loads(raw)

    def upload_image(self, path: str | Path) -> dict:
        file_path = Path(path)
        content = file_path.read_bytes()
        suffix = file_path.suffix.lower()
        if suffix not in {".png", ".jpg", ".jpeg", ".webp"}:
            suffix = mimetypes.guess_extension(
                mimetypes.guess_type(file_path.name)[0] or ""
            ) or ".img"
        filename = f"batch-{time.time_ns()}-{secrets.token_hex(6)}{suffix}"
        boundary = f"----comfy-batch-{secrets.token_hex(12)}"
        parts: list[bytes] = []
        for name, value in (("type", "input"), ("overwrite", "true")):
            parts.extend([
                f"--{boundary}\r\n".encode(),
                f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode(),
                value.encode(),
                b"\r\n",
            ])
        parts.extend([
            f"--{boundary}\r\n".encode(),
            (
                f'Content-Disposition: form-data; name="image"; '
                f'filename="{filename}"\r\n'
            ).encode(),
            b"Content-Type: application/octet-stream\r\n\r\n",
            content,
            b"\r\n",
            f"--{boundary}--\r\n".encode(),
        ])
        payload = b"".join(parts)
        raw = self._request(
            "/upload/image",
            method="POST",
            data=payload,
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        )
        result = json.loads(raw)
        if not result.get("name"):
            raise ComfyError("upload response has no name")
        return result

    def upload_image_bytes(self, content: bytes, original_name: str) -> dict:
        suffix = Path(original_name).suffix.lower()
        if suffix not in {".png", ".jpg", ".jpeg", ".webp"}:
            suffix = ".png"
        filename = f"promoted-{time.time_ns()}-{secrets.token_hex(6)}{suffix}"
        boundary = f"----comfy-batch-{secrets.token_hex(12)}"
        body = b"".join([
            f"--{boundary}\r\n".encode(),
            b'Content-Disposition: form-data; name="type"\r\n\r\ninput\r\n',
            f"--{boundary}\r\n".encode(),
            b'Content-Disposition: form-data; name="overwrite"\r\n\r\ntrue\r\n',
            f"--{boundary}\r\n".encode(),
            (
                f'Content-Disposition: form-data; name="image"; filename="{filename}"\r\n'
            ).encode(),
            b"Content-Type: application/octet-stream\r\n\r\n",
            content,
            b"\r\n",
            f"--{boundary}--\r\n".encode(),
        ])
        raw = self._request(
            "/upload/image",
            method="POST",
            data=body,
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        )
        result = json.loads(raw)
        if not result.get("name"):
            raise ComfyError("upload response has no name")
        return result

    def submit_prompt(
        self,
        prompt: dict,
        *,
        ui_workflow: dict | None = None,
        metadata: dict | None = None,
    ) -> str:
        extra_pnginfo = dict(metadata or {})
        if ui_workflow is not None:
            extra_pnginfo["workflow"] = ui_workflow
        response = self.post_json("/prompt", {
            "prompt": prompt,
            "client_id": self.client_id,
            "extra_data": {"extra_pnginfo": extra_pnginfo},
        })
        prompt_id = response.get("prompt_id") if isinstance(response, dict) else None
        if not prompt_id:
            raise ComfyError("prompt response has no prompt_id")
        return prompt_id

    def history(self, prompt_id: str) -> dict:
        result = self.get_json(f"/history/{urllib.parse.quote(prompt_id, safe='')}")
        return result if isinstance(result, dict) else {}

    def queue(self) -> dict:
        result = self.get_json("/queue")
        return result if isinstance(result, dict) else {}

    def view_image(self, image: dict) -> bytes:
        query = urllib.parse.urlencode({
            "filename": image["filename"],
            "type": image.get("type", "output"),
            **({"subfolder": image["subfolder"]} if image.get("subfolder") else {}),
        })
        return self._request(f"/view?{query}")


class Ledger:
    SCHEMA = """
    CREATE TABLE IF NOT EXISTS batches (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        workflow_version TEXT NOT NULL,
        ui_workflow_version TEXT,
        created_at REAL NOT NULL,
        metadata_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS jobs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        batch_id TEXT NOT NULL,
        retry_of INTEGER,
        attempt INTEGER NOT NULL DEFAULT 1,
        prompt_id TEXT UNIQUE,
        status TEXT NOT NULL,
        queue_state TEXT,
        params_json TEXT NOT NULL,
        prompt_json TEXT NOT NULL,
        parent_asset_id TEXT,
        error_json TEXT,
        result_json TEXT,
        created_at REAL NOT NULL,
        updated_at REAL NOT NULL,
        completed_at REAL
    );
    CREATE INDEX IF NOT EXISTS idx_jobs_batch ON jobs(batch_id);
    CREATE INDEX IF NOT EXISTS idx_jobs_prompt ON jobs(prompt_id);
    CREATE TABLE IF NOT EXISTS assets (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        filename TEXT NOT NULL,
        subfolder TEXT,
        type TEXT,
        prompt_id TEXT,
        node_id TEXT,
        parent_id TEXT,
        sha256 TEXT,
        size INTEGER,
        created_at REAL NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_assets_parent ON assets(parent_id);
    CREATE TABLE IF NOT EXISTS job_assets (
        job_id INTEGER NOT NULL,
        asset_id TEXT NOT NULL,
        role TEXT NOT NULL,
        PRIMARY KEY(job_id, asset_id, role)
    );
    """

    def __init__(self, path: str | Path):
        self.path = str(path)
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(self.path, timeout=30)
        self.conn.row_factory = sqlite3.Row
        if self.path != ":memory:":
            self.conn.execute("PRAGMA journal_mode=WAL")
        self.conn.execute("PRAGMA busy_timeout=30000")
        schema_version = self.conn.execute("PRAGMA user_version").fetchone()[0]
        if schema_version > 1:
            raise RuntimeError(
                f"ledger schema {schema_version} is newer than supported version 1"
            )
        self.conn.executescript(self.SCHEMA)
        self.conn.execute("PRAGMA user_version=1")
        self.conn.commit()

    def close(self) -> None:
        self.conn.close()

    def create_batch(
        self,
        workflow_id: str,
        workflow_version: str,
        *,
        ui_workflow_version: str | None = None,
        metadata: dict | None = None,
        batch_id: str | None = None,
    ) -> str:
        batch_id = batch_id or f"batch_{time.time_ns()}_{secrets.token_hex(4)}"
        with self.conn:
            self.conn.execute(
                """INSERT INTO batches
                   (id, workflow_id, workflow_version, ui_workflow_version,
                    created_at, metadata_json)
                   VALUES (?, ?, ?, ?, ?, ?)""",
                (
                    batch_id, workflow_id, workflow_version, ui_workflow_version,
                    utc_now(), canonical_json(metadata or {}),
                ),
            )
        return batch_id

    def add_job(
        self,
        batch_id: str,
        prompt: dict,
        params: dict,
        *,
        parent_asset_id: str | None = None,
        retry_of: int | None = None,
        attempt: int = 1,
    ) -> int:
        now = utc_now()
        with self.conn:
            cursor = self.conn.execute(
                """INSERT INTO jobs
                   (batch_id, retry_of, attempt, status, params_json, prompt_json,
                    parent_asset_id, created_at, updated_at)
                   VALUES (?, ?, ?, 'submitting', ?, ?, ?, ?, ?)""",
                (
                    batch_id, retry_of, attempt, canonical_json(params),
                    canonical_json(prompt), parent_asset_id, now, now,
                ),
            )
        return int(cursor.lastrowid)

    def set_prompt_id(self, job_id: int, prompt_id: str, status: str = "queued") -> None:
        with self.conn:
            self.conn.execute(
                """UPDATE jobs SET prompt_id=?, status=?, updated_at=?
                   WHERE id=?""",
                (prompt_id, status, utc_now(), job_id),
            )

    def fail_submission(self, job_id: int, message: str) -> None:
        now = utc_now()
        with self.conn:
            self.conn.execute(
                """UPDATE jobs SET status='failed', error_json=?, updated_at=?,
                   completed_at=? WHERE id=?""",
                (canonical_json({"message": message}), now, now, job_id),
            )

    def fail_stale_submissions(self, max_age_seconds: float = 300) -> int:
        """Recover rows orphaned by a process restart before a prompt ID was stored."""
        now = utc_now()
        cutoff = now - max_age_seconds
        with self.conn:
            cursor = self.conn.execute(
                """UPDATE jobs SET status='failed', error_json=?, updated_at=?,
                   completed_at=?
                   WHERE status='submitting'
                     AND (prompt_id IS NULL OR prompt_id='')
                     AND updated_at < ?""",
                (
                    canonical_json({"message": (
                        "submission was interrupted before ComfyUI returned a prompt ID; "
                        "verify that no prompt was created, then retry explicitly"
                    )}),
                    now, now, cutoff,
                ),
            )
        return cursor.rowcount

    def get_job(self, job_id: int) -> dict | None:
        row = self.conn.execute("SELECT * FROM jobs WHERE id=?", (job_id,)).fetchone()
        return self._job_dict(row) if row else None

    def get_job_by_prompt(self, prompt_id: str) -> dict | None:
        row = self.conn.execute(
            "SELECT * FROM jobs WHERE prompt_id=?", (prompt_id,)
        ).fetchone()
        return self._job_dict(row) if row else None

    def jobs_for_batch(self, batch_id: str) -> list[dict]:
        rows = self.conn.execute(
            "SELECT * FROM jobs WHERE batch_id=? ORDER BY id", (batch_id,)
        ).fetchall()
        return [self._job_dict(row) for row in rows]

    def list_batches(self, limit: int = 20) -> list[dict]:
        rows = self.conn.execute(
            "SELECT * FROM batches ORDER BY created_at DESC LIMIT ?", (limit,)
        ).fetchall()
        result = []
        for row in rows:
            item = dict(row)
            item["metadata"] = json.loads(item.pop("metadata_json"))
            jobs = self.jobs_for_batch(row["id"])
            item["job_count"] = len(jobs)
            item["succeeded"] = sum(job["status"] == "succeeded" for job in jobs)
            item["failed"] = sum(job["status"] == "failed" for job in jobs)
            result.append(item)
        return result

    def _job_dict(self, row: sqlite3.Row) -> dict:
        item = dict(row)
        item["params"] = json.loads(item.pop("params_json"))
        item["prompt"] = json.loads(item.pop("prompt_json"))
        if item.get("error_json"):
            item["error"] = json.loads(item.pop("error_json"))
        else:
            item.pop("error_json", None)
        if item.get("result_json"):
            item["result"] = json.loads(item.pop("result_json"))
        else:
            item.pop("result_json", None)
        return item

    def add_asset(
        self,
        *,
        kind: str,
        filename: str,
        subfolder: str = "",
        asset_type: str = "input",
        prompt_id: str | None = None,
        node_id: str | None = None,
        parent_id: str | None = None,
        content: bytes | None = None,
        asset_id: str | None = None,
    ) -> str:
        content_hash = sha256_bytes(content) if content is not None else None
        if asset_id is None:
            # Uploaded input names can be reused with different bytes. Include
            # the content digest so a new image cannot inherit an old asset's
            # hash, size or lineage. Generated outputs have no content here and
            # retain their deterministic prompt/node/filename identity.
            identity = "|".join([
                prompt_id or "", node_id or "", filename,
                subfolder or "", asset_type,
                *([content_hash] if content_hash is not None else []),
            ])
            asset_id = f"asset_{sha256_bytes(identity.encode())[:32]}"
        now = utc_now()
        with self.conn:
            self.conn.execute(
                """INSERT OR IGNORE INTO assets
                   (id, kind, filename, subfolder, type, prompt_id, node_id,
                    parent_id, sha256, size, created_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                (
                    asset_id, kind, filename, subfolder, asset_type, prompt_id,
                    node_id, parent_id, content_hash,
                    len(content) if content is not None else None, now,
                ),
            )
        return asset_id

    def link_job_asset(self, job_id: int, asset_id: str, role: str) -> None:
        with self.conn:
            self.conn.execute(
                """INSERT OR IGNORE INTO job_assets(job_id, asset_id, role)
                   VALUES (?, ?, ?)""",
                (job_id, asset_id, role),
            )

    def find_asset(self, asset_id: str) -> dict | None:
        row = self.conn.execute("SELECT * FROM assets WHERE id=?", (asset_id,)).fetchone()
        return dict(row) if row else None

    def assets_for_job(self, job_id: int) -> list[dict]:
        rows = self.conn.execute(
            """SELECT a.*, ja.role FROM assets a
               JOIN job_assets ja ON ja.asset_id=a.id
               WHERE ja.job_id=? ORDER BY ja.role, a.created_at""",
            (job_id,),
        ).fetchall()
        return [dict(row) for row in rows]

    def update_from_history(self, job: dict, entry: dict) -> str | None:
        prompt_id = job["prompt_id"]
        status_data = entry.get("status") or {}
        messages = status_data.get("messages") or []
        execution_error = None
        for message in messages:
            if message and message[0] == "execution_error":
                execution_error = message[1] if len(message) > 1 else {}
                break

        outputs = []
        for node_id, node_output in (entry.get("outputs") or {}).items():
            for image in node_output.get("images") or []:
                if not image.get("filename"):
                    continue
                outputs.append({
                    "nodeId": node_id,
                    "filename": image["filename"],
                    "subfolder": image.get("subfolder", ""),
                    "type": image.get("type", "output"),
                })

        now = utc_now()
        if execution_error or status_data.get("status_str") == "error":
            message = "ComfyUI execution failed"
            technical = status_data
            if execution_error:
                node = " / ".join(filter(None, [
                    str(execution_error.get("node_id", "")),
                    str(execution_error.get("node_type", "")),
                ]))
                headline = execution_error.get("exception_message") or message
                message = f"{headline}（{node}）" if node else headline
                technical = execution_error
            status = "failed"
            error = {"message": message, "technical": technical}
            result = None
        elif status_data.get("completed") is True or status_data.get("status_str") == "success":
            status = "succeeded"
            error = None
            result = {"outputs": outputs}
        else:
            return None

        completed_at = now if status in TERMINAL_STATUSES else None
        with self.conn:
            self.conn.execute(
                """UPDATE jobs SET status=?, error_json=?, result_json=?,
                   queue_state=NULL, updated_at=?, completed_at=COALESCE(completed_at, ?)
                   WHERE id=?""",
                (
                    status,
                    canonical_json(error) if error else None,
                    canonical_json(result) if result else None,
                    now, completed_at, job["id"],
                ),
            )

        if status == "succeeded":
            for output in outputs:
                asset_id = self.add_asset(
                    kind="result",
                    filename=output["filename"],
                    subfolder=output["subfolder"],
                    asset_type=output["type"],
                    prompt_id=prompt_id,
                    node_id=output["nodeId"],
                    parent_id=job.get("parent_asset_id"),
                )
                self.link_job_asset(job["id"], asset_id, "result")
        return status

    def update_queue_state(self, job: dict, queue: dict) -> None:
        prompt_id = job["prompt_id"]
        running = any(entry[1] == prompt_id for entry in queue.get("queue_running", []))
        pending_index = next((
            index for index, entry in enumerate(queue.get("queue_pending", []))
            if entry[1] == prompt_id
        ), None)
        if running:
            status, queue_state = "running", "running"
        elif pending_index is not None:
            status, queue_state = "queued", f"pending:{pending_index + 1}"
        else:
            status, queue_state = job["status"], "missing"
        with self.conn:
            self.conn.execute(
                "UPDATE jobs SET status=?, queue_state=?, updated_at=? WHERE id=?",
                (status, queue_state, utc_now(), job["id"]),
            )

    def lineage(self, asset_id: str) -> list[dict]:
        rows = self.conn.execute(
            """WITH RECURSIVE ancestors(id, parent_id, depth) AS (
                   SELECT id, parent_id, 0 FROM assets WHERE id=?
                   UNION ALL
                   SELECT a.id, a.parent_id, x.depth + 1
                   FROM assets a JOIN ancestors x ON a.id=x.parent_id
               )
               SELECT a.*, x.depth FROM ancestors x
               JOIN assets a ON a.id=x.id
               ORDER BY x.depth""",
            (asset_id,),
        ).fetchall()
        return [dict(row) for row in rows]


def submit_batch(
    client: ComfyClient,
    ledger: Ledger,
    *,
    workflow_id: str,
    template_path: str | Path,
    count: int = 1,
    seed: int | None = None,
    seed_node: str | None = None,
    width: int | None = None,
    height: int | None = None,
    ratio: str | None = None,
    megapixels: float | None = None,
    size_node: str | None = None,
    size_multiple: int = 32,
    overrides: dict[str, object] | None = None,
    uploads: list[tuple[str | Path, str, str]] | None = None,
    registered_assets: list[tuple[str, str]] | None = None,
    metadata: dict | None = None,
    ui_workflow_path: str | Path | None = None,
    parent_asset_id: str | None = None,
    batch_id: str | None = None,
) -> dict:
    if not 1 <= count <= 8:
        raise ValueError("count must be between 1 and 8")
    template_bytes = Path(template_path).read_bytes()
    template = json.loads(template_bytes)
    ui_workflow = None
    ui_version = None
    if ui_workflow_path:
        ui_bytes = Path(ui_workflow_path).read_bytes()
        ui_workflow = json.loads(ui_bytes)
        ui_version = sha256_bytes(ui_bytes)

    common = dict(overrides or {})
    uploaded_assets = list(registered_assets or [])
    for path, target, role in uploads or []:
        uploaded = client.upload_image(path)
        common[target] = uploaded["name"]
        content = Path(path).read_bytes()
        asset_id = ledger.add_asset(
            kind=role,
            filename=uploaded["name"],
            subfolder=uploaded.get("subfolder", ""),
            asset_type=uploaded.get("type", "input"),
            parent_id=parent_asset_id if role in {"source", "mask"} else None,
            content=content,
        )
        uploaded_assets.append((asset_id, role))

    base_prompt = apply_overrides(template, common)
    dimensions = resolve_dimensions(
        base_prompt,
        width=width,
        height=height,
        ratio=ratio,
        megapixels=megapixels,
        size_node=size_node,
        size_multiple=size_multiple,
    )
    seed_target = seed_node
    if seed_target is None:
        try:
            seed_target = find_seed_target(base_prompt)
        except ValueError:
            if count > 1 or seed is not None:
                raise
    if seed_target is not None:
        seed_node_id, seed_input = parse_target(seed_target)
        if seed_node_id not in base_prompt or seed_input not in base_prompt[seed_node_id]["inputs"]:
            raise ValueError(f"invalid seed target: {seed_target}")
        if seed is None:
            seed = int(base_prompt[seed_node_id]["inputs"][seed_input])
        if not 0 <= seed <= 2**53 - count:
            raise ValueError("seed range leaves no room for the requested candidates")

    batch_metadata = {
        "count": count,
        "seed_base": seed,
        "parent_asset_id": parent_asset_id,
    }
    if metadata:
        batch_metadata.update(metadata)
    batch_id = ledger.create_batch(
        workflow_id,
        sha256_bytes(template_bytes),
        ui_workflow_version=ui_version,
        metadata=batch_metadata,
        batch_id=batch_id,
    )
    lineage_assets = [
        asset_id for asset_id, role in uploaded_assets if role == "candidate"
    ] or [
        asset_id for asset_id, role in uploaded_assets if role == "source"
    ]
    # An explicit parent wins: HD regeneration derives the new job from the
    # selected result while still reusing the original source/mask inputs.
    job_parent_asset_id = parent_asset_id or (
        lineage_assets[0] if lineage_assets else None
    )
    jobs = []
    for index in range(count):
        candidate_seed = seed + index if seed_target is not None else None
        prompt = copy.deepcopy(base_prompt)
        if seed_target is not None:
            prompt[seed_node_id]["inputs"][seed_input] = candidate_seed
        params = {
            "seed": candidate_seed,
            "seedTarget": seed_target,
            "overrides": common,
            "dimensions": list(dimensions) if dimensions else None,
            "candidateIndex": index,
            "parentAssetId": job_parent_asset_id,
            "requestedParentAssetId": parent_asset_id,
        }
        job_id = ledger.add_job(
            batch_id, prompt, params, parent_asset_id=job_parent_asset_id
        )
        for asset_id, role in uploaded_assets:
            ledger.link_job_asset(job_id, asset_id, role)
        try:
            prompt_id = client.submit_prompt(
                prompt,
                ui_workflow=ui_workflow,
                metadata={
                    "batch_id": batch_id,
                    "candidate_index": index,
                    "parent_asset_id": parent_asset_id,
                    "workflow_version": sha256_bytes(template_bytes),
                },
            )
            ledger.set_prompt_id(job_id, prompt_id)
        except Exception as error:  # preserve failed attempt, continue the batch
            ledger.fail_submission(job_id, str(error))
        jobs.append(ledger.get_job(job_id))
    return {"batch": batch_id, "jobs": jobs}


def sync_batch(client: ComfyClient, ledger: Ledger, batch_id: str) -> list[dict]:
    ledger.fail_stale_submissions()
    queue = None
    for job in ledger.jobs_for_batch(batch_id):
        if job["status"] not in ACTIVE_STATUSES or not job.get("prompt_id"):
            continue
        entry = client.history(job["prompt_id"]).get(job["prompt_id"])
        if entry:
            status = ledger.update_from_history(job, entry)
            if status:
                continue
        if queue is None:
            queue = client.queue()
        ledger.update_queue_state(job, queue)
    return ledger.jobs_for_batch(batch_id)


def wait_for_batch(
    client: ComfyClient,
    ledger: Ledger,
    batch_id: str,
    *,
    interval: float = 2.0,
    timeout: float = 3600.0,
) -> list[dict]:
    deadline = time.monotonic() + timeout
    while True:
        jobs = sync_batch(client, ledger, batch_id)
        pending = [
            job for job in jobs
            if job["status"] in ACTIVE_STATUSES and job.get("queue_state") != "missing"
        ]
        if not pending:
            return jobs
        if time.monotonic() >= deadline:
            raise TimeoutError(f"batch {batch_id} did not finish within {timeout}s")
        time.sleep(interval)


def retry_job(client: ComfyClient, ledger: Ledger, job_id: int) -> dict:
    ledger.fail_stale_submissions()
    old = ledger.get_job(job_id)
    if not old:
        raise ValueError(f"unknown job {job_id}")
    if old["status"] in ACTIVE_STATUSES and old.get("queue_state") != "missing":
        raise ValueError(
            f"job {job_id} is {old['status']}; sync/wait before retrying to avoid duplicate queue entries"
        )
    attempt = int(old.get("attempt") or 1) + 1
    new_id = ledger.add_job(
        old["batch_id"],
        old["prompt"],
        old["params"],
        parent_asset_id=old.get("parent_asset_id"),
        retry_of=job_id,
        attempt=attempt,
    )
    for asset in ledger.assets_for_job(job_id):
        ledger.link_job_asset(new_id, asset["id"], asset["role"])
    try:
        prompt_id = client.submit_prompt(
            old["prompt"],
            metadata={"batch_id": old["batch_id"], "retry_of": job_id},
        )
        ledger.set_prompt_id(new_id, prompt_id)
    except Exception as error:
        ledger.fail_submission(new_id, str(error))
    return ledger.get_job(new_id)


def promote_output(
    client: ComfyClient,
    ledger: Ledger,
    *,
    prompt_id: str,
    node_id: str,
    index: int = 0,
) -> dict:
    source_job = ledger.get_job_by_prompt(prompt_id)
    images = []
    if source_job:
        stored_outputs = (source_job.get("result") or {}).get("outputs") or []
        images = [
            output for output in stored_outputs
            if str(output.get("nodeId")) == str(node_id) and output.get("filename")
        ]
    if not images:
        # Older ledgers or prompts submitted outside the batch core may not
        # have stored descriptors. Fall back to live ComfyUI history for them.
        entry = client.history(prompt_id).get(prompt_id)
        if entry:
            images = [
                image for image in (entry.get("outputs", {}).get(node_id, {}) or {}).get("images", [])
                if image.get("filename")
            ]
    if not images:
        if source_job:
            raise ValueError(f"no stored output for prompt {prompt_id} node {node_id}")
        raise ValueError(f"no history for prompt {prompt_id}")
    if index >= len(images):
        raise ValueError(f"output index {index} does not exist for node {node_id}")
    image = images[index]
    content = client.view_image(image)
    uploaded = client.upload_image_bytes(content, image["filename"])
    source_id = f"asset_{sha256_bytes('|'.join([prompt_id, node_id, image['filename'], image.get('subfolder', ''), image.get('type', 'output')]).encode())[:32]}"
    source = ledger.find_asset(source_id)
    asset_id = ledger.add_asset(
        kind="input",
        filename=uploaded["name"],
        subfolder=uploaded.get("subfolder", ""),
        asset_type=uploaded.get("type", "input"),
        prompt_id=prompt_id,
        node_id=node_id,
        parent_id=source_id if source else None,
        content=content,
    )
    if source_job:
        ledger.link_job_asset(source_job["id"], asset_id, "promoted")
    return {"asset_id": asset_id, "name": uploaded["name"], "source_asset_id": source_id if source else None}


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--db",
        default=os.environ.get("COMFY_LEDGER_DB", "data/tracking/ledger.sqlite3"),
        help="SQLite ledger path (default: data/tracking/ledger.sqlite3)",
    )
    subparsers = parser.add_subparsers(dest="command", required=True)

    submit = subparsers.add_parser("submit", help="submit one or more seed variants")
    submit.add_argument("--comfy", default="http://127.0.0.1:8188")
    submit.add_argument("--workflow-id", required=True)
    submit.add_argument("--template", required=True)
    submit.add_argument("--ui-workflow")
    submit.add_argument("--count", type=int, default=1)
    submit.add_argument("--seed", type=int)
    submit.add_argument("--seed-node")
    submit.add_argument("--width", type=int)
    submit.add_argument("--height", type=int)
    submit.add_argument("--ratio", help="target aspect ratio, for example 16:9")
    submit.add_argument("--megapixels", type=float, help="target area for --ratio sizing")
    submit.add_argument("--size-node", help="node ID with width/height inputs")
    submit.add_argument("--size-multiple", type=int, default=32)
    submit.add_argument("--set", action="append", default=[], metavar="NODE.INPUT=VALUE")
    submit.add_argument(
        "--upload", nargs=3, action="append", default=[],
        metavar=("PATH", "NODE.INPUT", "ROLE"),
    )
    submit.add_argument("--parent-asset")
    submit.add_argument("--batch-id")
    submit.add_argument("--wait", action="store_true")

    sync = subparsers.add_parser("sync", help="refresh active jobs from history/queue")
    sync.add_argument("--comfy", default="http://127.0.0.1:8188")
    sync.add_argument("--batch", required=True)

    wait = subparsers.add_parser("wait", help="wait until all batch jobs are terminal")
    wait.add_argument("--comfy", default="http://127.0.0.1:8188")
    wait.add_argument("--batch", required=True)
    wait.add_argument("--interval", type=float, default=2.0)
    wait.add_argument("--timeout", type=float, default=3600.0)

    show = subparsers.add_parser("show", help="show one batch")
    show.add_argument("--batch", required=True)
    show.add_argument("--json", action="store_true")

    subparsers.add_parser("list", help="list recent batches")

    retry = subparsers.add_parser("retry", help="retry a job without overwriting its record")
    retry.add_argument("--comfy", default="http://127.0.0.1:8188")
    retry.add_argument("--job", type=int, required=True)
    retry.add_argument("--wait", action="store_true")

    promote = subparsers.add_parser("promote", help="download an output and upload it as input")
    promote.add_argument("--comfy", default="http://127.0.0.1:8188")
    promote.add_argument("--prompt-id", required=True)
    promote.add_argument("--node", required=True)
    promote.add_argument("--index", type=int, default=0)

    lineage = subparsers.add_parser("lineage", help="show an asset's ancestor chain")
    lineage.add_argument("--asset", required=True)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        ledger = Ledger(args.db)
    except (OSError, RuntimeError, sqlite3.Error) as error:
        print(f"error: cannot open ledger: {error}", file=sys.stderr)
        return 2
    try:
        if args.command == "submit":
            overrides = {}
            for item in args.set:
                target, separator, raw = item.partition("=")
                if not separator:
                    raise ValueError(f"expected NODE.INPUT=VALUE, got {item!r}")
                overrides[target] = parse_value(raw)
            result = submit_batch(
                ComfyClient(args.comfy), ledger,
                workflow_id=args.workflow_id,
                template_path=args.template,
                ui_workflow_path=args.ui_workflow,
                count=args.count,
                seed=args.seed,
                seed_node=args.seed_node,
                width=args.width,
                height=args.height,
                ratio=args.ratio,
                megapixels=args.megapixels,
                size_node=args.size_node,
                size_multiple=args.size_multiple,
                overrides=overrides,
                uploads=args.upload,
                parent_asset_id=args.parent_asset,
                batch_id=args.batch_id,
            )
            if args.wait:
                wait_for_batch(ComfyClient(args.comfy), ledger, result["batch"])
                result["jobs"] = ledger.jobs_for_batch(result["batch"])
            print(json.dumps(result, ensure_ascii=False, indent=2))
        elif args.command == "sync":
            jobs = sync_batch(ComfyClient(args.comfy), ledger, args.batch)
            print(json.dumps(jobs, ensure_ascii=False, indent=2))
        elif args.command == "wait":
            jobs = wait_for_batch(
                ComfyClient(args.comfy), ledger, args.batch,
                interval=args.interval, timeout=args.timeout,
            )
            print(json.dumps(jobs, ensure_ascii=False, indent=2))
        elif args.command == "show":
            jobs = ledger.jobs_for_batch(args.batch)
            if not jobs:
                raise ValueError(f"unknown batch {args.batch}")
            if args.json:
                print(json.dumps(jobs, ensure_ascii=False, indent=2))
            else:
                for job in jobs:
                    print(
                        f"{job['id']:>4} attempt={job['attempt']} "
                        f"{job['status']:<10} {job.get('prompt_id') or '-'} "
                        f"seed={job['params'].get('seed')}"
                    )
        elif args.command == "list":
            print(json.dumps(ledger.list_batches(), ensure_ascii=False, indent=2))
        elif args.command == "retry":
            client = ComfyClient(args.comfy)
            job = retry_job(client, ledger, args.job)
            if args.wait and job.get("prompt_id"):
                wait_for_batch(client, ledger, job["batch_id"])
                job = ledger.get_job(job["id"])
            print(json.dumps(job, ensure_ascii=False, indent=2))
        elif args.command == "promote":
            result = promote_output(
                ComfyClient(args.comfy), ledger,
                prompt_id=args.prompt_id, node_id=args.node, index=args.index,
            )
            print(json.dumps(result, ensure_ascii=False, indent=2))
        elif args.command == "lineage":
            print(json.dumps(ledger.lineage(args.asset), ensure_ascii=False, indent=2))
        return 0
    except (ComfyError, ValueError, OSError, TimeoutError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    finally:
        ledger.close()


if __name__ == "__main__":
    raise SystemExit(main())
