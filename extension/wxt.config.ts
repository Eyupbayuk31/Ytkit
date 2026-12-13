import { defineConfig } from 'wxt';

export default defineConfig({
  manifest: ({ manifestVersion }) => ({
    name: 'SaveKit',
    description: 'Yerel medya indirici ve YouTube sponsor atlayıcı',
    version: '0.1.0',
    permissions: [
      'storage',
      'cookies',
      'contextMenus',
      'webRequest',
      'tabs',
      'activeTab',
    ],
    host_permissions:
      manifestVersion === 2
        ? ['http://127.0.0.1/*', 'https://*/*', 'http://*/*']
        : ['http://127.0.0.1/*', 'https://*/*', 'http://*/*'],
  }),
});
