import { Pool } from "@neondatabase/serverless";
import { drizzle, type NeonDatabase } from "drizzle-orm/neon-serverless";
import {
  Logger,
  type OnApplicationShutdown,
  type Provider,
} from "@nestjs/common";
import { attachDatabasePool } from "@vercel/functions";
import { Configuration } from "../config/configuration";
import * as schema from "./schema";

export const DRIZZLE_DATABASE = Symbol("DRIZZLE_DATABASE");
export type Database = NeonDatabase<typeof schema>;
export type DatabaseTransaction = Parameters<
  Parameters<Database["transaction"]>[0]
>[0];
export interface DatabaseAccess {
  get(): Database;
}

type AttachDatabasePool = (pool: Pool) => void;

export class LazyNeonDatabase implements DatabaseAccess, OnApplicationShutdown {
  private readonly logger = new Logger(LazyNeonDatabase.name);
  private pool?: Pool;
  private database?: Database;
  constructor(
    private readonly configuration: Configuration,
    private readonly attachPool: AttachDatabasePool = attachDatabasePool,
  ) {}
  get(): Database {
    if (!this.database) {
      this.pool = new Pool({
        connectionString: this.configuration.databaseUrl,
      });
      this.attachPool(this.pool);
      // The driver removes a failed idle client before emitting this event. A
      // listener prevents EventEmitter from escalating the expected disconnect
      // while deliberately omitting the error and client, which may hold secrets.
      this.pool.on("error", () => {
        this.logger.warn(
          "An idle database connection failed; the pool will replace it.",
        );
      });
      this.database = drizzle(this.pool, { schema });
    }
    return this.database;
  }
  async onApplicationShutdown(): Promise<void> {
    await this.pool?.end();
  }
}
export const databaseProvider: Provider = {
  provide: DRIZZLE_DATABASE,
  inject: [Configuration],
  useFactory: (configuration: Configuration) =>
    new LazyNeonDatabase(configuration),
};
