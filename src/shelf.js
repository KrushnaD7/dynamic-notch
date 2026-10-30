// The file shelf: files you drop on the island (or "Send to" it from Explorer) are parked here by
// reference, not copied. Drag them back out into any app, or click to open.
const fs = require('fs');
const path = require('path');
const { app, nativeImage, shell } = require('electron');

const MAX_ITEMS = 24;

class Shelf {
  constructor({ file, onChange }) {
    this.file = file;
    this.onChange = onChange;
    this.items = [];
    this.icons = new Map();   // path -> data URL
    try { this.items = JSON.parse(fs.readFileSync(file, 'utf8')).filter((i) => fs.existsSync(i.path)); } catch {}
  }

  save() { try { fs.writeFileSync(this.file, JSON.stringify(this.items, null, 2)); } catch {} }

  async add(paths) {
    let added = 0;
    for (const p of paths || []) {
      if (typeof p !== 'string' || !p || !fs.existsSync(p)) continue;
      this.items = this.items.filter((i) => i.path.toLowerCase() !== p.toLowerCase());
      const isDir = fs.statSync(p).isDirectory();
      this.items.unshift({ path: p, name: path.basename(p), isDir, addedAt: Date.now() });
      added++;
    }
    this.items = this.items.slice(0, MAX_ITEMS);
    if (added) { this.save(); await this.loadIcons(); this.onChange(); }
    return added;
  }

  remove(p) {
    this.items = this.items.filter((i) => i.path !== p);
    this.save();
    this.onChange();
  }

  clear() { this.items = []; this.save(); this.onChange(); }

  open(p) { if (this.items.some((i) => i.path === p)) shell.openPath(p); }
  reveal(p) { if (this.items.some((i) => i.path === p)) shell.showItemInFolder(p); }

  async iconFor(p) {
    if (this.icons.has(p)) return this.icons.get(p);
    let img = null;
    try { img = await nativeImage.createThumbnailFromPath(p, { width: 96, height: 96 }); } catch {}
    if (!img || img.isEmpty()) { try { img = await app.getFileIcon(p, { size: 'large' }); } catch {} }
    const url = img && !img.isEmpty() ? img.toDataURL() : null;
    this.icons.set(p, url);
    return url;
  }

  async loadIcons() { await Promise.all(this.items.map((i) => this.iconFor(i.path))); }

  list() { return this.items.filter((i) => fs.existsSync(i.path)).map((i) => ({ ...i, icon: this.icons.get(i.path) || null })); }

  // Native drag of shelf files into another app.
  async startDrag(webContents, paths) {
    const files = (paths || []).filter((p) => this.items.some((i) => i.path === p) && fs.existsSync(p));
    if (!files.length) return;
    let icon = null;
    try { icon = await app.getFileIcon(files[0], { size: 'normal' }); } catch {}
    if (!icon || icon.isEmpty()) icon = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'icon.png')).resize({ width: 32 });
    webContents.startDrag({ file: files[0], files, icon });
  }
}

module.exports = { Shelf };
