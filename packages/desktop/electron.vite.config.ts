import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import { copyFileSync, mkdirSync } from 'fs';
import { resolve } from 'path';
import { visualizer } from 'rollup-plugin-visualizer';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const licenseFixture = require('./scripts/license-e2e-build.cjs').licenseE2EBuild(process.env);

// Custom plugin to copy splash.html to output
const copySplashPlugin = () => ({
  name: 'copy-splash',
  closeBundle() {
    try {
      mkdirSync(resolve(__dirname, 'out/main'), { recursive: true });
      copyFileSync(resolve(__dirname, 'src/main/splash.html'), resolve(__dirname, 'out/main/splash.html'));
      mkdirSync(resolve(__dirname, 'out/main/branding'), { recursive: true });
      copyFileSync(
        resolve(__dirname, '../../assets/Carvd-Icon.svg'),
        resolve(__dirname, 'out/main/branding/Carvd-Icon.svg')
      );
      copyFileSync(
        resolve(__dirname, '../../assets/Carvd-Icon-WHT.svg'),
        resolve(__dirname, 'out/main/branding/Carvd-Icon-WHT.svg')
      );
      copyFileSync(
        resolve(__dirname, '../../assets/CarvdStudio-Vertical.svg'),
        resolve(__dirname, 'out/main/branding/CarvdStudio-Vertical.svg')
      );
      copyFileSync(
        resolve(__dirname, '../../assets/CarvdStudio-Vertical-WHT.svg'),
        resolve(__dirname, 'out/main/branding/CarvdStudio-Vertical-WHT.svg')
      );
    } catch (e) {
      console.warn('Could not copy splash assets:', e);
    }
  }
});

export default defineConfig({
  main: {
    ...(licenseFixture
      ? {
          resolve: {
            alias: { './license-public-keys': resolve(__dirname, 'tests/e2e/helpers/license-public-keys.ts') }
          },
          define: {
            __CARVD_LICENSE_FIXTURE__: true,
            __CARVD_E2E_LICENSE_PUBLIC_KEY__: JSON.stringify(licenseFixture.publicKey),
            'import.meta.env.MAIN_VITE_LICENSE_API_URL': JSON.stringify(licenseFixture.url)
          }
        }
      : { define: { __CARVD_LICENSE_FIXTURE__: false } }),
    plugins: [externalizeDepsPlugin(), copySplashPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: 'src/main/index.ts'
        },
        external: ['electron']
      }
    }
  },
  preload: {
    define: { __CARVD_LICENSE_FIXTURE__: Boolean(licenseFixture) },
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: 'src/preload/index.ts'
        },
        external: ['electron']
      }
    }
  },
  renderer: {
    root: 'src/renderer',
    resolve: {
      alias: {
        '@renderer': resolve(__dirname, 'src/renderer/src'),
        // Stub out unused jsPDF optional dependencies (saves ~386 KB)
        // jsPDF only needs these for its .html() method, which we never call —
        // pdfExport.ts draws everything programmatically with .text()/.line()/.rect()
        html2canvas: resolve(__dirname, 'src/renderer/src/stubs/empty-module.ts'),
        dompurify: resolve(__dirname, 'src/renderer/src/stubs/empty-module.ts')
      }
    },
    build: {
      rollupOptions: {
        input: {
          index: 'src/renderer/index.html'
        },
        output: {
          manualChunks(id) {
            if (id.includes('/node_modules/three/')) return 'three';
            if (id.includes('/node_modules/@react-three/fiber/') || id.includes('/node_modules/@react-three/drei/')) {
              return 'r3f';
            }
          }
        }
      }
    },
    plugins: [
      tailwindcss(),
      react(),
      ...(process.env.ANALYZE === 'true'
        ? [visualizer({ filename: 'bundle-analysis.html', open: true, gzipSize: true })]
        : [])
    ]
  }
});
