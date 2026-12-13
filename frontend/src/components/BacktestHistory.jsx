import { useState, useEffect, useMemo, useCallback } from 'react';
import { AutoComplete, Table, Button, Tag, Space, Popconfirm, Tooltip, Modal, Descriptions, Select, Upload } from 'antd';
import { Panel } from '../design/components';
import {
    HistoryOutlined,
    FilePdfOutlined,
    DownloadOutlined,
    DeleteOutlined,
    ReloadOutlined,
    EyeOutlined,
    SearchOutlined,
    ClearOutlined,
} from '@ant-design/icons';
import {
    getBacktestHistory,
    getBacktestHistoryStats,
    getBacktestRecord,
    replayBacktestRecord,
    deleteBacktestRecord,
    downloadBacktestReport,
} from '../services/api';
import { formatCurrency, formatPercentage, getValueColor } from '../utils/formatting';
import { exportToJSON } from '../utils/export';
import { BACKTEST_SAMPLE_SOURCE, formatBacktestSource, getBacktestCoverageRows, normalizeBacktestResult } from '../utils/backtest';
import { getApiErrorMessage, useSafeMessageApi } from '../utils/messageApi';
import { getStrategyName, getStrategyParameterLabel, STRATEGY_NAMES } from '../constants/strategies';
import { useAppUrlState } from '../hooks/useAppUrlState';
import { replaceAppUrl } from '../utils/appUrlState';
import { navigateToAppUrl } from '../utils/researchContext';
import PerformanceChart from './PerformanceChart';
import {
    Bar,
    BarChart,
    CartesianGrid,
    Cell,
    Line,
    LineChart,
    ResponsiveContainer,
    Tooltip as RechartsTooltip,
    XAxis,
    YAxis,
} from 'recharts';

const HISTORY_SYMBOL_QUERY_KEY = 'history_symbol';
const HISTORY_STRATEGY_QUERY_KEY = 'history_strategy';
const HISTORY_RECORD_TYPE_QUERY_KEY = 'history_record_type';
const RECORD_TYPE_META = {
    backtest: { label: '单次回测', color: 'blue' },
    batch_backtest: { label: '批量回测', color: 'purple' },
    walk_forward: { label: '滚动前瞻', color: 'gold' },
};
const DETAIL_METRIC_KEYS = [
    'avg_win',
    'avg_loss',
    'total_profit',
    'total_loss',
    'loss_rate',
    'avg_holding_days',
    'total_completed_trades',
    'has_open_position',
];
const CHART_POSITIVE = '#22c55e';
const CHART_NEGATIVE = '#ef4444';
const CHART_NEUTRAL = '#0ea5e9';
const COMPARISON_FIELDS = [
    { key: 'type', label: '记录类型', display: (record) => getRecordTypeMeta(record.record_type || 'backtest').label },
    { key: 'symbol', label: '标的', display: (record) => record.symbol || '-' },
    { key: 'strategy', label: '策略', display: (record) => getRecordStrategyLabel(record) },
    { key: 'period', label: '请求区间', display: ({ start_date, end_date }) => `${start_date || '-'} ~ ${end_date || '-'}` },
    { key: 'version', label: '策略版本', display: (record) => record.strategy_version || '-' },
    { key: 'total_return', label: '收益率', display: (record) => formatPercentage(record.metrics.total_return) },
    { key: 'annualized_return', label: '年化收益率', display: (record) => formatPercentage(record.metrics.annualized_return) },
    { key: 'max_drawdown', label: '最大回撤', display: (record) => formatPercentage(record.metrics.max_drawdown) },
    { key: 'sharpe_ratio', label: '夏普比率', display: (record) => (
        Number.isFinite(record.metrics.sharpe_ratio) ? record.metrics.sharpe_ratio.toFixed(2) : '-'
    ) },
];

const getRecordTypeMeta = (recordType) => RECORD_TYPE_META[recordType] || { label: recordType || '实验记录', color: 'default' };

const getRecordStrategyLabel = (record) => {
    if (!record) {
        return '-';
    }
    if (record.record_type === 'batch_backtest') {
        return record.title || getStrategyName(record.strategy);
    }
    if (record.record_type === 'walk_forward') {
        return `${getStrategyName(record.strategy)} · 滚动前瞻`;
    }
    return getStrategyName(record.strategy);
};

const readHistoryFiltersFromSearch = (search = window.location.search) => {
    const params = new URLSearchParams(search);
    return {
        symbol: params.get(HISTORY_SYMBOL_QUERY_KEY) || '',
        strategy: params.get(HISTORY_STRATEGY_QUERY_KEY) || '',
        recordType: params.get(HISTORY_RECORD_TYPE_QUERY_KEY) || '',
    };
};

const areHistoryFiltersEqual = (left, right) => (
    (left?.symbol || '') === (right?.symbol || '')
    && (left?.strategy || '') === (right?.strategy || '')
    && (left?.recordType || '') === (right?.recordType || '')
);

const normalizeHistoryRecord = (record) => {
    if (record.record_type && record.record_type !== 'backtest') {
        return record;
    }
    const result = normalizeBacktestResult(record.result || { ...record.metrics, metrics: record.metrics });
    return { ...record, result, metrics: result.metrics };
};

const hasDetailedMetrics = (record) => {
    if (!record) {
        return false;
    }

    const normalized = normalizeBacktestResult(
        record.result || { ...record.metrics, metrics: record.metrics }
    );

    return DETAIL_METRIC_KEYS.every((key) => normalized.metrics?.[key] !== undefined);
};

const needsRecordDetails = (record) => {
    if (!record) {
        return true;
    }
    if (typeof record.summary_only === 'boolean') {
        return record.summary_only;
    }

    const recordType = record.record_type || 'backtest';
    if (recordType === 'batch_backtest') {
        return !((record.result?.ranked_results?.length || 0) + (record.result?.results?.length || 0));
    }
    if (recordType === 'walk_forward') {
        return !(record.result?.window_results?.length);
    }

    const result = record.result || {};
    const hasBacktestArtifacts = (
        Object.prototype.hasOwnProperty.call(result, 'portfolio_history')
        || Object.prototype.hasOwnProperty.call(result, 'portfolio')
        || Object.prototype.hasOwnProperty.call(result, 'trades')
    );
    return !hasDetailedMetrics(record) || !hasBacktestArtifacts;
};

