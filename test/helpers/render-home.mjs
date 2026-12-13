import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { onRequest } from '../../functions/index.js';

const templateHtml = readFileSync(resolve('public/index.html'), 'utf8');

function createStatement(sql, settingsRows, categoryRows) {
  return {
    bind() {
      return createStatement(sql, settingsRows, categoryRows);
    },
    async all() {
      if (sql.includes('FROM category')) {
        return { results: categoryRows.map(row => ({ ...row })) };
      }

      if (sql.includes('FROM settings')) {
        return { results: settingsRows };
      }

      if (sql.includes('FROM sites')) {
        return {
          results: [
            { id: 1, name: 'Example', url: 'https://example.com', logo: '', desc: 'Example site', catelog_id: 1, catelog_name: '工具' },
          ],
        };
      }

      return { results: [] };
    },
  };
}

export async function renderHome(
  settingsRows = [],
  envOverrides = {},
  requestUrl = 'https://example.com/?render-test=1',
  categoryRows = [{ id: 1, catelog: '工具', sort_order: 1, parent_id: 0 }],
) {
  const response = await onRequest({
    request: new Request(requestUrl),
    env: {
      ASSETS: {
        async fetch() {
          return new Response(templateHtml);
        },
      },
      NAV_AUTH: {
        async get() {
          return null;
        },
        async put() {},
        async delete() {},
      },
      NAV_DB: {
        prepare(sql) {
          return createStatement(sql, settingsRows, categoryRows);
        },
      },
      SITE_NAME: 'Unit Site',
      SITE_DESCRIPTION: 'Unit Description',
      FOOTER_TEXT: 'Unit Footer',
      ENABLE_PUBLIC_SUBMISSION: 'false',
      ...envOverrides,
    },
    waitUntil() {},
  });

  assert.equal(response.status, 200);
  return response.text();
}
