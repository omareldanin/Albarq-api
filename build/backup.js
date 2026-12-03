"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.automaticBackUpCronJob = exports.runBackup = void 0;
const child_process_1 = require("child_process");
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
const cron = __importStar(require("node-cron"));
const googleapis_1 = require("googleapis");
const config_1 = require("./config");
const logger_1 = require("./lib/logger");
// 🔧 CONFIG
const BACKUP_DIR = path.resolve(__dirname, "../backups");
const CREDENTIALS_PATH = path.resolve(__dirname, "../credentials.json");
const GDRIVE_FOLDER_ID = "19-VriVzLqpCDSTPvIA0qYBtZZJGW2odB";
// gzip-compressed SQL: several times smaller on the server's disk and in Drive.
// Restore with: gunzip -c albarq-backup.sql.gz | psql "<connection string>"
const FILE_NAME = "albarq-backup.sql.gz";
/**
 * pg_dump must be the same major version as the database server or newer
 * (the server runs PostgreSQL 16). Set PG_DUMP_PATH when the default pg_dump is older,
 * e.g. /opt/homebrew/opt/postgresql@16/bin/pg_dump on a Mac.
 */
const PG_DUMP = config_1.env.PG_DUMP_PATH || "pg_dump";
// Big safety margin: a full dump over a slow connection can take well over an hour.
const DUMP_TIMEOUT_MS = 6 * 60 * 60 * 1000;
/**
 * Tables whose rows are left out of the backup (their structure is kept, so a restore
 * creates them empty). MessageSeen points to Message, so it goes too, or restoring would fail.
 */
const SKIP_TABLE_DATA = ["Notification", "Message", "MessageSeen", "OrderTimeline", "UsersLoginHistory"];
/** No new data for this long means the dump is stuck. */
const STALL_MS = 10 * 60 * 1000;
/** Never let a backup fill the API server's disk: stop below this much free space. */
const MIN_FREE_BYTES = 2 * 1024 * 1024 * 1024;
/** Free space where backups are written, or null if the platform can't tell. */
const freeBytes = () => {
    try {
        const stats = fs.statfsSync(BACKUP_DIR);
        return stats.bavail * stats.bsize;
    }
    catch {
        return null;
    }
};
const toGB = (bytes) => `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
// Ensure backup directory exists
if (!fs.existsSync(BACKUP_DIR))
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
/** DigitalOcean's connection pool (PgBouncer) port; the database itself listens on 25060. */
const DO_POOL_PORT = "25061";
const DO_DIRECT_PORT = "25060";
const fromUrl = (raw) => {
    const url = new URL(raw);
    return {
        host: url.hostname,
        port: url.port || "5432",
        user: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
        database: decodeURIComponent(url.pathname.replace(/^\//, "")),
    };
};
/**
 * Where pg_dump connects. pg_dump can't run through a connection pool (settings get lost
 * between pooled connections, and the pool rejects some of them), so it always connects
 * to the database directly:
 * - BACKUP_DATABASE_URL, when set (DigitalOcean's "direct" connection string), or
 * - DATABASE_URL, switched from the pool port to the direct port, with the real database
 *   name and login from DB_NAME / DB_USER / DB_PASSWORD (a pool's URL has the pool name instead).
 */
const dbConnection = () => {
    if (config_1.env.BACKUP_DATABASE_URL)
        return fromUrl(config_1.env.BACKUP_DATABASE_URL);
    const db = fromUrl(config_1.env.DATABASE_URL);
    if (db.port === DO_POOL_PORT) {
        return {
            host: db.host,
            port: DO_DIRECT_PORT,
            user: config_1.env.DB_USER,
            password: config_1.env.DB_PASSWORD,
            database: config_1.env.DB_NAME,
        };
    }
    return {
        host: db.host,
        port: db.port,
        user: db.user || config_1.env.DB_USER,
        password: db.password || config_1.env.DB_PASSWORD,
        database: db.database || config_1.env.DB_NAME,
    };
};
/** Quotes a value for a libpq connection string. */
const conninfoValue = (value) => `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
/**
 * Runs pg_dump into `filePath`. The password goes in the environment, never in the command or its errors.
 * A dump that stops receiving data (dropped connection, laptop asleep) is stopped instead of hanging.
 */
