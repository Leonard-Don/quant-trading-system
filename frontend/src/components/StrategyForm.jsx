import { useState, useEffect } from 'react';
import {
  Form,
  Input,
  Select,
  InputNumber,
  DatePicker,
  Button,
  Checkbox,
  Dropdown,
  Modal,
  Tag,
  Popconfirm,
  Alert,
} from 'antd';
import { Panel } from '../design/components';
import { PlayCircleOutlined, SaveOutlined, FolderOpenOutlined, DeleteOutlined, DownOutlined } from '@ant-design/icons';
import dayjs from '../utils/dayjs';
import { getStrategyName, getStrategyParameterLabel, getStrategyDetails } from '../constants/strategies';
import { useSafeMessageApi } from '../utils/messageApi';
import {
  BACKTEST_WORKSPACE_DRAFT_EVENT,
  loadBacktestWorkspaceDraft,
  saveBacktestWorkspaceDraft,
} from '../utils/backtestWorkspace';
import {
  CUSTOM_MODE,
  getBacktestDraftDateRangeMode,
  getDefaultBacktestDateRange,
  ROLLING_ONE_YEAR_MODE,
  resolveBacktestDraftDateRange,
} from '../utils/backtestDefaults';
import { readResearchContext } from '../utils/researchContext';
import {
  DEFAULT_SYMBOL,
  SYMBOL_PLACEHOLDER_BILINGUAL,
  getCurrencyName,
  getCurrencySymbol,
} from '../utils/strategyDefaults';

const { Option } = Select;
const { RangePicker } = DatePicker;
const DATE_FORMAT = 'YYYY-MM-DD';
const DEFAULT_TRADING_ASSUMPTIONS = {
  initial_capital: 10000,
  commission: 0.1,
  slippage: 0.1,
  fixed_commission: 0,
  min_commission: 0,
  market_impact_bps: 0,
  market_impact_model: 'constant',
  execution_lag: 1,
};
const HANDOFF_METADATA_KEYS = ['source', 'industry_name', 'stock_name', 'note'];

const normalizeSymbolForDraft = (symbol = '') => String(symbol || '').trim().toUpperCase();
const formatDateRangeKey = (dateRange) => {
  if (!Array.isArray(dateRange) || !dateRange[0] || !dateRange[1]) {
    return '';
  }
  return `${dateRange[0].format(DATE_FORMAT)}:${dateRange[1].format(DATE_FORMAT)}`;
};
const isSameDateRange = (currentDateRange, nextDateRange) => (
  formatDateRangeKey(currentDateRange) === formatDateRangeKey(nextDateRange)
);

const pickHandoffMetadata = (...sources) => sources.reduce((metadata, source) => {
  if (!source || typeof source !== 'object') {
    return metadata;
  }
  HANDOFF_METADATA_KEYS.forEach((key) => {
    if (source[key] !== undefined && source[key] !== null && source[key] !== '') {
      metadata[key] = source[key];
    }
  });
  return metadata;
}, {});

const resolveWorkspaceDraftState = (strategies = []) => {
  const draft = loadBacktestWorkspaceDraft();
  const urlContext = readResearchContext();
  const urlPrefillDraft = (
    urlContext.symbol
    && urlContext.action === 'prefill_backtest'
  )
    ? {
        symbol: urlContext.symbol,
        strategy: draft?.strategy || strategies[0]?.name || 'buy_and_hold',
        dateRange: draft?.dateRange || null,
        dateRangeMode: draft?.dateRangeMode || 'rolling_one_year',
        initial_capital: draft?.initial_capital,
        commission: draft?.commission,
        slippage: draft?.slippage,
        fixed_commission: draft?.fixed_commission,
        min_commission: draft?.min_commission,
        market_impact_bps: draft?.market_impact_bps,
        market_impact_model: draft?.market_impact_model,
        execution_lag: draft?.execution_lag,
        parameters: draft?.parameters || {},
        source: draft?.source || urlContext.source,
        industry_name: draft?.industry_name,
        stock_name: draft?.stock_name,
        note: draft?.note || urlContext.note,
      }
    : null;
  const activeDraft = urlPrefillDraft || draft;
  if (!activeDraft?.symbol || !activeDraft?.strategy) {
    return null;
  }

  return {
    activeDraft,
    resolvedDateRange: resolveBacktestDraftDateRange(activeDraft),
  };
};

