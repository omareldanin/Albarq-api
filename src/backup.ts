import {execFile} from "child_process";
import * as fs from "fs";
import * as path from "path";
import * as cron from "node-cron";
import {google} from "googleapis";
import {env} from "./config";
import {Logger} from "./lib/logger";

// 🔧 CONFIG
const BACKUP_DIR = path.resolve(__dirname, "../backups");
const CREDENTIALS_PATH = path.resolve(__dirname, "../credentials.json");
const GDRIVE_FOLDER_ID = "19-VriVzLqpCDSTPvIA0qYBtZZJGW2odB";
const FILE_NAME = "albarq-backup.sql";
/**
 * pg_dump must be the same major version as the database server or newer
 * (the server runs PostgreSQL 16). Set PG_DUMP_PATH when the default pg_dump is older,
 * e.g. /opt/homebrew/opt/postgresql@16/bin/pg_dump on a Mac.
 */
const PG_DUMP = env.PG_DUMP_PATH || "pg_dump";
// Big safety margin: a full dump over a slow connection can take well over an hour.
const DUMP_TIMEOUT_MS = 6 * 60 * 60 * 1000;

// Ensure backup directory exists
if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, {recursive: true});

/** Read from DATABASE_URL, so the backup is always of the database the app uses. */
const dbConnection = () => {
  const url = new URL(env.DATABASE_URL);
  return {
    host: url.hostname,
    port: url.port || "5432",
    user: decodeURIComponent(url.username) || env.DB_USER,
    password: decodeURIComponent(url.password) || env.DB_PASSWORD,
    database:
      decodeURIComponent(url.pathname.replace(/^\//, "")) || env.DB_NAME,
  };
};

/** Runs pg_dump into `filePath`. The password goes in the environment, never in the command or its errors. */
const runPgDump = (filePath: string) =>
  new Promise<void>((resolve, reject) => {
    const db = dbConnection();
    const args = [
      "-h",
      db.host,
      "-p",
      db.port,
      "-U",
      db.user,
      "-d",
      db.database,
      "-F",
      "p",
      "-f",
      filePath,
    ];

    execFile(
      PG_DUMP,
      args,
      {
        env: {...process.env, PGPASSWORD: db.password, PGSSLMODE: "require"},
        timeout: DUMP_TIMEOUT_MS,
        maxBuffer: 10 * 1024 * 1024,
      },
      (error, _stdout, stderr) => {
        if (!error) return resolve();
        const details = (stderr || error.message).trim();
        const hint = details.includes("server version mismatch")
          ? ` — install PostgreSQL 16 (or newer) client tools and point PG_DUMP_PATH to that pg_dump (now using "${PG_DUMP}")`
          : "";
        reject(new Error(`${details}${hint}`));
      },
    );
  });

let running = false;

/** Dumps the database and uploads it to Google Drive. Never throws (it runs inside the API server). */
export const runBackup = async () => {
  if (running) {
    console.log("[backup] previous backup is still running, skipping this one");
    return;
  }
  running = true;
  const filePath = path.join(BACKUP_DIR, FILE_NAME);
  // Dump to a temporary file first, so a failed dump never replaces the last good backup.
  // One per process, so the dev server and a manual run can't write into the same file.
  const partialPath = `${filePath}.${process.pid}.partial`;

  try {
    console.log("[backup] starting database backup");
    await runPgDump(partialPath);

    const {size} = fs.statSync(partialPath);
    if (size === 0) throw new Error("pg_dump created an empty file");
    fs.renameSync(partialPath, filePath);
    console.log(
      `✅ Backup saved to ${filePath} (${(size / 1024 / 1024).toFixed(1)} MB)`,
    );

    await uploadToDrive(filePath, FILE_NAME);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error("❌ Backup failed:", message);
    Logger.error(`[backup] failed: ${message}`);
    fs.rmSync(partialPath, {force: true});
  } finally {
    running = false;
  }
};

// ⏰ Every 8 hours, Baghdad time: 12:00 AM, 8:00 AM and 4:00 PM
export const automaticBackUpCronJob = cron.schedule(
  "0 */8 * * *",
  () => {
    void runBackup();
  },
  {scheduled: false, timezone: "Asia/Baghdad"},
);

async function uploadToDrive(filePath: string, fileName: string) {
  const auth = new google.auth.GoogleAuth({
    keyFile: CREDENTIALS_PATH,
    scopes: ["https://www.googleapis.com/auth/drive.file"],
  });

  const drive = google.drive({version: "v3", auth});

  // Same file in the same folder is updated (Drive keeps its earlier versions).
  const res = await drive.files.list({
    q: `name = '${fileName}' and '${GDRIVE_FOLDER_ID}' in parents and trashed = false`,
    fields: "files(id, name)",
  });
  const fileId = res.data.files?.[0]?.id;

  const media = {
    mimeType: "application/sql",
    body: fs.createReadStream(filePath),
  };

  if (fileId) {
    const response = await drive.files.update({
      fileId,
      requestBody: {name: fileName},
      media,
      fields: "id",
    });
    console.log("✅ File updated on Google Drive. File ID:", response.data.id);
  } else {
    const response = await drive.files.create({
      requestBody: {
        name: fileName,
        parents: [GDRIVE_FOLDER_ID],
      },
      media,
      fields: "id",
    });
    console.log("✅ File uploaded to Google Drive. File ID:", response.data.id);
  }
}

// Manual run: `yarn backup:now` (or `node build/backup.js --now` on the server).
if (require.main === module && process.argv.includes("--now")) {
  void runBackup().then(() => process.exit(0));
}
