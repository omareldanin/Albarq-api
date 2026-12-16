"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.isOfflineMode = exports.env = void 0;
const dotenv_1 = __importDefault(require("dotenv"));
const zod_1 = __importDefault(require("zod"));
dotenv_1.default.config();
const schema = zod_1.default.object({
    PORT: zod_1.default.coerce.number().min(1).max(65535),
    NODE_ENV: zod_1.default.enum(["production", "development"]),
    PASSWORD_SALT: zod_1.default.string().min(1),
    ACCESS_TOKEN_SECRET: zod_1.default.string().min(1),
    ACCESS_TOKEN_EXPIRES_IN: zod_1.default.string().min(1),
    REFRESH_TOKEN_SECRET: zod_1.default.string().min(1),
    REFRESH_TOKEN_EXPIRES_IN: zod_1.default.string().min(1),
    DB_NAME: zod_1.default.string().min(1),
    DB_PASSWORD: zod_1.default.string().min(1),
    DB_USER: zod_1.default.string().min(1),
    DATABASE_URL: zod_1.default.string().min(1).url(),
    FIREBASE_PROJECT_ID: zod_1.default.string().min(1),
    FIREBASE_CLIENT_EMAIL: zod_1.default.string().min(1),
    FIREBASE_PRIVATE_KEY: zod_1.default.string().min(1),
    DO_SPACES_BUCKET_NAME: zod_1.default.string().min(1),
    DO_SPACES_REGION: zod_1.default.string().min(1),
    DO_SPACES_ENDPOINT: zod_1.default.string().min(1),
    DO_SPACES_KEY: zod_1.default.string().min(1),
    DO_SPACES_SECRET: zod_1.default.string().min(1),
    // Optional: full path to a pg_dump that matches the database server (PostgreSQL 16+).
    PG_DUMP_PATH: zod_1.default.string().optional(),
    // Optional: direct (not pooled) connection string for backups.
    BACKUP_DATABASE_URL: zod_1.default.string().url().optional(),
    // "true" on the offline emergency device (offline/README.ar.md): no internet services,
    // no scheduled jobs.
    OFFLINE_MODE: zod_1.default.enum(["true", "false"]).optional(),
    // "true" on the server once the offline device is installed: turns on the check that
    // protects the database disk from its replication slot (offlineReplicaGuard.job.ts).
    OFFLINE_DEVICE: zod_1.default.enum(["true", "false"]).optional(),
});
exports.env = schema.parse(process.env);
/** Running on the offline emergency device: skip everything that needs the internet. */
exports.isOfflineMode = exports.env.OFFLINE_MODE === "true";
//# sourceMappingURL=index.js.map