# Carvd Studio Desktop App

Offline desktop application for designing custom furniture and cabinetry with 3D visualization.

## Features

- **3D Visualization** - Real-time 3D rendering with Three.js
- **Hierarchical Organization** - Group and organize parts
- **Stock Management** - Define and assign stock materials
- **Cut List Generation** - Optimized cutting diagrams with waste tracking
- **PDF Export** - Professional cut lists and shopping lists
- **License Verification** - Carvd activation API with perpetual, locally verified offline certificates
- **Themes** - Dark, Light, and System theme support
- **Undo/Redo** - Full history with Zundo
- **Offline First** - No internet required

## Development

```bash
# Install dependencies (from root)
npm install

# Run in development mode
npm run dev

# Or from this directory
npm run dev
```

## Building

```bash
# Build the app
npm run build

# Package for macOS
npm run package:mac

# Package for Windows
npm run package:win
```

## Project Structure

```
packages/desktop/
├── src/
│   ├── main/              → Electron main process
│   │   ├── index.ts       → Main entry point
│   │   ├── license.ts     → License verification
│   │   ├── license-api.ts → Carvd licensing API client
│   │   ├── license-certificate.ts → Local Ed25519 certificate verification
│   │   ├── installation-id.ts → Random persistent licensing installation UUID
│   │   ├── trial.ts       → Trial period logic
│   │   ├── license-public-keys.ts → Ed25519 signing-key trust set
│   │   ├── menu.ts        → Application menu
│   │   ├── updater.ts     → Auto-update logic
│   │   └── store.ts       → Persistent storage (electron-store)
│   ├── renderer/          → React UI
│   │   └── src/
│   │       ├── components/     → React components
│   │       ├── hooks/          → Custom hooks
│   │       ├── store/          → Zustand stores
│   │       ├── types/          → TypeScript types
│   │       └── utils/          → Utilities
│   └── preload/           → Preload scripts (IPC bridge)
├── build/                 → Build assets (icons, entitlements)
├── scripts/               → Build and signing scripts
├── out/                   → Compiled output
└── dist/                  → Packaged installers
```

## License System

This app uses a freemium model with Carvd-owned licensing:

1. 14-day free trial with full features on first launch
2. Keep the license key from your purchase email or receipt, including existing purchase keys
3. Activate through the Carvd API once, then verify the signed perpetual certificate locally on ordinary launches
4. License state and a random installation UUID persist in electron-store; no hardware fingerprint or filesystem-derived identity is sent
5. Feature-limited free mode after trial expires (10 parts, 5 stocks, no PDF/optimizer/groups)

Perpetual `desktop_v1` certificates have no expiry and do not require periodic online checks. An explicit online refresh is optional. On upgrade, existing keys and optional legacy activation IDs migrate to the Carvd API. If it is unreachable, an already-paid legacy cache retains access with `migration_pending`, regardless of its age. That path cannot activate a new key and is removed after a valid Carvd certificate is stored. Invalid certificates never gain access through the legacy cache after migration. Failed deactivation retains the certificate and identity for a retry; successful deactivation releases the remote activation and clears local license state without changing the installation UUID.

The privacy-preserving API returns no customer email or order details. The UI shows active certificate access without inventing those fields. Logs never include the full key, certificate, or installation UUID.

### Test licensing

```bash
# From the repository root
npm run test:main --workspace=@carvd/desktop -- src/main/license-certificate.test.ts src/main/license.test.ts
```

Unit tests inject ephemeral Ed25519 fixture keys. `DEV-TEST-LICENSE-KEY` is accepted only in development, or `NODE_ENV=test` with `--test-mode`; it is never a paid migration cache in production. The historical RSA/JWT `generate-keys`, `generate-test-license`, and provider-specific `test:license` scripts do not create Carvd Ed25519 certificates and are not the activation workflow.

`src/main/license-public-keys.ts` intentionally has an empty production trust set until Task 8 provisions a real Ed25519 public key and key ID. A release must add that public key before issuing certificates; no private signing key belongs in the desktop. Unknown key IDs fail closed. Existing certificates remain valid offline only while their signing key stays in the trust set.

## Configuration

### Licensing API

