import {PutObjectCommand, S3Client} from "@aws-sdk/client-s3";
import crypto from "crypto";
import type {NextFunction, Request, Response} from "express";
import multer from "multer";
import path from "path";
import sharp from "sharp";
import {env} from "../config";
import {AppError} from "./AppError";

/**
 * Checks for chat messages (dashboard, apps and client API):
 * - text: cleaned of control / direction-override characters and HTML tags, length-limited;
 * - image: kept in memory, accepted only when its bytes are a real JPEG/PNG that decodes,
 *   re-encoded (metadata such as GPS location removed, size capped) and stored under a
 *   name and content type chosen here — never the ones sent by the user;
 * - sending rate: a limit per user and no identical text twice in a row on the same order.
 */

/* ---------------------------------------------------------------- text */

export const CHAT_TEXT_MAX = 2000;

// C0/C1 control characters, except tab and newline.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
// Direction embeddings/overrides/isolates: they make text display differently than it is
// stored (spoofed numbers or links). Normal RTL marks (U+200E / U+200F) are kept.
const BIDI_CONTROLS = /[‪-‮⁦-⁩]/g;
// HTML-like tags (<b>, </script>, <!-- …>, <img …>); a lone "<" or "<3" stays.
const HTML_TAGS = /<\/?[a-z!][^>]*>/gi;

/** Clean message text; "" when there is none. Throws 400 when it isn't text or is too long. */
export const sanitizeChatText = (raw: unknown): string => {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") {
    throw new AppError("نص الرسالة غير صالح", 400);
  }
  if (raw.length > CHAT_TEXT_MAX * 5) {
    throw new AppError(`الرسالة طويلة جداً، الحد الأقصى ${CHAT_TEXT_MAX} حرف`, 400);
  }

  const text = raw
    .normalize("NFC")
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL_CHARS, "")
    .replace(BIDI_CONTROLS, "")
    .replace(HTML_TAGS, "")
    .replace(/[ \t]{10,}/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

  if (text.length > CHAT_TEXT_MAX) {
    throw new AppError(`الرسالة طويلة جداً، الحد الأقصى ${CHAT_TEXT_MAX} حرف`, 400);
  }
  return text;
};

/* --------------------------------------------------------------- image */

const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
// Decompression-bomb guard: refuse images above this many pixels before decoding them.
const IMAGE_MAX_PIXELS = 40_000_000;
// Longest side kept after re-encoding.
const IMAGE_MAX_SIDE = 2048;

const ALLOWED_MIME = ["image/jpeg", "image/jpg", "image/png"];
const ALLOWED_EXT = [".jpeg", ".jpg", ".png"];

const JPEG_SIGNATURE = [0xff, 0xd8, 0xff];
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const hasSignature = (buffer: Buffer, signature: number[]) =>
  buffer.length > signature.length &&
  signature.every((byte, index) => buffer[index] === byte);

const multerChatImage = multer({
  storage: multer.memoryStorage(),
  limits: {fileSize: IMAGE_MAX_BYTES, files: 1, fields: 10, fieldSize: 64 * 1024},
  // First look only (the declared type can be faked); the bytes are checked in storeChatImage.
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || "").toLowerCase();
    if (!ALLOWED_MIME.includes(file.mimetype) && !ALLOWED_EXT.includes(ext)) {
      return cb(new AppError("نوع الصورة غير مدعوم، المسموح JPG أو PNG", 400));
    }
    cb(null, true);
  },
}).single("image");

/** Optional chat image in the «image» field, kept in memory until the message is accepted. */
export const chatImageUpload = (req: Request, res: Response, next: NextFunction) => {
  multerChatImage(req, res, (error: unknown) => {
    if (!error) return next();
    if (error instanceof multer.MulterError) {
      const messages: Partial<Record<multer.ErrorCode, string>> = {
        LIMIT_FILE_SIZE: "حجم الصورة أكبر من 5 ميجابايت",
        LIMIT_FILE_COUNT: "أرسل صورة واحدة فقط",
        LIMIT_UNEXPECTED_FILE: "أرسل الصورة في الحقل image",
        LIMIT_FIELD_VALUE: "نص الرسالة طويل جداً",
        LIMIT_FIELD_COUNT: "حقول كثيرة في الطلب",
      };
      return next(new AppError(messages[error.code] ?? "تعذر قراءة الصورة", 400));
    }
    next(error);
  });
};

