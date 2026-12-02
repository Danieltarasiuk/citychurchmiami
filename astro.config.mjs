import { defineConfig } from 'astro/config';

import sitemap from '@astrojs/sitemap';
import vercel from '@astrojs/vercel';

export default defineConfig({
  site: 'https://citychurch.miami',
  trailingSlash: 'ignore',
  build: { format: 'directory' },
  adapter: vercel(),
  integrations: [sitemap({ filter: (page) => !page.includes('/api/') })],
});