const runPgDump = (filePath) => new Promise((resolve, reject) => {
    const db = dbConnection();
    // TCP keepalives: a dead connection fails within ~90 seconds instead of hanging for hours.
    const conninfo = Object.entries({
        host: db.host,
        port: db.port,
        dbname: db.database,
        user: db.user,
        sslmode: "require",
        connect_timeout: "30",
        keepalives: "1",
        keepalives_idle: "30",
        keepalives_interval: "10",
        keepalives_count: "6",
    })
        .map(([key, value]) => `${key}=${conninfoValue(value)}`)
        .join(" ");
    const args = [
        `--dbname=${conninfo}`,
        "--format=plain",
        "--compress=6",
        ...SKIP_TABLE_DATA.map((table) => `--exclude-table-data=public."${table}"`),
        `--file=${filePath}`,
        // Don't wait forever if a migration is holding a table lock.
        "--lock-wait-timeout=60s",
        // Progress lines on stderr: used to say which table it was on if it fails.
        "--verbose",
    ];
    const startedAt = Date.now();
    let stalled = false;
    let diskFull = false;
    const child = (0, child_process_1.execFile)(PG_DUMP, args, {
        // pg_dump turns query time limits off itself (that only works on a direct connection).
        env: { ...process.env, PGPASSWORD: db.password },
        timeout: DUMP_TIMEOUT_MS,
        maxBuffer: 20 * 1024 * 1024,
    }, (error, _stdout, stderr) => {
        clearInterval(watchdog);
        if (!error)
            return resolve();
        const minutes = Math.round((Date.now() - startedAt) / 60000);
        const lines = String(stderr || "").split("\n").filter(Boolean);
        // "detail:" lines carry the database server's actual reason.
        const errors = lines.filter((line) => line.includes("error:") || line.includes("detail:"));
        const lastTable = [...lines]
            .reverse()
            .map((line) => line.match(/dumping contents of table "([^"]+)"/)?.[1])
            .find(Boolean);
        let reason;
        if (diskFull) {
            const free = freeBytes();
            reason = `stopped: the server's disk is almost full${free === null ? "" : ` (${toGB(free)} free)`}`;
        }
        else if (stalled) {
            reason = `stopped: no data for ${STALL_MS / 60000} minutes (the connection probably dropped)`;
        }
        else if (error.killed) {
            reason = `stopped: took longer than the ${DUMP_TIMEOUT_MS / 3600000}-hour limit`;
        }
        else if (error.code === "ENOENT") {
            reason = `not found at "${PG_DUMP}" — install the PostgreSQL client tools or fix PG_DUMP_PATH`;
        }
        else {
            reason = errors.join(" | ") || error.message;
        }
        if (reason.includes("server version mismatch")) {
            reason += ` — install PostgreSQL 16 (or newer) client tools and point PG_DUMP_PATH to that pg_dump (now using "${PG_DUMP}")`;
        }
        reject(new Error(`pg_dump ${reason} after ${minutes} min${lastTable ? `, while dumping ${lastTable}` : ""}`));
    });
    // Stop the dump if the file hasn't grown for STALL_MS.
    let lastSize = -1;
    let lastChange = Date.now();
    const watchdog = setInterval(() => {
        let size = 0;
        try {
            size = fs.statSync(filePath).size;
        }
        catch {
            // not created yet
        }
        const free = freeBytes();
        if (free !== null && free < MIN_FREE_BYTES / 2) {
            diskFull = true;
            child.kill("SIGTERM");
        }
        else if (size !== lastSize) {
            lastSize = size;
            lastChange = Date.now();
        }
        else if (Date.now() - lastChange > STALL_MS) {
            stalled = true;
            child.kill("SIGTERM");
        }
    }, 30 * 1000);
});
let running = false;
/** Dumps the database and uploads it to Google Drive. Never throws (it runs inside the API server). */
const runBackup = async () => {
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
        const free = freeBytes();
        if (free !== null && free < MIN_FREE_BYTES) {
            throw new Error(`not enough free disk space to back up (${toGB(free)} free, need at least ${toGB(MIN_FREE_BYTES)})`);
        }
        const target = dbConnection();
        console.log(`[backup] starting database backup of ${target.database} on ${target.host}:${target.port}`);
        const startedAt = Date.now();
        await runPgDump(partialPath);
        const { size } = fs.statSync(partialPath);
        if (size === 0)
            throw new Error("pg_dump created an empty file");
        fs.renameSync(partialPath, filePath);
        console.log(`✅ Backup saved to ${filePath} (${(size / 1024 / 1024).toFixed(1)} MB in ${Math.round((Date.now() - startedAt) / 60000)} min)`);
        await uploadToDrive(filePath, FILE_NAME);
    }
    catch (err) {
        let message = err instanceof Error ? err.message : String(err);
        if (/storage quota/i.test(message)) {
            message +=
                " — the Google service account has no Drive storage (and old versions of the backup file count too). Upload into a Shared Drive folder, or empty the file's old versions in Drive.";
        }
        else if (/ENOENT.*credentials\.json/.test(message)) {
            message += ` — put the Google service-account key at ${CREDENTIALS_PATH}`;
        }
        console.error("❌ Backup failed:", message);
        logger_1.Logger.error(`[backup] failed: ${message}`);
        fs.rmSync(partialPath, { force: true });
    }
    finally {
        running = false;
    }
};
exports.runBackup = runBackup;
// ⏰ Every 8 hours, Baghdad time: 12:00 AM, 8:00 AM and 4:00 PM
exports.automaticBackUpCronJob = cron.schedule("0 */8 * * *", () => {
    void (0, exports.runBackup)();
}, { scheduled: false, timezone: "Asia/Baghdad" });
async function uploadToDrive(filePath, fileName) {
    const auth = new googleapis_1.google.auth.GoogleAuth({
        keyFile: CREDENTIALS_PATH,
        scopes: ["https://www.googleapis.com/auth/drive.file"],
    });
    const drive = googleapis_1.google.drive({ version: "v3", auth });
    // Same file in the same folder is updated (Drive keeps its earlier versions).
    const res = await drive.files.list({
        q: `name = '${fileName}' and '${GDRIVE_FOLDER_ID}' in parents and trashed = false`,
        fields: "files(id, name)",
    });
    const fileId = res.data.files?.[0]?.id;
    const media = {
        mimeType: "application/gzip",
        body: fs.createReadStream(filePath),
    };
    if (fileId) {
        const response = await drive.files.update({
            fileId,
            requestBody: { name: fileName },
            media,
            fields: "id",
        });
        console.log("✅ File updated on Google Drive. File ID:", response.data.id);
    }
    else {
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
    void (0, exports.runBackup)().then(() => process.exit(0));
}
//# sourceMappingURL=backup.js.map