const BacktestHistory = ({ highlightRecordId = '' }) => {
    const message = useSafeMessageApi();
    const locationState = useAppUrlState();
    const locationFilters = useMemo(
        () => readHistoryFiltersFromSearch(locationState.search),
        [locationState.search],
    );
    const [history, setHistory] = useState([]);
    const [historyStats, setHistoryStats] = useState(null);
    const [refreshVersion, setRefreshVersion] = useState(0);
    const [loading, setLoading] = useState(false);
    const [detailLoading, setDetailLoading] = useState(false);
    const [downloadingId, setDownloadingId] = useState(null);
    const [detailVisible, setDetailVisible] = useState(false);
    const [selectedRecord, setSelectedRecord] = useState(null);
    const [replay, setReplay] = useState(null);
    const [replayingId, setReplayingId] = useState(null);
    const [comparisonRecords, setComparisonRecords] = useState([]);
    const [comparisonOpen, setComparisonOpen] = useState(false);
    const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
    const [pagination, setPagination] = useState({
        current: 1,
        pageSize: 10,
        total: 0,
    });
    const currentPage = pagination.current;
    const pageSize = pagination.pageSize;
    const [filters, setFilters] = useState(() => ({ ...locationFilters }));
    const [filterInputs, setFilterInputs] = useState(() => ({ ...locationFilters }));

    const updateHistoryFilterQuery = useCallback((nextFilters, { replace = false } = {}) => {
        const params = new URLSearchParams(locationState.search);
        if (nextFilters.symbol) {
            params.set(HISTORY_SYMBOL_QUERY_KEY, nextFilters.symbol);
        } else {
            params.delete(HISTORY_SYMBOL_QUERY_KEY);
        }
        if (nextFilters.strategy) {
            params.set(HISTORY_STRATEGY_QUERY_KEY, nextFilters.strategy);
        } else {
            params.delete(HISTORY_STRATEGY_QUERY_KEY);
        }
        if (nextFilters.recordType) {
            params.set(HISTORY_RECORD_TYPE_QUERY_KEY, nextFilters.recordType);
        } else {
            params.delete(HISTORY_RECORD_TYPE_QUERY_KEY);
        }
        const query = params.toString();
        const nextUrl = `${locationState.pathname}${query ? `?${query}` : ''}${locationState.hash || ''}`;
        if (replace) {
            replaceAppUrl(nextUrl);
            return;
        }
        navigateToAppUrl(nextUrl);
    }, [locationState.hash, locationState.pathname, locationState.search]);

    const refreshHistory = () => setRefreshVersion((current) => current + 1);

    const clearHighlightQuery = useCallback(() => {
        const params = new URLSearchParams(locationState.search);
        if (!params.get('record')) {
            return;
        }
        params.delete('record');
        const query = params.toString();
        replaceAppUrl(`${locationState.pathname}${query ? `?${query}` : ''}${locationState.hash || ''}`);
    }, [locationState.hash, locationState.pathname, locationState.search]);

    const fetchRecordDetails = useCallback(async (recordId) => {
        if (!recordId) {
            return null;
        }

        setDetailLoading(true);
        try {
            const response = await getBacktestRecord(recordId);
            if (response?.success && response.data) {
                return normalizeHistoryRecord({ ...response.data, summary_only: false });
            }
            throw new Error(response?.error || '获取详情失败');
        } catch (error) {
            console.error('Failed to fetch backtest record:', error);
            message.error(`回测详情加载失败：${getApiErrorMessage(error, '无法读取记录')}。请重试。`);
            return null;
        } finally {
            setDetailLoading(false);
        }
    }, [message]);

    useEffect(() => {
        const controller = new AbortController();
        const { signal } = controller;
        const fetchHistory = async () => {
            setLoading(true);
            try {
                const queryFilters = {
                    symbol: filters.symbol || undefined,
                    strategy: filters.strategy || undefined,
                    recordType: filters.recordType || undefined,
                };
            const offset = (currentPage - 1) * pageSize;
                const [historyResponse, statsResponse] = await Promise.all([
                    getBacktestHistory(pageSize, queryFilters, offset, { summaryOnly: true, signal }),
                    getBacktestHistoryStats(queryFilters, { signal }).catch(() => null),
                ]);
                if (signal.aborted) return;

                if (historyResponse?.success) {
                    setHistory(historyResponse.data);
                    setLastUpdatedAt(new Date());
                }
                const stats = statsResponse?.success ? statsResponse.data : null;
                setHistoryStats(stats);
                setPagination((current) => ({
                    ...current,
                    total: stats?.total_records ?? historyResponse?.total ?? current.total,
                }));
            } catch (error) {
                if (signal.aborted) return;
                console.error('Failed to fetch history:', error);
                message.error('无法获取回测历史');
            } finally {
                if (!signal.aborted) setLoading(false);
            }
        };
        fetchHistory();
        return () => controller.abort();
    }, [currentPage, filters.recordType, filters.strategy, filters.symbol, message, pageSize, refreshVersion]);

    useEffect(() => {
        setFilters((current) => (
            areHistoryFiltersEqual(current, locationFilters) ? current : { ...locationFilters }
        ));
        setFilterInputs((current) => (
            areHistoryFiltersEqual(current, locationFilters) ? current : { ...locationFilters }
        ));
        setPagination((current) => (
            current.current === 1 ? current : { ...current, current: 1 }
        ));
    }, [locationFilters]);

    const normalizedHistory = useMemo(() => history.map(normalizeHistoryRecord), [history]);

    useEffect(() => {
        const openHighlightedRecord = async () => {
            if (!highlightRecordId) {
                return;
            }
            const existing = normalizedHistory.find((record) => record.id === highlightRecordId);
            const record = existing && !needsRecordDetails(existing)
                ? existing
                : await fetchRecordDetails(highlightRecordId);
            if (record) {
                setSelectedRecord(record);
                setDetailVisible(true);
                clearHighlightQuery();
            }
        };

        openHighlightedRecord();
    }, [clearHighlightQuery, fetchRecordDetails, highlightRecordId, normalizedHistory]);

    const summaryItems = useMemo(() => {
        const totalRecords = historyStats?.total_records ?? normalizedHistory.length;
        const averageReturn = !loading && filters.recordType && historyStats?.research_records !== 0
            ? historyStats?.avg_return : null;
        const uniqueStrategies = historyStats?.strategy_count;
        const mostRecent = historyStats?.latest_record_at || normalizedHistory[0]?.timestamp;

        return [
            { label: '历史记录', value: `${totalRecords} 条` },
            { label: '离线合成样本', value: historyStats ? `${historyStats.sample_records ?? 0} 条` : '—' },
            ...(filters.recordType ? [{
                label: '该类型记录的平均收益',
                value: averageReturn == null ? '—' : formatPercentage(averageReturn),
            }] : []),
            { label: '研究策略覆盖', value: uniqueStrategies == null ? '—' : `${uniqueStrategies} 种` },
            {
                label: '最近更新',
                value: mostRecent
                    ? new Date(mostRecent).toLocaleString()
                    : (lastUpdatedAt ? lastUpdatedAt.toLocaleString() : '尚未加载'),
            },
        ];
    }, [filters.recordType, historyStats, lastUpdatedAt, loading, normalizedHistory]);

    const handleDelete = async (id) => {
        try {
            const response = await deleteBacktestRecord(id);
            if (response && response.success) {
                message.success('记录已删除');
                setComparisonRecords((records) => records.filter((record) => record.id !== id));
                if (normalizedHistory.length === 1 && currentPage > 1) {
                    setPagination((current) => ({
                        ...current,
                        current: current.current - 1,
                        total: Math.max(current.total - 1, 0),
                    }));
                } else {
                    setPagination((current) => ({
                        ...current,
                        total: Math.max(current.total - 1, 0),
                    }));
                    refreshHistory();
                }
            }
        } catch (error) {
            console.error('Delete failed:', error);
            message.error('删除失败');
        }
    };

    const handleSearch = () => {
        const nextFilters = {
            symbol: filterInputs.symbol.trim().toUpperCase(),
            strategy: filterInputs.strategy,
            recordType: filterInputs.recordType,
        };
        setFilters(nextFilters);
        setPagination((current) => ({ ...current, current: 1 }));
        updateHistoryFilterQuery(nextFilters);
    };

    const handleResetFilters = () => {
        const nextFilters = { symbol: '', strategy: '', recordType: '' };
        setFilterInputs(nextFilters);
        setFilters(nextFilters);
        setPagination((current) => ({ ...current, current: 1 }));
        updateHistoryFilterQuery(nextFilters);
    };

    const handleTableChange = (nextPagination) => {
        setPagination((current) => ({
            ...current,
            current: nextPagination.current || current.current,
            pageSize: nextPagination.pageSize || current.pageSize,
        }));
    };

    const handleViewDetails = async (record) => {
        const detailedRecord = !needsRecordDetails(record)
            ? record
            : await fetchRecordDetails(record.id);
        if (!detailedRecord) {
            return;
        }
        setSelectedRecord(detailedRecord);
        setDetailVisible(true);
    };

    const handleReplay = async (recordId, snapshot) => {
        setReplayingId(recordId);
        setReplay(null);
        try {
            const response = await replayBacktestRecord(recordId, snapshot);
            if (response?.success && response.data) {
                setReplay({ id: recordId, data: response.data });
            } else {
                message.error(response?.error || '复跑失败');
            }
        } catch (error) {
            message.error(error.userMessage || error.message || '复跑失败');
        } finally {
            setReplayingId(null);
        }
    };

    const replaySnapshotFile = async (recordId, file) => {
        try {
            if (file.size > 20 * 1024 * 1024) {
                throw new Error('快照文件不能超过 20 MB');
            }
            const snapshot = JSON.parse(await file.text());
            if (!snapshot || snapshot.version !== 1) {
                throw new Error('不支持的行情快照文件');
            }
            await handleReplay(recordId, snapshot);
        } catch (error) {
            message.error(error.message || '无法读取行情快照');
        }
        return Upload.LIST_IGNORE;
    };

    const handleDownloadReport = async (record) => {
        setDownloadingId(record.id);
        try {
            const detailedRecord = !needsRecordDetails(record)
                ? record
                : await fetchRecordDetails(record.id);
            if (!detailedRecord) {
                return;
            }

            const reportData = {
                symbol: detailedRecord.symbol,
                strategy: detailedRecord.strategy,
                parameters: detailedRecord.parameters,
                backtest_result: normalizeBacktestResult(
                    detailedRecord.result || { ...detailedRecord.metrics, metrics: detailedRecord.metrics }
                ),
                start_date: detailedRecord.start_date,
                end_date: detailedRecord.end_date,
            };

            const response = await downloadBacktestReport(reportData);

            if (response?.blob?.size && response.contentType?.split(';')[0] === 'application/pdf') {
                const link = document.createElement('a');
                const objectUrl = URL.createObjectURL(response.blob);
                link.href = objectUrl;
                link.download = response.filename || `report_${detailedRecord.symbol}_${detailedRecord.strategy}_${new Date(detailedRecord.timestamp).toISOString().split('T')[0]}.pdf`;
                document.body.appendChild(link);
                link.click();
                document.body.removeChild(link);
                URL.revokeObjectURL(objectUrl);
                message.success('报告已下载');
            } else {
                message.error('PDF 下载失败：服务器未返回有效的 PDF。请重试。');
            }
        } catch (error) {
            console.error('Download report failed:', error);
            const reason = getApiErrorMessage(error, '无法生成报告');
            message.error(`PDF 下载失败：${reason}。请重试。`);
        } finally {
            setDownloadingId(null);
        }
    };

    const handleDownloadExperiment = (record) => {
        const { id, record_type, title, symbol, strategy, timestamp,
            start_date, end_date, parameters, metrics, result } = record;
        exportToJSON({
            id, record_type, title, symbol, strategy, timestamp,
            start_date, end_date, parameters, metrics, result,
        }, `experiment_${id}`);
    };

    const columns = [
        {
            title: '时间',
            dataIndex: 'timestamp',
            key: 'timestamp',
            width: 180,
            render: (text) => {
                if (!text) return '-';
                const date = new Date(text);
                return isNaN(date.getTime()) ? '-' : date.toLocaleString();
            }
        },
        {
            title: '类型',
            dataIndex: 'record_type',
            key: 'record_type',
            width: 110,
            render: (value) => {
                const meta = getRecordTypeMeta(value || 'backtest');
                return <Tag color={meta.color}>{meta.label}</Tag>;
            }
        },
        {
            title: '股票',
            dataIndex: 'symbol',
            key: 'symbol',
            width: 100,
            render: (text) => <Tag color="blue">{text}</Tag>
        },
        {
            title: '行情来源',
            dataIndex: 'data_source',
            key: 'data_source',
            render: (source) => source === BACKTEST_SAMPLE_SOURCE
                ? <Tag color="gold">{formatBacktestSource(source)}</Tag>
                : formatBacktestSource(source),
        },
        {
            title: '策略',
            dataIndex: 'strategy',
            key: 'strategy',
            width: 180,
            render: (_, record) => getRecordStrategyLabel(record)
        },
        {
            title: '收益率',
            dataIndex: ['metrics', 'total_return'],
            key: 'return',
            width: 120,
            render: (val) => {
                // val is decimal, formatPercentage expects decimal
                const formatted = formatPercentage(val);
                return <span style={{ color: getValueColor(val) }}>{formatted}</span>;
            }
        },
        {
            title: '夏普比率',
            dataIndex: ['metrics', 'sharpe_ratio'],
            key: 'sharpe',
            width: 100,
            render: (val) => val?.toFixed(2) || '-'
        },
        {
            title: '操作',
            key: 'action',
            render: (_, record) => (
                <Space size="small">
                    <Tooltip title="查看详情">
                        <Button
                            type="default"
                            shape="circle"
                            icon={<EyeOutlined />}
                            aria-label="查看详情"
                            size="small"
                            onClick={() => handleViewDetails(record)}
                        />
                    </Tooltip>
                    {(record.record_type || 'backtest') === 'backtest' && <Tooltip title="下载PDF报告">
                        <Button
                            type="primary"
                            shape="circle"
                            icon={<FilePdfOutlined />}
                            aria-label="下载 PDF 报告"
                            size="small"
                            onClick={() => handleDownloadReport(record)}
                            loading={downloadingId === record.id}
                        />
                    </Tooltip>}
                    <Popconfirm
                        title="确定删除这条记录吗?"
                        onConfirm={() => handleDelete(record.id)}
                        okText="删除"
                        cancelText="取消"
                    >
                        <Button
                            type="text"
                            danger
                            shape="circle"
                            icon={<DeleteOutlined />}
                            size="small"
                        />
                    </Popconfirm>
                </Space>
            )
        }
    ];

    const strategyOptions = useMemo(() => {
        const preferredStrategies = Object.keys(historyStats?.strategies || {});
        const fallbackStrategies = Object.keys(STRATEGY_NAMES).filter((key) => !['unknown', 'combined'].includes(key));
        const merged = [...new Set([...preferredStrategies, ...fallbackStrategies])];
        return merged.map((value) => ({
            value,
            label: getStrategyName(value),
        }));
    }, [historyStats]);

    const symbolOptions = useMemo(() => {
        const historicalSymbols = Object.keys(historyStats?.symbols || {});
        const currentPageSymbols = normalizedHistory.map((record) => record.symbol).filter(Boolean);
        const currentInput = filterInputs.symbol ? [filterInputs.symbol.toUpperCase()] : [];
        return [...new Set([...historicalSymbols, ...currentPageSymbols, ...currentInput])]
            .filter(Boolean)
            .sort()
            .map((symbol) => ({ value: symbol }));
    }, [filterInputs.symbol, historyStats, normalizedHistory]);

    // Helper to render metrics content
    const renderMetrics = (metrics) => {
        if (!metrics) return null;
        return (
            <Descriptions bordered size="small" column={2}>
                <Descriptions.Item label="总收益率">{formatPercentage(metrics.total_return)}</Descriptions.Item>
                <Descriptions.Item label="年化收益率">{formatPercentage(metrics.annualized_return)}</Descriptions.Item>
                <Descriptions.Item label="夏普比率">{metrics.sharpe_ratio?.toFixed(2)}</Descriptions.Item>
                <Descriptions.Item label="最大回撤">{formatPercentage(metrics.max_drawdown)}</Descriptions.Item>
                <Descriptions.Item label="交易次数">{metrics.total_trades || metrics.num_trades}</Descriptions.Item>
                <Descriptions.Item label="胜率">{formatPercentage(metrics.win_rate)}</Descriptions.Item>
                <Descriptions.Item label="索提诺比率">{metrics.sortino_ratio?.toFixed(2) || '-'}</Descriptions.Item>
                <Descriptions.Item label="波动率">{formatPercentage(metrics.volatility)}</Descriptions.Item>
            </Descriptions>
        );
    };

    const renderDiagnosticMetrics = (metrics) => {
        if (!metrics) return null;
        return (
            <Descriptions bordered size="small" column={2}>
                <Descriptions.Item label="最终价值">{formatCurrency(metrics.final_value || 0)}</Descriptions.Item>
                <Descriptions.Item label="净利润">{formatCurrency(metrics.net_profit || 0)}</Descriptions.Item>
                <Descriptions.Item label="平均盈利">{formatCurrency(metrics.avg_win || 0)}</Descriptions.Item>
                <Descriptions.Item label="平均亏损">{formatCurrency(metrics.avg_loss || 0)}</Descriptions.Item>
                <Descriptions.Item label="累计盈利">{formatCurrency(metrics.total_profit || 0)}</Descriptions.Item>
                <Descriptions.Item label="累计亏损">{formatCurrency(metrics.total_loss || 0)}</Descriptions.Item>
                <Descriptions.Item label="亏损率">{formatPercentage(metrics.loss_rate || 0)}</Descriptions.Item>
                <Descriptions.Item label="平均持仓天数">
                    {metrics.avg_holding_days ? `${Number(metrics.avg_holding_days).toFixed(1)} 天` : '-'}
                </Descriptions.Item>
                <Descriptions.Item label="完成交易">{metrics.total_completed_trades || 0}</Descriptions.Item>
                <Descriptions.Item label="持仓状态">{metrics.has_open_position ? '仍有未平仓' : '已全部平仓'}</Descriptions.Item>
            </Descriptions>
        );
    };

    const renderExperimentSummaryMetrics = (recordType, metrics, parameters = {}) => {
        if (!metrics) return null;

        if (recordType === 'batch_backtest') {
            const totalTasks = Number(metrics.total_tasks || 0);
            const successful = Number(metrics.successful || 0);
            const successRate = totalTasks > 0 ? successful / totalTasks : 0;
            const selectedStrategies = Array.isArray(parameters.strategies) ? parameters.strategies : [];
            return (
                <Descriptions bordered size="small" column={2}>
                    <Descriptions.Item label="平均收益率">{formatPercentage(metrics.average_return ?? metrics.total_return ?? 0)}</Descriptions.Item>
                    <Descriptions.Item label="平均夏普比率">{Number(metrics.average_sharpe ?? metrics.sharpe_ratio ?? 0).toFixed(2)}</Descriptions.Item>
                    <Descriptions.Item label="总任务数">{totalTasks}</Descriptions.Item>
                    <Descriptions.Item label="成功任务">{successful}</Descriptions.Item>
                    <Descriptions.Item label="成功率">{formatPercentage(successRate)}</Descriptions.Item>
                    <Descriptions.Item label="排名指标">{parameters.ranking_metric || metrics.ranking_metric || '-'}</Descriptions.Item>
                    <Descriptions.Item label="保留前 N 名">{parameters.top_n || '-'}</Descriptions.Item>
                    <Descriptions.Item label="参与策略数">{selectedStrategies.length || '-'}</Descriptions.Item>
                </Descriptions>
            );
        }

        if (recordType === 'walk_forward') {
            const totalWindows = Number(metrics.n_windows || 0);
            const positiveWindows = Number(metrics.positive_windows || 0);
            const negativeWindows = Number(metrics.negative_windows || 0);
            const positiveRate = totalWindows > 0 ? positiveWindows / totalWindows : 0;
            return (
                <Descriptions bordered size="small" column={2}>
                    <Descriptions.Item label="滚动窗口数">{totalWindows}</Descriptions.Item>
                    <Descriptions.Item label="正收益窗口">{positiveWindows}</Descriptions.Item>
                    <Descriptions.Item label="负收益窗口">{negativeWindows}</Descriptions.Item>
                    <Descriptions.Item label="正收益占比">{formatPercentage(positiveRate)}</Descriptions.Item>
                    <Descriptions.Item label="平均收益率">{formatPercentage(metrics.total_return || 0)}</Descriptions.Item>
                    <Descriptions.Item label="平均夏普比率">{Number(metrics.sharpe_ratio || 0).toFixed(2)}</Descriptions.Item>
                    <Descriptions.Item label="收益波动">{formatPercentage(metrics.return_std || 0)}</Descriptions.Item>
                    <Descriptions.Item label="训练 / 测试 / 步长">{`${metrics.train_period || parameters.train_period || '-'} / ${metrics.test_period || parameters.test_period || '-'} / ${metrics.step_size || parameters.step_size || '-'}`}</Descriptions.Item>
                </Descriptions>
            );
        }

        return null;
    };

    const detailTrades = selectedRecord?.result?.trades || [];
    const detailPortfolioHistory = selectedRecord?.result?.portfolio_history
        || selectedRecord?.result?.portfolio
        || [];
    const detailBatchResults = selectedRecord?.result?.ranked_results?.length
        ? selectedRecord?.result?.ranked_results
        : selectedRecord?.result?.results || [];
    const detailWalkWindows = selectedRecord?.result?.window_results || [];
    const selectedRecordType = selectedRecord?.record_type || 'backtest';
    const detailCoverageRows = getBacktestCoverageRows(selectedRecord?.result);
    const batchChartData = detailBatchResults.map((record) => ({
        key: record.task_id,
        label: getStrategyName(record.strategy),
        totalReturn: Number(record.metrics?.total_return || 0),
        sharpe: Number(record.metrics?.sharpe_ratio || 0),
    }));
    const walkChartData = detailWalkWindows.map((record) => ({
        key: `${record.window_id}-${record.test_start}`,
        label: `窗口 ${Number(record.window_id || 0) + 1}`,
        totalReturn: Number(record.metrics?.total_return || 0),
        drawdown: Math.abs(Number(record.metrics?.max_drawdown || 0)),
        range: `${record.test_start} ~ ${record.test_end}`,
    }));
    const tradeColumns = [
        {
            title: '日期',
            dataIndex: 'date',
            key: 'date',
            render: (value) => {
                if (!value) return '-';
                const date = new Date(value);
                return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleDateString();
            },
        },
        {
            title: '类型',
            dataIndex: 'type',
            key: 'type',
            render: (value) => (
                <Tag color={String(value).toUpperCase() === 'BUY' ? 'green' : 'red'}>
                    {String(value).toUpperCase() === 'BUY' ? '买入' : '卖出'}
                </Tag>
            ),
        },
        {
            title: '价格',
            dataIndex: 'price',
            key: 'price',
            render: (value) => formatCurrency(value || 0),
        },
        {
            title: '数量',
            dataIndex: 'quantity',
            key: 'quantity',
        },
        {
            title: '金额',
            dataIndex: 'value',
            key: 'value',
            render: (value) => formatCurrency(value || 0),
        },
        {
            title: '盈亏',
            dataIndex: 'pnl',
            key: 'pnl',
            render: (value) => (
                <span style={{ color: getValueColor(value || 0) }}>
                    {value === undefined || value === null ? '-' : formatCurrency(value)}
                </span>
            ),
        },
    ];

    const batchResultColumns = [
        {
            title: '任务',
            dataIndex: 'task_id',
            key: 'task_id',
        },
        {
            title: '策略',
            dataIndex: 'strategy',
            key: 'strategy',
            render: (value) => getStrategyName(value),
        },
        {
            title: '总收益率',
            key: 'total_return',
            render: (_, record) => formatPercentage(record.metrics?.total_return || 0),
        },
        {
            title: '夏普比率',
            key: 'sharpe_ratio',
            render: (_, record) => Number(record.metrics?.sharpe_ratio || 0).toFixed(2),
        },
        {
            title: '状态',
            key: 'success',
            render: (_, record) => record.success === false ? <Tag color="error">失败</Tag> : <Tag color="success">成功</Tag>,
        },
    ];

    const walkWindowColumns = [
        {
            title: '窗口',
            dataIndex: 'window_id',
            key: 'window_id',
            render: (value) => `窗口 ${Number(value || 0) + 1}`,
        },
        {
            title: '测试区间',
            key: 'range',
            render: (_, record) => `${record.test_start} ~ ${record.test_end}`,
        },
        {
            title: '总收益率',
            key: 'total_return',
            render: (_, record) => formatPercentage(record.metrics?.total_return || 0),
        },
        {
            title: '夏普比率',
            key: 'sharpe_ratio',
            render: (_, record) => Number(record.metrics?.sharpe_ratio || 0).toFixed(2),
        },
        {
            title: '最大回撤',
            key: 'max_drawdown',
            render: (_, record) => formatPercentage(record.metrics?.max_drawdown || 0),
        },
    ];

    const renderBatchHistoryTooltip = ({ active, payload }) => {
        if (!active || !payload?.length) {
            return null;
        }
        const point = payload[0]?.payload;
        if (!point) {
            return null;
        }

        return (
            <div className="chart-tooltip">
                <div style={{ fontWeight: 700, marginBottom: 6 }}>{point.label}</div>
                <div>总收益率 {formatPercentage(point.totalReturn)}</div>
                <div>夏普比率 {Number(point.sharpe || 0).toFixed(2)}</div>
            </div>
        );
    };

    const renderWalkHistoryTooltip = ({ active, payload }) => {
        if (!active || !payload?.length) {
            return null;
        }
        const point = payload[0]?.payload;
        if (!point) {
            return null;
        }

        return (
            <div className="chart-tooltip">
                <div style={{ fontWeight: 700, marginBottom: 6 }}>{point.label}</div>
                <div style={{ color: 'var(--text-muted)', marginBottom: 4 }}>{point.range}</div>
                <div>窗口收益 {formatPercentage(point.totalReturn)}</div>
                <div>最大回撤绝对值 {formatPercentage(point.drawdown)}</div>
            </div>
        );
    };

    return (
        <div className="workspace-tab-view">
            <div className="workspace-section workspace-section--accent">
                <div className="workspace-section__header">
                    <div>
                        <div className="workspace-section__title">历史记录与复盘</div>
                        <div className="workspace-section__description">可复跑单次回测、下载 PDF，或从详情导出高级实验 JSON。离线合成样本单独计数，不计入研究收益和策略覆盖。</div>
                    </div>
                    <Button
                        icon={<ReloadOutlined />}
                        onClick={refreshHistory}
                        loading={loading || detailLoading}
                        size="small"
                    >
                        刷新记录
                    </Button>
                </div>
                <div className="summary-strip summary-strip--compact">
                    {summaryItems.map((item) => (
                        <div key={item.label} className="summary-strip__item">
                            <span className="summary-strip__label">{item.label}</span>
                            <span className="summary-strip__value">{item.value}</span>
                        </div>
                    ))}
                </div>
            </div>

            <Panel
                className="workspace-panel"
                title={
                    <div className="workspace-title">
                        <div className="workspace-title__icon">
                            <HistoryOutlined />
                        </div>
                        <div>
                            <div className="workspace-title__text">回测历史</div>
                            <div className="workspace-title__hint">查看列表、打开详情、删除记录或生成报告。</div>
                        </div>
                    </div>
                }
                actions={
                    <Space wrap className="workspace-toolbar">
                        <Tag color="blue">{summaryItems[0]?.value || `${normalizedHistory.length} 条记录`}</Tag>
                        {filters.symbol ? <Tag color="cyan">标的 {filters.symbol}</Tag> : null}
                        {filters.strategy ? <Tag color="purple">{getStrategyName(filters.strategy)}</Tag> : null}
                        {filters.recordType ? <Tag color={getRecordTypeMeta(filters.recordType).color}>{getRecordTypeMeta(filters.recordType).label}</Tag> : null}
                        <Tag color="geekblue">可复盘</Tag>
                    </Space>
                }
                style={{ marginTop: 16, padding: 0 }}
            >
                <div className="workspace-toolbar" style={{ padding: '16px 16px 0', display: 'flex', flexWrap: 'wrap', gap: 12 }}>
                    <AutoComplete
                        allowClear
                        placeholder="按股票代码筛选，如 600519.SS / AAPL"
                        value={filterInputs.symbol}
                        options={symbolOptions}
                        onChange={(value) => setFilterInputs((current) => ({ ...current, symbol: String(value || '').toUpperCase() }))}
                        onSelect={(value) => setFilterInputs((current) => ({ ...current, symbol: String(value).toUpperCase() }))}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter') {
                                handleSearch();
                            }
                        }}
                        style={{ width: 220 }}
                    />
                    <Select
                        allowClear
                        placeholder="按策略筛选"
                        value={filterInputs.strategy || undefined}
                        onChange={(value) => setFilterInputs((current) => ({ ...current, strategy: value || '' }))}
                        options={strategyOptions}
                        style={{ width: 220 }}
                    />
                    <Select
                        allowClear
                        placeholder="按类型筛选"
                        value={filterInputs.recordType || undefined}
                        onChange={(value) => setFilterInputs((current) => ({ ...current, recordType: value || '' }))}
                        options={Object.entries(RECORD_TYPE_META).map(([value, meta]) => ({
                            value,
                            label: meta.label,
                        }))}
                        style={{ width: 180 }}
                    />
                    <Space wrap>
                        <Button type="primary" icon={<SearchOutlined />} onClick={handleSearch}>
                            应用筛选
                        </Button>
                        <Button icon={<ClearOutlined />} onClick={handleResetFilters}>
                            清空筛选
                        </Button>
                    </Space>
                    <Space wrap>
                        <Button disabled={comparisonRecords.length !== 2} onClick={() => setComparisonOpen(true)}>
                            对比已保存记录（{comparisonRecords.length}/2）
                        </Button>
                        {comparisonRecords.length > 0 && (
                            <Button type="link" onClick={() => setComparisonRecords([])}>取消选择</Button>
                        )}
                    </Space>
                </div>
                <Table
                    dataSource={normalizedHistory}
                    columns={columns}
                    rowKey="id"
                    rowSelection={{
                        preserveSelectedRowKeys: true,
                        hideSelectAll: true,
                        selectedRowKeys: comparisonRecords.map((record) => record.id),
                        onChange: (_, records) => setComparisonRecords(records),
                        getCheckboxProps: (record) => ({
                            disabled: comparisonRecords.length === 2 && !comparisonRecords.some(({ id }) => id === record.id),
                            'aria-label': `选中记录 ${record.symbol} ${record.id}`,
                        }),
                    }}
                    loading={loading || detailLoading}
                    locale={{ emptyText: '暂无历史记录' }}
                    pagination={{
                        current: pagination.current,
                        pageSize: pagination.pageSize,
                        total: pagination.total,
                        showSizeChanger: true,
                        pageSizeOptions: ['10', '20', '50'],
                        showTotal: (total) => `共 ${total} 条记录`,
                    }}
                    onChange={handleTableChange}
                    size="small"
                />
            </Panel>

            <Modal
                title="对比已保存记录"
                open={comparisonOpen}
                onCancel={() => setComparisonOpen(false)}
                footer={null}
                width={720}
            >
                {comparisonRecords.length === 2 && (
                    <table className="history-comparison-table">
                        <thead>
                            <tr>
                                <th scope="col">指标</th>
                                {comparisonRecords.map((record, index) => (
                                    <th scope="col" key={record.id}>记录 {index + 1} · {record.symbol}</th>
                                ))}
                            </tr>
                        </thead>
                        <tbody>
                            {COMPARISON_FIELDS.map((field) => (
                                <tr key={field.key}>
                                    <th scope="row">{field.label}</th>
                                    {comparisonRecords.map((record) => (
                                        <td key={record.id}>{field.display(record)}</td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </Modal>

            <Modal
                title="回测详情"
                open={detailVisible}
                onCancel={() => setDetailVisible(false)}
                footer={[
                    <Button key="close" onClick={() => setDetailVisible(false)}>
                        关闭
                    </Button>,
                    selectedRecord?.result?.replay_inputs && (
                        <Button
                            key="replay"
                            icon={<ReloadOutlined />}
                            loading={replayingId === selectedRecord.id}
                            disabled={replayingId !== null && replayingId !== selectedRecord.id}
                            onClick={() => handleReplay(selectedRecord.id)}
                        >
                            复跑回测
                        </Button>
                    ),
                    selectedRecord?.result?.replay_inputs && (
                        <Upload
                            key="replay-snapshot"
                            accept=".json,application/json"
                            showUploadList={false}
                            disabled={replayingId !== null}
                            beforeUpload={(file) => replaySnapshotFile(selectedRecord.id, file)}
                        >
                            <Button disabled={replayingId !== null}>导入行情快照并复跑</Button>
                        </Upload>
                    ),
                    selectedRecord && selectedRecordType === 'backtest' && (
                        <Button
                            key="download"
                            type="primary"
                            icon={<FilePdfOutlined />}
                            onClick={() => handleDownloadReport(selectedRecord)}
                            loading={downloadingId === selectedRecord.id}
                        >
                            下载报告
                        </Button>
                    ),
                    selectedRecord?.result && !selectedRecord.summary_only
                    && (selectedRecordType === 'batch_backtest' || selectedRecordType === 'walk_forward') && (
                        <Button
                            key="download-experiment"
                            aria-label="导出实验 JSON"
                            type="primary"
                            icon={<DownloadOutlined />}
                            onClick={() => handleDownloadExperiment(selectedRecord)}
                        >
                            导出实验 JSON
                        </Button>
                    )
                ]}
                width={800}
            >
                {detailLoading && !selectedRecord ? (
                    <div style={{ padding: '24px 0', textAlign: 'center' }}>正在加载详情...</div>
                ) : selectedRecord && (
                    <Space orientation="vertical" style={{ width: '100%' }} size="middle">
                        <div className="workspace-section">
                            <div className="workspace-section__header">
                                <div>
                                    <div className="workspace-section__title">基本信息</div>
                                    <div className="workspace-section__description">快速确认标的、策略、时间区间和记录生成时间。</div>
                                </div>
                            </div>
                            <Descriptions bordered size="small" column={2}>
                                <Descriptions.Item label="记录类型">
                                    <Tag color={getRecordTypeMeta(selectedRecordType).color}>
                                        {getRecordTypeMeta(selectedRecordType).label}
                                    </Tag>
                                </Descriptions.Item>
                                <Descriptions.Item label="标题">{selectedRecord.title || getRecordStrategyLabel(selectedRecord)}</Descriptions.Item>
                                <Descriptions.Item label="策略">{getRecordStrategyLabel(selectedRecord)}</Descriptions.Item>
                                <Descriptions.Item label="股票">
                                    {selectedRecord.symbol}
                                    {selectedRecord.record_type === 'backtest' && ` · 行情来源 ${formatBacktestSource(selectedRecord.data_source ?? selectedRecord.result?.replay_inputs?.data?.source)}`}
                                </Descriptions.Item>
                                {detailCoverageRows.length ? detailCoverageRows.map(([label, value]) => (
                                    <Descriptions.Item key={label} label={label}>{value}</Descriptions.Item>
                                )) : (
                                    <Descriptions.Item label="请求区间">
                                        {selectedRecord.start_date || '—'} ~ {selectedRecord.end_date || '—'}
                                    </Descriptions.Item>
                                )}
                                <Descriptions.Item label="记录时间">{new Date(selectedRecord.timestamp).toLocaleString()}</Descriptions.Item>
                            </Descriptions>
                        </div>

                        <div className="workspace-section">
                            <div className="workspace-section__header">
                                <div>
                                    <div className="workspace-section__title">策略参数</div>
                                    <div className="workspace-section__description">记录当时的参数快照，方便后续复现实验配置。</div>
                                </div>
                            </div>
                            <Descriptions bordered size="small" column={2}>
                                {Object.entries(selectedRecord.parameters || {}).length > 0 ? (
                                    Object.entries(selectedRecord.parameters || {}).map(([key, value]) => (
                                        <Descriptions.Item key={key} label={getStrategyParameterLabel(key, key)}>
                                            {value && typeof value === 'object' ? (
                                                <details>
                                                    <summary>查看参数</summary>
                                                    <pre style={{ whiteSpace: 'pre-wrap' }}>{JSON.stringify(value, null, 2)}</pre>
                                                </details>
                                            ) : String(value)}
                                        </Descriptions.Item>
                                    ))
                                ) : (
                                    <Descriptions.Item label="参数快照" span={2}>
                                        当前记录未保存额外参数
                                    </Descriptions.Item>
                                )}
                            </Descriptions>
                        </div>

                        {replay?.id === selectedRecord.id && (
                            <Panel title="复跑对比">
                                <Descriptions column={1} size="small">
                                    <Descriptions.Item label="原收益 → 复跑收益">
                                        {formatPercentage(replay.data.original_total_return)} → {formatPercentage(replay.data.result?.total_return)}
                                    </Descriptions.Item>
                                    <Descriptions.Item label="行情">
                                        {replay.data.data_changed ? '输入已变化' : '输入指纹及来源一致'}
                                        {replay.data.replay_source === 'snapshot' && ' · 使用导入的行情快照'}
                                        {' · '}{replay.data.original_data.source} → {replay.data.current_data.source}
                                    </Descriptions.Item>
                                    <Descriptions.Item label="代码版本">
                                        {replay.data.original_code_version} → {replay.data.current_code_version}
                                    </Descriptions.Item>
                                </Descriptions>
                            </Panel>
                        )}

                        {selectedRecordType === 'backtest' ? (
                            <>
                                <div className="workspace-section">
                                    <div className="workspace-section__header">
                                        <div>
                                            <div className="workspace-section__title">性能指标</div>
                                            <div className="workspace-section__description">回放收益、风险和交易统计的核心结论。</div>
                                        </div>
                                    </div>
                                    {renderMetrics(selectedRecord.metrics)}
                                </div>

                                <div className="workspace-section">
                                    <div className="workspace-section__header">
                                        <div>
                                            <div className="workspace-section__title">扩展诊断</div>
                                            <div className="workspace-section__description">补充最终价值、盈亏拆解、持仓状态和平均持仓时长，帮助快速复盘结果质量。</div>
                                        </div>
                                    </div>
                                    {renderDiagnosticMetrics(selectedRecord.metrics)}
                                </div>
                            </>
                        ) : (
                            <div className="workspace-section">
                                <div className="workspace-section__header">
                                    <div>
                                        <div className="workspace-section__title">实验摘要</div>
                                        <div className="workspace-section__description">根据实验类型显示最关键的任务规模、成功率或窗口分布，方便快速判断结果质量。</div>
                                    </div>
                                </div>
                                {renderExperimentSummaryMetrics(selectedRecordType, selectedRecord.metrics, selectedRecord.parameters)}
                            </div>
                        )}

                        {selectedRecordType === 'backtest' ? (
                            <>
                                <div className="workspace-section">
                                    <div className="workspace-section__header">
                                        <div>
                                            <div className="workspace-section__title">交易明细</div>
                                            <div className="workspace-section__description">直接查看历史记录里的买卖轨迹与单笔盈亏，不必再额外打开导出报告。</div>
                                        </div>
                                    </div>
                                    <Table
                                        columns={tradeColumns}
                                        dataSource={detailTrades}
                                        rowKey={(record) => `${record.date}-${record.type}-${record.quantity}-${record.price}`}
                                        locale={{ emptyText: '暂无交易明细' }}
                                        pagination={false}
                                        size="small"
                                    />
                                </div>

                                <div className="workspace-section workspace-chart-card">
                                    <div className="workspace-section__header">
                                        <div>
                                            <div className="workspace-section__title">组合净值回放</div>
                                            <div className="workspace-section__description">直接在历史详情里查看当次回测的净值曲线与交易信号落点。</div>
                                        </div>
                                    </div>
                                    <PerformanceChart data={detailPortfolioHistory} />
                                </div>
                            </>
                        ) : null}

                        {selectedRecordType === 'batch_backtest' ? (
                            <>
                                {batchChartData.length ? (
                                    <div className="workspace-section workspace-chart-card">
                                        <div className="workspace-section__header">
                                            <div>
                                                <div className="workspace-section__title">策略表现概览</div>
                                                <div className="workspace-section__description">快速比较这次批量实验里各策略的收益和夏普表现。</div>
                                            </div>
                                        </div>
                                        <div style={{ height: 280 }}>
                                            <ResponsiveContainer width="100%" height="100%">
                                                <BarChart data={batchChartData} margin={{ top: 8, right: 12, left: 8, bottom: 16 }}>
                                                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(148, 163, 184, 0.18)" />
                                                    <XAxis
                                                        dataKey="label"
                                                        tick={{ fill: 'var(--text-muted)', fontSize: 12 }}
                                                        interval={0}
                                                        angle={-10}
                                                        textAnchor="end"
                                                        height={56}
                                                    />
                                                    <YAxis tick={{ fill: 'var(--text-muted)', fontSize: 12 }} />
                                                    <RechartsTooltip content={renderBatchHistoryTooltip} />
                                                    <Bar dataKey="totalReturn" name="总收益率">
                                                        {batchChartData.map((entry) => (
                                                            <Cell key={entry.key} fill={entry.totalReturn >= 0 ? CHART_POSITIVE : CHART_NEGATIVE} />
                                                        ))}
                                                    </Bar>
                                                    <Bar dataKey="sharpe" name="夏普比率" fill={CHART_NEUTRAL} />
                                                </BarChart>
                                            </ResponsiveContainer>
                                        </div>
                                    </div>
                                ) : null}
                                <div className="workspace-section">
                                    <div className="workspace-section__header">
                                        <div>
                                            <div className="workspace-section__title">批量结果明细</div>
                                            <div className="workspace-section__description">查看本次批量实验下每个策略任务的收益、夏普和执行状态。</div>
                                        </div>
                                    </div>
                                    <Table
                                        columns={batchResultColumns}
                                        dataSource={detailBatchResults}
                                        rowKey={(record) => record.task_id}
                                        locale={{ emptyText: '暂无批量结果' }}
                                        pagination={false}
                                        size="small"
                                    />
                                </div>
                            </>
                        ) : null}

                        {selectedRecordType === 'walk_forward' ? (
                            <>
                                {walkChartData.length ? (
                                    <div className="workspace-section workspace-chart-card">
                                        <div className="workspace-section__header">
                                            <div>
                                                <div className="workspace-section__title">窗口收益曲线</div>
                                                <div className="workspace-section__description">观察不同测试窗口的收益和回撤变化，判断策略在不同阶段的稳定性。</div>
                                            </div>
                                        </div>
                                        <div style={{ height: 280 }}>
                                            <ResponsiveContainer width="100%" height="100%">
                                                <LineChart data={walkChartData} margin={{ top: 8, right: 12, left: 8, bottom: 8 }}>
                                                    <CartesianGrid strokeDasharray="3 3" stroke="rgba(148, 163, 184, 0.18)" />
                                                    <XAxis dataKey="label" tick={{ fill: 'var(--text-muted)', fontSize: 12 }} />
                                                    <YAxis tick={{ fill: 'var(--text-muted)', fontSize: 12 }} />
                                                    <RechartsTooltip content={renderWalkHistoryTooltip} />
                                                    <Line
                                                        type="monotone"
                                                        dataKey="totalReturn"
                                                        name="窗口收益"
                                                        stroke={CHART_POSITIVE}
                                                        strokeWidth={2.5}
                                                        dot={{ r: 3 }}
                                                        activeDot={{ r: 5 }}
                                                    />
                                                    <Line
                                                        type="monotone"
                                                        dataKey="drawdown"
                                                        name="最大回撤绝对值"
                                                        stroke={CHART_NEGATIVE}
                                                        strokeWidth={2}
                                                        strokeDasharray="6 4"
                                                        dot={{ r: 2 }}
                                                    />
                                                </LineChart>
                                            </ResponsiveContainer>
                                        </div>
                                    </div>
                                ) : null}
                                <div className="workspace-section">
                                    <div className="workspace-section__header">
                                        <div>
                                            <div className="workspace-section__title">滚动窗口明细</div>
                                            <div className="workspace-section__description">回看每个测试窗口的收益、夏普和回撤，判断策略在不同阶段的稳定性。</div>
                                        </div>
                                    </div>
                                    <Table
                                        columns={walkWindowColumns}
                                        dataSource={detailWalkWindows}
                                        rowKey={(record) => `${record.window_id}-${record.test_start}`}
                                        locale={{ emptyText: '暂无窗口结果' }}
                                        pagination={false}
                                        size="small"
                                    />
                                </div>
                            </>
                        ) : null}
                    </Space>
                )}
            </Modal>
        </div>
    );
};

export default BacktestHistory;
