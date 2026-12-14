"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.recordChatSend = exports.assertChatSendAllowed = exports.storeChatImage = exports.chatImageUpload = exports.sanitizeChatText = exports.CHAT_TEXT_MAX = void 0;
const client_s3_1 = require("@aws-sdk/client-s3");
const crypto_1 = __importDefault(require("crypto"));
const multer_1 = __importDefault(require("multer"));
const path_1 = __importDefault(require("path"));
const sharp_1 = __importDefault(require("sharp"));
const config_1 = require("../config");
const AppError_1 = require("./AppError");
/**
 * Checks for chat messages (dashboard, apps and client API):
 * - text: cleaned of control / direction-override characters and HTML tags, length-limited;
 * - image: kept in memory, accepted only when its bytes are a real JPEG/PNG that decodes,
 *   re-encoded (metadata such as GPS location removed, size capped) and stored under a
 *   name and content type chosen here — never the ones sent by the user;
 * - sending rate: a limit per user and no identical text twice in a row on the same order.
 */
/* ---------------------------------------------------------------- text */
exports.CHAT_TEXT_MAX = 2000;
// C0/C1 control characters, except tab and newline.
const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
// Direction embeddings/overrides/isolates: they make text display differently than it is
// stored (spoofed numbers or links). Normal RTL marks (U+200E / U+200F) are kept.
const BIDI_CONTROLS = /[‪-‮⁦-⁩]/g;
// HTML-like tags (<b>, </script>, <!-- …>, <img …>); a lone "<" or "<3" stays.
const HTML_TAGS = /<\/?[a-z!][^>]*>/gi;
/** Clean message text; "" when there is none. Throws 400 when it isn't text or is too long. */
const sanitizeChatText = (raw) => {
    if (raw === undefined || raw === null)
        return "";
    if (typeof raw !== "string") {
        throw new AppError_1.AppError("نص الرسالة غير صالح", 400);
    }
    if (raw.length > exports.CHAT_TEXT_MAX * 5) {
        throw new AppError_1.AppError(`الرسالة طويلة جداً، الحد الأقصى ${exports.CHAT_TEXT_MAX} حرف`, 400);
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
    if (text.length > exports.CHAT_TEXT_MAX) {
        throw new AppError_1.AppError(`الرسالة طويلة جداً، الحد الأقصى ${exports.CHAT_TEXT_MAX} حرف`, 400);
    }
    return text;
};
exports.sanitizeChatText = sanitizeChatText;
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
const hasSignature = (buffer, signature) => buffer.length > signature.length &&
    signature.every((byte, index) => buffer[index] === byte);
const multerChatImage = (0, multer_1.default)({
    storage: multer_1.default.memoryStorage(),
    limits: { fileSize: IMAGE_MAX_BYTES, files: 1, fields: 10, fieldSize: 64 * 1024 },
    // First look only (the declared type can be faked); the bytes are checked in storeChatImage.
    fileFilter: (_req, file, cb) => {
        const ext = path_1.default.extname(file.originalname || "").toLowerCase();
        if (!ALLOWED_MIME.includes(file.mimetype) && !ALLOWED_EXT.includes(ext)) {
            return cb(new AppError_1.AppError("نوع الصورة غير مدعوم، المسموح JPG أو PNG", 400));
        }
        cb(null, true);
    },
}).single("image");
/** Optional chat image in the «image» field, kept in memory until the message is accepted. */
const chatImageUpload = (req, res, next) => {
    multerChatImage(req, res, (error) => {
        if (!error)
            return next();
        if (error instanceof multer_1.default.MulterError) {
            const messages = {
                LIMIT_FILE_SIZE: "حجم الصورة أكبر من 5 ميجابايت",
                LIMIT_FILE_COUNT: "أرسل صورة واحدة فقط",
                LIMIT_UNEXPECTED_FILE: "أرسل الصورة في الحقل image",
                LIMIT_FIELD_VALUE: "نص الرسالة طويل جداً",
                LIMIT_FIELD_COUNT: "حقول كثيرة في الطلب",
            };
            return next(new AppError_1.AppError(messages[error.code] ?? "تعذر قراءة الصورة", 400));
        }
        next(error);
    });
};
exports.chatImageUpload = chatImageUpload;
const s3 = new client_s3_1.S3Client({
    region: config_1.env.DO_SPACES_REGION,
    endpoint: config_1.env.DO_SPACES_ENDPOINT,
    credentials: {
        accessKeyId: config_1.env.DO_SPACES_KEY,
        secretAccessKey: config_1.env.DO_SPACES_SECRET,
    },
});
/** Validates, re-encodes and stores a chat image; returns its public URL. */
const storeChatImage = async (file) => {
    const buffer = file.buffer;
    if (!buffer?.length)
        throw new AppError_1.AppError("الصورة فارغة", 400);
    const format = hasSignature(buffer, JPEG_SIGNATURE)
        ? "jpeg"
        : hasSignature(buffer, PNG_SIGNATURE)
            ? "png"
            : null;
    if (!format) {
        throw new AppError_1.AppError("الملف ليس صورة JPG أو PNG صالحة", 400);
    }
    let output;
    try {
        const options = { limitInputPixels: IMAGE_MAX_PIXELS, failOn: "error" };
        const metadata = await (0, sharp_1.default)(buffer, options).metadata();
        if (metadata.format !== format || !metadata.width || !metadata.height) {
            throw new AppError_1.AppError("الملف ليس صورة JPG أو PNG صالحة", 400);
        }
        // rotate(): applies the EXIF orientation; metadata (EXIF, GPS…) isn't copied to the output.
        const pipeline = (0, sharp_1.default)(buffer, options).rotate().resize({
            width: IMAGE_MAX_SIDE,
            height: IMAGE_MAX_SIDE,
            fit: "inside",
            withoutEnlargement: true,
        });
        output =
            format === "png"
                ? await pipeline.png({ compressionLevel: 9 }).toBuffer()
                : await pipeline.jpeg({ quality: 82, mozjpeg: true }).toBuffer();
    }
    catch (error) {
        if (error instanceof AppError_1.AppError)
            throw error;
        throw new AppError_1.AppError("تعذر قراءة الصورة، تأكد أنها صورة JPG أو PNG سليمة", 400);
    }
    const key = `uploads/chat-images/${new Date().toISOString().slice(0, 7)}/${crypto_1.default.randomUUID()}.${format === "png" ? "png" : "jpg"}`;
    await s3.send(new client_s3_1.PutObjectCommand({
        Bucket: config_1.env.DO_SPACES_BUCKET_NAME,
        Key: key,
        Body: output,
        ContentType: format === "png" ? "image/png" : "image/jpeg",
        ContentDisposition: "inline",
        CacheControl: "public, max-age=31536000, immutable",
        ACL: "public-read",
    }));
    return `${config_1.env.DO_SPACES_ENDPOINT}/${config_1.env.DO_SPACES_BUCKET_NAME}/${key}`;
};
exports.storeChatImage = storeChatImage;
/* ---------------------------------------------------------------- rate */
const RATE_WINDOW_MS = 60_000;
const RATE_MAX_MESSAGES = 30;
const DUPLICATE_WINDOW_MS = 10_000;
const sentAt = new Map();
const lastText = new Map();
const prune = (now) => {
    if (sentAt.size > 5000) {
        for (const [userId, times] of sentAt) {
            if (!times.some((time) => now - time < RATE_WINDOW_MS))
                sentAt.delete(userId);
        }
    }
    if (lastText.size > 5000) {
        for (const [key, entry] of lastText) {
            if (now - entry.at >= DUPLICATE_WINDOW_MS)
                lastText.delete(key);
        }
    }
};
/** Throws 429 when the user sends too fast, or repeats the same text on the same order. */
const assertChatSendAllowed = (userId, orderId, text) => {
    const now = Date.now();
    const recent = (sentAt.get(userId) ?? []).filter((time) => now - time < RATE_WINDOW_MS);
    if (recent.length >= RATE_MAX_MESSAGES) {
        throw new AppError_1.AppError("أرسلت رسائل كثيرة خلال دقيقة، انتظر قليلاً ثم حاول مجدداً", 429);
    }
    const last = lastText.get(`${userId}:${orderId}`);
    if (text && last && last.text === text && now - last.at < DUPLICATE_WINDOW_MS) {
        throw new AppError_1.AppError("أرسلت نفس الرسالة للتو", 429);
    }
};
exports.assertChatSendAllowed = assertChatSendAllowed;
/** Counts a message once it is saved. */
const recordChatSend = (userId, orderId, text) => {
    const now = Date.now();
    prune(now);
    const recent = (sentAt.get(userId) ?? []).filter((time) => now - time < RATE_WINDOW_MS);
    recent.push(now);
    sentAt.set(userId, recent);
    if (text)
        lastText.set(`${userId}:${orderId}`, { text, at: now });
};
exports.recordChatSend = recordChatSend;
//# sourceMappingURL=chatSecurity.js.map