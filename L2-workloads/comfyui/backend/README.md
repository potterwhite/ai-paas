# Batch backend

`comfy_batch.py` is the standard-library-only execution and persistence layer for v0.4 workflows. `http_routes.py` exposes the same core to the bundled browser client through same-origin `/client-api/v1/` routes; no additional listening port is opened.

## Scope

1. Submit 1–8 independent prompts with consecutive seeds; ComfyUI's own queue serializes GPU work.
2. Override dimensions, ratio, megapixels, seed, and arbitrary existing API inputs.
3. Upload shared source/mask files once per batch.
4. Sync queued/running/succeeded/failed state and retain output descriptors and errors.
5. Retry by creating a new job row; the failed attempt and its prompt ID stay unchanged.
6. Promote a generated output into ComfyUI's input directory for another edit round.
7. Record batches, exact prompts, parameter snapshots, API/UI workflow SHA-256 values, asset hashes, retry parent IDs, and asset parent/child lineage.

The ledger references image files in ComfyUI's `input/` and `output/` directories; it does not duplicate image bytes. In ai-paas, back up `L4-state/comfyui_tracking/ledger.sqlite3` together with `L4-state/comfyui_workdir/{input,output}`. The platform `clean data` clears the workdir, while the ledger stays under `L4-state/comfyui_tracking/`; deleting inputs/outputs while retaining the ledger leaves historical asset locators without their files, so archive or reset it separately when selectively discarding image data.

The CLI examples below are run from this module directory (`L2-workloads/comfyui`).

## Requirements

- Python 3.10 or newer.
- Network access from the CLI host to ComfyUI.
- A trusted-LAN deployment. This tool has no authentication or authorization layer.

The default database is `data/tracking/ledger.sqlite3`; override it with `--db` or `COMFY_LEDGER_DB`. The default ComfyUI URL is `http://127.0.0.1:8188`; use `--comfy` for another host.

## Browser API

The bundled client discovers schema-v2 definitions and posts only declared fields and input slots. Routes are registered under `/client-api/v1`:

```text
GET  /health
GET  /workflows
GET  /batches
GET  /batches/{batch_id}
POST /batches
POST /jobs/{job_id}/retry
POST /jobs/{job_id}/regenerate   # {resultAssetId, megapixels} higher native-resolution rerun
POST /outputs/promote
GET  /assets/{asset_id}/lineage
```

`GET /health` returns the ledger schema version and `version`, read from `COMFY_APP_VERSION` (the running image tag supplied by compose). The version is not hardcoded in client source.

Create a text-to-image batch:

```json
{
  "workflowId": "h3-t2i",
  "count": 4,
  "ratio": "16:9",
  "megapixels": 4,
  "values": {"prompt": "a red apple", "seed": 1000}
}
```

Input slots may reference an existing ledger asset with `{"assetId": "asset_..."}` or an image already uploaded to ComfyUI with `{"upload": {"name": "...", "subfolder": "", "type": "input"}}`. The BFF downloads and hashes uploaded input bytes before recording them; browser image uploads themselves go directly to ComfyUI's `/upload/image`. Unknown fields, undeclared slots and invalid values are rejected.

The route module uses `asyncio.to_thread` for blocking SQLite/urllib work. Each operation opens its own ledger connection. `COMFY_PREPARE_HOME` points to the bundled workflow definitions and templates; in the container it is `/opt/prepare`.

## Text-to-image batch

```bash
python3 backend/comfy_batch.py submit \
  --workflow-id h3-t2i \
  --template assets/workflows/api/minimax_h3_text_to_image.prompt.json \
  --ui-workflow 'assets/workflows/1_t2i_文生图.json' \
  --count 4 \
  --seed 1000 \
  --ratio 16:9 \
  --megapixels 4 \
  --set 43.value='A red apple on a clean studio table' \
  --wait
```

`--width` and `--height` set exact dimensions together. `--ratio` and `--megapixels` derive dimensions from the template's current width/height instead; dimensions are rounded to multiples of 32 unless `--size-multiple 1` is supplied. Use `--size-node NODE` when a workflow has more than one numeric width/height node.

Generic overrides use `NODE.INPUT=JSON_VALUE`:

```bash
--set 38.steps=8
--set 32.resize_type.megapixels=4
```

String values that are not valid JSON remain strings. An override is rejected if the node or exact input key does not already exist. H3 uses CFG 1 and a zeroed negative conditioning input, so there is no negative prompt field to expose; attempting to add one is rejected.

