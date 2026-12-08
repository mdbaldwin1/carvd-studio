import ts from 'typescript';

// The family follows the behavior when a spec is renamed. Mixed specs inherit
// their strongest isolation requirement; only renderer specs are migration candidates.
export const electronSpecFamilies: Readonly<Record<string, string>> = {
  'analytics.spec.ts': 'analytics lifecycle',
  'assembly-editing-lifecycle.spec.ts': 'renderer',
  'canvas-handle-interactions.spec.ts': 'renderer',
  'canvas-selection-edge-cases.spec.ts': 'native import/export',
  'canvas-toolbar-controls.spec.ts': 'renderer',
  'canvas-transforms.spec.ts': 'renderer',
  'canvas-vantage-rotation.spec.ts': 'renderer',
  'capability-discovery.spec.ts': 'profile persistence',
  'context-menu-matrix.spec.ts': 'renderer',
  'custom-cuts-assembly.spec.ts': 'fresh native window on Windows',
  'custom-cuts-hands-on-qa.spec.ts': 'native import/export',
  'custom-cuts-round6.spec.ts': 'native close and file transactions',
  'custom-cuts-round7.spec.ts': 'native close and file transactions',
  'custom-cuts-round8.spec.ts': 'native close and file transactions',
  'custom-cuts-round9.spec.ts': 'native close and file transactions',
  'cut-list-export-validation-matrix.spec.ts': 'native import/export',
  'cut-list-settings.spec.ts': 'renderer',
  'data-license-matrix.spec.ts': 'license lifecycle',
  'form-validation-matrix.spec.ts': 'license lifecycle',
  'free-mode-limits-matrix.spec.ts': 'renderer',
  'group-camera-workflows.spec.ts': 'renderer',
  'happy-path.spec.ts': 'window and startup',
  'harness-lifecycle.spec.ts': 'harness lifecycle',
  'joinery-layout.spec.ts': 'renderer',
  'joinery-remediation.spec.ts': 'renderer',
  'keyboard-shortcuts-matrix.spec.ts': 'renderer',
  'library-import-prompt.spec.ts': 'native import/export',
  'license-trial-lifecycle.spec.ts': 'license lifecycle',
  'native-import-export-matrix.spec.ts': 'native import/export',
  'native-menu-matrix.spec.ts': 'native import/export',
  'part-cuts-lifecycle.spec.ts': 'native import/export',
  'project-file-lifecycle.spec.ts': 'project file lifecycle',
  'project-stock-parts.spec.ts': 'renderer',
  'properties-panel-matrix.spec.ts': 'renderer',
  'quit-lifecycle-release.spec.ts': 'native quit',
  'recovery-autosave-matrix.spec.ts': 'recovery and autosave',
  'release-joinery-authoring.spec.ts': 'native import/export',
  'reusable-electron-reset.spec.ts': 'reset contract',
  'settings-library-assembly-matrix.spec.ts': 'native import/export',
  'template-editing-lifecycle.spec.ts': 'native import/export',
  'templates-matrix.spec.ts': 'renderer',
  'toast-pointer-interaction.spec.ts': 'renderer',
  'update-restart.spec.ts': 'updater restart',
  'window-app-behavior.spec.ts': 'window and startup'
};

// These operations address a process, native file dialog, profile, or lifecycle
// directly. Check identifiers (including imported names before aliasing) so a
// renderer label cannot accidentally move such a test into the shared process.
const lifecycleOperations = new Set([
  'electronApp',
  'processHandle',
  'userDataDir',
  'queueOpenPaths',
  'queueSavePath',
  'queueTestOpenDialogPaths',
  'queueTestSaveDialogPath',
  'sendNativeMenuCommand',
  'quitAndInstall',
  'saveRecoveryFile',
  'listRecoveryFiles',
  'setAnalyticsConsent',
  'activateLicense',
  'deactivateLicense',
  'resetTrial',
  'simulateTrialExpired'
]);

export function validateElectronSpec(file: string, source: string) {
  const family = electronSpecFamilies[file];
  if (!family) throw new Error(`Unclassified Electron spec: ${file}`);
  const isolation = family === 'renderer' || family === 'reset contract' ? 'reusable' : 'isolated';
  const usesReusableFixture = ts
    .preProcessFile(source)
    .importedFiles.some(({ fileName }) => /(?:^|\/)reusable-electron-app(?:\.[tj]s)?$/.test(fileName));
  if (isolation === 'isolated' && usesReusableFixture) {
    throw new Error(`${file} must remain isolated (${family})`);
  }
  if (family === 'renderer') {
    const syntax = ts.createSourceFile(file, source, ts.ScriptTarget.Latest);
    function inspect(node: ts.Node): void {
      if (ts.isIdentifier(node) && lifecycleOperations.has(node.text)) {
        throw new Error(`${file} uses ${node.text}, which requires isolation`);
      }
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === 'launchElectronApp' &&
        node.arguments.length
      ) {
        throw new Error(`${file} requires isolation for custom Electron launch options`);
      }
      ts.forEachChild(node, inspect);
    }
    inspect(syntax);
  }
  return { isolation, usesReusableFixture };
}
