import cron from "node-cron";
import {prisma} from "../database/db";
import {Logger} from "../lib/logger";

/**
 * Safety for the offline emergency device (offline/README.ar.md).
 *
 * The device copies the database through a replication slot. While the device is off or has
 * no internet, the slot keeps every change it hasn't received, and that WAL stays on the
 * database disk. If the device is gone for long, the disk could fill and stop production.
 * So: when the slot is inactive and holds more than OFFLINE_SLOT_MAX_WAL_GB (default 20),
 * drop it. The device then needs a full copy again (offline\5-resync.bat).
 */

// offline/scripts/resync.sh names its slots albarq_offline_<time>.
const SLOT_PREFIX = "albarq_offline";
const maxBytes = () =>
  (Number(process.env.OFFLINE_SLOT_MAX_WAL_GB) || 20) * 1024 * 1024 * 1024;

export const checkOfflineReplicaSlot = async () => {
  const slots = await prisma.$queryRaw<
    {slot_name: string; active: boolean; retained: bigint | null}[]
  >`
    SELECT slot_name, active,
           pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn)::bigint AS retained
    FROM pg_replication_slots
    WHERE slot_name LIKE ${`${SLOT_PREFIX}%`}
  `;
  for (const slot of slots) {
    const retained = Number(slot.retained ?? 0);
    if (slot.active || retained < maxBytes()) continue;

    await prisma.$queryRaw`SELECT pg_drop_replication_slot(${slot.slot_name})`;
    Logger.error(
      `Offline device replication slot "${slot.slot_name}" was inactive and held ${(
        retained / 1024 ** 3
      ).toFixed(1)} GB of WAL: dropped it to protect the database disk. Run offline\\5-resync.bat on the device.`,
    );
  }
};

export const startOfflineReplicaGuardCron = () => {
  cron.schedule("*/15 * * * *", async () => {
    try {
      await checkOfflineReplicaSlot();
    } catch (error) {
      Logger.error(`Offline replica guard: ${(error as Error)?.message}`);
    }
  });
};
