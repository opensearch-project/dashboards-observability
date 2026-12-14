/*
 * Copyright OpenSearch Contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo } from 'react';
import {
  EuiFlyout,
  EuiFlyoutHeader,
  EuiFlyoutBody,
  EuiTitle,
  EuiTabbedContent,
  EuiTabbedContentTab,
  EuiLoadingSpinner,
  EuiText,
  EuiSpacer,
  EuiAccordion,
  EuiFlexGroup,
  EuiFlexItem,
  EuiButton,
  EuiButtonEmpty,
  EuiBadge,
  EuiBasicTable,
  EuiBasicTableColumn,
  EuiCallOut,
  EuiInMemoryTable,
  EuiTableFieldDataColumnType,
  EuiButtonIcon,
  EuiCodeBlock,
  EuiEmptyPrompt,
  EuiSuperSelect,
  EuiLink,
  EuiIcon,
  EuiDescriptionList,
  EuiDescriptionListTitle,
  EuiDescriptionListDescription,
} from '@elastic/eui';
import {
  QueryWarning,
  QueryWarningsCallout,
  resetDismissedQueryWarnings,
} from '../../../common/query_warnings';

/** The spans and logs tabs run their own queries, so each dismisses its warning line on its own scope. */
const correlationsScope = (tab: string) => `apmCorrelations:${tab}`;
import { coreRefs } from '../../../../framework/core_refs';
import { useApmConfig } from '../../config/apm_config_context';
import { useCorrelatedLogs } from '../hooks/use_apm_config';
import { useServiceAttributes } from '../hooks/use_service_attributes';
import { PPLSearchService } from '../../query_services/ppl_search_service';
import { TimeRange } from '../../common/types/service_types';
import {
  parseTimeRange,
  buildPplTimeRangeWhere,
  formatDisplayTimestamp,
} from '../utils/time_utils';
import { correlationsFlyoutI18nTexts as i18nTexts } from './service_correlations_flyout_i18n';
import { openCorrelatedDashboard, openApmSettings } from '../utils/navigation_utils';
import { ResolvedCorrelatedDashboard } from '../../../../../common/types/observability_saved_object_attributes';
import {
  navigateToExploreTraces,
  navigateToSpanDetails,
  navigateToAgentTraces,
  navigateToAgentTraceDetails,
  subscribeAgentTracesAvailable,
  navigateToExploreLogs,
  navigateToDatasetCorrelations,
} from '../utils/navigation_utils';
import { getEnvironmentLabel, APM_CONSTANTS, CORRELATION_CONSTANTS } from '../../common/constants';
import { uiSettingsService } from '../../../../../common/utils';
import { SpanData, LogData, LogDatasetResult } from '../../common/types/correlations_types';
import { LanguageIcon } from './language_icon';
import {
  formatSpanKind,
  getStatusColor,
  getStatusLabel,
  getLogLevelColor,
  getHttpStatusColor,
  normalizeLogLevel,
  buildLogLevelPplWhere,
  buildSpanStatusPplWhere,
  isCoalesceUnsupportedError,
  isGenAiSpan,
} from '../utils/format_utils';

/**
 * Creates a toggle handler for expanding/collapsing table rows with raw JSON data.
 */
const createToggleRowHandler =
  (setExpandedRows: React.Dispatch<React.SetStateAction<Record<string, React.ReactNode>>>) =>
  (id: string, rawData: Record<string, any>) => {
    setExpandedRows((prev) => {
      const newExpanded = { ...prev };
      if (newExpanded[id]) {
        delete newExpanded[id];
      } else {
        newExpanded[id] = (
          <div style={{ width: '100%' }}>
            <EuiCodeBlock language="json" paddingSize="s" overflowHeight={300} isCopyable>
              {JSON.stringify(rawData, null, 2)}
            </EuiCodeBlock>
          </div>
        );
      }
      return newExpanded;
    });
  };

interface ServiceCorrelationsFlyoutProps {
  serviceName: string;
  environment: string;
  language?: string;
  timeRange: TimeRange;
  initialTab: 'spans' | 'logs' | 'attributes' | 'dashboards';
  onClose: () => void;
  /** Optional: Filter spans by operation name (for operations table) */
  operationFilter?: string;
}

