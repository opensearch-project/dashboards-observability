/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useMemo, useState } from 'react';
import { EuiButtonEmpty, EuiCallOut, EuiIcon, EuiText, EuiToolTip } from '@elastic/eui';
import { i18n } from '@osd/i18n';
import { LoadingPhase, useLoadingPhase } from '../hooks/use_loading_phase';
import { ApmErrorState, APM_ERROR_CAUSES } from './apm_error_state';
import './loading_states.scss';

/**
 * Loading states for APM panels, in one place:
 * - skeletons in the shape of the content (chart, table rows, list, KPI) instead of a bare spinner;
 * - after SLOW_AFTER_MS the panel says it is still loading and offers Retry;
 * - after TIMEOUT_AFTER_MS it switches to the error state (see apm_error_state.tsx) with Retry.
 * A timeout is a message, not an abort: when the data arrives the caller stops loading and shows it.
 */
export type SkeletonVariant = 'chart' | 'table' | 'list' | 'kpi';

const t = {
  stillLoading: i18n.translate('observability.apm.loading.stillLoading', {
    defaultMessage: 'Still loading… large time ranges can take a while.',
  }),
  tableStillLoading: i18n.translate('observability.apm.loading.tableStillLoading', {
    defaultMessage:
      'Still loading. Results appear as they arrive; large time ranges can take a while.',
  }),
  tableTimedOut: i18n.translate('observability.apm.loading.tableTimedOut', {
    defaultMessage:
      'This is taking longer than expected. The data source may be slow for this time range; try a shorter range or retry.',
  }),
  retry: i18n.translate('observability.apm.loading.retry', { defaultMessage: 'Retry' }),
  loading: i18n.translate('observability.apm.loading.ariaLabel', {
    defaultMessage: 'Loading',
  }),
  timedOutShort: i18n.translate('observability.apm.loading.timedOutShort', {
    defaultMessage: 'Timed out. Try a shorter time range.',
  }),
};

const Bar: React.FC<{ width: number | string; height?: number }> = ({ width, height = 14 }) => (
  <div className="apmSkeleton" style={{ width, height }} />
);

export const ChartSkeleton: React.FC<{ height?: number }> = ({ height = 200 }) => (
  <div className="apmSkeletonChart" style={{ height }} aria-hidden="true">
    <div className="apmSkeletonChart__grid" />
    <div className="apmSkeleton apmSkeletonChart__area" />
  </div>
);

export const TableSkeleton: React.FC<{ rows?: number; columns?: number }> = ({
  rows = 5,
  columns = 5,
}) => (
  <div aria-hidden="true">
    {Array.from({ length: rows + 1 }, (_row, r) => (
      <div className="apmSkeletonRow" key={r}>
        {Array.from({ length: columns }, (_col, c) => (
          <div key={c} style={{ flex: c === 0 ? 3 : 1 }}>
            <Bar width={r === 0 ? '50%' : c === 0 ? '80%' : '60%'} height={r === 0 ? 10 : 14} />
          </div>
        ))}
      </div>
    ))}
  </div>
);

export const ListSkeleton: React.FC<{ rows?: number }> = ({ rows = 3 }) => (
  <div aria-hidden="true">
    {Array.from({ length: rows }, (_, r) => (
      <div className="apmSkeletonRow" key={r}>
        <div style={{ flex: 2 }}>
          <Bar width="70%" />
        </div>
        <div style={{ flex: 3 }}>
          <Bar width="100%" height={10} />
        </div>
      </div>
    ))}
  </div>
);

export const KpiSkeleton: React.FC = () => (
  <div aria-hidden="true">
    <Bar width={72} height={22} />
  </div>
);

const Skeleton: React.FC<{ variant: SkeletonVariant; height?: number; rows?: number }> = ({
  variant,
  height,
  rows,
}) => {
  switch (variant) {
    case 'chart':
      return <ChartSkeleton height={height} />;
    case 'table':
      return <TableSkeleton rows={rows} />;
    case 'list':
      return <ListSkeleton rows={rows} />;
    default:
      return <KpiSkeleton />;
  }
};

export interface LoadingPanelProps {
  variant: SkeletonVariant;
  /** What failed if it times out, e.g. "Couldn’t load the top services". */
  timeoutTitle: string;
  /** Called on Retry (the caller refetches). */
  onRetry?: () => void;
  height?: number;
  rows?: number;
  /** Small panels (charts) show a compact callout on timeout instead of the full error state. */
  compact?: boolean;
  'data-test-subj'?: string;
}

/**
 * Render while a panel is loading. Mount it only while loading: its clock starts on mount and a
 * Retry restarts it.
 */
