module.exports = {
  test: {
    environment: "node",
    fileParallelism: false,
    include: [
      "src/**/*.spec.ts",
      "src/**/*.integration-spec.ts",
      "test/**/*.e2e-spec.ts",
      "test/integration/**/*.spec.ts",
      "scripts/**/*.spec.ts",
    ],
    setupFiles: ["reflect-metadata"],
  },
};
