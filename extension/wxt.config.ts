import { defineConfig } from 'wxt';

export default defineConfig({
  manifest: ({ manifestVersion }) => ({
    name: 'SaveKit',
    description: 'Yerel medya indirici ve YouTube sponsor atlayıcı',
    version: '0.1.0',
    ...(manifestVersion === 2
      ? {
          browser_specific_settings: {
            gecko: {
              id: 'savekit@local.extension',
              strict_min_version: '109.0',
            },
          },
        }
      : {}),
    permissions: [
      'storage',
      'cookies',
      'contextMenus',
      'webRequest',
      'tabs',
      'activeTab',
      'notifications',
    ],
    host_permissions:
      manifestVersion === 2
        ? ['http://127.0.0.1/*', 'https://*/*', 'http://*/*']
        : ['http://127.0.0.1/*', 'https://*/*', 'http://*/*'],
    commands: {
      'download-page': {
        suggested_key: { default: 'Alt+Shift+S' },
        description: 'Bu sayfayı SaveKit ile indir',
      },
      'download-audio': {
        suggested_key: { default: 'Alt+Shift+A' },
        description: 'Bu sayfayı yalnızca ses (MP3) olarak indir',
      },
      'open-panel': {
        suggested_key: { default: 'Alt+Shift+P' },
        description: 'SaveKit panelini aç',
      },
    },
  }),
});