const buildFormValuesFromDraft = (activeDraft, resolvedDateRange) => ({
  symbol: activeDraft.symbol,
  strategy: activeDraft.strategy,
  dateRange: resolvedDateRange,
  initial_capital: activeDraft.initial_capital ?? DEFAULT_TRADING_ASSUMPTIONS.initial_capital,
  commission: activeDraft.commission ?? DEFAULT_TRADING_ASSUMPTIONS.commission,
  slippage: activeDraft.slippage ?? DEFAULT_TRADING_ASSUMPTIONS.slippage,
  fixed_commission: activeDraft.fixed_commission ?? DEFAULT_TRADING_ASSUMPTIONS.fixed_commission,
  min_commission: activeDraft.min_commission ?? DEFAULT_TRADING_ASSUMPTIONS.min_commission,
  market_impact_bps: activeDraft.market_impact_bps ?? DEFAULT_TRADING_ASSUMPTIONS.market_impact_bps,
  market_impact_model: activeDraft.market_impact_model ?? DEFAULT_TRADING_ASSUMPTIONS.market_impact_model,
  execution_lag: activeDraft.execution_lag ?? DEFAULT_TRADING_ASSUMPTIONS.execution_lag,
});

const buildInitialFormValues = (strategies = []) => {
  const draftState = resolveWorkspaceDraftState(strategies);
  return {
    symbol: DEFAULT_SYMBOL,
    strategy: strategies[0]?.name,
    dateRange: getDefaultBacktestDateRange(),
    ...DEFAULT_TRADING_ASSUMPTIONS,
    ...(draftState ? buildFormValuesFromDraft(draftState.activeDraft, draftState.resolvedDateRange) : {}),
  };
};

const estimateStrategyMinBars = (strategyName, parameters = {}) => {
  switch (strategyName) {
    case 'moving_average':
      return Number(parameters.slow_period || 50);
    case 'rsi':
      return Number(parameters.period || 14);
    case 'bollinger_bands':
      return Number(parameters.period || 20);
    case 'macd':
      return Number(Math.max(parameters.slow_period || 26, parameters.signal_period || 9));
    case 'mean_reversion':
      return Number(parameters.lookback_period || 20);
    case 'vwap':
      return Number(parameters.period || 20);
    case 'momentum':
      return Number(parameters.slow_window || 30);
    case 'stochastic':
      return Number(parameters.k_period || 14);
    case 'atr_trailing_stop':
      return Number(parameters.atr_period || 14);
    case 'turtle_trading':
      return Number(Math.max(parameters.entry_period || 20, parameters.exit_period || 10));
    case 'multi_factor':
      return Number(
        Math.max(
          parameters.momentum_window || 20,
          parameters.mean_reversion_window || 20,
          parameters.volume_window || 10,
          parameters.volatility_window || 20,
        )
      );
    default:
      return 0;
  }
};

const estimateTradingDays = (dateRange) => {
  if (!Array.isArray(dateRange) || !dateRange[0] || !dateRange[1]) {
    return null;
  }

  const calendarDays = Math.max(1, dateRange[1].startOf('day').diff(dateRange[0].startOf('day'), 'day') + 1);
  return Math.max(1, Math.round((calendarDays / 7) * 5));
};

