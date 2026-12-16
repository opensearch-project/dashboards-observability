/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import {
  EuiAccordion,
  EuiButton,
  EuiButtonEmpty,
  EuiCallOut,
  EuiCodeBlock,
  EuiCopy,
  EuiFlexGroup,
  EuiFlexItem,
  EuiIcon,
  EuiSpacer,
  EuiText,
  htmlIdGenerator,
} from '@elastic/eui';
import { i18n } from '@osd/i18n';
import './apm_error_state.scss';
import {
  ApmErrorDetails,
  ApmErrorKind,
  describeApmError,
  prettyRawMessage,
} from '../../common/apm_errors';

/**
 * One error pattern for APM data failures:
 * 1. what failed, in plain words (`title`, e.g. "Couldn't load services");
 * 2. the likely cause, when it can be told apart (see APM_ERROR_CAUSES);
 * 3. next steps as buttons: open APM settings, retry, view the query, copy details;
 * and the raw backend message behind "Show details", never as the headline.
 */
export type ApmErrorAction = 'settings' | 'retry' | 'query';

export interface ApmErrorCause {
  /** Likely cause, plain words. */
  cause: (d: ApmErrorDetails) => string;
  /** Next steps, in order, that make sense for this cause. */
  actions: ApmErrorAction[];
}

/** Known causes, the message shown for each and the next steps offered (list to agree with eng). */
export const APM_ERROR_CAUSES: Record<ApmErrorKind, ApmErrorCause> = {
  data_source_missing: {
    cause: (d) =>
      i18n.translate('observability.apm.errorState.cause.dataSourceMissing', {
        defaultMessage:
          'The data source this APM dataset uses{id} can no longer be found. It may have been deleted, or the dataset still points to an old endpoint after a data source switch.',
        values: { id: d.dataSourceId ? ` (${d.dataSourceId})` : '' },
      }),
    actions: ['settings', 'retry'],
  },
  index_not_found: {
    cause: (d) =>
      i18n.translate('observability.apm.errorState.cause.indexNotFound', {
        defaultMessage:
          'The index {index} doesn’t exist. The dataset may point to the wrong index pattern, or the index was deleted.',
        values: { index: d.indexName ? `“${d.indexName}”` : 'for this dataset' },
      }),
    actions: ['settings', 'retry'],
  },
  permission: {
    cause: () =>
      i18n.translate('observability.apm.errorState.cause.permission', {
        defaultMessage:
          'You don’t have permission to read this data. Ask an administrator to grant access to the APM indices or data source.',
      }),
    actions: ['retry'],
  },
  timeout: {
    cause: () =>
      i18n.translate('observability.apm.errorState.cause.timeout', {
        defaultMessage:
          'The data source took too long to answer. A shorter time range or fewer filters usually helps.',
      }),
    actions: ['retry', 'settings'],
  },
  connection: {
    cause: () =>
      i18n.translate('observability.apm.errorState.cause.connection', {
        defaultMessage:
          'The data source isn’t responding. Check that it is running and that the APM data source points to the right endpoint.',
      }),
    actions: ['retry', 'settings'],
  },
  bad_query: {
    cause: (d) =>
      d.failingPart
        ? i18n.translate('observability.apm.errorState.cause.badQueryAt', {
            defaultMessage:
              'The query engine rejected the query at “{part}”. This usually means the dataset’s fields don’t match what APM expects.',
            values: { part: d.failingPart },
          })
        : i18n.translate('observability.apm.errorState.cause.badQuery', {
            defaultMessage:
              'The query engine rejected the query. This usually means the dataset’s fields don’t match what APM expects.',
          }),
    actions: ['query', 'settings', 'retry'],
  },
  unknown: {
    cause: () =>
      i18n.translate('observability.apm.errorState.cause.unknown', {
        defaultMessage:
          'The cause isn’t known. Retry, and if it keeps happening send the details to support.',
      }),
    actions: ['retry', 'settings'],
  },
};

const t = {
  openSettings: i18n.translate('observability.apm.errorState.openSettings', {
    defaultMessage: 'Open APM settings',
  }),
  retry: i18n.translate('observability.apm.errorState.retry', { defaultMessage: 'Retry' }),
  viewQuery: i18n.translate('observability.apm.errorState.viewQuery', {
    defaultMessage: 'View query',
  }),
  hideQuery: i18n.translate('observability.apm.errorState.hideQuery', {
    defaultMessage: 'Hide query',
  }),
  copy: i18n.translate('observability.apm.errorState.copyDetails', {
    defaultMessage: 'Copy details',
  }),
  showDetails: i18n.translate('observability.apm.errorState.showDetails', {
    defaultMessage: 'Show details',
  }),
};

export interface ApmErrorStateProps {
  /** What failed, in plain words, e.g. "Couldn’t load services". */
  title: string;
  error: unknown;
  onRetry?: () => void;
  onOpenSettings?: () => void;
  /** The failing query, when known; enables "View query". */
  query?: string;
  /**
   * `callout` (default): a red callout, for a whole-page failure. `panel`: a quiet grey empty
   * state (icon, what failed, likely cause, actions) for a panel or chart, so a page with several
   * failed panels does not become a wall of red callouts.
   */
  appearance?: 'callout' | 'panel';
  /** Panel appearance only: smaller, with no Copy details / Show details (for charts). */
  compact?: boolean;
  'data-test-subj'?: string;
}

