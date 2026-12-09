import fs from 'node:fs';
import { expect } from '@playwright/test';
import { scaleE2ETimeout } from './e2e-timeout';

/** File existence alone does not mean an asynchronous JSON write is complete. */
export async function waitForJsonFile(filePath: string, timeout = 30000): Promise<void> {
  await expect(() => {
    JSON.parse(fs.readFileSync(filePath, 'utf8'));
  }).toPass({ timeout: scaleE2ETimeout(timeout) });
}
