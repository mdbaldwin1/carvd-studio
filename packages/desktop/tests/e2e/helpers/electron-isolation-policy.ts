import ts from 'typescript';
import type { ElectronAPI } from '../../../src/shared/electronAPI';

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

// A new preload operation needs an isolation decision at typecheck time.
// The fixture restores renderer preferences and library data between tests.
type RendererPreloadOperation =
  | 'getPreference'
  | 'setPreference'
  | 'transactRouterCatalogLibraries'
  | 'verifyRouterCatalogSignature'
  | 'getAppVersion'
  | 'getPlatform'
  | 'isTestMode'
  | 'getUserTemplates'
  | 'addUserTemplate'
  | 'updateUserTemplate'
  | 'removeUserTemplate'
  | 'trackTemplateUsage'
  | 'getCustomColors'
  | 'addCustomColor'
  | 'removeCustomColor'
  | 'setCustomColors';

type AnalyticsTestOperation = 'analyticsTestSetMode' | 'analyticsTestGetState' | 'analyticsTestFlush';
const protectedPreloadOperations = {
  resetTestProfile: true,
  onOpenProject: true,
  onSettingsChanged: true,
  onMenuCommand: true,
  captureAnalytics: true,
  getAnalyticsConsent: true,
  setAnalyticsConsent: true,
  showSaveDialog: true,
  showOpenDialog: true,
  queueTestSaveDialogPath: true,
  queueTestOpenDialogPaths: true,
  readFile: true,
  writeFile: true,
  reloadWindow: true,
  writeBinaryFile: true,
  showItemInFolder: true,
  getRecentProjects: true,
  addRecentProject: true,
  clearRecentProjects: true,
  removeRecentProject: true,
  updateRecentProjectPath: true,
  getFileStats: true,
  getProjectThumbnails: true,
  getFavoriteProjects: true,
  addFavoriteProject: true,
  removeFavoriteProject: true,
  isFavoriteProject: true,
  reorderFavoriteProjects: true,
  setWindowTitle: true,
  confirmClose: true,
  cancelClose: true,
  onBeforeClose: true,
  openLicensesFile: true,
  verifyLicense: true,
  activateLicense: true,
  getLicenseData: true,
  getLicenseKey: true,
  checkLicenseValid: true,
  deactivateLicense: true,
  getTrialStatus: true,
  acknowledgeTrialExpired: true,
  resetTrial: true,
  simulateTrialDays: true,
  simulateTrialExpired: true,
  getHasCompletedWelcome: true,
  setHasCompletedWelcome: true,
  resetWelcomeTutorial: true,
  exportAppState: true,
  previewImportAppState: true,
  importAppState: true,
  exportTemplate: true,
  exportAssembly: true,
  exportStocks: true,
  importTemplate: true,
  importAssembly: true,
  importStocks: true,
  setTitleBarOverlay: true,
  printToPdf: true,
  getRecoveryDir: true,
  saveRecoveryFile: true,
  readRecoveryFile: true,
  deleteRecoveryFile: true,
  listRecoveryFiles: true,
  openExternal: true,
  checkForUpdates: true,
  downloadUpdate: true,
  quitAndInstall: true,
  getUpdateInfo: true,
  onUpdateAvailable: true,
  onUpdateDownloadProgress: true,
  onUpdateDownloaded: true,
  onUpdateError: true,
  onUpdateJustInstalled: true,
  analyticsTestSetMode: true,
  analyticsTestGetState: true,
  analyticsTestFlush: true
} satisfies Record<Exclude<keyof ElectronAPI, RendererPreloadOperation> | AnalyticsTestOperation, true>;

const lifecycleOperations = new Set([
  'electronApp',
  'processHandle',
  'userDataDir',
  'queueOpenPaths',
  'queueSavePath',
  'sendNativeMenuCommand',
  ...Object.keys(protectedPreloadOperations)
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
    const syntax = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
    function inspect(node: ts.Node): void {
      const namedOperation =
        ts.isIdentifier(node) ||
        (ts.isStringLiteralLike(node) &&
          (ts.isElementAccessExpression(node.parent) || ts.isBindingElement(node.parent)));
      if (namedOperation && lifecycleOperations.has(node.text)) {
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
