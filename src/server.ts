import app from "./app";
import {env, isOfflineMode} from "./config";
import {automaticUpdatesCronJob} from "./cron-jobs/automaticUpdatesCronJob";
import {Logger} from "./lib/logger";

const address = `http://localhost:${env.PORT}`;

import {Server} from "socket.io";
import http from "http";
import {startApproveTransactionsCron} from "./cron-jobs/approveTransactions.job";
import {startReconcileReportFlagsCron} from "./cron-jobs/reconcileReportFlags.job";
import {startPruneNotificationsCron} from "./cron-jobs/pruneNotifications.job";
import {startDailyProfitCron} from "./cron-jobs/computeProfit.job";
import {automaticBackUpCronJob} from "./backup";
import {setupClientApiSocket} from "./lib/clientApiSocket";
import {startOfflineReplicaGuardCron} from "./cron-jobs/offlineReplicaGuard.job";
const newServer = http.createServer(app);

// Middlewares
export const io = new Server(newServer, {
  cors: {
    origin: "*", // or whatever port your frontend runs on
    credentials: true,
  },
});

// Live chat for the client developer API (authenticated with the API key).
setupClientApiSocket(io);

io.on("connection", (socket) => {
  socket.emit("newConnect", {message: "you are connected"});
  // console.log("✅ User connected:", socket.id);

  socket.on("joinChat", async (data) => {
    socket.join(`chat_${data.orderId}`);
    socket.join(`${data.userId}`);
  });
  socket.on("saveUserId", (data) => {
    socket.join(`${data.userId}`);
  });
  // Leave room
  socket.on("leaveChat", (orderId) => {
    socket.leave(`chat_${orderId}`);
  });

  socket.on("disconnect", () => {
    // console.log("🔥 Client disconnected:", socket.id);
  });
});

const server = newServer.listen(env.PORT, () => {
  console.info(
    "------------------------------------------------------------------------------------------\n",
  );
  Logger.debug(`Starting APP On -> ${address}`);

  // The offline emergency device runs no scheduled jobs: their changes would be pushed back
  // to the cloud, which runs the same jobs itself.
  if (isOfflineMode) {
    Logger.debug("OFFLINE_MODE: scheduled jobs are off");
    return;
  }

  startPruneNotificationsCron();
  startDailyProfitCron();
  automaticUpdatesCronJob.start();
  startApproveTransactionsCron();
  startReconcileReportFlagsCron();
  // Off until the offline device is installed (OFFLINE_DEVICE=true in .env).
  if (env.OFFLINE_DEVICE === "true") startOfflineReplicaGuardCron();

  automaticBackUpCronJob.start();
});

process.on("uncaughtException", (err) => {
  // console.log("UNCAUGHT EXCEPTION! 💥 Shutting down...");
  // console.log(err.name, "\n", err.message);
  Logger.error("💥 UNCAUGHT EXCEPTION! 💥 Shutti ng down... 💥");
  Logger.error(`${err.name}\n${err.message}`);
  process.exit(1);
});

process.on("unhandledRejection", (err: Error) => {
  // console.log("UNHANDLED REJECTION! 💥 Shutting down...");
  // console.log(err.name, err.message);
  Logger.error("💥 UNHANDLED REJECTION! 💥 Shutting down... 💥");
  Logger.error(`${err.name}\n${err.message}`);
  server.close(() => {
    process.exit(1);
  });
});
