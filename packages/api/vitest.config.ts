module.exports = {
  test: {
    environment: "node",
    fileParallelism: false,
    include: [
      "src/**/*.spec.ts",
      "src/**/*.integration-spec.ts",
      "src/**/*.e2e-spec.ts",
      "test/**/*.e2e-spec.ts",
      "test/integration/**/*.spec.ts",
      "scripts/**/*.spec.ts",
      "scripts/**/*.test.ts",
    ],
    setupFiles: ["reflect-metadata"],
  },
};
