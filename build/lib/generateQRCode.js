"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.generateQRCode = void 0;
const qrcode_1 = __importDefault(require("qrcode"));
/**
 * Recent QR codes, so the same receipt (its QR is used twice on the page, and receipts are
 * printed again) is drawn once. Making a QR image blocks the server for a few ms each.
 */
const recent = new Map();
const MAX_RECENT = 5000;
const generateQRCode = (value) => {
    const cached = recent.get(value);
    if (cached)
        return cached;
    const created = qrcode_1.default.toDataURL(value, {
        margin: 0
    });
    if (recent.size >= MAX_RECENT)
        recent.clear();
    recent.set(value, created);
    // A failed one is not kept.
    created.catch(() => recent.delete(value));
    return created;
};
exports.generateQRCode = generateQRCode;
//# sourceMappingURL=generateQRCode.js.map