## Manual or external mask variants

Upload the original once and submit four seeds:

```bash
python3 backend/comfy_batch.py submit \
  --workflow-id h3-mask-repair \
  --template assets/workflows/api/minimax_h3_inpaint_composite.prompt.json \
  --ui-workflow 'assets/workflows/4_edit_局部修复.json' \
  --upload /path/to/original.png 45.image source \
  --set 43.value='Repair only the masked wheel and match the surrounding image.' \
  --count 4 \
  --wait
```

For an external black/white mask where white selects the repair area:

```bash
python3 backend/comfy_batch.py submit \
  --workflow-id h3-mask-repair \
  --template assets/workflows/api/minimax_h3_inpaint_composite.prompt.json \
  --upload /path/to/original.png 45.image source \
  --upload /path/to/mask.png 71.image mask \
  --set 78.value=true \
  --set 43.value='Repair only the masked region.' \
  --count 4
```

For the SAM3 workflow, use `minimax_h3_sam3_inpaint.prompt.json` and select text masking:

```bash
--set 84.value=true
--set 82.text=wheel
```

SAM3 requires `sam3.1_multiplex_fp16.safetensors`; the asset manifest downloads and verifies it. If detection is wrong, set node `84` to false and fall back to the manual/external mask branch.

For an inspectable two-step flow, submit `sam3_text_mask.prompt.json` with `--workflow-id sam3-text-mask`, source node `45.image` and query node `82.text`. Its output is a mask preview rather than a repaired image. The browser can promote that mask, paint corrections, and submit it to `h3-mask-repair`; the CLI can save the preview and upload the resulting PNG as node `71.image`.

## Standalone composite

This workflow has no KSampler, so no seed is required:

```bash
python3 backend/comfy_batch.py submit \
  --workflow-id image-composite \
  --template assets/workflows/api/image_composite_masked.prompt.json \
  --upload /path/to/original.png 1.image source \
  --upload /path/to/candidate.png 2.image candidate \
  --upload /path/to/mask.png 3.image mask \
  --wait
```

`ImageCompositeMasked` scales the candidate to the original canvas and uses x=0/y=0. The unmasked destination remains unchanged except for mask feathering.

Both H3 mask workflows and the standalone composite insert `ColorTransfer` between the candidate and the composite. Its default `reinhard_lab` strength is `0.5`; set `85.strength` to `0` in the H3 workflows, or `12.strength` to `0` in the standalone workflow, to disable color matching. This is global Lab statistics matching, not local relighting or automatic perspective correction; edge, perspective and color fidelity still need visual acceptance.

## Sync, retry, select and derive

List batches and refresh one batch:

```bash
python3 backend/comfy_batch.py list
python3 backend/comfy_batch.py sync --batch <batch-id>
python3 backend/comfy_batch.py wait --batch <batch-id>
python3 backend/comfy_batch.py show --batch <batch-id> --json
```

Retry job row `12` without deleting it:

```bash
python3 backend/comfy_batch.py retry --job 12 --wait
```

Download output image index `0` from node `9` and upload it as a new input asset:

```bash
python3 backend/comfy_batch.py promote \
  --prompt-id <prompt-id> --node 9 --index 0
```

The command returns `asset_id` and `name`. Use the returned name in a later edit:

```bash
python3 backend/comfy_batch.py submit \
  --workflow-id h3-image-edit \
  --template client/workflows/h3-image-edit.prompt.json \
  --set 45.image=<returned-name> \
  --parent-asset <returned-asset-id> \
  --set 43.value='Continue editing the selected candidate'
```

Query an asset's ancestors:

```bash
python3 backend/comfy_batch.py lineage --asset <asset-id>
```

If ComfyUI has already lost its in-memory queue/history after a restart, the ledger cannot reconstruct an unknown execution outcome. Such a job is marked `queue_state=missing`; the browser requires explicit confirmation before retrying it because a late result remains possible. A promptless `submitting` row orphaned for more than five minutes is marked failed before the next sync or retry. Submitted prompts and prior records remain preserved.

## Tests

```bash
python3 -m unittest discover -s backend/tests -t . -v
```

The tests use fake ComfyUI responses and temporary databases; they do not need a GPU, model files, or a running ComfyUI server. Workflow tests validate canvas links, API/canvas correspondence, manifest hashes, and mask/composite wiring. Real generation, VRAM use, mask alignment and image quality still require on-device acceptance.
