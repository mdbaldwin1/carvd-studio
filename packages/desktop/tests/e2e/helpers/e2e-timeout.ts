import { createRequire } from 'node:module';

const { scaleE2ETimeout } = createRequire(import.meta.url)('../../../scripts/e2e-timeout.cjs') as {
  scaleE2ETimeout(milliseconds: number, multiplier?: string): number;
};

export { scaleE2ETimeout };