export const ApmErrorState: React.FC<ApmErrorStateProps> = ({
  title,
  error,
  onRetry,
  onOpenSettings,
  query,
  appearance = 'callout',
  compact = false,
  'data-test-subj': dataTestSubj = 'apmErrorState',
}) => {
  const [showQuery, setShowQuery] = useState(false);
  const accordionId = useMemo(() => htmlIdGenerator('apmErrorDetails')(), []);
  const isPanel = appearance === 'panel';
  const buttonColor = isPanel ? 'primary' : 'danger';
  const details = describeApmError(error);
  const { cause, actions } = APM_ERROR_CAUSES[details.kind];
  const supportText = [
    title,
    `kind: ${details.kind}`,
    details.status ? `status: ${details.status}` : undefined,
    details.type ? `type: ${details.type}` : undefined,
    '',
    prettyRawMessage(details.raw),
    query ? `\nquery:\n${query}` : undefined,
  ]
    .filter((line) => line !== undefined)
    .join('\n');

  const buttons: React.ReactNode[] = actions
    .map((action) => {
      if (action === 'settings' && onOpenSettings) {
        return (
          <EuiButton
            key="settings"
            size="s"
            fill
            color={buttonColor}
            iconType="gear"
            onClick={onOpenSettings}
            data-test-subj="apmErrorOpenSettings"
          >
            {t.openSettings}
          </EuiButton>
        );
      }
      if (action === 'retry' && onRetry) {
        return (
          <EuiButton
            key="retry"
            size="s"
            color={buttonColor}
            iconType="refresh"
            onClick={onRetry}
            data-test-subj="apmErrorRetry"
          >
            {t.retry}
          </EuiButton>
        );
      }
      if (action === 'query' && query) {
        return (
          <EuiButton
            key="query"
            size="s"
            color={buttonColor}
            iconType="editorCodeBlock"
            onClick={() => setShowQuery((v) => !v)}
            data-test-subj="apmErrorViewQuery"
          >
            {showQuery ? t.hideQuery : t.viewQuery}
          </EuiButton>
        );
      }
      return null;
    })
    .filter(Boolean);

  if (isPanel) {
    return (
      <div
        className={`apmErrorPanel${compact ? ' apmErrorPanel--compact' : ''}`}
        role="alert"
        data-test-subj={dataTestSubj}
      >
        <EuiIcon type="alert" size={compact ? 'm' : 'l'} color="subdued" />
        <EuiText size={compact ? 'xs' : 's'} color="subdued" textAlign="center">
          <p>
            <strong>{title}</strong>
          </p>
          <p data-test-subj="apmErrorCause">{cause(details)}</p>
        </EuiText>
        <EuiFlexGroup
          gutterSize="s"
          alignItems="center"
          justifyContent="center"
          wrap
          responsive={false}
        >
          {buttons.map((button, i) => (
            <EuiFlexItem grow={false} key={i}>
              {button}
            </EuiFlexItem>
          ))}
          {!compact && (
            <EuiFlexItem grow={false}>
              <EuiCopy textToCopy={supportText}>
                {(copy) => (
                  <EuiButtonEmpty
                    size="s"
                    color={buttonColor}
                    iconType="copyClipboard"
                    onClick={copy}
                    data-test-subj="apmErrorCopyDetails"
                  >
                    {t.copy}
                  </EuiButtonEmpty>
                )}
              </EuiCopy>
            </EuiFlexItem>
          )}
        </EuiFlexGroup>
        {!compact && showQuery && query && (
          <EuiCodeBlock language="sql" paddingSize="s" isCopyable data-test-subj="apmErrorQuery">
            {query}
          </EuiCodeBlock>
        )}
        {!compact && (
          <EuiAccordion
            id={accordionId}
            buttonContent={t.showDetails}
            paddingSize="s"
            data-test-subj="apmErrorDetails"
          >
            <EuiCodeBlock paddingSize="s" fontSize="s" data-test-subj="apmErrorRaw">
              {prettyRawMessage(details.raw)}
            </EuiCodeBlock>
          </EuiAccordion>
        )}
      </div>
    );
  }

  return (
    <EuiCallOut title={title} color="danger" iconType="alert" data-test-subj={dataTestSubj}>
      <EuiText size="s">
        <p data-test-subj="apmErrorCause">{cause(details)}</p>
      </EuiText>
      <EuiSpacer size="s" />
      <EuiFlexGroup gutterSize="s" alignItems="center" wrap responsive={false}>
        {buttons.map((button, i) => (
          <EuiFlexItem grow={false} key={i}>
            {button}
          </EuiFlexItem>
        ))}
        <EuiFlexItem grow={false}>
          <EuiCopy textToCopy={supportText}>
            {(copy) => (
              <EuiButtonEmpty
                size="s"
                color={buttonColor}
                iconType="copyClipboard"
                onClick={copy}
                data-test-subj="apmErrorCopyDetails"
              >
                {t.copy}
              </EuiButtonEmpty>
            )}
          </EuiCopy>
        </EuiFlexItem>
      </EuiFlexGroup>
      {showQuery && query && (
        <>
          <EuiSpacer size="s" />
          <EuiCodeBlock language="sql" paddingSize="s" isCopyable data-test-subj="apmErrorQuery">
            {query}
          </EuiCodeBlock>
        </>
      )}
      <EuiSpacer size="s" />
      <EuiAccordion
        id={accordionId}
        buttonContent={t.showDetails}
        paddingSize="s"
        data-test-subj="apmErrorDetails"
      >
        <EuiCodeBlock paddingSize="s" fontSize="s" data-test-subj="apmErrorRaw">
          {prettyRawMessage(details.raw)}
        </EuiCodeBlock>
      </EuiAccordion>
    </EuiCallOut>
  );
};
