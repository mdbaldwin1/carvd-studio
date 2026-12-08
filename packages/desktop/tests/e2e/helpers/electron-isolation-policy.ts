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

const harnessFunctions = new Set(['queueOpenPaths', 'queueSavePath', 'sendNativeMenuCommand']);
const appHandles = new Set(['electronApp', 'processHandle', 'userDataDir']);

function checkRendererAccess(file: string, source: string) {
  // Bind only the spec itself. Local aliases resolve lexically without loading
  // the app or its dependencies for each inventory check.
  const options = { noLib: true, noResolve: true, target: ts.ScriptTarget.Latest };
  const syntax = ts.createSourceFile(file, source, options.target, true);
  const host = ts.createCompilerHost(options);
  host.getSourceFile = (name) => (name === file ? syntax : undefined);
  const checker = ts.createProgram([file], options, host).getTypeChecker();
  type Origin = 'preload' | 'app' | 'harness' | 'launch';
  const bindings = new Map<ts.Symbol, Origin>();
  const typeAliases = new Map<ts.Symbol, ts.TypeNode>();
  function collectTypeAliases(node: ts.Node): void {
    if (ts.isTypeAliasDeclaration(node)) {
      const symbol = checker.getSymbolAtLocation(node.name);
      if (symbol) typeAliases.set(symbol, node.type);
    }
    ts.forEachChild(node, collectTypeAliases);
  }
  collectTypeAliases(syntax);
  function member(node: ts.PropertyAccessExpression | ts.ElementAccessExpression) {
    if (ts.isPropertyAccessExpression(node)) return node.name.text;
    if (ts.isStringLiteralLike(node.argumentExpression)) return node.argumentExpression.text;
  }
  function origin(node?: ts.Expression): Origin | undefined {
    if (!node) return;
    if (ts.isIdentifier(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      if (symbol) return bindings.get(symbol);
      if (node.text === 'launchElectronApp') return 'launch';
      if (node.text === 'running') return 'app';
      if (node.text === 'electronAPI') return 'preload';
    }
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isAwaitExpression(node)
    )
      return origin(node.expression);
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      if (member(node) === 'electronAPI') return 'preload';
      if (origin(node.expression) === 'harness' && member(node) === 'launchElectronApp') return 'launch';
    }
    if (ts.isCallExpression(node) && origin(node.expression) === 'launch') return 'app';
  }
  function check(receiver: Origin | undefined, operation?: string) {
    if (
      (receiver === 'preload' && (!operation || Object.hasOwn(protectedPreloadOperations, operation))) ||
      (receiver === 'app' && operation && appHandles.has(operation)) ||
      (receiver === 'harness' && operation && harnessFunctions.has(operation))
    )
      throw new Error(`${file} uses ${operation ?? 'a computed preload operation'}, which requires isolation`);
  }
  function bindingOrigin(name: string, receiver?: Origin): Origin | undefined {
    if (name === 'electronAPI') return 'preload';
    if (name === 'running') return 'app';
    return receiver;
  }
  function bindingMember(name: ts.PropertyName | ts.BindingName): string | undefined {
    if (ts.isIdentifier(name) || ts.isStringLiteralLike(name) || ts.isNumericLiteral(name)) return name.text;
    if (ts.isComputedPropertyName(name) && ts.isStringLiteralLike(name.expression)) return name.expression.text;
  }
  function bind(name: ts.BindingName, receiver?: Origin): void {
    if (ts.isIdentifier(name)) {
      const symbol = checker.getSymbolAtLocation(name);
      if (symbol && receiver) bindings.set(symbol, receiver);
      return;
    }
    for (const field of name.elements) {
      if (ts.isOmittedExpression(field)) continue;
      const property = field.propertyName ?? field.name;
      const operation = bindingMember(property);
      check(receiver, operation);
      bind(field.name, operation ? bindingOrigin(operation, receiver) : receiver);
    }
  }
  function annotatedOrigin(type?: ts.TypeNode, seen = new Set<ts.Symbol>()): Origin | undefined {
    if (!type) return;
    if (ts.isParenthesizedTypeNode(type)) return annotatedOrigin(type.type, seen);
    if (ts.isTypeQueryNode(type) && type.exprName.getText(syntax).replace(/\s/g, '') === 'window.electronAPI')
      return 'preload';
    if (ts.isTypeReferenceNode(type)) {
      const annotation = type.typeName.getText(syntax);
      if (annotation === 'ElectronAPI') return 'preload';
      if (annotation === 'RunningElectronApp') return 'app';
      const symbol = checker.getSymbolAtLocation(type.typeName);
      const aliased = symbol && !seen.has(symbol) && typeAliases.get(symbol);
      if (symbol && aliased) {
        seen.add(symbol);
        return annotatedOrigin(aliased, seen);
      }
    }
  }
  function inspect(node: ts.Node): void {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    )
      bind(node.left, origin(node.right));
    if (
      ts.isImportDeclaration(node) &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      /(?:^|\/)electron-app(?:\.[tj]s)?$/.test(node.moduleSpecifier.text)
    ) {
      const imports = node.importClause?.namedBindings;
      if (imports && ts.isNamespaceImport(imports)) bind(imports.name, 'harness');
      if (imports && ts.isNamedImports(imports))
        for (const item of imports.elements) {
          const name = (item.propertyName ?? item.name).text;
          check('harness', name);
          if (name === 'launchElectronApp') bind(item.name, 'launch');
        }
    }
    if (ts.isVariableDeclaration(node) || ts.isParameter(node)) {
      const receiver = annotatedOrigin(node.type) ?? origin(node.initializer);
      bind(node.name, receiver);
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node))
      check(origin(node.expression), member(node));
    if (ts.isCallExpression(node) && node.arguments.length && origin(node.expression) === 'launch')
      throw new Error(`${file} requires isolation for custom Electron launch options`);
    ts.forEachChild(node, inspect);
  }
  inspect(syntax);
}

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
  if (family === 'renderer') checkRendererAccess(file, source);
  return { isolation, usesReusableFixture };
}