The production origin is `https://api.carvd-studio.com/v1`. Unpackaged preview/test builds may set `MAIN_VITE_LICENSE_API_URL` to another HTTPS API base URL, including `/v1`. Packaged apps always use the stable production origin. Overrides containing credentials, queries, or fragments are rejected. Local API testing needs an HTTPS endpoint or TLS proxy; plaintext localhost is rejected. Requests time out after 15 seconds, forbid redirects, validate response schemas, and map API/network errors to stable neutral messages.

The certificate binds to lowercase hex `SHA-256("carvd-installation-v1\0" + lowercase installation UUID)`, where `\0` is one NUL byte. The server independently keeps `HMAC-SHA-256(DEVICE_ID_HMAC_PEPPER, lowercase installation UUID)` for private database lookup. Neither the pepper nor that database HMAC is exposed to the desktop. The desktop sends the random UUID only over TLS, and locally recomputes its public certificate binding.

### Optional anonymous analytics

`MAIN_VITE_POSTHOG_KEY` and `MAIN_VITE_POSTHOG_HOST` configure desktop delivery; blank values are a local no-op. Use separate development and production PostHog projects. Consent defaults to off and can be changed in App Settings → Data & License; revocation deletes the queue and anonymous installation identifier. The catalog in `src/shared/analytics.ts` owns allowed events/properties. Kill switch: remove `MAIN_VITE_POSTHOG_KEY` from the next build.

### Code Signing (macOS)

Update `package.json` build section with your Apple Developer ID:

```json
{
  "build": {
    "mac": {
      "identity": "Developer ID Application: Your Name (TEAM_ID)"
    }
  }
}
```

### Notarization (macOS)

Set environment variables:

- `APPLE_ID` - Your Apple ID email
- `APPLE_ID_PASSWORD` - App-specific password
- `APPLE_TEAM_ID` - Your team ID

```bash
export APPLE_ID="you@example.com"
export APPLE_ID_PASSWORD="app-specific-password"
export APPLE_TEAM_ID="TEAM123456"

npm run package:mac
```

### Lemon Squeezy Checkout URL

Desktop upgrade prompts open the hosted pricing page. To select a staging pricing page at build time, set `VITE_DESKTOP_PURCHASE_URL` to its HTTPS URL.

```bash
# from packages/desktop
cp .env.example .env
# then edit .env if needed
```

## Tech Stack

- **Electron** 40 - Desktop framework
- **React** 19 - UI library
- **TypeScript** 5 - Type safety
- **Three.js** 0.182 - 3D rendering
- **@react-three/fiber** 9 - React renderer for Three.js
- **@react-three/drei** 10 - Three.js helpers
- **Zustand** 5 - State management
- **Zundo** 2 - Undo/redo middleware
- **Tailwind CSS** 4 - Styling with CSS custom properties for theming
- **electron-store** - Persistent storage
- **jsPDF** - PDF export
- **Vite** 7 - Build tool (via electron-vite)

## Building for Production

### macOS

```bash
npm run package:mac
```

Output: `dist/Carvd Studio-{version}.dmg`

Requirements:

- macOS machine
- Apple Developer ID certificate (for distribution outside Mac App Store)
- Code signing identity configured

### Windows

```bash
npm run package:win
```

Output: `dist/Carvd Studio Setup {version}.exe`

Requirements:

- Windows machine or cross-compilation setup
- Code signing certificate (optional but recommended)

## Troubleshooting

### "ELECTRON_RUN_AS_NODE is not set" error

The `unset ELECTRON_RUN_AS_NODE` in scripts prevents issues with npm/node environments. This is normal.

### License verification fails

1. Check the configured HTTPS API origin and connectivity for activation or migration
2. Verify the certificate's signing key ID exists in `src/main/license-public-keys.ts`
3. Use the licensing unit tests for synthetic certificates; do not generate or ship a private key in the desktop

### Build fails

```bash
# Clean and reinstall
cd ../..  # Back to root
npm run clean
npm install
```

## Distribution Checklist

Before releasing:

- [ ] Update version in `package.json`
- [ ] Test on clean macOS machine
- [ ] Test on clean Windows machine
- [ ] Verify license activation works
- [ ] Test file save/load
- [ ] Test cut list generation
- [ ] Test PDF export
- [ ] Verify code signing
- [ ] Test installer on target OS
- [ ] Update CHANGELOG

## Links

- [Monorepo Root README](../../README.md)
- [Website](../website/README.md)
