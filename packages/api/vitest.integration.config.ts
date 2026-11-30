if (!process.env.TEST_DATABASE_URL)
  throw new Error(
    "TEST_DATABASE_URL is required for database integration tests",
  );

module.exports = {
  test: {
    environment: "node",
    fileParallelism: false,
    include: [
      "src/auth/auth.e2e-spec.ts",
      "src/auth/bootstrap-admin.spec.ts",
      "src/database/*.integration-spec.ts",
      "src/licensing/licensing.e2e-spec.ts",
      "src/commerce/lemonsqueezy-webhook.e2e-spec.ts",
    ],
    setupFiles: ["reflect-metadata"],
  },
};