const s3 = new S3Client({
  region: env.DO_SPACES_REGION,
  endpoint: env.DO_SPACES_ENDPOINT,
  credentials: {
    accessKeyId: env.DO_SPACES_KEY,
    secretAccessKey: env.DO_SPACES_SECRET,
  },
});

/** Validates, re-encodes and stores a chat image; returns its public URL. */
export const storeChatImage = async (file: Express.Multer.File): Promise<string> => {
  const buffer = file.buffer;
  if (!buffer?.length) throw new AppError("الصورة فارغة", 400);

  const format = hasSignature(buffer, JPEG_SIGNATURE)
    ? "jpeg"
    : hasSignature(buffer, PNG_SIGNATURE)
      ? "png"
      : null;
  if (!format) {
    throw new AppError("الملف ليس صورة JPG أو PNG صالحة", 400);
  }

  let output: Buffer;
  try {
    const options = {limitInputPixels: IMAGE_MAX_PIXELS, failOn: "error" as const};
    const metadata = await sharp(buffer, options).metadata();
    if (metadata.format !== format || !metadata.width || !metadata.height) {
      throw new AppError("الملف ليس صورة JPG أو PNG صالحة", 400);
    }

    // rotate(): applies the EXIF orientation; metadata (EXIF, GPS…) isn't copied to the output.
    const pipeline = sharp(buffer, options).rotate().resize({
      width: IMAGE_MAX_SIDE,
      height: IMAGE_MAX_SIDE,
      fit: "inside",
      withoutEnlargement: true,
    });
    output =
      format === "png"
        ? await pipeline.png({compressionLevel: 9}).toBuffer()
        : await pipeline.jpeg({quality: 82, mozjpeg: true}).toBuffer();
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("تعذر قراءة الصورة، تأكد أنها صورة JPG أو PNG سليمة", 400);
  }

  const key = `uploads/chat-images/${new Date().toISOString().slice(0, 7)}/${crypto.randomUUID()}.${
    format === "png" ? "png" : "jpg"
  }`;
  await s3.send(
    new PutObjectCommand({
      Bucket: env.DO_SPACES_BUCKET_NAME,
      Key: key,
      Body: output,
      ContentType: format === "png" ? "image/png" : "image/jpeg",
      ContentDisposition: "inline",
      CacheControl: "public, max-age=31536000, immutable",
      ACL: "public-read",
    }),
  );

  return `${env.DO_SPACES_ENDPOINT}/${env.DO_SPACES_BUCKET_NAME}/${key}`;
};

/* ---------------------------------------------------------------- rate */

const RATE_WINDOW_MS = 60_000;
const RATE_MAX_MESSAGES = 30;
const DUPLICATE_WINDOW_MS = 10_000;

const sentAt = new Map<number, number[]>();
const lastText = new Map<string, {text: string; at: number}>();

const prune = (now: number) => {
  if (sentAt.size > 5000) {
    for (const [userId, times] of sentAt) {
      if (!times.some((time) => now - time < RATE_WINDOW_MS)) sentAt.delete(userId);
    }
  }
  if (lastText.size > 5000) {
    for (const [key, entry] of lastText) {
      if (now - entry.at >= DUPLICATE_WINDOW_MS) lastText.delete(key);
    }
  }
};

/** Throws 429 when the user sends too fast, or repeats the same text on the same order. */
export const assertChatSendAllowed = (userId: number, orderId: string, text: string) => {
  const now = Date.now();
  const recent = (sentAt.get(userId) ?? []).filter((time) => now - time < RATE_WINDOW_MS);
  if (recent.length >= RATE_MAX_MESSAGES) {
    throw new AppError("أرسلت رسائل كثيرة خلال دقيقة، انتظر قليلاً ثم حاول مجدداً", 429);
  }
  const last = lastText.get(`${userId}:${orderId}`);
  if (text && last && last.text === text && now - last.at < DUPLICATE_WINDOW_MS) {
    throw new AppError("أرسلت نفس الرسالة للتو", 429);
  }
};

/** Counts a message once it is saved. */
export const recordChatSend = (userId: number, orderId: string, text: string) => {
  const now = Date.now();
  prune(now);
  const recent = (sentAt.get(userId) ?? []).filter((time) => now - time < RATE_WINDOW_MS);
  recent.push(now);
  sentAt.set(userId, recent);
  if (text) lastText.set(`${userId}:${orderId}`, {text, at: now});
};
