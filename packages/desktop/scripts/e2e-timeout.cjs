function scaleE2ETimeout(milliseconds, multiplier = process.env.CARVD_E2E_TIMEOUT_MULTIPLIER) {
  const parsed = Number(multiplier);
  const scale = Number.isInteger(parsed) && parsed >= 1 && parsed <= 4 ? parsed : 1;
  return milliseconds * scale;
}

module.exports = { scaleE2ETimeout };
