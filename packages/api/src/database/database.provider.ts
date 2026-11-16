import { Pool } from "@neondatabase/serverless";
import { drizzle, type NeonDatabase } from "drizzle-orm/neon-serverless";
import type { OnApplicationShutdown, Provider } from "@nestjs/common";
import { Configuration } from "../config/configuration";
import * as schema from "./schema";

export const DRIZZLE_DATABASE = Symbol("DRIZZLE_DATABASE");
export type Database = NeonDatabase<typeof schema>;
export interface DatabaseAccess {
  get(): Database;
}
export class LazyNeonDatabase implements DatabaseAccess, OnApplicationShutdown {
  private pool?: Pool;
  private database?: Database;
  constructor(private readonly configuration: Configuration) {}
  get(): Database {
    if (!this.database) {
      this.pool = new Pool({
        connectionString: this.configuration.databaseUrl,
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