const StrategyForm = ({ strategies, onSubmit, loading }) => {
  const message = useSafeMessageApi();
  const [form] = Form.useForm();
  const [initialFormValues] = useState(() => buildInitialFormValues(strategies));
  const [selectedStrategy, setSelectedStrategy] = useState(null);
  const [strategyParams, setStrategyParams] = useState({});
  const [savedConfigs, setSavedConfigs] = useState([]);
  const [dateRangeEdited, setDateRangeEdited] = useState(false);
  const [saveModalVisible, setSaveModalVisible] = useState(false);
  const [configName, setConfigName] = useState('');
  const [captureSnapshot, setCaptureSnapshot] = useState(false);
  const watchedValues = Form.useWatch([], form);
  const selectedStrategyDetails = selectedStrategy ? getStrategyDetails(selectedStrategy.name) : null;
  const hasStrategyParameters = Boolean(selectedStrategy && selectedStrategy.parameters && Object.keys(selectedStrategy.parameters).length > 0);

  // Load saved configs from localStorage on mount
  useEffect(() => {
    const saved = localStorage.getItem('backtest_configs');
    if (saved) {
      try {
        setSavedConfigs(JSON.parse(saved));
      } catch (e) {
        console.error('Failed to parse saved configs:', e);
      }
    }
  }, []);

  useEffect(() => {
    if (!selectedStrategy && strategies.length > 0) {
      const defaultStrategy = strategies[0];
      setSelectedStrategy(defaultStrategy);
      if (defaultStrategy.parameters) {
        const defaults = {};
        Object.keys(defaultStrategy.parameters).forEach((key) => {
          defaults[key] = defaultStrategy.parameters[key].default;
        });
        setStrategyParams(defaults);
      }
    }
  }, [selectedStrategy, strategies]);

  useEffect(() => {
    const currentStrategy = form.getFieldValue('strategy');
    if (currentStrategy) {
      const matchedStrategy = strategies.find((item) => item.name === currentStrategy);
      if (matchedStrategy && matchedStrategy.name !== selectedStrategy?.name) {
        setSelectedStrategy(matchedStrategy);
        setStrategyParams((prev) => ({
          ...Object.fromEntries(
            Object.entries(matchedStrategy.parameters || {}).map(([key, config]) => [key, config.default])
          ),
          ...prev,
        }));
      }
      return;
    }

    if (selectedStrategy?.name) {
      form.setFieldValue('strategy', selectedStrategy.name);
    }
  }, [form, selectedStrategy, strategies]);

  useEffect(() => {
    const applyWorkspaceDraft = () => {
      const draftState = resolveWorkspaceDraftState(strategies);
      if (!draftState) {
        return;
      }
      const { activeDraft, resolvedDateRange } = draftState;

      const strategy = strategies.find((item) => item.name === activeDraft.strategy);
      const resolvedStrategy = strategy || strategies[0] || null;
      if (resolvedStrategy) {
        setSelectedStrategy(resolvedStrategy);
        const defaultParams = Object.fromEntries(
          Object.entries(resolvedStrategy.parameters || {}).map(([key, config]) => [key, config.default])
        );
        setStrategyParams({
          ...defaultParams,
          ...(activeDraft.parameters || {}),
        });
      }

      const { dateRange, ...scalarValues } = buildFormValuesFromDraft(activeDraft, resolvedDateRange);
      setDateRangeEdited(activeDraft.dateRangeEdited === true);
      form.setFieldsValue(scalarValues);
      if (!isSameDateRange(form.getFieldValue('dateRange'), dateRange)) {
        form.setFieldValue('dateRange', dateRange);
      }
    };

    applyWorkspaceDraft();
    const handleWorkspaceDraftEvent = (event) => {
      if (event?.detail?.source === 'advanced_template') {
        applyWorkspaceDraft();
      }
    };
    window.addEventListener(BACKTEST_WORKSPACE_DRAFT_EVENT, handleWorkspaceDraftEvent);
    return () => window.removeEventListener(BACKTEST_WORKSPACE_DRAFT_EVENT, handleWorkspaceDraftEvent);
  }, [form, strategies]);

  useEffect(() => {
    if (!watchedValues?.symbol && !watchedValues?.strategy && !selectedStrategy) {
      return;
    }

    const currentSymbol = watchedValues?.symbol || DEFAULT_SYMBOL;
    const currentDraft = loadBacktestWorkspaceDraft();
    const urlContext = readResearchContext();
    const currentSymbolKey = normalizeSymbolForDraft(currentSymbol);
    const dateRangeMode = getBacktestDraftDateRangeMode(watchedValues?.dateRange);
    const shouldPersistCustomDateRange = (
      dateRangeMode === CUSTOM_MODE
      && (dateRangeEdited || currentDraft?.dateRangeEdited === true)
    );
    const shouldPreserveDraftMetadata = (
      currentDraft?.symbol
      && normalizeSymbolForDraft(currentDraft.symbol) === currentSymbolKey
    );
    const shouldPreserveUrlMetadata = (
      urlContext.action === 'prefill_backtest'
      && urlContext.symbol
      && normalizeSymbolForDraft(urlContext.symbol) === currentSymbolKey
    );
    const handoffMetadata = pickHandoffMetadata(
      shouldPreserveDraftMetadata ? currentDraft : null,
      shouldPreserveUrlMetadata ? {
        source: urlContext.source,
        note: urlContext.note,
      } : null
    );

    saveBacktestWorkspaceDraft({
      symbol: currentSymbol,
      strategy: watchedValues?.strategy || selectedStrategy?.name || '',
      dateRange: watchedValues?.dateRange
        ? [
            watchedValues.dateRange[0]?.format(DATE_FORMAT),
            watchedValues.dateRange[1]?.format(DATE_FORMAT),
          ]
        : null,
      dateRangeMode,
      dateRangeEdited: shouldPersistCustomDateRange,
      initial_capital: watchedValues?.initial_capital ?? DEFAULT_TRADING_ASSUMPTIONS.initial_capital,
      commission: watchedValues?.commission ?? DEFAULT_TRADING_ASSUMPTIONS.commission,
      slippage: watchedValues?.slippage ?? DEFAULT_TRADING_ASSUMPTIONS.slippage,
      fixed_commission: watchedValues?.fixed_commission ?? DEFAULT_TRADING_ASSUMPTIONS.fixed_commission,
      min_commission: watchedValues?.min_commission ?? DEFAULT_TRADING_ASSUMPTIONS.min_commission,
      market_impact_bps: watchedValues?.market_impact_bps ?? DEFAULT_TRADING_ASSUMPTIONS.market_impact_bps,
      market_impact_model: watchedValues?.market_impact_model ?? DEFAULT_TRADING_ASSUMPTIONS.market_impact_model,
      execution_lag: watchedValues?.execution_lag ?? DEFAULT_TRADING_ASSUMPTIONS.execution_lag,
      parameters: strategyParams,
      ...handoffMetadata,
      updated_at: new Date().toISOString(),
    });
  }, [dateRangeEdited, selectedStrategy, strategyParams, watchedValues]);

  // Save current config
  const saveConfig = () => {
    if (!configName.trim()) {
      message.error('请输入配置名称');
      return;
    }
    const values = form.getFieldsValue();
    const config = {
      name: configName,
      timestamp: new Date().toISOString(),
      data: {
        ...values,
        dateRange: values.dateRange ? [values.dateRange[0].format(), values.dateRange[1].format()] : null,
        strategyParams: strategyParams
      }
    };

    const updatedConfigs = [...savedConfigs.filter(c => c.name !== configName), config];
    setSavedConfigs(updatedConfigs);
    localStorage.setItem('backtest_configs', JSON.stringify(updatedConfigs));
    message.success(`配置 "${configName}" 已保存`);
    setSaveModalVisible(false);
    setConfigName('');
  };

  // Load a saved config
  const loadConfig = (config) => {
    const { data } = config;
    form.setFieldsValue({
      symbol: data.symbol,
      strategy: data.strategy,
      dateRange: data.dateRange ? [dayjs(data.dateRange[0]), dayjs(data.dateRange[1])] : null,
      initial_capital: data.initial_capital,
      commission: data.commission,
      slippage: data.slippage,
      fixed_commission: data.fixed_commission ?? DEFAULT_TRADING_ASSUMPTIONS.fixed_commission,
      min_commission: data.min_commission ?? DEFAULT_TRADING_ASSUMPTIONS.min_commission,
      market_impact_bps: data.market_impact_bps ?? DEFAULT_TRADING_ASSUMPTIONS.market_impact_bps,
      market_impact_model: data.market_impact_model ?? DEFAULT_TRADING_ASSUMPTIONS.market_impact_model,
      execution_lag: data.execution_lag ?? DEFAULT_TRADING_ASSUMPTIONS.execution_lag,
    });
    setDateRangeEdited(Boolean(data.dateRange));
    if (data.strategyParams) {
      setStrategyParams(data.strategyParams);
    }
    if (data.strategy) {
      const strategy = strategies.find(s => s.name === data.strategy);
      setSelectedStrategy(strategy);
    }
    message.success(`已加载配置 "${config.name}"`);
  };

  // Delete a saved config
  const deleteConfig = (configName) => {
    const updatedConfigs = savedConfigs.filter(c => c.name !== configName);
    setSavedConfigs(updatedConfigs);
    localStorage.setItem('backtest_configs', JSON.stringify(updatedConfigs));
    message.success(`配置 "${configName}" 已删除`);
  };

  const handleStrategyChange = (strategyName) => {
    const strategy = strategies.find(s => s.name === strategyName);
    setSelectedStrategy(strategy);
    setStrategyParams({});

    // 重置参数表单
    const paramFields = {};
    if (strategy && strategy.parameters) {
      Object.keys(strategy.parameters).forEach(key => {
        paramFields[key] = strategy.parameters[key].default;
      });
    }
    setStrategyParams(paramFields);
  };

  const handleParamChange = (paramName, value) => {
    setStrategyParams(prev => ({
      ...prev,
      [paramName]: value
    }));
  };

  const handleDateRangeChange = (nextDateRange) => {
    const nextMode = getBacktestDraftDateRangeMode(nextDateRange);
    setDateRangeEdited(nextMode !== ROLLING_ONE_YEAR_MODE);
  };

  const handleSubmit = (values) => {
    const formData = {
      ...(captureSnapshot ? { captureSnapshot: true } : {}),
      symbol: values.symbol,
      strategy: values.strategy,
      start_date: values.dateRange[0].format(DATE_FORMAT),
      end_date: values.dateRange[1].format(DATE_FORMAT),
      initial_capital: values.initial_capital,
      commission: values.commission / 100,
      slippage: values.slippage / 100,
      fixed_commission: values.fixed_commission ?? 0,
      min_commission: values.min_commission ?? 0,
      market_impact_bps: values.market_impact_bps ?? 0,
      market_impact_model: values.market_impact_model || DEFAULT_TRADING_ASSUMPTIONS.market_impact_model,
      execution_lag: values.execution_lag ?? DEFAULT_TRADING_ASSUMPTIONS.execution_lag,
      parameters: strategyParams
    };
    onSubmit(formData);
  };

  const renderParameterInputs = () => {
    if (!selectedStrategy || !selectedStrategy.parameters) return null;

    return Object.entries(selectedStrategy.parameters).map(([key, param]) => (
      <Form.Item
        key={key}
        className="strategy-form-grid__item"
        label={getStrategyParameterLabel(key, param.description)}
      >
        <InputNumber
          value={strategyParams[key] || param.default}
          onChange={(value) => handleParamChange(key, value)}
          min={param.min}
          max={param.max}
          step={param.step || 0.01}
          style={{ width: '100%' }}
        />
      </Form.Item>
    ));
  };

  const renderSectionHeader = (step, title, description, extra = null) => (
    <div className="workspace-section__header strategy-form-section-header">
      <div>
        <div className="strategy-form-section-header__eyebrow">步骤 {step}</div>
        <div className="workspace-section__title">{title}</div>
        <div className="workspace-section__description">{description}</div>
      </div>
      {extra}
    </div>
  );

  const summaryItems = [
    {
      label: '标的',
      value: watchedValues?.symbol || DEFAULT_SYMBOL,
    },
    {
      label: '策略',
      value: selectedStrategy ? getStrategyName(selectedStrategy.name) : '待选择',
    },
    {
      label: '区间',
      value: watchedValues?.dateRange
        ? `${watchedValues.dateRange[0]?.format('YYYY-MM-DD')} ~ ${watchedValues.dateRange[1]?.format('YYYY-MM-DD')}`
        : '最近一年',
    },
    {
      label: '资金 / 成本',
      value: `${getCurrencySymbol(watchedValues?.symbol)}${Number(watchedValues?.initial_capital ?? DEFAULT_TRADING_ASSUMPTIONS.initial_capital).toLocaleString()} · ${watchedValues?.commission ?? 0.1}% / ${watchedValues?.slippage ?? 0.1}%`,
    },
    {
      label: '执行假设',
      value: `T+${watchedValues?.execution_lag ?? DEFAULT_TRADING_ASSUMPTIONS.execution_lag} · 冲击 ${watchedValues?.market_impact_bps ?? 0}bp`,
    },
  ];
  const runBriefSymbol = watchedValues?.symbol || DEFAULT_SYMBOL;
  const runBriefCapital = Number(watchedValues?.initial_capital ?? DEFAULT_TRADING_ASSUMPTIONS.initial_capital).toLocaleString();
  const runBriefCommission = watchedValues?.commission ?? DEFAULT_TRADING_ASSUMPTIONS.commission;
  const runBriefSlippage = watchedValues?.slippage ?? DEFAULT_TRADING_ASSUMPTIONS.slippage;
  const runBriefExecutionLag = watchedValues?.execution_lag ?? DEFAULT_TRADING_ASSUMPTIONS.execution_lag;
  const runBriefImpactBps = watchedValues?.market_impact_bps ?? DEFAULT_TRADING_ASSUMPTIONS.market_impact_bps;
  const recentConfigs = savedConfigs.slice(-6).reverse();
  const estimatedTradingDays = estimateTradingDays(watchedValues?.dateRange);
  const estimatedMinBars = estimateStrategyMinBars(selectedStrategy?.name, strategyParams);
  const shortWindowWarning = (
    selectedStrategy?.name
    && estimatedTradingDays
    && estimatedMinBars > 1
    && estimatedTradingDays < estimatedMinBars
  )
    ? {
        estimatedTradingDays,
        estimatedMinBars,
        strategyLabel: getStrategyName(selectedStrategy.name),
      }
    : null;

  return (
    <Panel
      className="workspace-panel workspace-panel--form"
      title={
        <div className="workspace-title">
          <div className="workspace-title__icon">
            <PlayCircleOutlined style={{ color: '#fff', fontSize: '16px' }} />
          </div>
          <div>
            <div className="workspace-title__text">策略回测配置</div>
            <div className="workspace-title__hint">把输入、参数和本地配置整理成一条清晰的实验流，再运行进入结果工作区。</div>
          </div>
        </div>
      }
      actions={
        <Tag color={savedConfigs.length > 0 ? 'blue' : 'default'}>
          {savedConfigs.length > 0 ? `${savedConfigs.length} 个本地配置` : '未保存配置'}
        </Tag>
      }
      style={{
        margin: '0 0 20px 0',
      }}
      >
        <div className="summary-strip summary-strip--compact strategy-form-summary">
        {summaryItems.map((item) => (
          <div key={item.label} className="summary-strip__item">
            <span className="summary-strip__label">{item.label}</span>
            <span className="summary-strip__value">{item.value}</span>
          </div>
        ))}
      </div>

      {shortWindowWarning ? (
        <Alert
          className="strategy-form-preflight-alert"
          type="warning"
          showIcon
          title="当前回测区间可能太短，策略很可能不会产生交易"
          description={`按当前参数估算，这段区间大约只有 ${shortWindowWarning.estimatedTradingDays} 个交易日，而 ${shortWindowWarning.strategyLabel} 至少需要约 ${shortWindowWarning.estimatedMinBars} 个交易日才更有机会形成有效信号。`}
          style={{ marginBottom: 16 }}
        />
      ) : null}

      <Form
        form={form}
        layout="vertical"
        onFinish={handleSubmit}
        className="strategy-form"
        size="middle"
        initialValues={{
          ...initialFormValues,
        }}
      >
        <div className="strategy-form-layout">
          <div className="workspace-section strategy-form-section strategy-form-section--primary">
            {renderSectionHeader('01', '基础配置', '先确定标的、策略和回测区间，建立本次回测的实验上下文。')}
            <div className="strategy-form-grid strategy-form-grid--primary">
              <Form.Item
                className="strategy-form-grid__item"
                label="标的代码"
                name="symbol"
                rules={[{ required: true, message: '请输入股票代码' }]}
              >
                <Input placeholder={`输入股票代码 (如: ${SYMBOL_PLACEHOLDER_BILINGUAL})`} />
              </Form.Item>

              <Form.Item
                className="strategy-form-grid__item"
                label="交易策略"
                name="strategy"
                rules={[{ required: true, message: '请选择交易策略' }]}
              >
                <Select onChange={handleStrategyChange}>
                  {strategies.map(strategy => (
                    <Option key={strategy.name} value={strategy.name}>
                      {getStrategyName(strategy.name)}
                    </Option>
                  ))}
                </Select>
              </Form.Item>

              <Form.Item
                className="strategy-form-grid__item strategy-form-grid__item--span-2"
                label="回测区间"
                name="dateRange"
                rules={[{ required: true, message: '请选择时间范围' }]}
              >
                <RangePicker
                  placeholder={['开始日期', '结束日期']}
                  separator="至"
                  style={{ width: '100%' }}
                  onChange={handleDateRangeChange}
                />
              </Form.Item>
            </div>
          </div>

          <div className="workspace-section strategy-form-section">
            {renderSectionHeader('02', '交易假设', '把资金规模、手续费和滑点放在一起，快速校准执行环境。')}
            <div className="strategy-form-grid strategy-form-grid--trading">
              <Form.Item
                className="strategy-form-grid__item"
                label="初始资金"
                name="initial_capital"
                rules={[{ required: true, message: '请输入初始资金' }]}
              >
                <InputNumber
                  min={1000}
                  max={10000000}
                  step={1000}
                  style={{ width: '100%' }}
                  formatter={(value) => `$ ${value ?? ''}`.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}
                  parser={(value) => (value ? value.replace(/\$\s?|(,*)/g, '') : '')}
                />
              </Form.Item>

              <Form.Item
                className="strategy-form-grid__item"
                label="手续费 (%)"
                name="commission"
                rules={[{ required: true, message: '请输入手续费' }]}
              >
                <InputNumber
                  min={0}
                  max={5}
                  step={0.01}
                  style={{ width: '100%' }}
                />
              </Form.Item>

              <Form.Item
                className="strategy-form-grid__item"
                label="滑点 (%)"
                name="slippage"
                rules={[{ required: true, message: '请输入滑点' }]}
              >
                <InputNumber
                  min={0}
                  max={5}
                  step={0.01}
                  style={{ width: '100%' }}
                />
              </Form.Item>

              <Form.Item
                className="strategy-form-grid__item"
                label="信号执行延迟 (K线)"
                name="execution_lag"
                rules={[{ required: true, message: '请输入执行延迟' }]}
              >
                <InputNumber
                  min={0}
                  max={5}
                  step={1}
                  precision={0}
                  style={{ width: '100%' }}
                />
              </Form.Item>

              <Form.Item
                className="strategy-form-grid__item"
                label="固定手续费"
                name="fixed_commission"
              >
                <InputNumber
                  min={0}
                  max={10000}
                  step={1}
                  style={{ width: '100%' }}
                />
              </Form.Item>

              <Form.Item
                className="strategy-form-grid__item"
                label="最低手续费"
                name="min_commission"
              >
                <InputNumber
                  min={0}
                  max={10000}
                  step={1}
                  style={{ width: '100%' }}
                />
              </Form.Item>

              <Form.Item
                className="strategy-form-grid__item"
                label="市场冲击 (bp)"
                name="market_impact_bps"
              >
                <InputNumber
                  min={0}
                  max={1000}
                  step={1}
                  style={{ width: '100%' }}
                />
              </Form.Item>

              <Form.Item
                className="strategy-form-grid__item"
                label="市场冲击模型"
                name="market_impact_model"
              >
                <Select>
                  <Option value="constant">常数</Option>
                  <Option value="linear">线性</Option>
                  <Option value="sqrt">平方根</Option>
                  <Option value="almgren_chriss">Almgren-Chriss</Option>
                </Select>
              </Form.Item>
            </div>
          </div>

          {hasStrategyParameters ? (
            <div className="workspace-section strategy-form-section">
              {renderSectionHeader('03', '策略参数', '只展示当前策略的关键参数，集中调参，不再把输入项横向挤在一起。')}
              <div className="strategy-form-grid strategy-form-grid--params">
                {renderParameterInputs()}
              </div>
            </div>
          ) : null}

          <div className="strategy-form-support-stack">
            {selectedStrategyDetails ? (
              <div className="workspace-section strategy-form-support-card strategy-form-support-card--focus">
                <div className="workspace-section__header strategy-form-section-header">
                  <div>
                    <div className="strategy-form-section-header__eyebrow">策略画像</div>
                    <div className="workspace-section__title">{getStrategyName(selectedStrategy.name)}</div>
                    <div className="workspace-section__description">先确认信号逻辑和适用场景，再决定是否继续迭代。</div>
                  </div>
                  <Tag color="cyan">{selectedStrategyDetails.style}</Tag>
                </div>
                <div className="strategy-form-insight">
                  <div className="strategy-form-insight__block">
                    <span className="strategy-form-insight__label">逻辑简介</span>
                    <span className="strategy-form-insight__value">{selectedStrategyDetails.summary}</span>
                  </div>
                  <div className="strategy-form-insight__block">
                    <span className="strategy-form-insight__label">更适合的行情</span>
                    <span className="strategy-form-insight__value strategy-form-insight__value--muted">{selectedStrategyDetails.marketFit}</span>
                  </div>
                </div>
              </div>
            ) : null}

            <div className="workspace-section strategy-form-support-card">
              <div className="workspace-section__header strategy-form-section-header">
                <div>
                  <div className="strategy-form-section-header__eyebrow">本地配置库</div>
                  <div className="workspace-section__title">常用组合</div>
                  <div className="workspace-section__description">把稳定的实验输入存起来，后续可以直接加载复用。</div>
                </div>
                <Tag color={savedConfigs.length > 0 ? 'blue' : 'default'}>
                  {savedConfigs.length > 0 ? `${savedConfigs.length} 个已保存配置` : '暂未保存配置'}
                </Tag>
              </div>
              {savedConfigs.length > 0 ? (
                <div className="strategy-form-config-list">
                  {recentConfigs.map((config) => (
                    <Tag key={config.name} color="blue">
                      {config.name}
                    </Tag>
                  ))}
                </div>
              ) : (
                <div className="strategy-form-empty-note">
                  还没有本地配置。把常用参数和成本假设保存下来，下一次就不用重复录入。
                </div>
              )}
              <div className="workspace-section__hint">
                当前表单值会在点击“保存配置”后记录到浏览器本地存储。
              </div>
            </div>
          </div>

          <div className="strategy-form-footer">
            <div className="workspace-run-brief strategy-form-run-brief">
              <span className="workspace-run-brief__label">本次运行摘要</span>
              <span className="workspace-run-brief__value">
                {`${runBriefSymbol} · ${selectedStrategy ? getStrategyName(selectedStrategy.name) : '待选策略'} · ${runBriefCapital} ${getCurrencyName(runBriefSymbol)} · 手续费 ${runBriefCommission}% · 滑点 ${runBriefSlippage}% · T+${runBriefExecutionLag} · 冲击 ${runBriefImpactBps}bp`}
              </span>
            </div>

            <Form.Item className="strategy-form-actions">
              <Checkbox checked={captureSnapshot} onChange={(event) => setCaptureSnapshot(event.target.checked)}>
                生成可下载的行情快照
              </Checkbox>
              <div className="strategy-form-actions__row">
                <Button
                  type="primary"
                  htmlType="submit"
                  loading={loading}
                  size="large"
                  icon={<PlayCircleOutlined />}
                  aria-label="开始回测"
                  className="strategy-form-actions__run"
                >
                  开始回测
                </Button>

                <div className="strategy-form-actions__secondary">
                  <Button
                    disabled={loading}
                    onClick={() => onSubmit({ symbol: 'DEMO', strategy: 'buy_and_hold', sample: true, captureSnapshot })}
                  >
                    运行离线样本
                  </Button>
                  <Button
                    icon={<SaveOutlined />}
                    aria-label="保存配置"
                    onClick={() => setSaveModalVisible(true)}
                  >
                    保存配置
                  </Button>

                  {savedConfigs.length > 0 && (
                    <Dropdown
                      menu={{
                        items: savedConfigs.map((config) => ({
                          key: config.name,
                          label: (
                            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', minWidth: 200 }}>
                              <span onClick={() => loadConfig(config)}>{config.name}</span>
                              <Popconfirm
                                title="确定删除此配置?"
                                onConfirm={(e) => {
                                  e.stopPropagation();
                                  deleteConfig(config.name);
                                }}
                                okText="删除"
                                cancelText="取消"
                              >
                                <DeleteOutlined
                                  style={{ color: 'var(--accent-danger)', marginLeft: 8 }}
                                  onClick={(e) => e.stopPropagation()}
                                />
                              </Popconfirm>
                            </div>
                          )
                        }))
                      }}
                    >
                      <Button icon={<FolderOpenOutlined />} aria-label="加载配置">
                        加载配置 <DownOutlined />
                      </Button>
                    </Dropdown>
                  )}
                </div>
              </div>
            </Form.Item>
          </div>
        </div>
      </Form>

      {/* Save Config Modal */}
      <Modal
        title="保存回测配置"
        open={saveModalVisible}
        onOk={saveConfig}
        onCancel={() => {
          setSaveModalVisible(false);
          setConfigName('');
        }}
        okText="保存"
        cancelText="取消"
      >
        <Input
          placeholder="输入配置名称 (如: 茅台均线策略)"
          value={configName}
          onChange={(e) => setConfigName(e.target.value)}
          onPressEnter={saveConfig}
        />
        <div style={{ marginTop: 12, color: 'var(--text-muted)', fontSize: 12 }}>
          配置将保存到本地浏览器，包括股票代码、策略、参数和交易设置。
        </div>
      </Modal>
    </Panel>
  );
};

export default StrategyForm;
