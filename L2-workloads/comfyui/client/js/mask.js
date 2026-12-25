// Copyright (c) 2026 PotterWhite
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in
// all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.
//
const MAX_HISTORY_ENTRIES = 12;
const MAX_HISTORY_BYTES = 192 * 1024 * 1024;
const MAX_SNAPSHOT_BYTES = 64 * 1024 * 1024;

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('图片无法读取，请重新上传或检查 ComfyUI 输入目录。'));
    image.src = url;
  });
}

export class MaskEditor {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.maskCanvas = document.createElement('canvas');
    this.maskCtx = this.maskCanvas.getContext('2d', { willReadFrequently: true });
    this.tintCanvas = document.createElement('canvas');
    this.tintCtx = this.tintCanvas.getContext('2d');
    this.exportCanvas = document.createElement('canvas');
    this.exportCtx = this.exportCanvas.getContext('2d');
    this.image = null;
    this.tool = 'brush';
    this.brushSize = 64;
    this.drawing = false;
    this.hasMask = false;
    this.history = [];
    this.historyBytes = 0;
    this.baseSnapshot = null;
    this.start = null;
    this.last = null;
    this.raf = null;

    canvas.addEventListener('pointerdown', (event) => this.onPointerDown(event));
    canvas.addEventListener('pointermove', (event) => this.onPointerMove(event));
    canvas.addEventListener('pointerup', (event) => this.onPointerUp(event));
    canvas.addEventListener('pointercancel', () => this.cancelStroke());
  }

  setTool(tool) {
    this.tool = tool;
  }

  setBrushSize(size) {
    this.brushSize = Math.max(1, Number(size) || 1);
  }

  async setSource(url) {
    const image = await loadImage(url);
    this.image = image;
    this.resize(image.naturalWidth || image.width, image.naturalHeight || image.height);
    this.clear();
    this.render();
  }

  resize(width, height) {
    this.width = Math.max(1, Math.round(width));
    this.height = Math.max(1, Math.round(height));
    for (const item of [this.canvas, this.maskCanvas, this.tintCanvas, this.exportCanvas]) {
      item.width = this.width;
      item.height = this.height;
    }
    this.maskCtx.clearRect(0, 0, this.width, this.height);
    this.history = [];
    this.historyBytes = 0;
  }

  async loadMask(url) {
    const image = await loadImage(url);
    if (!this.width) {
      this.resize(image.naturalWidth || image.width, image.naturalHeight || image.height);
    }
    this.pushHistory();
    this.maskCtx.clearRect(0, 0, this.width, this.height);
    this.maskCtx.drawImage(image, 0, 0, this.width, this.height);

    // Internal pixels are white with coverage in alpha. This lets canvas
    // source-in tinting affect only selected pixels, while export composites
    // the alpha mask onto the black background expected by LoadImageMask.
    const snapshot = this.maskCtx.getImageData(0, 0, this.width, this.height);
    const data = snapshot.data;
    for (let index = 0; index < data.length; index += 4) {
      const coverage = Math.round(data[index] * data[index + 3] / 255);
      data[index] = 255;
      data[index + 1] = 255;
      data[index + 2] = 255;
      data[index + 3] = coverage;
    }
    this.maskCtx.putImageData(snapshot, 0, 0);
    this.hasMask = true;
    this.render();
  }

  reset() {
    this.image = null;
    this.hasMask = false;
    this.history = [];
    this.historyBytes = 0;
    if (this.width) {
      this.maskCtx.clearRect(0, 0, this.width, this.height);
    }
    this.render();
  }

  clear() {
    if (!this.maskCtx) return;
    this.pushHistory();
    this.maskCtx.globalCompositeOperation = 'source-over';
    this.maskCtx.clearRect(0, 0, this.width, this.height);
    this.hasMask = false;
    this.render();
  }

  undo() {
    const previous = this.history.pop();
    if (!previous) return;
    this.maskCtx.putImageData(previous.imageData, 0, 0);
    this.hasMask = previous.hasMask;
    this.historyBytes = Math.max(0, this.historyBytes - previous.bytes);
    this.render();
  }

  pushHistory() {
    if (!this.width) return;
    const bytes = this.width * this.height * 4;
    if (bytes > MAX_SNAPSHOT_BYTES) return;
    while (this.history.length && (
      this.history.length >= MAX_HISTORY_ENTRIES
      || this.historyBytes + bytes > MAX_HISTORY_BYTES
    )) {
      const removed = this.history.shift();
      this.historyBytes = Math.max(0, this.historyBytes - removed.bytes);
    }
    this.history.push({
      imageData: this.maskCtx.getImageData(0, 0, this.width, this.height),
      hasMask: this.hasMask,
      bytes,
    });
    this.historyBytes += bytes;
  }

  point(event) {
    const rect = this.canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * (this.width / rect.width),
      y: (event.clientY - rect.top) * (this.height / rect.height),
    };
  }

  onPointerDown(event) {
    if (!this.image || event.button !== 0) return;
    event.preventDefault();
    this.canvas.setPointerCapture(event.pointerId);
    this.pushHistory();
    this.drawing = true;
    this.start = this.point(event);
    this.last = this.start;
    this.baseSnapshot = this.tool === 'rectangle'
      ? this.maskCtx.getImageData(0, 0, this.width, this.height)
      : null;
    if (this.tool !== 'rectangle') {
      this.drawDot(this.start);
      this.hasMask = true;
      this.scheduleRender();
    }
  }

  onPointerMove(event) {
    if (!this.drawing) return;
    event.preventDefault();
    const point = this.point(event);
    if (this.tool === 'rectangle') {
      this.maskCtx.putImageData(this.baseSnapshot, 0, 0);
      this.maskCtx.globalCompositeOperation = this.tool === 'eraser' ? 'destination-out' : 'source-over';
      this.maskCtx.fillStyle = '#fff';
      this.maskCtx.globalAlpha = 0.65;
      this.maskCtx.fillRect(
        Math.min(this.start.x, point.x),
        Math.min(this.start.y, point.y),
        Math.abs(point.x - this.start.x),
        Math.abs(point.y - this.start.y),
      );
      this.maskCtx.globalAlpha = 1;
      this.maskCtx.globalCompositeOperation = 'source-over';
    } else {
      this.drawSegment(this.last, point);
    }
    this.last = point;
    this.hasMask = true;
    this.scheduleRender();
  }

  onPointerUp(event) {
    if (!this.drawing) return;
    if (this.tool === 'rectangle') {
      const point = this.point(event);
      const width = Math.abs(point.x - this.start.x);
      const height = Math.abs(point.y - this.start.y);
      this.maskCtx.putImageData(this.baseSnapshot, 0, 0);
      this.maskCtx.globalCompositeOperation = this.tool === 'eraser' ? 'destination-out' : 'source-over';
      this.maskCtx.fillStyle = '#fff';
      this.maskCtx.fillRect(
        Math.min(this.start.x, point.x),
        Math.min(this.start.y, point.y),
        width,
        height,
      );
      this.maskCtx.globalCompositeOperation = 'source-over';
      if (width > 0 && height > 0) this.hasMask = true;
    }
    this.drawing = false;
    this.baseSnapshot = null;
    this.scheduleRender();
  }

  cancelStroke() {
    if (this.baseSnapshot) this.maskCtx.putImageData(this.baseSnapshot, 0, 0);
    this.drawing = false;
    this.baseSnapshot = null;
    this.scheduleRender();
  }

  drawDot(point) {
    this.maskCtx.globalCompositeOperation = this.tool === 'eraser' ? 'destination-out' : 'source-over';
    this.maskCtx.fillStyle = '#fff';
    this.maskCtx.beginPath();
    this.maskCtx.arc(point.x, point.y, this.brushSize / 2, 0, Math.PI * 2);
    this.maskCtx.fill();
    this.maskCtx.globalCompositeOperation = 'source-over';
  }

  drawSegment(from, to) {
    this.maskCtx.globalCompositeOperation = this.tool === 'eraser' ? 'destination-out' : 'source-over';
    this.maskCtx.strokeStyle = '#fff';
    this.maskCtx.lineWidth = this.brushSize;
    this.maskCtx.lineCap = 'round';
    this.maskCtx.lineJoin = 'round';
    this.maskCtx.beginPath();
    this.maskCtx.moveTo(from.x, from.y);
    this.maskCtx.lineTo(to.x, to.y);
    this.maskCtx.stroke();
    this.maskCtx.globalCompositeOperation = 'source-over';
  }

  scheduleRender() {
    if (this.raf) return;
    this.raf = requestAnimationFrame(() => {
      this.raf = null;
      this.render();
    });
  }

  render() {
    if (!this.ctx || !this.width) return;
    this.ctx.clearRect(0, 0, this.width, this.height);
    if (this.image) {
      this.ctx.drawImage(this.image, 0, 0, this.width, this.height);
    } else {
      this.ctx.fillStyle = '#202830';
      this.ctx.fillRect(0, 0, this.width, this.height);
    }

    this.tintCtx.clearRect(0, 0, this.width, this.height);
    this.tintCtx.drawImage(this.maskCanvas, 0, 0);
    this.tintCtx.globalCompositeOperation = 'source-in';
    this.tintCtx.fillStyle = 'rgba(255, 72, 72, 0.5)';
    this.tintCtx.fillRect(0, 0, this.width, this.height);
    this.tintCtx.globalCompositeOperation = 'source-over';
    this.ctx.drawImage(this.tintCanvas, 0, 0);
  }

  exportBlob() {
    return new Promise((resolve, reject) => {
      this.exportCtx.globalCompositeOperation = 'source-over';
      this.exportCtx.fillStyle = '#000';
      this.exportCtx.fillRect(0, 0, this.width, this.height);
      this.exportCtx.drawImage(this.maskCanvas, 0, 0);
      this.exportCanvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('无法导出 mask PNG。'));
      }, 'image/png');
    });
  }
}
