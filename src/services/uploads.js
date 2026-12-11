'use strict';
/**
 * Image uploads: accepted into memory, verified & re-encoded by sharp to a
 * resized JPEG with a server-generated name (no user-controlled paths, strips
 * EXIF/metadata, keeps PDF/Excel reports small).
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const sharp = require('sharp');
const config = require('../config');

const MAX_FILES = 6;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: MAX_FILES, fields: 50 },
  fileFilter: (req, file, cb) => {
    if (/^image\/(jpeg|png|webp|gif|heic|heif)$/i.test(file.mimetype)) return cb(null, true);
    cb(new Error('Hanya file gambar (JPG/PNG/WEBP) yang diperbolehkan'));
  },
});

async function saveImages(files) {
  fs.mkdirSync(config.uploadDir, { recursive: true });
  const saved = [];
  for (const f of files || []) {
    const filename = `${Date.now()}-${crypto.randomBytes(8).toString('hex')}.jpg`;
    try {
      await sharp(f.buffer, { failOn: 'error' })
        .rotate()
        .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
        .jpeg({ quality: 80 })
        .toFile(path.join(config.uploadDir, filename));
    } catch {
      throw Object.assign(new Error(`File "${f.originalname}" bukan gambar yang valid / format tidak didukung`), { status: 400 });
    }
    saved.push({ filename, originalname: f.originalname });
  }
  return saved;
}

/** Resolve a stored filename to an absolute path, refusing anything odd. */
function filePath(filename) {
  if (!/^[\w-]+\.jpg$/.test(filename)) return null;
  return path.join(config.uploadDir, filename);
}

module.exports = { upload, saveImages, filePath, MAX_FILES };
