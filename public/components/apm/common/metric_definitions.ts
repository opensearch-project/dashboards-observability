/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { i18n } from '@osd/i18n';
import { euiThemeVars } from '@osd/ui-shared-deps/theme';

/**
 * One definition of each request-outcome measure, used by every APM page (Services catalog, top
 * lists, Overview cards, Operations and Dependencies tables, service map). Over the same time
 * window every widget computes these as a ratio of summed totals (see
 * `getQueryServicesFaultRateTotal`), so the same window gives the same number.
 *
 * - Server error rate (the metric is named `fault`): requests that ended in a server error
 *   (HTTP 5xx) / all requests.
 * - Client error rate: requests that ended in a client error (HTTP 4xx) / all requests. It is a
 *   separate measure from the fault rate; a client error is not a service failure.
 * - Availability: requests that did not fault = 100% - fault rate. Client errors do not reduce it.
 */
export const METRIC_LABELS = {
  faultRate: i18n.translate('observability.apm.metrics.faultRate', {
    defaultMessage: 'Server error rate',
  }),
  errorRate: i18n.translate('observability.apm.metrics.errorRate', {
    defaultMessage: 'Client error rate',
  }),
  availability: i18n.translate('observability.apm.metrics.availability', {
    defaultMessage: 'Availability',
  }),
  /** With the status class, for places that show both side by side. */
  faultRate5xx: i18n.translate('observability.apm.metrics.faultRate5xx', {
    defaultMessage: 'Server error rate (5xx)',
  }),
  errorRate4xx: i18n.translate('observability.apm.metrics.errorRate4xx', {
    defaultMessage: 'Client error rate (4xx)',
  }),
};

export const METRIC_TOOLTIPS = {
  faultRate: i18n.translate('observability.apm.metrics.faultRateTooltip', {
    defaultMessage:
      'Percentage of requests that ended in a server error (HTTP 5xx, also called a fault) over the selected time range.',
  }),
  errorRate: i18n.translate('observability.apm.metrics.errorRateTooltip', {
    defaultMessage:
      'Percentage of requests that ended in a client error (HTTP 4xx) over the selected time range. A client error is not a service failure and is not part of the server error rate.',
  }),
  availability: i18n.translate('observability.apm.metrics.availabilityTooltip', {
    defaultMessage:
      'Percentage of requests that did not end in a server error: 100% minus the server error rate. Client errors (4xx) do not reduce availability.',
  }),
};

/**
 * Series names for charts that show both measures. Not translated: the PromQL queries label the
 * series with them and the chart looks colours up by name.
 */
export const SERIES_NAMES = {
  fault: 'Server error rate (5xx)',
  error: 'Client error rate (4xx)',
};

/** Same colour for the same measure wherever it is charted. */
export const METRIC_COLORS = {
  fault: euiThemeVars.euiColorDanger,
  error: euiThemeVars.euiColorVis5, // yellow
};

/** For charts that show both measures: colour by series name (a stable object, safe as a prop). */
export const FAULT_ERROR_SERIES_COLORS: Record<string, string> = {
  [SERIES_NAMES.fault]: METRIC_COLORS.fault,
  [SERIES_NAMES.error]: METRIC_COLORS.error,
};
