import { waitForJsonFile } from './helpers/files';
import { expect, test } from '@playwright/test';
import type { Page } from 'playwright';
import fs from 'fs';
import path from 'path';
import { scaleE2ETimeout } from './helpers/e2e-timeout';
import {
  closeElectronApp,
  exitPartCutsFromHeader,
  getCanvasPoint,
  launchElectronApp,
  queueOpenPaths,
  queueSavePath,
  savePartCutsFromHeader,
  seedProject,
  type RunningElectronApp
} from './helpers/electron-app';

const MODIFIER = process.platform === 'darwin' ? 'Meta' : 'Control';

async function setProjectUnits(window: Page, units: 'imperial' | 'metric'): Promise<void> {
  await window.getByRole('button', { name: 'Project Settings' }).click();
  const dialog = window.getByRole('dialog', { name: 'Project Settings' });
  await dialog.getByRole('tab', { name: 'Preferences' }).click();
  await dialog.locator('.settings-row').filter({ hasText: 'Units' }).locator('select').selectOption(units);
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect.poll(() => window.evaluate(() => window.useProjectStore.getState().units)).toBe(units);
}

async function openSelectedPartCuts(window: Page): Promise<void> {
  const editPartCuts = window.getByRole('button', { name: 'Edit Part Cuts' });
  await expect(editPartCuts).toBeVisible();
  await expect(editPartCuts).toBeEnabled();
  // The 20-feature stress board can keep the canvas moving by subpixels while
  // React Three Fiber settles. Qualify the control state, then invoke it
  // without waiting indefinitely for Playwright's geometric-stability gate.
  await editPartCuts.evaluate((button: HTMLButtonElement) => button.click());
  await expect(window.locator('.header-mode-chip', { hasText: 'Part Cuts' })).toBeVisible();
}

async function startPreset(window: Page, preset: string): Promise<void> {
  await window.locator('button[title="Add Cut"]').click();
  await window.getByRole('button', { name: new RegExp(`^${preset}\\b`) }).click();
}

async function fillMeasurement(window: Page, label: string, value: string): Promise<void> {
  const input = window.getByLabel(label, { exact: true });
  await input.fill(value);
  await input.press('Enter');
}

function parseImperialMeasurement(value: string): number {
  const [whole, fraction] = value.trim().split(/\s+/, 2);
  if (!fraction) {
    if (!whole.includes('/')) return Number(whole);
    const [numerator, denominator] = whole.split('/').map(Number);
    return numerator / denominator;
  }
  const [numerator, denominator] = fraction.split('/').map(Number);
  return Number(whole) + numerator / denominator;
}

async function expectImperialMeasurement(window: Page, label: string, value: number): Promise<void> {
  const input = window.getByLabel(label, { exact: true });
  await expect.poll(async () => parseImperialMeasurement(await input.inputValue())).toBeCloseTo(value, 8);
}

function cutPanel(window: Page) {
  return window.getByRole('complementary', { name: 'Cut properties' });
}

/**
 * Confirm the open cut has been written to the list.
 *
 * Picking a type adds the cut and every field writes straight through, so
 * there is no Save to press. What is still worth asserting at each step is
 * that the panel is not withholding the cut over a validation problem.
 */
async function expectCutAccepted(window: Page): Promise<void> {
  await expect(cutPanel(window).getByRole('alert')).toHaveCount(0);
}

async function skipLibraryImport(window: Page): Promise<void> {
  const skip = window.getByRole('dialog', { name: 'Import to Library' }).getByRole('button', { name: 'Skip' });
  await expect(skip).toBeVisible();
  await expect(skip).toBeEnabled();
  await skip.evaluate((button: HTMLButtonElement) => button.click());
}

async function saveProjectTo(window: Page, filePath: string): Promise<void> {
  await queueSavePath(window, filePath);
  await window.keyboard.press(`${MODIFIER}+S`);
  await waitForJsonFile(filePath, 5000);
  await skipLibraryImport(window);
}

async function reopenProject(window: Page, filePath: string): Promise<void> {
  await window.getByRole('button', { name: 'Carvd Studio home' }).click();
  await queueOpenPaths(window, [filePath]);
  await window.getByRole('button', { name: 'Open file...' }).evaluate((button: HTMLButtonElement) => button.click());
  await skipLibraryImport(window);
  await expect(window.locator('canvas')).toBeVisible();
}

async function generateCutList(window: Page): Promise<ReturnType<Page['getByRole']>> {
  await window.getByRole('button', { name: /Generate Cut List|Regenerate Cut List|View Cut List/ }).click();
  const dialog = window.getByRole('dialog').filter({ has: window.getByRole('heading', { name: 'Cut List' }) });
  const generate = dialog.getByRole('button', { name: /Generate Cut List|Regenerate/ });
  await expect(generate).toBeVisible();
  await expect(generate).toBeEnabled();
  // Heavy custom-cut geometry can keep the dialog moving by subpixels while
  // React Three Fiber settles. The test qualifies the generated content, not
  // pointer hit-testing, so invoke the enabled control without waiting for
  // Playwright's geometric-stability gate.
  await generate.evaluate((button: HTMLButtonElement) => button.click());
  await expect(dialog.getByRole('tab', { name: /^Parts List/ })).toBeVisible();
  return dialog;
}

