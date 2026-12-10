"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.externalOrdersLog = void 0;
const winston_1 = __importDefault(require("winston"));
/**
 * Log of the partner shipments API (POST /shipments/create). One JSON line per event in
 * logs/external-orders.log, so a request, its rejected shipments and its errors can be found
 * by request_id, company_id or shipment_number. The main Logger keeps errors only.
 *
 * Events: shipments.request, shipments.invalid, shipment.rejected, shipments.failed,
 * shipments.done.
 */
exports.externalOrdersLog = winston_1.default.createLogger({
    level: "info",
    format: winston_1.default.format.combine(winston_1.default.format.timestamp(), winston_1.default.format.json()),
    transports: [
        new winston_1.default.transports.File({
            filename: "logs/external-orders.log",
            // 20 MB per file, the last 10 files kept.
            maxsize: 20 * 1024 * 1024,
            maxFiles: 10,
            tailable: true,
        }),
    ],
});
//# sourceMappingURL=externalOrdersLogger.js.map