export const LoadingPanel: React.FC<LoadingPanelProps> = ({
  variant,
  timeoutTitle,
  onRetry,
  height,
  rows,
  compact = false,
  'data-test-subj': dataTestSubj = 'apmLoadingPanel',
}) => {
  const [retryKey, setRetryKey] = useState(0);
  const phase = useLoadingPhase(true, retryKey);
  const timeoutError = useMemo(() => new Error('Timed out waiting for data'), []);
  const retry = () => {
    setRetryKey((k) => k + 1);
    onRetry?.();
  };

  if (phase === 'timeout') {
    if (compact) {
      return (
        <EuiCallOut
          size="s"
          color="warning"
          iconType="clock"
          title={timeoutTitle}
          data-test-subj={`${dataTestSubj}Timeout`}
        >
          <EuiText size="xs">
            <p>{APM_ERROR_CAUSES.timeout.cause({ kind: 'timeout', raw: '' })}</p>
          </EuiText>
          {onRetry && (
            <EuiButtonEmpty
              size="xs"
              iconType="refresh"
              onClick={retry}
              data-test-subj="apmLoadingRetry"
            >
              {t.retry}
            </EuiButtonEmpty>
          )}
        </EuiCallOut>
      );
    }
    return (
      <ApmErrorState
        title={timeoutTitle}
        error={timeoutError}
        onRetry={onRetry ? retry : undefined}
        data-test-subj={`${dataTestSubj}Timeout`}
      />
    );
  }

  return (
    <div role="status" aria-label={t.loading} aria-busy="true" data-test-subj={dataTestSubj}>
      <Skeleton variant={variant} height={height} rows={rows} />
      {phase === 'slow' && (
        <div className="apmLoadingNotice" data-test-subj="apmLoadingSlow">
          <EuiIcon type="clock" size="s" />
          <span>{t.stillLoading}</span>
          {onRetry && (
            <EuiButtonEmpty
              size="xs"
              iconType="refresh"
              onClick={retry}
              data-test-subj="apmLoadingRetry"
            >
              {t.retry}
            </EuiButtonEmpty>
          )}
        </div>
      )}
    </div>
  );
};

/**
 * For pages that keep their content on screen while it loads (a table with a loading bar): after
 * the slow / timeout thresholds, says so above the content and offers Retry.
 */
export const SlowLoadingBanner: React.FC<{
  isLoading: boolean;
  onRetry?: () => void;
  'data-test-subj'?: string;
}> = ({ isLoading, onRetry, 'data-test-subj': dataTestSubj = 'apmSlowLoadingBanner' }) => {
  const [retryKey, setRetryKey] = useState(0);
  const phase: LoadingPhase = useLoadingPhase(isLoading, retryKey);
  if (phase !== 'slow' && phase !== 'timeout') return null;
  return (
    <EuiCallOut
      size="s"
      color="warning"
      iconType="clock"
      title={phase === 'timeout' ? t.tableTimedOut : t.tableStillLoading}
      data-test-subj={dataTestSubj}
    >
      {onRetry && (
        <EuiButtonEmpty
          size="xs"
          iconType="refresh"
          onClick={() => {
            setRetryKey((k) => k + 1);
            onRetry();
          }}
          data-test-subj="apmLoadingRetry"
        >
          {t.retry}
        </EuiButtonEmpty>
      )}
    </EuiCallOut>
  );
};

/** KPI card value while loading; after the timeout it says so instead of spinning on. */
export const KpiLoading: React.FC = () => {
  const phase = useLoadingPhase(true);
  if (phase === 'timeout') {
    return (
      <EuiToolTip content={t.timedOutShort}>
        <span data-test-subj="apmKpiTimedOut" aria-label={t.timedOutShort}>
          -
        </span>
      </EuiToolTip>
    );
  }
  return (
    <span role="status" aria-label={t.loading} aria-busy="true" data-test-subj="apmKpiLoading">
      <KpiSkeleton />
    </span>
  );
};

/**
 * Shown instead of a row of empty charts when an expanded row has no requests in the window:
 * one message that says why, instead of "No data available" in every chart.
 */
export const ExpandedRowEmpty: React.FC<{ subject: string }> = ({ subject }) => (
  <div className="apmExpandedRowEmpty" data-test-subj="apmExpandedRowEmpty">
    <EuiIcon type="visLine" size="l" color="subdued" />
    <EuiText size="s" color="subdued" textAlign="center">
      <p>
        <strong>
          {i18n.translate('observability.apm.expandedRowEmpty.title', {
            defaultMessage: 'No requests for this {subject} in the selected time range',
            values: { subject },
          })}
        </strong>
      </p>
      <p>
        {i18n.translate('observability.apm.expandedRowEmpty.hint', {
          defaultMessage:
            'Charts appear once there are requests in the window. Try a longer time range.',
        })}
      </p>
    </EuiText>
  </div>
);