function expectFiniteNondegenerateGeometrySignature(signature: string | null): void {
  expect(signature).not.toBeNull();
  expect(signature).not.toBe('empty');
  const [positionCountText, indexCountText, hashText, boundaryText] = signature!.split(':');
  const positionCount = Number(positionCountText);
  const indexCount = Number(indexCountText);
  const hash = Number(hashText);
  expect(Number.isFinite(positionCount)).toBe(true);
  expect(Number.isFinite(indexCount)).toBe(true);
  expect(Number.isFinite(hash)).toBe(true);
  expect(positionCount).toBeGreaterThan(0);
  expect(Number.isInteger(indexCount)).toBe(true);
  expect(indexCount).toBeGreaterThanOrEqual(0);
  expect(boundaryText).not.toBe('unbounded');
  const bounds = boundaryText.split(',').map(Number);
  expect(bounds).toHaveLength(6);
  expect(bounds.every(Number.isFinite)).toBe(true);
  expect(bounds[3]).toBeGreaterThan(bounds[0]);
  expect(bounds[4]).toBeGreaterThan(bounds[1]);
  expect(bounds[5]).toBeGreaterThan(bounds[2]);
}

function extractJsPdfLiteralText(pdfPath: string): string {
  const pdf = fs.readFileSync(pdfPath, 'latin1');
  const literals = [...pdf.matchAll(/\((?:\\.|[^\\)])*\)\s*Tj/g)].map((match) =>
    match[0].slice(1, match[0].lastIndexOf(')'))
  );
  return literals
    .map((literal) =>
      literal
        .replace(/\\([0-7]{1,3})/g, (_escape, octal: string) => String.fromCharCode(Number.parseInt(octal, 8)))
        .replace(
          /\\([nrtbf])/g,
          (_escape, character: string) => ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' })[character]
        )
        .replace(/\\([\\()])/g, '$1')
    )
    .join(' ');
}

function buildStressFeatures() {
  const features: Array<Record<string, unknown>> = [
    {
      id: 'stress-left-mitre',
      kind: 'end_cut',
      version: 1,
      enabled: true,
      label: 'Stress left mitre',
      target: { type: 'face', face: 'left_end' },
      reference: { primaryFrom: 'min' },
      cutType: 'mitre',
      lengthMode: 'long_point',
      parameters: { horizontalAngle: 12.5, horizontalFlip: false }
    },
    {
      id: 'stress-right-compound',
      kind: 'end_cut',
      version: 1,
      enabled: true,
      label: 'Stress right compound',
      target: { type: 'face', face: 'right_end' },
      reference: { primaryFrom: 'min' },
      cutType: 'compound',
      lengthMode: 'long_point',
      parameters: {
        horizontalAngle: 15,
        horizontalFlip: true,
        verticalAngle: 5,
        verticalFlip: false
      }
    }
  ];

  for (let index = 0; index < 6; index += 1) {
    features.push({
      id: `stress-cutout-${index + 1}`,
      kind: 'rect_cut',
      version: 1,
      enabled: true,
      label: `Stress cutout ${index + 1}`,
      target: { type: 'face', face: 'top_face' },
      reference: { primaryFrom: 'min', secondaryFrom: 'min' },
      cutType: 'cutout',
      placement: { x: index === 0 ? 8 : 5 + index * 12, z: 2 },
      parameters: { size: { length: 2, width: 2 }, depthMode: 'blind', depth: 0.25 }
    });
  }

  for (let index = 0; index < 6; index += 1) {
    const cutType = ['round_hole', 'countersink', 'counterbore'][index % 3];
    const parameters: Record<string, unknown> = {
      diameter: 0.25,
      depthMode: 'blind',
      depth: 0.5,
      tilt: index,
      direction: index * 15
    };
    if (cutType === 'countersink') parameters.countersink = { majorDiameter: 0.5, includedAngle: 90 };
    if (cutType === 'counterbore') parameters.counterbore = { diameter: 0.5, depth: 0.125 };
    const pattern =
      index === 4
        ? { type: 'linear', count: 3, spacing: 1, direction: 0 }
        : index === 5
          ? { type: 'circular', count: 4, radius: 1, startAngle: 30 }
          : undefined;
    features.push({
      id: `stress-round-${index + 1}`,
      kind: 'circular_cut',
      version: 1,
      enabled: true,
      label: `Stress round ${index + 1}`,
      target: { type: 'face', face: 'top_face' },
      reference: { primaryFrom: 'center', secondaryFrom: 'center' },
      cutType,
      placement: { primary: -30 + index * 12, secondary: 10, rotation: 0 },
      pattern,
      parameters
    });
  }

  for (let index = 0; index < 6; index += 1) {
    const roundedRectangle = index % 2 === 1;
    features.push({
      id: `stress-rounded-${index + 1}`,
      kind: 'rounded_cut',
      version: 1,
      enabled: true,
      label: `Stress rounded ${index + 1}`,
      target: { type: 'face', face: 'top_face' },
      reference: { primaryFrom: 'center', secondaryFrom: 'center' },
      cutType: roundedRectangle ? 'rounded_rectangle' : 'rounded_slot',
      placement: { primary: -30 + index * 12, secondary: -5, rotation: index * 5 },
      parameters: {
        length: 4,
        width: 1,
        cornerRadius: roundedRectangle ? 0.25 : 0.5,
        depthMode: 'blind',
        depth: 0.375
      }
    });
  }

  return features;
}

