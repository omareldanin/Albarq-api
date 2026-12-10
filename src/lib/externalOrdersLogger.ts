import winston from "winston";

/**
 * Log of the partner shipments API (POST /shipments/create). One JSON line per event in
 * logs/external-orders.log, so a request, its rejected shipments and its errors can be found
 * by request_id, company_id or shipment_number. The main Logger keeps errors only.
 *
 * Events: shipments.request, shipments.invalid, shipment.rejected, shipments.failed,
 * shipments.done.
 */
export const externalOrdersLog = winston.createLogger({
  level: "info",
  format: winston.format.combine(
    winston.format.timestamp(),
    winston.format.json(),
  ),
  transports: [
    new winston.transports.File({
      filename: "logs/external-orders.log",
      // 20 MB per file, the last 10 files kept.
      maxsize: 20 * 1024 * 1024,
      maxFiles: 10,
      tailable: true,
    }),
  ],
});
