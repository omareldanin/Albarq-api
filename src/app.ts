// import { apiReference } from "@scalar/express-api-reference";
import bodyParser from "body-parser";
import compression from "compression";
import cookieParser from "cookie-parser";
import cors from "cors";
import express from "express";
// import morganBody from "morgan-body";
import swaggerUi from "swagger-ui-express";
import {AppError} from "./lib/AppError";
// import {Logger} from "./lib/logger";
import globalErrorHandler from "./middlewares/globalErrorHandler";
// import {
//   morganMiddleware,
//   morganMiddlewareImmediate,
// } from "./middlewares/morgan";
import apiRouter from "./routes";
import apiRouterV2 from "./routes/routesV2";
import swaggerDocument from "./swagger/swagger-output.json";

const app = express();

// The dashboard is on another domain, so the browser asks permission (an OPTIONS request)
// before each API call: one more round trip, slow from Iraq. maxAge lets it reuse the answer
// for 2 hours (the most browsers allow) instead of asking again every few seconds.
const corsOptions = {maxAge: 7200};

// How long the server itself took, in the browser's Network → Timing tab (Server-Timing).
// The rest of "Waiting" is the network: compare a request from Iraq with one from Egypt.
app.use((_req, res, next) => {
  const start = process.hrtime.bigint();
  const writeHead = res.writeHead.bind(res);
  // biome-ignore lint/suspicious/noExplicitAny: writeHead has several overloads.
  res.writeHead = ((...args: any[]) => {
    if (!res.headersSent) {
      const ms = Number(process.hrtime.bigint() - start) / 1e6;
      res.setHeader("Server-Timing", `app;desc="server";dur=${ms.toFixed(1)}`);
      res.setHeader("Timing-Allow-Origin", "*");
    }
    return (writeHead as (...a: unknown[]) => typeof res)(...args);
  }) as typeof res.writeHead;
  next();
});

app.options("*", cors(corsOptions)); // include before other routes

app.use(cors(corsOptions));

const swaggerOptionsV1 = {
  explorer: true,
  // customCss: swaggerTheme.getBuffer("dark"),
};

app.use(
  "/api-docs-dark-theme",
  swaggerUi.serve,
  swaggerUi.setup(swaggerDocument, swaggerOptionsV1),
);

app.use(bodyParser.json()); // Parse incoming request bodies in a middleware before your handlers, available under the req.body property.
app.use(bodyParser.urlencoded({extended: true})); // Parse incoming request bodies in a middleware before your handlers, available under the req.body property.
app.use(cookieParser()); // Parse Cookie header and populate req.cookies with an object keyed by the cookie names.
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
app.use(
  compression({
    filter: (req, res) => {
      const contentType = res.getHeader("Content-Type");

      // Do not gzip PDFs
      if (contentType && contentType.toString().includes("application/pdf")) {
        return false;
      }

      return compression.filter(req, res);
    },
    threshold: 0,
  }),
);

app.use("/static", express.static("static"));
app.use(
  "/logs",
  // isLoggedIn,
  // isAutherized([Role.ADMIN]),
  express.static("logs"),
);

// Routes
app.disable("etag");

app.use("/api/v1", apiRouter);
app.use("/v2", apiRouterV2);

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
  next(new AppError(`Can't find ${req.originalUrl} on this server!`, 404));
});

// Global Error Handler

app.use(globalErrorHandler);

// Export App

export default app;
