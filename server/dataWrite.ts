import { dataWriteScope, type Database, type DataWriteHooks } from './db.js';
import { MaintenanceError } from './http.js';
import { advisoryLock, advisoryUnlock, operationState } from './repository/control.js';

/**
 * Data writes (BAK-8, BAK-12). Every change to the main database goes through
 * `withDataWrite()`: it takes the shared write lock on one pool client, checks
 * in a transaction that no backup or restore is running, and runs the write on
 * that client, so a backup or restore owner that takes the write lock
 * exclusively drains the writes of every process. Session rows (sign-in,
 * sign-out, expiry purges) are not data writes.
 */

/** How long a write waits for a backup to end before it answers `503 maintenance` (BAK-8). */
export const backupWaitMilliseconds = 30_000;

export interface DataWriteOptions {
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  /** The request's admission signal: once it aborts (the lease is gone), the write rolls back instead of committing (BAK-12). */
  signal?: AbortSignal;
  /** Reports a failed commit or rollback hook; the write's outcome stands. */
  report?: (error: unknown) => void;
}

/** Runs the hooks in order; a failing hook is reported and never stops the others. */
async function runHooks(hooks: Array<() => Promise<void>>, report: (error: unknown) => void) {
  for (const hook of hooks) {
    try {
      await hook();
    } catch (error) {
      report(error);
    }
  }
}

const wait = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

function isLockTimeout(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === '55P03';
}

/**
 * Runs `work` as one data write (BAK-12, "Every data write"):
 * 1. take the write lock shared, with a 30-second lock timeout (`503 maintenance` on a timeout);
 * 2. `BEGIN` and read `control.operation.state`: `idle` continues; `backup` rolls back,
 *    unlocks and tries again each second for up to 30 seconds; `restore` and
 *    `restore_failed` answer `503 maintenance` at once;
 * 3. run `work`, whose repository calls all use this client, and `COMMIT`;
 * 4. always unlock and release the client (destroyed after an error).
 * A nested call joins the outer write.
 */
export async function withDataWrite<T>(db: Pick<Database, 'pool'>, work: () => Promise<T>, options: DataWriteOptions = {}): Promise<T> {
  if (dataWriteScope.getStore()) return work();
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? wait;
  const started = now();
  const report = options.report ?? (() => undefined);
  const pool = await db.pool();
  for (;;) {
    const client = await pool.connect();
    let broken: Error | undefined;
    let locked = false;
    let open = false;
    try {
      try {
        await advisoryLock(client, 'writes', { shared: true, timeout: true });
        locked = true;
      } catch (error) {
        if (isLockTimeout(error)) throw new MaintenanceError();
        throw error;
      }
      await client.query('BEGIN');
      open = true;
      const state = await operationState(client);
      if (state === 'idle') {
        const hooks: DataWriteHooks = { commit: [], rollback: [] };
        let result: T;
        try {
          result = await dataWriteScope.run({ client, hooks }, work);
          options.signal?.throwIfAborted();
          await client.query('COMMIT');
          open = false;
        } catch (error) {
          // Files this write added go again, and only if the connection still holds the lock (BAK-12, step 3).
          if (open) {
            await client.query('ROLLBACK').catch((rollbackError: unknown) => {
              broken = rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
            });
            open = false;
          }
          if (!broken) await runHooks(hooks.rollback, report);
          throw error;
        }
        // Still under the shared write lock, which is session-level: delete the files of removed uploads.
        await runHooks(hooks.commit, report);
        return result;
      }
      await client.query('ROLLBACK');
      open = false;
      if (state !== 'backup' || now() - started >= backupWaitMilliseconds) throw new MaintenanceError();
      options.signal?.throwIfAborted();
    } catch (error) {
      if (open) {
        await client.query('ROLLBACK').catch((rollbackError: unknown) => {
          broken = rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
        });
      }
      throw error;
    } finally {
      if (locked) {
        await advisoryUnlock(client, 'writes', true).catch((unlockError: unknown) => {
          broken ??= unlockError instanceof Error ? unlockError : new Error(String(unlockError));
        });
      }
      client.release(broken);
    }
    await sleep(1000);
  }
}

/**
 * Marks `work` as a data write without any locking. For callers that already
 * hold the write lock exclusively (the backup or restore owner) and for tests
 * of repositories.
 */
export async function asDataWrite<T>(work: () => Promise<T>): Promise<T> {
  if (dataWriteScope.getStore()) return work();
  const hooks: DataWriteHooks = { commit: [], rollback: [] };
  let result: T;
  try {
    result = await dataWriteScope.run({ hooks }, work);
  } catch (error) {
    await runHooks(hooks.rollback, () => undefined);
    throw error;
  }
  await runHooks(hooks.commit, () => undefined);
  return result;
}

/**
 * Upload file work of the current data write (BAK-12, step 3): `afterCommit`
 * runs once the write has committed, `afterRollback` if it rolls back. Outside
 * a data write it throws, like `assertDataWrite()`.
 */
export function afterCommit(hook: () => Promise<void>) {
  assertDataWrite();
  dataWriteScope.getStore()!.hooks?.commit.push(hook);
}

export function afterRollback(hook: () => Promise<void>) {
  assertDataWrite();
  dataWriteScope.getStore()!.hooks?.rollback.push(hook);
}

/**
 * Every repository function that writes the main database calls this first:
 * outside `withDataWrite()` it throws, so a write that a route forgot to
 * declare fails in tests instead of slipping past a backup (BAK-8).
 */
export function assertDataWrite() {
  if (!dataWriteScope.getStore()) {
    throw new Error('A data write ran outside withDataWrite(). Declare writesData on the route (BAK-8).');
  }
}