const STRESS_FABRICATION_LINES = [
  '1. Stress left mitre — Mitre 12.5° on Left End · Long point on Front',
  '2. Stress right compound — Compound 15° / 5° bevel on Right End · Long point on Back · High point on Top',
  '3. Stress cutout 1 — Cutout on Top Face · 2" × 2" × 1/4" deep · 8" from Left · 2" from Back',
  '4. Stress cutout 2 — Cutout on Top Face · 2" × 2" × 1/4" deep · 17" from Left · 2" from Back',
  '5. Stress cutout 3 — Cutout on Top Face · 2" × 2" × 1/4" deep · 29" from Left · 2" from Back',
  '6. Stress cutout 4 — Cutout on Top Face · 2" × 2" × 1/4" deep · 41" from Left · 2" from Back',
  '7. Stress cutout 5 — Cutout on Top Face · 2" × 2" × 1/4" deep · 53" from Left · 2" from Back',
  '8. Stress cutout 6 — Cutout on Top Face · 2" × 2" × 1/4" deep · 65" from Left · 2" from Back',
  '9. Stress round 1 — Round Hole on Top Face · 1/4" diameter × 1/2" deep · Primary -30" from center (+Right) · Secondary 10" from center (+Front)',
  '10. Stress round 2 — Countersink on Top Face · 1/4" hole × 1/2" major · 90° · 1/2" deep · 89° from face toward 15° · Primary -18" from center (+Right) · Secondary 10" from center (+Front) · Angles: 0° toward Right, 90° toward Front',
  '11. Stress round 3 — Counterbore on Top Face · 1/4" hole · 1/2" × 1/8" recess · 1/2" deep · 88° from face toward 30° · Primary -6" from center (+Right) · Secondary 10" from center (+Front) · Angles: 0° toward Right, 90° toward Front',
  '12. Stress round 4 — Round Hole on Top Face · 1/4" diameter × 1/2" deep · 87° from face toward 45° · Primary 6" from center (+Right) · Secondary 10" from center (+Front) · Angles: 0° toward Right, 90° toward Front',
  '13. Stress round 5 — 3-hole Linear Countersink Pattern on Top Face · 1/4" hole × 1/2" major · 90° · 1" spacing · 0° direction · 1/2" deep · 86° from face toward 60° · Primary 18" from center (+Right) · Secondary 10" from center (+Front) · Angles: 0° toward Right, 90° toward Front',
  '14. Stress round 6 — 4-hole Circular Counterbore Pattern on Top Face · 1/4" hole · 1/2" × 1/8" recess · 1" radius · 30° start angle · 1/2" deep · 85° from face toward 75° · Primary 30" from center (+Right) · Secondary 10" from center (+Front) · Angles: 0° toward Right, 90° toward Front',
  '15. Stress rounded 1 — Rounded Slot on Top Face · 4" × 1" × 3/8" deep · Primary -30" from center (+Right) · Secondary -5" from center (+Front) · 0° rotation · Angles: 0° toward Right, 90° toward Front',
  '16. Stress rounded 2 — Rounded Rectangle on Top Face · 4" × 1" · 1/4" radius × 3/8" deep · Primary -18" from center (+Right) · Secondary -5" from center (+Front) · 5° rotation · Angles: 0° toward Right, 90° toward Front',
  '17. Stress rounded 3 — Rounded Slot on Top Face · 4" × 1" × 3/8" deep · Primary -6" from center (+Right) · Secondary -5" from center (+Front) · 10° rotation · Angles: 0° toward Right, 90° toward Front',
  '18. Stress rounded 4 — Rounded Rectangle on Top Face · 4" × 1" · 1/4" radius × 3/8" deep · Primary 6" from center (+Right) · Secondary -5" from center (+Front) · 15° rotation · Angles: 0° toward Right, 90° toward Front',
  '19. Stress rounded 6 edited — Rounded Rectangle on Top Face · 5" × 1" · 1/4" radius × 3/8" deep · Primary 30" from center (+Right) · Secondary -5" from center (+Front) · 25° rotation · Angles: 0° toward Right, 90° toward Front',
  '20. Stress rounded 5 — Rounded Slot on Top Face · 4" × 1" × 3/8" deep · Primary 18" from center (+Right) · Secondary -5" from center (+Front) · 20° rotation · Angles: 0° toward Right, 90° toward Front'
];

