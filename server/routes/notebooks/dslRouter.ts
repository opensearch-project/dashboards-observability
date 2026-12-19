/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { schema } from '@osd/config-schema';
import { IRouter } from '../../../../../src/core/server';
import { NOTEBOOKS_API_PREFIX } from '../../../common/constants/notebooks';
import { DSL_METHODS, getDslReadOnlyError } from '../../../common/utils/notebooks_dsl';

export function registerNotebookDslRoute(router: IRouter, dataSourceEnabled: boolean) {
  router.post(
    {
      path: `${NOTEBOOKS_API_PREFIX}/dsl/run`,
      validate: {
        body: schema.object({
          method: schema.oneOf(DSL_METHODS.map((m) => schema.literal(m)) as any),
          // Must be an absolute path with no scheme or host.
          path: schema.string({
            validate: (value) =>
              /^\/(?!\/)[^\s]*$/.test(value) ? undefined : 'path must start with a single "/"',
          }),
          body: schema.maybe(schema.string()),
        }),
        query: schema.object({
          dataSourceMDSId: schema.maybe(schema.string({ defaultValue: '' })),
        }),
      },
    },
    async (context, request, response) => {
      const { method, path, body } = request.body;
      const dataSourceMDSId = request.query.dataSourceMDSId;
      const readOnlyError = getDslReadOnlyError(method, path);
      if (readOnlyError) return response.badRequest({ body: readOnlyError });
      const startTime = Date.now();
      try {
        const params = { method, path, ...(body ? { body: JSON.parse(body) } : {}) };
        let resp;
        if (dataSourceEnabled && dataSourceMDSId) {
          const client = await context.dataSource.opensearch.legacy.getClient(dataSourceMDSId);
          resp = await client.callAPI('transport.request', params);
        } else {
          resp = await context.core.opensearch.legacy.client.callAsCurrentUser(
            'transport.request',
            params
          );
        }
        return response.ok({
          body: { __dsl: true, status: 200, tookMs: Date.now() - startTime, body: resp },
        });
      } catch (error) {
        // OpenSearch errors are part of the answer, so return them as data.
        return response.ok({
          body: {
            __dsl: true,
            status: error.statusCode || 500,
            tookMs: Date.now() - startTime,
            body: error.body ?? { error: error.message },
            error: true,
          },
        });
      }
    }
  );
}
