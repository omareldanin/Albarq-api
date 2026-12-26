import QRCode from "qrcode";

/**
 * Recent QR codes, so the same receipt (its QR is used twice on the page, and receipts are
 * printed again) is drawn once. Making a QR image blocks the server for a few ms each.
 */
const recent = new Map<string, Promise<string>>();
const MAX_RECENT = 5000;

export const generateQRCode = (value: string): Promise<string> => {
    const cached = recent.get(value);
    if (cached) return cached;
    const created = QRCode.toDataURL(value, {
        margin: 0
    });
    if (recent.size >= MAX_RECENT) recent.clear();
    recent.set(value, created);
    // A failed one is not kept.
    created.catch(() => recent.delete(value));
    return created;
};
