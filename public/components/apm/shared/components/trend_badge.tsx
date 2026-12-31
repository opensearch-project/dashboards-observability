/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { EuiIcon, EuiToolTip } from '@elastic/eui';
import { i18n } from '@osd/i18n';
import { formatWindowLength, Trend, TREND_PERCENT_CAP } from '../utils/trend_utils';

/**
 * The change on a KPI card: an arrow, the percent change and what it is compared to
 * ("vs previous 7.5 min"). Green when the change is good for the metric, red when it is bad (a
 * latency increase is bad, an availability increase is good); the tooltip and the accessible name
 * spell out the direction, the baseline and whether it is better or worse, so colour is never the
 * only signal.
 */
export const TrendBadge: React.FC<{ trend: Trend }> = ({ trend }) => {
  const window = formatWindowLength(trend.windowSeconds);
  const up = trend.direction === 'up';

  const change = trend.fromZero
    ? i18n.translate('observability.apm.trendBadge.fromZero', { defaultMessage: 'new' })
    : trend.capped
      ? `${TREND_PERCENT_CAP}%+`
      : `${trend.percent.toFixed(1)}%`;
  const baseline = i18n.translate('observability.apm.trendBadge.baseline', {
    defaultMessage: 'vs previous {window}',
    values: { window },
  });
  const quality =
    trend.isImprovement === null
      ? ''
      : trend.isImprovement
        ? i18n.translate('observability.apm.trendBadge.better', { defaultMessage: 'better' })
        : i18n.translate('observability.apm.trendBadge.worse', { defaultMessage: 'worse' });

  const explanation = i18n.translate('observability.apm.trendBadge.explanation', {
    defaultMessage: 'Average of the last {window} compared with the {window} before it. {detail}',
    values: {
      window,
      detail: trend.fromZero
        ? i18n.translate('observability.apm.trendBadge.fromZeroDetail', {
            defaultMessage: 'It was 0 in the previous window, so no percent change can be shown.',
          })
        : trend.capped
          ? i18n.translate('observability.apm.trendBadge.cappedDetail', {
              defaultMessage:
                'The change is more than {cap}%, because the previous value was very small.',
              values: { cap: TREND_PERCENT_CAP },
            })
          : '',
    },
  });
  const ariaLabel = i18n.translate('observability.apm.trendBadge.ariaLabel', {
    defaultMessage: '{direction} {change} {baseline}{quality}',
    values: {
      direction: up
        ? i18n.translate('observability.apm.trendBadge.up', { defaultMessage: 'Up' })
        : i18n.translate('observability.apm.trendBadge.down', { defaultMessage: 'Down' }),
      change,
      baseline,
      quality: quality ? `, ${quality}` : '',
    },
  });
  const colourClass =
    trend.isImprovement === null
      ? ''
      : trend.isImprovement
        ? 'promql-metric-card__trend--good'
        : 'promql-metric-card__trend--bad';

  return (
    <EuiToolTip content={explanation} position="top">
      <span
        className={`promql-metric-card__trend promql-metric-card__trend--${trend.direction} ${colourClass}`}
        aria-label={ariaLabel}
        role="img"
        data-test-subj="metricCardTrend"
      >
        <EuiIcon type={up ? 'sortUp' : 'sortDown'} size="s" />
        <span className="promql-metric-card__trend-percent">{change}</span>
        <span className="promql-metric-card__trend-baseline">{baseline}</span>
      </span>
    </EuiToolTip>
  );
};