export const ServiceCorrelationsFlyout: React.FC<ServiceCorrelationsFlyoutProps> = ({
  serviceName,
  environment,
  language,
  timeRange,
  initialTab,
  onClose,
  operationFilter,
}) => {
  // Check if any filters are active (used for conditionally hiding Attributes tab and showing filter badge)
  const hasFilters = Boolean(operationFilter);
  const { config, loading: configLoading } = useApmConfig();
  const traceDatasetId = config?.tracesDataset?.id;

  // Fetch correlated log datasets using coreRefs
  const { data: correlatedLogDatasets, loading: logsLoading } = useCorrelatedLogs(traceDatasetId);

  // Spans state
  const [spans, setSpans] = useState<SpanData[]>([]);
  // GenAI spans correlate to Agent Traces when it is available (agent views, sessions).
  const [agentTracesAvailable, setAgentTracesAvailable] = useState(false);
  useEffect(() => subscribeAgentTracesAvailable(setAgentTracesAvailable), []);
  const isGenAiService = useMemo(() => spans.some((span) => isGenAiSpan(span.raw)), [spans]);
  // GenAI spans among the loaded spans, by span id. A log row only has the span id, so a
  // log's span link uses this; spans not loaded here keep the Explore span view.
  const genAiSpanIds = useMemo(
    () => new Set(spans.filter((span) => isGenAiSpan(span.raw)).map((span) => span.spanId)),
    [spans]
  );
  const [spansLoading, setSpansLoading] = useState(false);
  // The time range the loaded spans (and the span window derived from them) belong to.
  const [spansRange, setSpansRange] = useState<ReturnType<typeof parseTimeRange> | undefined>(
    undefined
  );
  const [spansError, setSpansError] = useState<Error | null>(null);
  const [spansWarnings, setSpansWarnings] = useState<QueryWarning[]>([]);
  const [expandedSpanRows, setExpandedSpanRows] = useState<Record<string, React.ReactNode>>({});

  // Logs state - one entry per correlated dataset
  const [logResults, setLogResults] = useState<LogDatasetResult[]>([]);
  const [expandedLogRows, setExpandedLogRows] = useState<Record<string, React.ReactNode>>({});

  // Status filter state
  const [statusFilter, setStatusFilter] = useState('all');

  // Log level filter state
  const [logLevelFilter, setLogLevelFilter] = useState('all');

  // True when the span HTTP-status filter fell back to a widened client-side filter
  // because the OpenSearch version doesn't support the server-side coalesce push (< 3.1).
  const [spanFilterFallback, setSpanFilterFallback] = useState(false);

  // Sorting state for spans table
  const [spanSortField, setSpanSortField] = useState<keyof SpanData>('startTime');
  const [spanSortDirection, setSpanSortDirection] = useState<'asc' | 'desc'>('desc');

  // Sorting state for logs table
  const [logSortField, setLogSortField] = useState<keyof LogData>('timestamp');
  const [logSortDirection, setLogSortDirection] = useState<'asc' | 'desc'>('desc');

  // State for tracking open accordions (keyed by datasetId)
  const [openAccordions, setOpenAccordions] = useState<Record<string, boolean>>({});

  // State for tracking selected tab
  const [selectedTabId, setSelectedTabId] = useState<string>(initialTab);

  // Initialize first accordion as open when log results load
  useEffect(() => {
    if (logResults.length > 0 && Object.keys(openAccordions).length === 0) {
      setOpenAccordions({ [logResults[0].datasetId]: true });
    }
  }, [logResults, openAccordions]);

  // Toggle accordion open/close
  const toggleAccordion = (datasetId: string) => {
    setOpenAccordions((prev) => ({
      ...prev,
      [datasetId]: !prev[datasetId],
    }));
  };

  const parsedTimeRange = useMemo(() => parseTimeRange(timeRange), [timeRange]);

  // Fetch service attributes for the Attributes tab
  const {
    attributes: serviceAttributes,
    isLoading: attributesLoading,
    error: attributesError,
  } = useServiceAttributes({
    serviceName,
    environment,
    startTime: parsedTimeRange.startTime,
    endTime: parsedTimeRange.endTime,
  });

  // Filter options for status/HTTP status filter
  // Status codes use badges, HTTP codes use colored text matching table display
  const filterOptions = [
    { value: 'all', inputDisplay: i18nTexts.filterAll },
    {
      value: 'unset',
      inputDisplay: <EuiBadge color="default">UNSET</EuiBadge>,
    },
    {
      value: 'error',
      inputDisplay: <EuiBadge color="danger">ERROR</EuiBadge>,
    },
    {
      value: 'ok',
      inputDisplay: <EuiBadge color="success">OK</EuiBadge>,
    },
    {
      value: 'http-2xx',
      inputDisplay: (
        <EuiText size="s" color="success">
          <strong>2xx</strong>
        </EuiText>
      ),
    },
    {
      value: 'http-3xx',
      inputDisplay: (
        <EuiText size="s" color="accent">
          <strong>3xx</strong>
        </EuiText>
      ),
    },
    {
      value: 'http-4xx',
      inputDisplay: (
        <EuiText size="s" color="warning">
          <strong>4xx</strong>
        </EuiText>
      ),
    },
    {
      value: 'http-5xx',
      inputDisplay: (
        <EuiText size="s" color="danger">
          <strong>5xx</strong>
        </EuiText>
      ),
    },
  ];

  // Log level filter options
  const logFilterOptions = [
    { value: 'all', inputDisplay: i18nTexts.filterAll },
    { value: 'fatal', inputDisplay: <EuiBadge color="danger">FATAL</EuiBadge> },
    { value: 'error', inputDisplay: <EuiBadge color="danger">ERROR</EuiBadge> },
    { value: 'warn', inputDisplay: <EuiBadge color="warning">WARN</EuiBadge> },
    { value: 'info', inputDisplay: <EuiBadge color="primary">INFO</EuiBadge> },
    { value: 'debug', inputDisplay: <EuiBadge color="default">DEBUG</EuiBadge> },
    { value: 'trace', inputDisplay: <EuiBadge color="hollow">TRACE</EuiBadge> },
  ];

  // Sort spans for display. The status/HTTP filters are applied server-side (see
  // spanStatusWhere), so `spans` already contains only matching rows. The exception is the
  // fallback path (OpenSearch < 3.1, no coalesce), where the HTTP bucket couldn't be pushed
  // and `spans` holds a widened unfiltered page — narrow it client-side here.
  const sortedSpans = useMemo(() => {
    let filtered = spans;
    if (spanFilterFallback) {
      if (statusFilter === 'http-2xx')
        filtered = spans.filter((s) => Number(s.httpStatus) >= 200 && Number(s.httpStatus) < 300);
      else if (statusFilter === 'http-3xx')
        filtered = spans.filter((s) => Number(s.httpStatus) >= 300 && Number(s.httpStatus) < 400);
      else if (statusFilter === 'http-4xx')
        filtered = spans.filter((s) => Number(s.httpStatus) >= 400 && Number(s.httpStatus) < 500);
      else if (statusFilter === 'http-5xx')
        filtered = spans.filter((s) => Number(s.httpStatus) >= 500);
    }

    return [...filtered].sort((a, b) => {
      const aValue = a[spanSortField];
      const bValue = b[spanSortField];
      if (aValue < bValue) return spanSortDirection === 'asc' ? -1 : 1;
      if (aValue > bValue) return spanSortDirection === 'asc' ? 1 : -1;
      return 0;
    });
  }, [spans, spanFilterFallback, statusFilter, spanSortField, spanSortDirection]);

  // State for traceIds extracted from spans (used for log correlation)
  const [extractedTraceIds, setExtractedTraceIds] = useState<string[]>([]);
  const [spanTimeRange, setSpanTimeRange] = useState<{ minTime: Date; maxTime: Date } | undefined>(
    undefined
  );

  // Push the status filter into the query so we search across ALL spans in the selected
  // time range, not just the fetched page. `status.code` (OTel span status) drives
  // error/ok/unset; the HTTP-status buckets are pushed via buildHttpStatusPplWhere, which
  // coalesces the two OTel-convention field names so a name absent from the index mapping
  // doesn't error. Everything is server-side now, so the fetch stays at head 50.
  const spanStatusWhere = useMemo(() => buildSpanStatusPplWhere(statusFilter), [statusFilter]);

  // Fetch spans with optional filters
  useEffect(() => {
    if (!config?.tracesDataset) return;

    // Set on re-run/unmount so a slower response for a previous range can't overwrite the
    // current one.
    let cancelled = false;
    const fetchRange = parsedTimeRange;

    const fetchSpans = async () => {
      setSpansLoading(true);
      setSpansError(null);
      // A new fetch is a new result: drop the last one's warnings and bring back a closed line.
      setSpansWarnings([]);
      resetDismissedQueryWarnings(correlationsScope('spans'));
      setSpanFilterFallback(false);
      // A previous range's span window must not leak into the log query for this one.
      setSpanTimeRange(undefined);

      try {
        const pplService = new PPLSearchService();
        const dataset = {
          id: config.tracesDataset!.id,
          title: config.tracesDataset!.title,
          dataSource: config.tracesDataset!.datasourceId
            ? { id: config.tracesDataset!.datasourceId }
            : undefined,
        };

        // Base query without the status filter (shared by the primary and fallback paths)
        let baseQuery = `source=${dataset.title} | where serviceName = '${serviceName}'`;
        if (operationFilter) {
          baseQuery += ` | where name = '${operationFilter}'`;
        }
        // Bound to the selected time range so the newest 50 are the newest *in range*.
        baseQuery += buildPplTimeRangeWhere(
          'startTime',
          parsedTimeRange.startTime,
          parsedTimeRange.endTime
        );

        // Primary: push the status/HTTP filter server-side and fetch the top 50.
        const primaryQuery = `${baseQuery}${spanStatusWhere} | sort - startTime | head ${APM_CONSTANTS.QUERY_LIMITS.SPANS}`;

        let response;
        try {
          response = await pplService.executeQuery(primaryQuery, dataset);
        } catch (err) {
          // Only the HTTP-status buckets use coalesce; on OpenSearch < 3.1 that errors, so
          // fetch a wider unfiltered page and let sortedSpans filter the bucket client-side.
          if (statusFilter.startsWith('http-') && isCoalesceUnsupportedError(err)) {
            const fallbackQuery = `${baseQuery} | sort - startTime | head ${APM_CONSTANTS.QUERY_LIMITS.SPANS_FILTERED}`;
            response = await pplService.executeQuery(fallbackQuery, dataset);
            setSpanFilterFallback(true);
          } else {
            throw err;
          }
        }

        if (cancelled) return;

        const spansData: SpanData[] = (response.jsonData || []).map((item: any, idx: number) => ({
          _id: item.spanId || `span-${idx}`,
          startTime: item.startTime || '',
          status: item.status?.code ?? item['status.code'] ?? 0,
          httpStatus:
            item.attributes?.http?.status_code ||
            item['attributes.http.status_code'] ||
            item.attributes?.['http.response.status_code'] ||
            '-',
          kind: item.kind || '',
          operation: item.name || '',
          spanId: item.spanId || '',
          raw: item,
        }));

        setSpans(spansData);
        setSpansWarnings(response.warnings ?? []);

        // Extract unique traceIds for log correlation
        const traceIds = [
          ...new Set(
            spansData.map((span) => span.raw.traceId).filter((id): id is string => Boolean(id))
          ),
        ];
        setExtractedTraceIds(traceIds);

        // Calculate time range from spans for log query buffer
        if (spansData.length > 0) {
          const timestamps = spansData
            .map((span) => {
              // Span timestamps are UTC but without 'Z' suffix - append 'Z' to parse as UTC
              const timestamp = span.startTime.endsWith('Z')
                ? span.startTime
                : span.startTime + 'Z';
              return new Date(timestamp).getTime();
            })
            .filter((t) => !isNaN(t));
          if (timestamps.length > 0) {
            setSpanTimeRange({
              minTime: new Date(Math.min(...timestamps)),
              maxTime: new Date(Math.max(...timestamps)),
            });
          }
        }
      } catch (err) {
        if (cancelled) return;
        setSpansError(err instanceof Error ? err : new Error(String(err)));
        setSpansWarnings([]);
      } finally {
        if (!cancelled) {
          setSpansRange(fetchRange);
          setSpansLoading(false);
        }
      }
    };

    fetchSpans();
    return () => {
      cancelled = true;
    };
  }, [
    config?.tracesDataset,
    serviceName,
    parsedTimeRange,
    operationFilter,
    spanStatusWhere,
    statusFilter,
  ]);

  // Push the log-level filter into the query so it searches across all correlated logs in
  // the time range, not just the fetched page. buildLogLevelPplWhere coalesces the OTel
  // severity fields (number and text) across their convention names so a name absent from a
  // dataset's mapping doesn't error, keeping the fetch at head 10.
  const logLevelWhere = useMemo(() => buildLogLevelPplWhere(logLevelFilter), [logLevelFilter]);

  // Fetch logs for each correlated dataset using traceId correlation
  useEffect(() => {
    if (!correlatedLogDatasets || correlatedLogDatasets.length === 0) {
      setLogResults([]);
      return;
    }

    // Wait for spans to load first so we have traceIds, and for them to belong to the current
    // range: right after a range change this effect runs in the same commit as the span fetch,
    // still holding the previous range's span window and trace ids.
    if (spansLoading || spansRange !== parsedTimeRange) {
      return;
    }

    let cancelled = false;

    const fetchLogsForDatasets = async () => {
      resetDismissedQueryWarnings(correlationsScope('logs'));
      // Initialize results with loading state
      const initialResults: LogDatasetResult[] = correlatedLogDatasets.map((dataset) => ({
        datasetId: dataset.id,
        displayName: dataset.displayName,
        title: dataset.title,
        serviceNameField: dataset.schemaMappings?.serviceName || '',
        traceIdField: dataset.schemaMappings?.traceId || 'traceId',
        logs: [],
        loading: true,
        dataSourceId: dataset.dataSourceId,
        dataSourceTitle: dataset.dataSourceTitle,
      }));
      setLogResults(initialResults);

      // Fetch logs for all datasets in parallel
      const pplService = new PPLSearchService();

      const fetchPromises = correlatedLogDatasets.map(async (dataset, index) => {
        // Validate schema mappings exist with required fields
        if (!dataset.schemaMappings?.serviceName || !dataset.schemaMappings?.timestamp) {
          coreRefs.toasts?.addDanger({
            title: `Missing schema mappings for ${dataset.displayName}`,
            text: 'The log dataset is missing required schema mappings (serviceName, timestamp). Please configure the dataset properly.',
          });
          return {
            index,
            result: {
              datasetId: dataset.id,
              displayName: dataset.displayName || dataset.title,
              title: dataset.title,
              serviceNameField: '',
              traceIdField: dataset.schemaMappings?.traceId || 'traceId',
              logs: [],
              loading: false,
              error: new Error('Missing schema mappings'),
              dataSourceId: dataset.dataSourceId,
              dataSourceTitle: dataset.dataSourceTitle,
            },
          };
        }

        const serviceNameField = dataset.schemaMappings.serviceName;
        const timestampField = dataset.schemaMappings.timestamp;
        const traceIdFieldValue = dataset.schemaMappings?.traceId || 'traceId';

        try {
          const datasetConfig = {
            id: dataset.id,
            title: dataset.title,
            dataSource: dataset.dataSourceId ? { id: dataset.dataSourceId } : undefined,
          };

          // Build PPL query with traceId correlation and fallback
          let pplQuery = `source=${dataset.title}`;

          // 1. Always filter by serviceName
          pplQuery += ` | where \`${serviceNameField}\` = '${serviceName}'`;

          // 2. Always bound to the selected time range. When spans were fetched, narrow to their
          // window (with a lag buffer before the first span), clamped to the selected range.
          let logsFrom = parsedTimeRange.startTime;
          let logsTo = parsedTimeRange.endTime;
          if (spanTimeRange) {
            const bufferMs = CORRELATION_CONSTANTS.TELEMETRY_LAG_BUFFER_MS;
            logsFrom = new Date(
              Math.max(logsFrom.getTime(), spanTimeRange.minTime.getTime() - bufferMs)
            );
            logsTo = new Date(Math.min(logsTo.getTime(), spanTimeRange.maxTime.getTime()));
          }
          pplQuery += buildPplTimeRangeWhere(timestampField, logsFrom, logsTo);

          // 3. Add traceId correlation only when viewing filtered data (operations/dependencies)
          // When no filters are set (service-level view), show all logs for the service
          // Note: PPL uses isnull() function, not IS NULL syntax
          if (hasFilters && extractedTraceIds.length > 0) {
            const traceIdList = extractedTraceIds.map((id) => `'${id}'`).join(', ');
            pplQuery += ` | where (\`${traceIdFieldValue}\` IN (${traceIdList}) OR \`${traceIdFieldValue}\` = '' OR isnull(\`${traceIdFieldValue}\`))`;
          }

          // Primary: push the level filter server-side and fetch the top 10.
          const primaryQuery = `${pplQuery}${logLevelWhere} | sort - \`${timestampField}\` | head ${APM_CONSTANTS.QUERY_LIMITS.LOGS_PER_DATASET}`;

          let response;
          let filterFallback = false;
          try {
            response = await pplService.executeQuery(primaryQuery, datasetConfig);
          } catch (err) {
            // The level filter uses coalesce; on OpenSearch < 3.1 that errors, so fetch a
            // wider unfiltered page and filter the level client-side (see filteredLogs).
            if (logLevelWhere && isCoalesceUnsupportedError(err)) {
              const fallbackQuery = `${pplQuery} | sort - \`${timestampField}\` | head ${APM_CONSTANTS.QUERY_LIMITS.LOGS_PER_DATASET_FILTERED}`;
              response = await pplService.executeQuery(fallbackQuery, datasetConfig);
              filterFallback = true;
            } else {
              throw err;
            }
          }

          const logsData: LogData[] = (response.jsonData || []).map((item: any, idx: number) => ({
            _id: `${dataset.id}-${idx}`,
            timestamp: item[timestampField] || item.time || item['@timestamp'] || '',
            level: item.severityText || item.severity || item.level || '',
            severityNumber: item.severityNumber || item['severity.number'] || undefined,
            message: item.body || item.message || '',
            spanId: item.spanId || '',
            raw: item,
          }));

          return {
            index,
            result: {
              datasetId: dataset.id,
              displayName: dataset.displayName || dataset.title,
              title: dataset.title,
              serviceNameField,
              traceIdField: traceIdFieldValue,
              logs: logsData,
              loading: false,
              filterFallback,
              warnings: response.warnings ?? [],
              dataSourceId: dataset.dataSourceId,
              dataSourceTitle: dataset.dataSourceTitle,
            },
          };
        } catch (err) {
          return {
            index,
            result: {
              datasetId: dataset.id,
              displayName: dataset.displayName || dataset.title,
              title: dataset.title,
              serviceNameField,
              traceIdField: traceIdFieldValue,
              logs: [],
              loading: false,
              error: err instanceof Error ? err : new Error(String(err)),
              dataSourceId: dataset.dataSourceId,
              dataSourceTitle: dataset.dataSourceTitle,
            },
          };
        }
      });

      // Wait for all fetches to complete and update state once
      const fetchedResults = await Promise.all(fetchPromises);
      if (cancelled) return;
      const finalResults = [...initialResults];
      fetchedResults.forEach(({ index, result }) => {
        finalResults[index] = result;
      });
      setLogResults(finalResults);
    };

    fetchLogsForDatasets();
    return () => {
      cancelled = true;
    };
  }, [
    correlatedLogDatasets,
    serviceName,
    extractedTraceIds,
    spanTimeRange,
    parsedTimeRange,
    spansRange,
    spansLoading,
    hasFilters,
    logLevelWhere,
  ]);

  // Toggle row expansion handlers using shared factory function
  const toggleSpanRow = createToggleRowHandler(setExpandedSpanRows);
  const toggleLogRow = createToggleRowHandler(setExpandedLogRows);

  /** Open a span: GenAI spans in Agent Traces when available, others in Explore traces. */
  const openSpan = (spanId: string, traceId: string, genAi: boolean) => {
    const dataset = config?.tracesDataset;
    if (agentTracesAvailable && genAi && traceId) {
      navigateToAgentTraceDetails(
        dataset?.id || '',
        dataset?.title || '',
        traceId,
        timeRange,
        dataset?.datasourceId,
        dataset?.datasourceTitle
      );
      return;
    }
    navigateToSpanDetails(
      dataset?.id || '',
      dataset?.title || '',
      spanId,
      traceId,
      dataset?.datasourceId,
      dataset?.datasourceTitle
    );
  };

  // Spans table columns
  const spanColumns: Array<EuiBasicTableColumn<SpanData>> = [
    {
      name: '',
      width: '40px',
      render: (item: SpanData) => (
        <EuiButtonIcon
          onClick={() => toggleSpanRow(item._id, item.raw)}
          aria-label={expandedSpanRows[item._id] ? i18nTexts.collapse : i18nTexts.expand}
          iconType={expandedSpanRows[item._id] ? 'arrowDown' : 'arrowRight'}
        />
      ),
    },
    {
      field: 'startTime',
      name: i18nTexts.columnTime,
      width: '200px',
      sortable: true,
      render: (time: string) => {
        if (!time) return <EuiText size="xs">-</EuiText>;
        return <EuiText size="xs">{formatDisplayTimestamp(time, uiSettingsService)}</EuiText>;
      },
    },
    {
      field: 'status',
      name: i18nTexts.columnStatus,
      width: '100px',
      sortable: true,
      render: (status: number) => (
        <EuiBadge color={getStatusColor(status)}>{getStatusLabel(status)}</EuiBadge>
      ),
    },
    {
      field: 'httpStatus',
      name: i18nTexts.columnHttpStatus,
      width: '100px',
      sortable: true,
      render: (httpStatus: number | string) => (
        <EuiText size="xs" color={getHttpStatusColor(httpStatus)}>
          <strong>{httpStatus}</strong>
        </EuiText>
      ),
    },
    {
      field: 'kind',
      name: i18nTexts.columnKind,
      width: '100px',
      sortable: true,
      render: (kind: string) => <EuiText size="xs">{formatSpanKind(kind)}</EuiText>,
    },
    {
      field: 'operation',
      name: i18nTexts.columnOperation,
      sortable: true,
      render: (operation: string) => (
        <EuiText size="xs" style={{ wordBreak: 'break-word' }}>
          {operation || '-'}
        </EuiText>
      ),
    },
    {
      field: 'spanId',
      name: i18nTexts.columnSpanId,
      width: '200px',
      render: (spanId: string, item: SpanData) =>
        spanId ? (
          <EuiLink
            onClick={() => openSpan(spanId, item.raw.traceId || '', isGenAiSpan(item.raw))}
            title={
              agentTracesAvailable && isGenAiSpan(item.raw)
                ? i18nTexts.openSpanInAgentTraces
                : undefined
            }
            style={{ fontFamily: 'monospace', fontSize: '12px' }}
          >
            {spanId} <EuiIcon type="popout" size="s" />
          </EuiLink>
        ) : (
          <EuiText size="xs">-</EuiText>
        ),
    },
  ];

  // Logs table columns
  const logColumns: Array<EuiBasicTableColumn<LogData>> = [
    {
      name: '',
      width: '40px',
      render: (item: LogData) => (
        <EuiButtonIcon
          onClick={() => toggleLogRow(item._id, item.raw)}
          aria-label={expandedLogRows[item._id] ? i18nTexts.collapse : i18nTexts.expand}
          iconType={expandedLogRows[item._id] ? 'arrowDown' : 'arrowRight'}
        />
      ),
    },
    {
      field: 'timestamp',
      name: i18nTexts.columnTime,
      width: '200px',
      sortable: true,
      render: (time: string) => {
        if (!time) return <EuiText size="xs">-</EuiText>;
        return <EuiText size="xs">{formatDisplayTimestamp(time, uiSettingsService)}</EuiText>;
      },
    },
    {
      field: 'level',
      name: i18nTexts.columnLevel,
      width: '100px',
      sortable: true,
      render: (level: string) => (
        <EuiBadge color={getLogLevelColor(level)}>{level || '-'}</EuiBadge>
      ),
    },
    {
      field: 'message',
      name: i18nTexts.columnMessage,
      sortable: true,
      render: (message: string) => (
        <EuiText size="xs" style={{ wordBreak: 'break-word' }}>
          {message
            ? message.length > APM_CONSTANTS.MESSAGE_TRUNCATION_LENGTH
              ? message.substring(0, APM_CONSTANTS.MESSAGE_TRUNCATION_LENGTH) + '...'
              : message
            : '-'}
        </EuiText>
      ),
    },
    {
      field: 'spanId',
      name: i18nTexts.columnSpanId,
      width: '200px',
      render: (spanId: string, item: LogData) =>
        spanId ? (
          <EuiLink
            onClick={() => openSpan(spanId, item.raw.traceId || '', genAiSpanIds.has(spanId))}
            style={{ fontFamily: 'monospace', fontSize: '12px' }}
          >
            {spanId} <EuiIcon type="popout" size="s" />
          </EuiLink>
        ) : (
          <EuiText size="xs">-</EuiText>
        ),
    },
  ];

  // Spans tab content
  const spansTabContent = (
    <>
      {/* Header row with dataset title, filter, and explore button */}
      <EuiFlexGroup justifyContent="spaceBetween" alignItems="center">
        <EuiFlexItem grow={false}>
          <EuiText size="s">
            <strong>
              {i18nTexts.dataset}: {config?.tracesDataset?.title || i18nTexts.traces}
            </strong>
          </EuiText>
        </EuiFlexItem>
        <EuiFlexItem grow={false}>
          <EuiFlexGroup gutterSize="s" alignItems="center">
            <EuiFlexItem grow={false}>
              <EuiSuperSelect
                options={filterOptions}
                valueOfSelected={statusFilter}
                onChange={(value) => setStatusFilter(value)}
                compressed
                prepend={<EuiIcon type="filter" />}
                style={{ minWidth: 100 }}
              />
            </EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiButtonEmpty
                iconType="popout"
                iconSide="right"
                size="s"
                disabled={!spansLoading && spans.length === 0}
                onClick={() =>
                  (agentTracesAvailable && isGenAiService
                    ? navigateToAgentTraces
                    : navigateToExploreTraces)(
                    config?.tracesDataset?.id || '',
                    config?.tracesDataset?.title || '',
                    serviceName,
                    timeRange,
                    config?.tracesDataset?.datasourceId,
                    config?.tracesDataset?.datasourceTitle,
                    operationFilter, // Pass the operation filter
                    // Carry the status/HTTP filter only once the fetch finished cleanly. The HTTP
                    // buckets use coalesce, which pre-3.1 clusters can't run (fallback path, or
                    // while loading / after a failed fetch we can't tell), so leave them off then.
                    !spansLoading && !spansError && !spanFilterFallback ? spanStatusWhere : ''
                  )
                }
                data-test-subj="apmCorrelationsExploreTraces"
              >
                {agentTracesAvailable && isGenAiService
                  ? i18nTexts.viewInAgentTraces
                  : i18nTexts.exploreTraces}
              </EuiButtonEmpty>
            </EuiFlexItem>
          </EuiFlexGroup>
        </EuiFlexItem>
      </EuiFlexGroup>
      <EuiSpacer size="s" />
      <EuiText size="xs" color="subdued">
        {agentTracesAvailable && isGenAiService
          ? i18nTexts.spansDescriptionAgentTraces
          : i18nTexts.spansDescription}
      </EuiText>
      {spanFilterFallback && (
        <>
          <EuiSpacer size="s" />
          <EuiCallOut
            size="s"
            color="warning"
            iconType="clock"
            title={i18nTexts.filterFallbackTitle}
          >
            <p>{i18nTexts.filterFallbackSpansBody}</p>
          </EuiCallOut>
        </>
      )}
      <EuiSpacer size="m" />

      {spansLoading ? (
        <EuiFlexGroup justifyContent="center" alignItems="center" style={{ minHeight: '200px' }}>
          <EuiFlexItem grow={false}>
            <EuiLoadingSpinner size="l" />
          </EuiFlexItem>
        </EuiFlexGroup>
      ) : spansError ? (
        <EuiEmptyPrompt
          iconType="alert"
          title={<h3>{i18nTexts.errorLoadingSpans}</h3>}
          body={<p>{spansError.message}</p>}
        />
      ) : sortedSpans.length === 0 ? (
        <EuiEmptyPrompt
          iconType="search"
          title={<h3>{i18nTexts.noSpans}</h3>}
          body={<p>{i18nTexts.noSpansBody}</p>}
        />
      ) : (
        <EuiBasicTable
          items={sortedSpans}
          columns={spanColumns}
          itemId="_id"
          itemIdToExpandedRowMap={expandedSpanRows}
          isExpandable={true}
          sorting={{
            sort: {
              field: spanSortField,
              direction: spanSortDirection,
            },
          }}
          onChange={({ sort }) => {
            if (sort) {
              setSpanSortField(sort.field as keyof SpanData);
              setSpanSortDirection(sort.direction);
            }
          }}
        />
      )}
    </>
  );

  // Logs tab content
  const logsTabContent = (
    <>
      {/* Header row with description and filter */}
      <EuiFlexGroup justifyContent="spaceBetween" alignItems="center">
        <EuiFlexItem>
          <EuiText size="xs" color="subdued">
            {i18nTexts.logsDescription}
          </EuiText>
        </EuiFlexItem>
        <EuiFlexItem grow={false}>
          <EuiSuperSelect
            options={logFilterOptions}
            valueOfSelected={logLevelFilter}
            onChange={(value) => setLogLevelFilter(value)}
            compressed
            prepend={<EuiIcon type="filter" />}
            style={{ minWidth: 100 }}
          />
        </EuiFlexItem>
      </EuiFlexGroup>
      {logResults.some((result) => result.filterFallback) && (
        <>
          <EuiSpacer size="s" />
          <EuiCallOut
            size="s"
            color="warning"
            iconType="clock"
            title={i18nTexts.filterFallbackTitle}
          >
            <p>{i18nTexts.filterFallbackLogsBody}</p>
          </EuiCallOut>
        </>
      )}
      <EuiSpacer size="m" />

      {logsLoading ? (
        <EuiFlexGroup justifyContent="center" alignItems="center" style={{ minHeight: '200px' }}>
          <EuiFlexItem grow={false}>
            <EuiLoadingSpinner size="l" />
          </EuiFlexItem>
        </EuiFlexGroup>
      ) : !correlatedLogDatasets || correlatedLogDatasets.length === 0 ? (
        <EuiEmptyPrompt
          iconType="search"
          title={<h3>{i18nTexts.noCorrelatedLogs}</h3>}
          body={<p>{i18nTexts.noCorrelatedLogsBody}</p>}
          actions={
            traceDatasetId && (
              <EuiButton
                fill
                onClick={() => navigateToDatasetCorrelations(traceDatasetId)}
                iconType="gear"
              >
                {i18nTexts.setupCorrelations}
              </EuiButton>
            )
          }
        />
      ) : (
        <>
          {logResults.map((result, index) => (
            <React.Fragment key={result.datasetId}>
              {index > 0 && <EuiSpacer size="m" />}
              <EuiAccordion
                id={`log-dataset-${result.datasetId}`}
                forceState={openAccordions[result.datasetId] ? 'open' : 'closed'}
                onToggle={() => toggleAccordion(result.datasetId)}
                buttonContent={
                  <EuiText size="s">
                    <strong>
                      {i18nTexts.dataset}: {result.displayName}
                    </strong>
                  </EuiText>
                }
                extraAction={
                  <EuiButtonEmpty
                    size="s"
                    iconType="popout"
                    iconSide="right"
                    disabled={!result.loading && result.logs.length === 0}
                    onClick={() =>
                      navigateToExploreLogs(
                        result.datasetId,
                        result.title,
                        serviceName,
                        result.serviceNameField,
                        timeRange,
                        result.dataSourceId,
                        result.dataSourceTitle,
                        hasFilters ? extractedTraceIds : undefined, // Pass traceIds only when filtered
                        hasFilters ? result.traceIdField : undefined, // Pass traceIdField
                        !result.loading && !result.error && !result.filterFallback
                          ? logLevelWhere
                          : '' // Carry the log-level filter once this dataset loaded cleanly
                      )
                    }
                  >
                    {i18nTexts.exploreLogs}
                  </EuiButtonEmpty>
                }
              >
                <EuiSpacer size="s" />
                {result.loading ? (
                  <EuiFlexGroup justifyContent="center">
                    <EuiFlexItem grow={false}>
                      <EuiLoadingSpinner size="m" />
                    </EuiFlexItem>
                  </EuiFlexGroup>
                ) : result.error ? (
                  <EuiText color="danger" size="s">
                    {i18nTexts.errorPrefix}: {result.error.message}
                  </EuiText>
                ) : (
                  (() => {
                    // Sort logs for display. The level filter is applied server-side (see
                    // logLevelWhere), so result.logs already contains only matching rows —
                    // except on the fallback path (OpenSearch < 3.1), where this dataset was
                    // fetched wider and must be filtered client-side by level here.
                    const filteredLogs = result.logs
                      .filter((log) => {
                        if (!result.filterFallback || logLevelFilter === 'all') return true;
                        return normalizeLogLevel(log.level, log.severityNumber) === logLevelFilter;
                      })
                      .sort((a, b) => {
                        const aValue = a[logSortField];
                        const bValue = b[logSortField];
                        if (aValue < bValue) return logSortDirection === 'asc' ? -1 : 1;
                        if (aValue > bValue) return logSortDirection === 'asc' ? 1 : -1;
                        return 0;
                      });

                    return filteredLogs.length === 0 ? (
                      <EuiText color="subdued" size="s">
                        {i18nTexts.noLogs}
                      </EuiText>
                    ) : (
                      <EuiBasicTable
                        items={filteredLogs}
                        columns={logColumns}
                        itemId="_id"
                        itemIdToExpandedRowMap={expandedLogRows}
                        isExpandable={true}
                        sorting={{
                          sort: {
                            field: logSortField,
                            direction: logSortDirection,
                          },
                        }}
                        onChange={({ sort }) => {
                          if (sort) {
                            setLogSortField(sort.field as keyof LogData);
                            setLogSortDirection(sort.direction);
                          }
                        }}
                      />
                    );
                  })()
                )}
              </EuiAccordion>
            </React.Fragment>
          ))}
        </>
      )}
    </>
  );

  // Attributes tab content
  const attributesTabContent = (
    <>
      <EuiText size="xs" color="subdued">
        {i18nTexts.attributesDescription}
      </EuiText>
      <EuiSpacer size="m" />

      {attributesLoading ? (
        <EuiFlexGroup justifyContent="center" alignItems="center" style={{ minHeight: '200px' }}>
          <EuiFlexItem grow={false}>
            <EuiLoadingSpinner size="l" />
          </EuiFlexItem>
        </EuiFlexGroup>
      ) : attributesError ? (
        <EuiEmptyPrompt
          iconType="alert"
          title={<h3>{i18nTexts.errorPrefix}</h3>}
          body={<p>{attributesError.message}</p>}
        />
      ) : Object.keys(serviceAttributes).length === 0 ? (
        <EuiEmptyPrompt iconType="search" title={<h3>{i18nTexts.noAttributes}</h3>} />
      ) : (
        <>
          {/* Environment */}
          <EuiDescriptionList>
            <EuiDescriptionListTitle>{i18nTexts.environment}</EuiDescriptionListTitle>
            <EuiDescriptionListDescription>
              <EuiBadge color="hollow">{getEnvironmentLabel(environment)}</EuiBadge>
            </EuiDescriptionListDescription>
          </EuiDescriptionList>

          <EuiSpacer size="m" />

          {/* Attributes */}
          <EuiText size="s">
            <strong>{i18nTexts.attributes}</strong>
          </EuiText>
          <EuiSpacer size="s" />
          <EuiDescriptionList compressed>
            {Object.entries(serviceAttributes).map(([key, value]) => (
              <React.Fragment key={key}>
                <EuiDescriptionListTitle>{key}</EuiDescriptionListTitle>
                <EuiDescriptionListDescription>{value}</EuiDescriptionListDescription>
              </React.Fragment>
            ))}
          </EuiDescriptionList>
        </>
      )}
    </>
  );

  // Build filter badge text for display
  const filterBadgeText = useMemo(() => {
    if (operationFilter) {
      return `${i18nTexts.filterBadgeOperation}: ${operationFilter}`;
    }
    return null;
  }, [operationFilter]);

  // Correlated dashboards tab (optional, experimental). Renders the configured
  // dashboards in a sortable/paginated/searchable table (name links out in a
  // new tab, time-scoped) or an empty prompt + CTA.
  const dashboardsTabContent = useMemo(() => {
    // While the APM config is still loading on first mount, show a spinner
    // rather than flashing the "no dashboards" empty state for services that
    // actually have dashboards configured.
    if (configLoading && !config) {
      return (
        <EuiFlexGroup justifyContent="center" alignItems="center" style={{ minHeight: 120 }}>
          <EuiFlexItem grow={false}>
            <EuiLoadingSpinner size="l" />
          </EuiFlexItem>
        </EuiFlexGroup>
      );
    }

    const dashboards = config?.correlatedDashboards ?? [];
    if (dashboards.length === 0) {
      return (
        <EuiEmptyPrompt
          iconType="dashboardApp"
          title={<h3>{i18nTexts.dashboardsEmptyTitle}</h3>}
          titleSize="s"
          body={<p>{i18nTexts.dashboardsEmptyBody}</p>}
          actions={
            <EuiButton fill iconType="plusInCircle" onClick={() => openApmSettings(true)}>
              {i18nTexts.dashboardsEmptyCta}
            </EuiButton>
          }
        />
      );
    }

    const dashboardColumns: Array<EuiTableFieldDataColumnType<ResolvedCorrelatedDashboard>> = [
      {
        field: 'title',
        name: i18nTexts.dashboardsColName,
        sortable: true,
        truncateText: true,
        render: (title: string, d: ResolvedCorrelatedDashboard) =>
          d.missing ? (
            <EuiText size="s" color="subdued">
              {i18nTexts.dashboardUnavailable(title)}
            </EuiText>
          ) : (
            <EuiLink
              data-test-subj={`apmCorrelatedDashboardLink-${d.dashboardId}`}
              onClick={() => openCorrelatedDashboard(d.dashboardId, timeRange)}
            >
              {title}
            </EuiLink>
          ),
      },
      {
        field: 'description',
        name: i18nTexts.dashboardsColDescription,
        truncateText: true,
        render: (description?: string) =>
          description || (
            <EuiText size="s" color="subdued">
              —
            </EuiText>
          ),
      },
      {
        field: 'updatedAt',
        name: i18nTexts.dashboardsColLastModified,
        sortable: true,
        render: (updatedAt?: string) =>
          updatedAt ? formatDisplayTimestamp(updatedAt, uiSettingsService) : '—',
      },
    ];

    return (
      <>
        <EuiText size="xs" color="subdued">
          {i18nTexts.dashboardsTableCaption}
        </EuiText>
        <EuiSpacer size="s" />
        <EuiInMemoryTable<ResolvedCorrelatedDashboard>
          items={dashboards}
          itemId="dashboardId"
          columns={dashboardColumns}
          tableLayout="auto"
          allowNeutralSort={false}
          sorting={{ sort: { field: 'title', direction: 'asc' } }}
          pagination={{ initialPageSize: 10, pageSizeOptions: [10, 25, 50] }}
          search={{
            box: {
              incremental: true,
              compressed: true,
              placeholder: i18nTexts.dashboardsSearchPlaceholder,
            },
          }}
        />
      </>
    );
  }, [config, configLoading, timeRange]);

  // Build tabs - conditionally include Attributes tab based on filters.
  // Not memoized: the tab-content values it depends on (spans/logs/attributes)
  // are recomputed each render, so a useMemo here would never hit its cache.
  // The spans and logs tabs each run their own PPL queries, so the line follows the open tab.
  const tabWarnings =
    selectedTabId === 'spans'
      ? spansWarnings
      : selectedTabId === 'logs'
        ? logResults.flatMap((result) => result.warnings ?? [])
        : [];

  const tabs: EuiTabbedContentTab[] = ((): EuiTabbedContentTab[] => {
    const tabList: EuiTabbedContentTab[] = [];

    // Only include Attributes tab when no filters are set (service-level view)
    if (!hasFilters) {
      tabList.push({
        id: 'attributes',
        name: (
          <EuiFlexGroup gutterSize="s" alignItems="center" responsive={false}>
            <EuiFlexItem grow={false}>
              <EuiIcon
                type="navServices"
                color={selectedTabId === 'attributes' ? 'primary' : 'inherit'}
              />
            </EuiFlexItem>
            <EuiFlexItem grow={false}>{i18nTexts.tabAttributes}</EuiFlexItem>
          </EuiFlexGroup>
        ),
        content: (
          <>
            <EuiSpacer size="m" />
            {attributesTabContent}
          </>
        ),
      });
    }

    // Always include Spans tab
    tabList.push({
      id: 'spans',
      name: (
        <EuiFlexGroup gutterSize="s" alignItems="center" responsive={false}>
          <EuiFlexItem grow={false}>
            <EuiIcon type="apmTrace" color={selectedTabId === 'spans' ? 'primary' : 'inherit'} />
          </EuiFlexItem>
          <EuiFlexItem grow={false}>{i18nTexts.tabSpans}</EuiFlexItem>
        </EuiFlexGroup>
      ),
      content: (
        <>
          <EuiSpacer size="m" />
          {spansTabContent}
        </>
      ),
    });

    // Always include Logs tab
    tabList.push({
      id: 'logs',
      name: (
        <EuiFlexGroup gutterSize="s" alignItems="center" responsive={false}>
          <EuiFlexItem grow={false}>
            <EuiIcon type="discoverApp" color={selectedTabId === 'logs' ? 'primary' : 'inherit'} />
          </EuiFlexItem>
          <EuiFlexItem grow={false}>{i18nTexts.tabLogs}</EuiFlexItem>
        </EuiFlexGroup>
      ),
      content: (
        <>
          <EuiSpacer size="m" />
          {logsTabContent}
        </>
      ),
    });

    // Correlated dashboards (optional, experimental) — service-level, so shown
    // only when no operation filter is set (same as Attributes).
    if (!hasFilters) {
      tabList.push({
        id: 'dashboards',
        name: (
          <EuiFlexGroup gutterSize="s" alignItems="center" responsive={false}>
            <EuiFlexItem grow={false}>
              <EuiIcon
                type="dashboardApp"
                color={selectedTabId === 'dashboards' ? 'primary' : 'inherit'}
              />
            </EuiFlexItem>
            <EuiFlexItem grow={false}>{i18nTexts.tabDashboards}</EuiFlexItem>
          </EuiFlexGroup>
        ),
        content: (
          <>
            <EuiSpacer size="m" />
            {dashboardsTabContent}
          </>
        ),
      });
    }

    return tabList;
  })();

  const initialSelectedTab = tabs.find((tab) => tab.id === initialTab) || tabs[0];

  return (
    <EuiFlyout onClose={onClose} size="l" ownFocus>
      <EuiFlyoutHeader hasBorder={false}>
        <EuiFlexGroup alignItems="center" gutterSize="s" responsive={false}>
          <EuiFlexItem grow={false}>
            <LanguageIcon language={language} size="l" />
          </EuiFlexItem>
          <EuiFlexItem grow={false}>
            <EuiTitle size="m">
              <h2>{serviceName}</h2>
            </EuiTitle>
          </EuiFlexItem>
          <EuiFlexItem grow={false}>
            <EuiBadge color="hollow">{getEnvironmentLabel(environment)}</EuiBadge>
          </EuiFlexItem>
        </EuiFlexGroup>
        {/* Filter badge - shown only when operation or dependency filters are active */}
        {filterBadgeText && (
          <>
            <EuiSpacer size="s" />
            <EuiBadge color="primary" iconType="filter">
              {filterBadgeText}
            </EuiBadge>
          </>
        )}
      </EuiFlyoutHeader>
      <EuiFlyoutBody>
        <QueryWarningsCallout
          warnings={tabWarnings}
          dismissScope={correlationsScope(selectedTabId)}
        />
        <EuiTabbedContent
          tabs={tabs}
          initialSelectedTab={initialSelectedTab}
          onTabClick={(tab) => setSelectedTabId(tab.id)}
        />
      </EuiFlyoutBody>
    </EuiFlyout>
  );
};
