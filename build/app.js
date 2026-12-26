"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
// import { apiReference } from "@scalar/express-api-reference";
const body_parser_1 = __importDefault(require("body-parser"));
const compression_1 = __importDefault(require("compression"));
const cookie_parser_1 = __importDefault(require("cookie-parser"));
const cors_1 = __importDefault(require("cors"));
const express_1 = __importDefault(require("express"));
// import morganBody from "morgan-body";
const swagger_ui_express_1 = __importDefault(require("swagger-ui-express"));
const AppError_1 = require("./lib/AppError");
// import {Logger} from "./lib/logger";
const globalErrorHandler_1 = __importDefault(require("./middlewares/globalErrorHandler"));
// import {
//   morganMiddleware,
//   morganMiddlewareImmediate,
// } from "./middlewares/morgan";
const routes_1 = __importDefault(require("./routes"));
const routesV2_1 = __importDefault(require("./routes/routesV2"));
const swagger_output_json_1 = __importDefault(require("./swagger/swagger-output.json"));
const app = (0, express_1.default)();
// The dashboard is on another domain, so the browser asks permission (an OPTIONS request)
// before each API call: one more round trip, slow from Iraq. maxAge lets it reuse the answer
// for 2 hours (the most browsers allow) instead of asking again every few seconds.
const corsOptions = { maxAge: 7200 };
// How long the server itself took, in the browser's Network → Timing tab (Server-Timing).
// The rest of "Waiting" is the network: compare a request from Iraq with one from Egypt.
app.use((_req, res, next) => {
    const start = process.hrtime.bigint();
    const writeHead = res.writeHead.bind(res);
    // biome-ignore lint/suspicious/noExplicitAny: writeHead has several overloads.
    res.writeHead = ((...args) => {
        if (!res.headersSent) {
            const ms = Number(process.hrtime.bigint() - start) / 1e6;
            res.setHeader("Server-Timing", `app;desc="server";dur=${ms.toFixed(1)}`);
            res.setHeader("Timing-Allow-Origin", "*");
        }
        return writeHead(...args);
    });
    next();
});
app.options("*", (0, cors_1.default)(corsOptions)); // include before other routes
app.use((0, cors_1.default)(corsOptions));
const swaggerOptionsV1 = {
    explorer: true,
    // customCss: swaggerTheme.getBuffer("dark"),
};
app.use("/api-docs-dark-theme", swagger_ui_express_1.default.serve, swagger_ui_express_1.default.setup(swagger_output_json_1.default, swaggerOptionsV1));
app.use(body_parser_1.default.json()); // Parse incoming request bodies in a middleware before your handlers, available under the req.body property.
app.use(body_parser_1.default.urlencoded({ extended: true })); // Parse incoming request bodies in a middleware before your handlers, available under the req.body property.
app.use((0, cookie_parser_1.default)()); // Parse Cookie header and populate req.cookies with an object keyed by the cookie names.
// app.use(morganMiddlewareImmediate);
// morganBody(app, {
//   stream: {
//     // @ts-expect-error Fix later
//     write: (message) => Logger.info(message.replace(/\n$/, "")),
//   },
//   maxBodyLength: 200,
//   immediateReqLog: true,
//   // theme: "lightened",
//   noColors: true,
//   prettify: false,
// });
// app.use(morganMiddleware);
app.use((0, compression_1.default)({
    filter: (req, res) => {
        const contentType = res.getHeader("Content-Type");
        // Do not gzip PDFs
        if (contentType && contentType.toString().includes("application/pdf")) {
            return false;
        }
        return compression_1.default.filter(req, res);
    },
    threshold: 0,
}));
app.use("/static", express_1.default.static("static"));
app.use("/logs", 
// isLoggedIn,
// isAutherized([Role.ADMIN]),
express_1.default.static("logs"));
// Routes
app.disable("etag");
app.use("/api/v1", routes_1.default);
app.use("/v2", routesV2_1.default);
app.route("/").get((_req, res) => {
    // #swagger.ignore = true
    res.send("<h1>Hello, World! 🌍 [From Root]</h1>");
});
app.route("/api").get((_req, res) => {
    // #swagger.ignore = true
    res.send("<h1>Hello, World! 🌍 [From API]</h1>");
});
app.route("/health").get((_req, res) => {
    // #swagger.ignore = true
    res.sendStatus(200);
});
app.all("*", (req, _res, next) => {
    // #swagger.ignore = true
    // Logger.error(`Can't find ${req.originalUrl} on this server!`);
    next(new AppError_1.AppError(`Can't find ${req.originalUrl} on this server!`, 404));
});
// Global Error Handler
app.use(globalErrorHandler_1.default);
// Export App
exports.default = app;
//# sourceMappingURL=app.js.map