test.describe('hands-on custom cuts qualification', () => {
  let running: RunningElectronApp;

  test.beforeEach(async () => {
    running = await launchElectronApp();
  });

  test.afterEach(async () => {
    await closeElectronApp(running);
  });

  test('authors representative joinery in metric, then re-edits it with fractional-inch input', async () => {
    test.setTimeout(scaleE2ETimeout(120000));
    const { window, userDataDir } = running;
    const projectPath = path.join(userDataDir, 'metric-fractional-custom-cuts.carvd');
    const csvPath = path.join(userDataDir, 'metric-fractional-custom-cuts.csv');
    const pdfPath = path.join(userDataDir, 'metric-fractional-custom-cuts.pdf');
    await seedProject(window, 'stocked-one-part');
    await setProjectUnits(window, 'metric');
    await openSelectedPartCuts(window);

    await startPreset(window, 'End Cut');
    await window.getByRole('button', { name: 'Right End', exact: true }).click();
    await window.getByLabel('Label (optional)', { exact: true }).fill('Metric frame mitre');
    await window.getByLabel('Cut Style', { exact: true }).selectOption('mitre');
    await window.getByLabel('Mitre Angle', { exact: true }).fill('45');
    await window.getByLabel('Long Point On', { exact: true }).selectOption('back');
    await expectCutAccepted(window);

    await startPreset(window, 'Dado');
    await window.getByRole('button', { name: 'Top Face', exact: true }).click();
    await window.getByLabel('Label (optional)', { exact: true }).fill('Metric shelf dado');
    await fillMeasurement(window, 'Dado Width', '19.05');
    await fillMeasurement(window, 'Blind Depth', '6.35');
    await expectCutAccepted(window);

    await startPreset(window, 'Mortise');
    await window.getByRole('button', { name: 'Bottom Face', exact: true }).click();
    await window.getByLabel('Label (optional)', { exact: true }).fill('Metric rail mortise');
    await fillMeasurement(window, 'Run Along Blank', '50.8');
    await fillMeasurement(window, 'Cross-Cut Width', '25.4');
    await fillMeasurement(window, 'Blind Depth', '9.525');
    await fillMeasurement(window, 'Offset Along Length', '152.4');
    await fillMeasurement(window, 'Offset Across Width', '50.8');
    await expectCutAccepted(window);

    await startPreset(window, 'Round Hole');
    await window.getByRole('button', { name: 'Front Face', exact: true }).click();
    await window.getByLabel('Label (optional)', { exact: true }).fill('Metric face hole');
    await fillMeasurement(window, 'Hole Diameter', '6.35');
    await window.getByLabel('Depth', { exact: true }).selectOption('blind');
    await fillMeasurement(window, 'Hole Depth', '12.7');
    await fillMeasurement(window, 'Offset Along Face', '228.6');
    await fillMeasurement(window, 'Offset Across Face', '6.35');
    // The right 45° Back-long mitre removes the Front face beyond x=2 in
    // on this 24 × 10 blank. x=9 was never a physically valid hole location.
    await expect(cutPanel(window).getByRole('alert')).toBeVisible();
    await expect(window.getByRole('alert').last()).toContainText('remaining material');
    await fillMeasurement(window, 'Offset Along Face', '25.4');
    await expectCutAccepted(window);
    await savePartCutsFromHeader(window);

    const metric = await window.evaluate(() => {
      const features = window.useProjectStore.getState().parts[0].features;
      return {
        units: window.useProjectStore.getState().units,
        mitreTarget: features[0].target,
        angle: features[0].parameters.horizontalAngle,
        mitreHorizontalFlip: features[0].parameters.horizontalFlip,
        dadoWidth: features[1].parameters.size.length,
        dadoDepth: features[1].parameters.depth,
        mortiseTarget: features[2].target,
        mortiseLength: features[2].parameters.size.length,
        mortiseWidth: features[2].parameters.size.width,
        mortiseDepth: features[2].parameters.depth,
        mortisePrimary: features[2].placement.x,
        mortiseSecondary: features[2].placement.z,
        holeTarget: features[3].target,
        holeDiameter: features[3].parameters.diameter,
        holeDepth: features[3].parameters.depth,
        holePrimary: features[3].placement.primary,
        holeSecondary: features[3].placement.secondary
      };
    });
    expect(metric).toMatchObject({
      units: 'metric',
      mitreTarget: { type: 'face', face: 'right_end' },
      angle: 45,
      mitreHorizontalFlip: true,
      mortiseTarget: { type: 'face', face: 'bottom_face' },
      holeTarget: { type: 'face', face: 'front_face' }
    });
    expect(metric.dadoWidth).toBeCloseTo(0.75, 8);
    expect(metric.dadoDepth).toBeCloseTo(0.25, 8);
    expect(metric.mortiseLength).toBeCloseTo(2, 8);
    expect(metric.mortiseWidth).toBeCloseTo(1, 8);
    expect(metric.mortiseDepth).toBeCloseTo(0.375, 8);
    expect(metric.mortisePrimary).toBeCloseTo(6, 8);
    expect(metric.mortiseSecondary).toBeCloseTo(2, 8);
    expect(metric.holeDiameter).toBeCloseTo(0.25, 8);
    expect(metric.holeDepth).toBeCloseTo(0.5, 8);
    expect(metric.holePrimary).toBeCloseTo(1, 8);
    expect(metric.holeSecondary).toBeCloseTo(0.25, 8);

    await setProjectUnits(window, 'imperial');
    await openSelectedPartCuts(window);

    await window.getByRole('button', { name: /^1\. Metric frame mitre/ }).click();
    await window.getByLabel('Label (optional)', { exact: true }).fill('Fractional frame mitre');
    await window.getByLabel('Mitre Angle', { exact: true }).fill('22.5');
    await window.getByLabel('Long Point On', { exact: true }).selectOption('front');
    await expectCutAccepted(window);

    await window.getByRole('button', { name: /^2\. Metric shelf dado/ }).click();
    await window.getByLabel('Label (optional)', { exact: true }).fill('Fractional shelf dado');
    await fillMeasurement(window, 'Dado Width', '13/16');
    await fillMeasurement(window, 'Blind Depth', '5/16');
    await expectCutAccepted(window);

    await window.getByRole('button', { name: /^3\. Metric rail mortise/ }).click();
    await window.getByLabel('Label (optional)', { exact: true }).fill('Fractional rail mortise');
    await fillMeasurement(window, 'Run Along Blank', '2 3/8');
    await fillMeasurement(window, 'Cross-Cut Width', '1 1/8');
    await fillMeasurement(window, 'Blind Depth', '7/16');
    await fillMeasurement(window, 'Offset Along Length', '6 1/4');
    await fillMeasurement(window, 'Offset Across Width', '2 1/4');
    await expectCutAccepted(window);

    await window.getByRole('button', { name: /^4\. Metric face hole/ }).click();
    await window.getByLabel('Label (optional)', { exact: true }).fill('Fractional face hole');
    await fillMeasurement(window, 'Hole Diameter', '5/16');
    await fillMeasurement(window, 'Hole Depth', '9/16');
    await fillMeasurement(window, 'Offset Along Face', '8 1/2');
    await fillMeasurement(window, 'Offset Across Face', '3/8');
    await expectCutAccepted(window);
    await savePartCutsFromHeader(window);

    const fractional = await window.evaluate(() => {
      const features = window.useProjectStore.getState().parts[0].features;
      return {
        units: window.useProjectStore.getState().units,
        labels: features.map((feature: { label: string }) => feature.label),
        mitreTarget: features[0].target,
        angle: features[0].parameters.horizontalAngle,
        mitreHorizontalFlip: features[0].parameters.horizontalFlip,
        dadoWidth: features[1].parameters.size.length,
        dadoDepth: features[1].parameters.depth,
        mortiseTarget: features[2].target,
        mortiseLength: features[2].parameters.size.length,
        mortiseWidth: features[2].parameters.size.width,
        mortiseDepth: features[2].parameters.depth,
        mortisePrimary: features[2].placement.x,
        mortiseSecondary: features[2].placement.z,
        holeTarget: features[3].target,
        holeDiameter: features[3].parameters.diameter,
        holeDepth: features[3].parameters.depth,
        holePrimary: features[3].placement.primary,
        holeSecondary: features[3].placement.secondary
      };
    });
    expect(fractional).toMatchObject({
      units: 'imperial',
      labels: ['Fractional frame mitre', 'Fractional shelf dado', 'Fractional rail mortise', 'Fractional face hole'],
      mitreTarget: { type: 'face', face: 'right_end' },
      angle: 22.5,
      mitreHorizontalFlip: false,
      dadoWidth: 0.8125,
      dadoDepth: 0.3125,
      mortiseTarget: { type: 'face', face: 'bottom_face' },
      mortiseLength: 2.375,
      mortiseWidth: 1.125,
      mortiseDepth: 0.4375,
      mortisePrimary: 6.25,
      mortiseSecondary: 2.25,
      holeTarget: { type: 'face', face: 'front_face' },
      holeDiameter: 0.3125,
      holeDepth: 0.5625,
      holePrimary: 8.5,
      holeSecondary: 0.375
    });

    const expected = await window.evaluate(() => JSON.stringify(window.useProjectStore.getState().parts[0].features));
    await saveProjectTo(window, projectPath);
    await reopenProject(window, projectPath);
    await expect
      .poll(() => window.evaluate(() => JSON.stringify(window.useProjectStore.getState().parts[0].features)))
      .toBe(expected);
    const dialog = await generateCutList(window);
    const fabricationLines = [
      '1. Fractional frame mitre — Mitre 22.5° on Right End · Long point on Front',
      '2. Fractional shelf dado — Dado on Top Face · 13/16" wide × 5/16" deep · 0" from Left; full width',
      '3. Fractional rail mortise — Mortise on Bottom Face · 2 3/8" × 1 1/8" × 7/16" deep · square corners · 6 1/4" from Left · 2 1/4" from Back',
      '4. Fractional face hole — Round Hole on Front Face · 5/16" diameter × 9/16" deep · Primary 8 1/2" from center (+Right) · Secondary 3/8" from center (+Top)'
    ];
    const operationSummary = dialog
      .locator('.cut-list-parts-tab tbody tr')
      .first()
      .locator('td')
      .last()
      .locator('span.italic');
    await expect(operationSummary).toContainText(fabricationLines.join('; '));

    await queueSavePath(window, csvPath);
    await dialog.locator('.cut-list-parts-tab').getByRole('button', { name: 'Download' }).click();
    await window.getByRole('menuitem', { name: 'Download CSV' }).click();
    await expect
      .poll(() => (fs.existsSync(csvPath) ? fs.statSync(csvPath).size : 0), {
        timeout: scaleE2ETimeout(5000)
      })
      .toBeGreaterThan(0);
    const csv = fs.readFileSync(csvPath, 'utf8');
    for (const line of fabricationLines) expect(csv).toContain(line.replaceAll('"', '""'));

    await queueSavePath(window, pdfPath);
    await dialog.locator('.cut-list-parts-tab').getByRole('button', { name: 'Download' }).click();
    await window.getByRole('menuitem', { name: 'Download PDF' }).click();
    await expect
      .poll(() => (fs.existsSync(pdfPath) ? fs.statSync(pdfPath).size : 0), {
        timeout: scaleE2ETimeout(5000)
      })
      .toBeGreaterThan(0);
    const normalizedPdfText = extractJsPdfLiteralText(pdfPath).replace(/\s+/g, ' ');
    for (const line of fabricationLines) {
      const pdfLine = line
        .replaceAll('—', ' - ')
        .replaceAll('·', ' | ')
        .replaceAll('°', ' deg')
        .replaceAll('×', ' x ')
        .replace(/\s+/g, ' ');
      expect(normalizedPdfText).toContain(pdfLine);
    }
  });

  test('keeps both mitre and bevel changes visible for a compound end layered with a dado', async () => {
    test.setTimeout(scaleE2ETimeout(240000));
    const { window, userDataDir } = running;
    const projectPath = path.join(userDataDir, 'layered-compound-preview.carvd');
    await seedProject(window, 'stocked-one-part');
    await window.evaluate(() => {
      const project = window.useProjectStore.getState();
      const part = project.parts[0];
      project.updatePart(part.id, {
        name: 'Layered compound test board',
        length: 24,
        width: 4,
        thickness: 1,
        position: { x: 0, y: 0.5, z: 0 }
      });
    });
    await openSelectedPartCuts(window);

    await startPreset(window, 'Dado');
    await window.getByRole('button', { name: 'Top Face', exact: true }).click();
    await window.getByLabel('Label (optional)', { exact: true }).fill('Layered shelf dado');
    await fillMeasurement(window, 'Dado Width', '3/4');
    await fillMeasurement(window, 'Blind Depth', '1/4');
    await expectCutAccepted(window);

    await startPreset(window, 'End Cut');
    await window.getByRole('button', { name: 'Right End', exact: true }).click();
    await window.getByLabel('Label (optional)', { exact: true }).fill('Layered compound end');
    await window.getByLabel('Cut Style', { exact: true }).selectOption('compound');
    await window.getByLabel('Mitre Angle', { exact: true }).fill('45');
    await window.getByLabel('Long Point On', { exact: true }).selectOption('front');
    await window.getByLabel('Bevel Angle', { exact: true }).fill('45');
    await window.getByLabel('High Point On', { exact: true }).selectOption('top');
    await expectCutAccepted(window);

    const preview = window.getByRole('img', { name: 'Part cuts geometry preview' });
    const topFrontGeometry = await preview.getAttribute('data-geometry-signature');
    expectFiniteNondegenerateGeometrySignature(topFrontGeometry);

    await window.getByRole('button', { name: /^2\. Layered compound end/ }).click();
    await window.getByLabel('High Point On', { exact: true }).selectOption('bottom');
    await expect.poll(() => preview.getAttribute('data-geometry-signature')).not.toBe(topFrontGeometry);
    const bottomFrontGeometry = await preview.getAttribute('data-geometry-signature');
    expectFiniteNondegenerateGeometrySignature(bottomFrontGeometry);
    await expectCutAccepted(window);

    await window.getByRole('button', { name: /^2\. Layered compound end/ }).click();
    await window.getByLabel('Long Point On', { exact: true }).selectOption('back');
    await expect.poll(() => preview.getAttribute('data-geometry-signature')).not.toBe(bottomFrontGeometry);
    const bottomBackGeometry = await preview.getAttribute('data-geometry-signature');
    expectFiniteNondegenerateGeometrySignature(bottomBackGeometry);
    await expectCutAccepted(window);
    await savePartCutsFromHeader(window);

    await expect
      .poll(() =>
        window.evaluate(() => {
          const compound = window.useProjectStore.getState().parts[0].features[1];
          return {
            kind: compound.kind,
            target: compound.target,
            cutType: compound.cutType,
            horizontalAngle: compound.parameters.horizontalAngle,
            horizontalFlip: compound.parameters.horizontalFlip,
            verticalAngle: compound.parameters.verticalAngle,
            verticalFlip: compound.parameters.verticalFlip
          };
        })
      )
      .toEqual({
        kind: 'end_cut',
        target: { type: 'face', face: 'right_end' },
        cutType: 'compound',
        horizontalAngle: 45,
        horizontalFlip: true,
        verticalAngle: 45,
        verticalFlip: true
      });

    await saveProjectTo(window, projectPath);
    await reopenProject(window, projectPath);
    await window.evaluate(() => {
      const part = window.useProjectStore.getState().parts[0];
      window.useSelectionStore.getState().selectPart(part.id);
    });
    await openSelectedPartCuts(window);
    await expect
      .poll(() => preview.getAttribute('data-geometry-signature'), { timeout: 15000 })
      .toBe(bottomBackGeometry);
    expectFiniteNondegenerateGeometrySignature(await preview.getAttribute('data-geometry-signature'));
    await window.getByRole('button', { name: /^2\. Layered compound end/ }).click();
    await expect(window.getByLabel('Long Point On', { exact: true })).toHaveValue('back');
    await expect(window.getByLabel('High Point On', { exact: true })).toHaveValue('bottom');
  });

  test('keeps a 20-feature part pickable through orbit, edit, reorder, history, save, reopen, and output', async () => {
    // This geometry stress case completes near the hosted Intel limit when a
    // second Electron worker is exercising the renderer concurrently.
    test.setTimeout(scaleE2ETimeout(180000));
    const { window, userDataDir } = running;
    const projectPath = path.join(userDataDir, 'twenty-feature-stress.carvd');
    const stressFeatures = buildStressFeatures();
    await seedProject(window, 'stocked-one-part');
    await window.evaluate((features) => {
      const project = window.useProjectStore.getState();
      const part = project.parts[0];
      project.updateStock(part.stockId, { thickness: 1.5 });
      project.updatePart(part.id, {
        name: 'Twenty feature stress board',
        length: 84,
        width: 30,
        thickness: 1.5,
        position: { x: 0, y: 0.75, z: 0 },
        features
      });
    }, stressFeatures);
    await expect.poll(() => window.evaluate(() => window.useProjectStore.getState().parts[0].features.length)).toBe(20);

    const cameraBefore = await window.evaluate(() => window.useCameraStore.getState().cameraViewVectors);
    const orbitStart = await getCanvasPoint(window, 0.12, 0.16);
    await window.mouse.move(orbitStart.x, orbitStart.y);
    await window.mouse.down();
    await window.mouse.move(orbitStart.x + 130, orbitStart.y + 75, { steps: 12 });
    await window.mouse.up();
    await expect
      .poll(() => window.evaluate(() => window.useCameraStore.getState().cameraViewVectors))
      .not.toEqual(cameraBefore);

    const partId = await window.evaluate(() => window.useProjectStore.getState().parts[0].id);
    await window.evaluate(() => window.useSelectionStore.getState().clearSelection());
    const partPoint = await window.evaluate((id) => window.__carvdE2E?.getPartScreenPoint(id) ?? null, partId);
    if (!partPoint) throw new Error('The stress part did not expose a real canvas pick point.');
    await window.mouse.click(partPoint.x, partPoint.y);
    await expect
      .poll(() => window.evaluate(() => window.useSelectionStore.getState().selectedPartIds))
      .toEqual([partId]);

    await openSelectedPartCuts(window);
    const preview = window.getByRole('img', { name: 'Part cuts geometry preview' });
    const initialGeometry = await preview.getAttribute('data-geometry-signature');
    expectFiniteNondegenerateGeometrySignature(initialGeometry);
    await expect(window.getByRole('checkbox', { name: /^Enable cut / })).toHaveCount(20);

    await window.getByRole('button', { name: /^20\. Stress rounded 6/ }).click();
    await window.getByLabel('Label (optional)', { exact: true }).fill('Stress rounded 6 edited');
    await fillMeasurement(window, 'Opening Length', '5');
    await expectCutAccepted(window);
    const editedGeometry = await preview.getAttribute('data-geometry-signature');
    expectFiniteNondegenerateGeometrySignature(editedGeometry);
    expect(editedGeometry).not.toBe(initialGeometry);

    await window.getByRole('button', { name: 'Actions for cut 20' }).click();
    await window.getByRole('menuitem', { name: 'Move Up' }).click();
    await expect(window.getByRole('button', { name: /^19\. Stress rounded 6 edited/ })).toBeVisible();
    await window.getByRole('button', { name: 'Undo cut change' }).click();
    await expect(window.getByRole('button', { name: /^20\. Stress rounded 6 edited/ })).toBeVisible();
    await window.getByRole('button', { name: 'Redo cut change' }).click();
    await expect(window.getByRole('button', { name: /^19\. Stress rounded 6 edited/ })).toBeVisible();

    await window.getByRole('button', { name: 'Actions for cut 3' }).click();
    await window.getByRole('menuitem', { name: 'Duplicate' }).click();
    await window.getByLabel('Label (optional)', { exact: true }).fill('Temporary stress duplicate');
    await fillMeasurement(window, 'Offset Along Length', '82');
    await fillMeasurement(window, 'Offset Across Width', '5');
    // The pocket reaches the original square end at 84 inches, beyond the
    // remaining compound-cut end at this cross-board location.
    await expect(cutPanel(window).getByRole('alert')).toBeVisible();
    await expect(window.getByRole('alert').last()).toContainText('remaining material');
    await fillMeasurement(window, 'Offset Along Length', '74');
    await expectCutAccepted(window);
    await expect(window.getByRole('checkbox', { name: /^Enable cut / })).toHaveCount(21);
    await window.getByRole('button', { name: 'Actions for cut 21' }).click();
    await window.getByRole('menuitem', { name: 'Delete' }).click();
    await expect(window.getByRole('checkbox', { name: /^Enable cut / })).toHaveCount(20);
    await expect(window.getByText('Temporary stress duplicate')).toHaveCount(0);

    const savedGeometry = await preview.getAttribute('data-geometry-signature');
    expectFiniteNondegenerateGeometrySignature(savedGeometry);
    await savePartCutsFromHeader(window);
    const expected = await window.evaluate(() => JSON.stringify(window.useProjectStore.getState().parts[0].features));
    await saveProjectTo(window, projectPath);
    await reopenProject(window, projectPath);
    await expect
      .poll(() => window.evaluate(() => JSON.stringify(window.useProjectStore.getState().parts[0].features)))
      .toBe(expected);
    await expect.poll(() => window.evaluate(() => window.useProjectStore.getState().parts[0].features.length)).toBe(20);

    const reopenedPartId = await window.evaluate(() => window.useProjectStore.getState().parts[0].id);
    await window.evaluate(() => window.useSelectionStore.getState().clearSelection());
    await expect
      .poll(() => window.evaluate((id) => window.__carvdE2E?.getPartScreenPoint(id) ?? null, reopenedPartId), {
        timeout: scaleE2ETimeout(10000)
      })
      .not.toBeNull();
    const reopenedPoint = await window.evaluate(
      (id) => window.__carvdE2E?.getPartScreenPoint(id) ?? null,
      reopenedPartId
    );
    if (!reopenedPoint) throw new Error('The reopened stress part was not pickable.');
    await window.mouse.click(reopenedPoint.x, reopenedPoint.y);
    await expect
      .poll(() => window.evaluate(() => window.useSelectionStore.getState().selectedPartIds))
      .toEqual([reopenedPartId]);
    await openSelectedPartCuts(window);
    await expect.poll(() => preview.getAttribute('data-geometry-signature'), { timeout: 15000 }).toBe(savedGeometry);
    expectFiniteNondegenerateGeometrySignature(await preview.getAttribute('data-geometry-signature'));
    await expect(window.getByRole('checkbox', { name: /^Enable cut / })).toHaveCount(20);
    await exitPartCutsFromHeader(window);

    const dialog = await generateCutList(window);
    await expect(dialog.getByRole('tab', { name: 'Parts List (1)' })).toBeVisible();
    const operationSummary = dialog
      .locator('.cut-list-parts-tab tbody tr')
      .first()
      .locator('td')
      .last()
      .locator('span.italic');
    await expect(operationSummary).toContainText(STRESS_FABRICATION_LINES.join('; '));
    await expect(dialog.getByText('Temporary stress duplicate')).toHaveCount(0);
  });

  test('qualifies a stopped shelf dado and edge and corner notches on a realistic cabinet panel', async () => {
    test.setTimeout(scaleE2ETimeout(150000));
    const { window, userDataDir } = running;
    const projectPath = path.join(userDataDir, 'realistic-cabinet-panel-cuts.carvd');
    await seedProject(window, 'stocked-one-part');
    await window.evaluate(() => {
      const project = window.useProjectStore.getState();
      const part = project.parts[0];
      project.updateStock(part.stockId, { thickness: 0.75 });
      project.updatePart(part.id, {
        name: 'Base cabinet side panel',
        length: 36,
        width: 12,
        thickness: 0.75,
        position: { x: 0, y: 0.375, z: 0 }
      });
    });
    await openSelectedPartCuts(window);

    await startPreset(window, 'Stopped Dado');
    await window.getByRole('button', { name: 'Top Face', exact: true }).click();
    await window.getByLabel('Label (optional)', { exact: true }).fill('Stopped shelf divider dado');
    await fillMeasurement(window, 'Dado Width', '3/4');
    await fillMeasurement(window, 'Stop from Front Edge', '1');
    await fillMeasurement(window, 'Stop from Back Edge', '1');
    await fillMeasurement(window, 'Blind Depth', '1/4');
    await fillMeasurement(window, 'Offset Along Length', '36');
    await expectImperialMeasurement(window, 'Offset Along Length', 35.25);
    await fillMeasurement(window, 'Offset Along Length', '6');
    const preview = window.getByRole('img', { name: 'Part cuts geometry preview' });
    const stoppedDadoBeforeMove = await preview.getAttribute('data-geometry-signature');
    expectFiniteNondegenerateGeometrySignature(stoppedDadoBeforeMove);
    await window.getByRole('button', { name: 'Move Right' }).click();
    await window.getByRole('button', { name: 'Extend Run' }).click();
    await expectImperialMeasurement(window, 'Offset Along Length', 6.25);
    await expectImperialMeasurement(window, 'Dado Width', 1);
    const stoppedDadoAfterMove = await preview.getAttribute('data-geometry-signature');
    expectFiniteNondegenerateGeometrySignature(stoppedDadoAfterMove);
    expect(stoppedDadoAfterMove).not.toBe(stoppedDadoBeforeMove);
    await expectCutAccepted(window);

    await startPreset(window, 'Edge Notch');
    await window.getByRole('button', { name: 'Front', exact: true }).click();
    await window.getByLabel('Label (optional)', { exact: true }).fill('Cable chase edge notch');
    await fillMeasurement(window, 'Run Along Blank', '4');
    await fillMeasurement(window, 'Cross-Cut Width', '1 1/2');
    await fillMeasurement(window, 'Offset Along Length', '33');
    await expectImperialMeasurement(window, 'Offset Along Length', 32);
    await fillMeasurement(window, 'Offset Along Length', '20');
    await expectCutAccepted(window);
    await window.getByRole('button', { name: /^2\. Cable chase edge notch/ }).click();
    await fillMeasurement(window, 'Cross-Cut Width', '1 3/4');
    await expectCutAccepted(window);

    await startPreset(window, 'Corner Notch');
    await window.getByRole('button', { name: 'Back-Right Corner', exact: true }).click();
    await window.getByLabel('Label (optional)', { exact: true }).fill('Post corner clearance');
    await fillMeasurement(window, 'Run Along Blank', '40');
    await fillMeasurement(window, 'Cross-Cut Width', '2');
    // Scoped to the editor panel: the same warning also rides along on the
    // cut's entry in the list, which is what the issues surface is for.
    await expect(cutPanel(window).getByText('Corner notch size runs past the blank.')).toBeVisible();
    await expect(cutPanel(window).getByRole('alert')).toBeVisible();
    await fillMeasurement(window, 'Run Along Blank', '2 1/2');
    await expectCutAccepted(window);
    await window.getByRole('button', { name: /^3\. Post corner clearance/ }).click();
    await fillMeasurement(window, 'Cross-Cut Width', '2 1/4');
    await expectCutAccepted(window);
    await savePartCutsFromHeader(window);

    const expectedFeatures = [
      {
        kind: 'rect_cut',
        cutType: 'stopped_dado',
        target: { type: 'face', face: 'top_face' },
        label: 'Stopped shelf divider dado',
        parameters: { size: { length: 1, width: 10 }, stoppedSpan: true, depthMode: 'blind', depth: 0.25 },
        placement: { x: 6.25, z: 1 }
      },
      {
        kind: 'rect_cut',
        cutType: 'edge_notch',
        target: { type: 'edge', edge: 'top_front_edge' },
        label: 'Cable chase edge notch',
        parameters: { size: { length: 4, width: 1.75 }, depthMode: 'through' },
        placement: { x: 20, z: 0 }
      },
      {
        kind: 'rect_cut',
        cutType: 'corner_notch',
        target: { type: 'corner', corner: 'back_right_corner' },
        label: 'Post corner clearance',
        parameters: { size: { length: 2.5, width: 2.25 }, depthMode: 'through' },
        placement: { x: 0, z: 0 }
      }
    ];
    const featureSnapshot = () =>
      window.evaluate(() =>
        (window.useProjectStore.getState().parts[0].features ?? []).map((feature) => ({
          kind: feature.kind,
          cutType: feature.cutType,
          target: feature.target,
          label: feature.label,
          parameters: feature.parameters,
          placement: feature.kind === 'end_cut' ? undefined : feature.placement
        }))
      );
    await expect.poll(featureSnapshot).toEqual(expectedFeatures);
    await saveProjectTo(window, projectPath);
    await reopenProject(window, projectPath);
    await expect.poll(featureSnapshot).toEqual(expectedFeatures);

    const dialog = await generateCutList(window);
    const fabricationLines = [
      '1. Stopped shelf divider dado — Stopped Dado on Top Face · 1" wide × 10" across × 1/4" deep · square ends · 6 1/4" from Left · Stop 1" from Back · Stop 1" from Front',
      '2. Cable chase edge notch — Edge Notch on Front Side · 4" × 1 3/4" · Through · 20" from Left along the selected edge',
      '3. Post corner clearance — Corner Notch on Back-Right Corner · 2 1/2" × 2 1/4" · Through'
    ];
    const operationSummary = dialog
      .locator('.cut-list-parts-tab tbody tr')
      .first()
      .locator('td')
      .last()
      .locator('span.italic');
    await expect(operationSummary).toContainText(fabricationLines.join('; '));
  });
});
