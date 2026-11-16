module.exports = {
  test: {
    environment: "node",
    include: [
      "src/**/*.spec.ts",
      "test/**/*.e2e-spec.ts",
      "test/integration/**/*.spec.ts",
    ],
    setupFiles: ["reflect-metadata"],
  },
};
