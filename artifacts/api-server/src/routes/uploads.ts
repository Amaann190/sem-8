import { Router, type Request, type Response } from "express";
import crypto from "crypto";
import multer from "multer";
import path from "path";
import fs from "fs";
import { db } from "@workspace/db";
import { storedFilesTable } from "@workspace/db/schema";
import { eq } from "drizzle-orm";
import { requirePermission } from "../middleware/auth";
import { tagGuard } from "../middleware/guardMeta";
import { logger } from "../lib/logger";
import { createError } from "../middleware/errorHandler";
import { resolveUploadExtension, mimeForExtension, uploadResponseHeaders } from "../lib/uploadPolicy";
import { resolveUploadsDir } from "../lib/uploadsDir";

const router = Router();

export const UPLOADS_DIR = resolveUploadsDir();
try {
  if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
  }
} catch (err) {
  logger.error({ err, dir: UPLOADS_DIR }, "Could not create the uploads directory");
}

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOADS_DIR),
  filename: (_req, file, cb) => {
    // Random name + the allow-listed lowercase extension. The client's file name is never used.
    const ext = resolveUploadExtension(file.originalname, file.mimetype);
    if (!ext) return cb(createError("This file type is not allowed", 415), "");
    cb(null, `${crypto.randomUUID()}.${ext}`);
  },
});

const maxFileSize = parseInt(process.env.MAX_FILE_SIZE || "52428800", 10);

export const upload = multer({
  storage,
  limits: { fileSize: maxFileSize },
  fileFilter: (_req, file, cb) => {
    if (resolveUploadExtension(file.originalname, file.mimetype)) {
      cb(null, true);
    } else {
      cb(createError("File type not allowed. Allowed: images (png, jpg, gif, webp), documents (pdf, doc, docx, xls, xlsx, ppt, pptx, csv, txt), media (mp4, mov, webm, mp3, wav, m4a) and zip.", 415) as any);
    }
  },
});

/**
 * Public file serving handler. Files live on the upload disk. Legacy rows that still hold a base64 copy in
 * `stored_files.data` (not yet moved by `npm run files:migrate`) are served from the database when the disk file is
 * missing, and restored to disk.
 */
export async function serveUploadedFile(req: Request, res: Response) {
  const raw = req.params.filename;
  const filename = path.basename(Array.isArray(raw) ? raw[0] : (raw || req.path));
  if (!filename || filename === "." || filename === "/") {
    return res.status(400).json({ error: "Invalid filename" });
  }

  const localFilePath = path.join(UPLOADS_DIR, filename);

  for (const [name, value] of Object.entries(uploadResponseHeaders(filename))) {
    res.setHeader(name, value);
  }

  // 1. Fast path: file is still on disk
  if (fs.existsSync(localFilePath)) {
    return res.sendFile(localFilePath);
  }

  // 2. Fallback path: file was wiped from /tmp on serverless cold start; stream from DB
  try {
    const [stored] = await db
      .select()
      .from(storedFilesTable)
      .where(eq(storedFilesTable.filename, filename))
      .limit(1);

    if (!stored || !stored.data) {
      return res.status(404).json({ error: "File not found" });
    }

    const buffer = Buffer.from(stored.data, "base64");

    // Cache back to local /tmp for subsequent requests on this warm instance
    try {
      if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR, { recursive: true });
      fs.writeFileSync(localFilePath, buffer);
    } catch (err) {
      logger.debug({ err }, "Could not cache an uploaded file locally; serving it from the database copy");
    }

    // Content-Type comes from the (allow-listed) extension, never from the stored client MIME.
    res.setHeader("Content-Type", mimeForExtension(path.extname(filename).replace(/^\./, "")));
    res.setHeader("Content-Length", buffer.length);
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    return res.send(buffer);
  } catch (err: any) {
    logger.error({ err, filename }, "Failed to stream file from stored_files DB fallback");
    return res.status(500).json({ error: "Failed to retrieve file" });
  }
}

// GET /api/uploads/:filename fallback (if reached via router)
router.get("/:filename", serveUploadedFile);

/**
 * Records an upload's metadata (original name, type, size) in `stored_files`. The bytes are NOT copied into Postgres
 * any more: files live on the upload disk only (D-23). Old rows that still carry a base64 `data` copy keep working
 * until `npm run files:migrate` moves them.
 */
export async function persistSmallUpload(file: { filename: string; path: string; size: number; originalname: string }): Promise<void> {
  try {
    await db
      .insert(storedFilesTable)
      .values({
        id: crypto.randomUUID(),
        filename: file.filename,
        originalName: file.originalname,
        mimeType: mimeForExtension(path.extname(file.filename).replace(/^\./, "")),
        size: file.size,
        data: null,
        url: `/api/uploads/${file.filename}`,
      })
      .onConflictDoNothing();
  } catch (dbErr) {
    logger.warn({ dbErr, filename: file.filename }, "Non-fatal: could not record upload metadata");
  }
}

/** Removes an uploaded file from disk and from the database copy (used when linking it to a record failed). */
export async function discardUpload(filename: string): Promise<void> {
  const safeName = path.basename(filename);
  await fs.promises.unlink(path.join(UPLOADS_DIR, safeName)).catch(() => {});
  await db.delete(storedFilesTable).where(eq(storedFilesTable.filename, safeName)).catch(() => {});
}

// POST /api/uploads
router.post("/", requirePermission("attachments.upload"), tagGuard(upload.single("file"), { kind: "helper", name: "upload" }), async (req, res) => {
  if (!req.file) {
    res.status(400).json({ error: "No file uploaded" });
    return;
  }

  const filename = req.file.filename;
  const url = `/api/uploads/${filename}`;
  await persistSmallUpload(req.file);

  res.status(201).json({
    url,
    filename,
    size: req.file.size,
    mimetype: mimeForExtension(path.extname(filename).replace(/^\./, "")),
  });
});

export default router;
