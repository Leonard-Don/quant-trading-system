import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { App as AntdApp } from 'antd';

import ResultsDisplay from '../components/ResultsDisplay';
import BacktestHistory from '../components/BacktestHistory';
import useAdvancedBacktestLab from '../hooks/useAdvancedBacktestLab';
import dayjs from '../utils/dayjs';
import { exportToJSON } from '../utils/export';
import {
  getBacktestHistory,
  getBacktestHistoryStats,
  getBacktestRecord,
  downloadBacktestReport,
  runBatchBacktest,
  runMarketRegimeBacktest,
  runWalkForwardBacktest,
  saveAdvancedHistoryRecord,
} from '../services/api';

vi.mock('../services/api', () => ({
  getBacktestHistory: jest.fn(),
  getBacktestHistoryStats: jest.fn(),
  getBacktestRecord: jest.fn(),
  deleteBacktestRecord: jest.fn(),
  downloadBacktestReport: jest.fn(),
  runBatchBacktest: jest.fn(),
  runMarketRegimeBacktest: jest.fn(),
  runWalkForwardBacktest: jest.fn(),
  saveAdvancedHistoryRecord: jest.fn(),
}));

vi.mock('../components/PerformanceChart', () => ({ default: () => <div>PerformanceChart</div> }));
vi.mock('../utils/export', { spy: true });
vi.mock('../components/DrawdownChart', () => ({ default: () => <div>DrawdownChart</div> }));
vi.mock('../components/MonthlyHeatmap', () => ({ default: () => <div>MonthlyHeatmap</div> }));
vi.mock('../components/RiskRadar', () => ({ default: () => <div>RiskRadar</div> }));
vi.mock('../components/ReturnHistogram', () => ({ default: () => <div>ReturnHistogram</div> }));
vi.mock('recharts', () => {
  const MockChart = ({ children }) => <div>{children}</div>;
  const MockElement = () => null;
  return {
    ResponsiveContainer: ({ children }) => <div style={{ width: 800, height: 400 }}>{children}</div>,
    BarChart: MockChart,
    LineChart: MockChart,
    Bar: MockElement,
    Line: MockElement,
    CartesianGrid: MockElement,
    Cell: MockElement,
    Tooltip: MockElement,
    XAxis: MockElement,
    YAxis: MockElement,
  };
});

let originalCreateObjectURL;
let originalRevokeObjectURL;

beforeAll(() => {
  if (!window.matchMedia) {
    window.matchMedia = () => ({
      matches: false,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    });
  }

  if (!window.ResizeObserver) {
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }

  // Node's own URL.createObjectURL may be exposed in jsdom; always stub so tests can assert on it.
  originalCreateObjectURL = window.URL.createObjectURL;
  originalRevokeObjectURL = window.URL.revokeObjectURL;
  window.URL.createObjectURL = jest.fn(() => 'blob:test');
  window.URL.revokeObjectURL = jest.fn();
});

afterAll(() => {
  window.URL.createObjectURL = originalCreateObjectURL;
  window.URL.revokeObjectURL = originalRevokeObjectURL;
});

afterEach(() => {
  jest.clearAllMocks();
  window.localStorage.clear();
  window.history.replaceState(null, '', '/');
});

describe('ResultsDisplay', () => {
  test('renders top-level metrics and normalizes compatibility trade fields', async () => {
    const onOpenHistoryRecord = jest.fn();
    const onContinueAdvancedExperiment = jest.fn();
    runMarketRegimeBacktest.mockResolvedValue({
      success: true,
      data: {
        summary: {
          regime_count: 4,
          positive_regimes: 3,
          strongest_regime: {
            regime: '上涨趋势',
            strategy_total_return: 0.14,
          },
          weakest_regime: {
            regime: '下跌趋势',
            strategy_total_return: -0.03,
          },
        },
        regimes: [
          {
            regime: '上涨趋势',
            days: 24,
            strategy_total_return: 0.14,
            market_total_return: 0.12,
            win_rate: 0.67,
            max_drawdown: -0.05,
          },
        ],
      },
    });
    render(
      <ResultsDisplay
        onOpenHistoryRecord={onOpenHistoryRecord}
        onContinueAdvancedExperiment={onContinueAdvancedExperiment}
        results={{
          symbol: 'AAPL',
          strategy: 'buy_and_hold',
          total_return: 0.1,
          annualized_return: 0.2,
          max_drawdown: -0.05,
          sharpe_ratio: 1.5,
          final_value: 11000,
          num_trades: 1,
          win_rate: 1,
          profit_factor: 2.5,
          net_profit: 1000,
          history_record_id: 'bt_123',
          start_date: '2024-01-01',
          end_date: '2024-03-31',
          initial_capital: 10000,
          commission: 0.001,
          slippage: 0.001,
          execution_diagnostics: {
            configured_signal_mode: 'auto',
            resolved_signal_mode: 'target',
            allow_fractional_shares: true,
            position_sizer: 'FixedFractionSizer',
            risk_manager: null,
            stop_loss_pct: null,
            take_profit_pct: null,
            execution_lag: 1,
            fixed_commission: 2,
            min_commission: 5,
            market_impact_bps: 8,
            market_impact_model: 'linear',
          },
          execution_costs: {
            total_notional: 500,
            estimated_total_slippage_cost: 1.5,
            estimated_market_impact_cost: 0.8,
            average_market_impact_rate: 0.0008,
          },
          trades: [
            {
              date: '2024-01-01',
              action: 'buy',
              quantity: 5,
              price: 100,
              value: 500,
            },
          ],
          portfolio_history: [
            {
              date: '2024-01-01',
              total: 10000,
              returns: 0,
              signal: 1,
            },
          ],
        }}
      />
    );

    expect(screen.getByText('最终价值')).toBeInTheDocument();
    expect(screen.getByText('$11,000.00')).toBeInTheDocument();
    expect(screen.getByText(/首日建仓后持续持有到回测结束/)).toBeInTheDocument();
    expect(screen.getByText(/执行诊断/)).toBeInTheDocument();
    expect(screen.getByText('目标仓位')).toBeInTheDocument();
    expect(screen.getByText('T+1 K线')).toBeInTheDocument();
    expect(screen.getByText('linear · 8.0bp')).toBeInTheDocument();
    expect(screen.getByText('$0.80')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /查看历史记录/ }));
    expect(onOpenHistoryRecord).toHaveBeenCalledWith('bt_123');
    fireEvent.click(screen.getByRole('button', { name: /继续做高级实验/ }));
    expect(onContinueAdvancedExperiment).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: /分析市场状态/ }));

    await waitFor(() => {
      expect(runMarketRegimeBacktest).toHaveBeenCalledWith(expect.objectContaining({
        symbol: 'AAPL',
        strategy: 'buy_and_hold',
        start_date: '2024-01-01',
        end_date: '2024-03-31',
        execution_lag: 1,
        market_impact_bps: 8,
      }));
      expect(screen.getByText(/最适合的市场状态/)).toBeInTheDocument();
      expect(screen.getAllByText(/上涨趋势/).length).toBeGreaterThan(0);
    });

    fireEvent.click(screen.getByRole('tab', { name: '交易记录' }));

    await waitFor(() => {
      expect(screen.getByText('买入')).toBeInTheDocument();
      expect(screen.getAllByText('$500.00').length).toBeGreaterThan(0);
    });
  }, 10000);

  test('surfaces a no-trade warning when the portfolio path is flat even if history points exist', () => {
    render(
      <ResultsDisplay
        results={{
          symbol: 'AAPL',
          strategy: 'moving_average',
          total_return: 0,
          annualized_return: 0,
          max_drawdown: 0,
          sharpe_ratio: 0,
          final_value: 10000,
          initial_capital: 10000,
          num_trades: 0,
          total_completed_trades: 0,
          trades: [],
          portfolio_history: [
            {
              date: '2024-01-01',
              total: 10000,
              returns: 0,
              signal: 0,
            },
            {
              date: '2024-01-02',
              total: 10000,
              returns: 0,
              signal: 0,
            },
            {
              date: '2024-01-03',
              total: 10000,
              returns: 0,
              signal: 0,
            },
          ],
          no_trade_diagnostics: {
            reason_code: 'insufficient_history_window',
            available_bars: 20,
            estimated_required_bars: 50,
          },
        }}
      />
    );

    expect(screen.getAllByText('这次回测没有形成有效成交结果').length).toBeGreaterThan(0);
    expect(screen.getAllByText(/20 根K线/).length).toBeGreaterThan(0);
    expect(screen.getByText(/排查建议 1/)).toBeInTheDocument();
  });

  test('saves a research snapshot with note and opens its history record', async () => {
    const onOpenHistoryRecord = jest.fn();
    render(
      <ResultsDisplay
        onOpenHistoryRecord={onOpenHistoryRecord}
        results={{
          symbol: 'MSFT',
          strategy: 'moving_average',
          total_return: 0.12,
          annualized_return: 0.18,
          max_drawdown: -0.04,
          sharpe_ratio: 1.6,
          final_value: 11200,
          num_trades: 2,
          history_record_id: 'bt_msft_1',
          trades: [
            {
              date: '2024-01-01',
              type: 'BUY',
              quantity: 5,
              price: 100,
              value: 500,
            },
          ],
          portfolio_history: [
            { date: '2024-01-01', total: 10000 },
            { date: '2024-02-01', total: 11200 },
          ],
          execution_diagnostics: {
            resolved_signal_mode: 'event',
            execution_lag: 1,
            market_impact_bps: 0,
            market_impact_model: 'constant',
          },
        }}
      />
    );

    fireEvent.change(screen.getByPlaceholderText('写下这次结果的判断、下一步验证或需要复核的数据源'), {
      target: { value: '趋势延续，下一步做参数扰动' },
    });
    fireEvent.click(screen.getByRole('button', { name: /保存快照/ }));

    await waitFor(() => {
      expect(screen.getByText(/趋势延续/)).toBeInTheDocument();
    });

    const snapshots = JSON.parse(window.localStorage.getItem('backtest_research_snapshots'));
    expect(snapshots[0]).toMatchObject({
      symbol: 'MSFT',
      history_record_id: 'bt_msft_1',
      note: '趋势延续，下一步做参数扰动',
    });

    fireEvent.click(screen.getByRole('button', { name: '打开历史' }));
    expect(onOpenHistoryRecord).toHaveBeenCalledWith('bt_msft_1');
  });
});

describe('BacktestHistory', () => {
  beforeEach(() => {
    getBacktestHistoryStats.mockResolvedValue({
      success: true,
      data: {
        total_records: 12,
        avg_return: 0.08,
        strategy_count: 3,
        latest_record_at: '2024-01-02T00:00:00Z',
      },
    });
  });

  test('keeps the current list and statistics when an earlier filter responds late', async () => {
    window.history.replaceState(null, '', '/?tab=history&history_symbol=TSLA');
    let resolveOldHistory;
    let resolveOldStats;
    getBacktestHistory.mockImplementationOnce(() => new Promise((resolve) => {
      resolveOldHistory = resolve;
    })).mockResolvedValue({
      success: true, total: 1, data: [{ id: 'new', symbol: 'AAPL', metrics: {} }],
    });
    getBacktestHistoryStats.mockImplementationOnce(() => new Promise((resolve) => {
      resolveOldStats = resolve;
    })).mockResolvedValue({ success: true, data: { total_records: 1, avg_return: 0.12 } });

    render(<BacktestHistory />);
    const previousListRequest = getBacktestHistory.mock.calls[0][3].signal;
    const previousStatsRequest = getBacktestHistoryStats.mock.calls[0][1].signal;
    fireEvent.click(screen.getByRole('button', { name: /清空筛选/ }));
    expect(await screen.findByText('AAPL')).toBeInTheDocument();
    expect(previousListRequest.aborted).toBe(true);
    expect(previousStatsRequest.aborted).toBe(true);

    await act(async () => {
      resolveOldHistory({ success: true, total: 2, data: [{ id: 'old', symbol: 'TSLA', metrics: {} }] });
      resolveOldStats({ success: true, data: { total_records: 2, avg_return: 0.99 } });
    });

    expect(screen.getByText('AAPL')).toBeInTheDocument();
    expect(screen.queryByText('TSLA')).not.toBeInTheDocument();
    expect(screen.getAllByText('1 条').length).toBeGreaterThan(0);
    expect(screen.queryByText('该类型记录的平均收益')).not.toBeInTheDocument();
    expect(screen.queryByText('99.00%')).not.toBeInTheDocument();
  });

  test('compares two saved summaries with their dates and actual stored values', async () => {
    const records = [
      { id: 'one', symbol: 'AAPL', start_date: '2024-01-01', end_date: '2024-02-01', metrics: { total_return: 0.15 } },
      { id: 'two', symbol: 'MSFT', start_date: '2024-03-01', end_date: '2024-04-01', metrics: { total_return: 0 } },
      { id: 'three', symbol: 'AMZN', metrics: { total_return: 0.04 } },
    ];
    getBacktestHistory.mockResolvedValue({ success: true, data: records, total: 3 });

    render(<BacktestHistory />);
    fireEvent.click(await screen.findByRole('checkbox', { name: '选中记录 AAPL one' }));
    expect(screen.getByRole('button', { name: /对比已保存记录/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: '选中记录 MSFT two' }));
    expect(screen.getByRole('checkbox', { name: '选中记录 AMZN three' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: /对比已保存记录/ }));

    const title = await screen.findByText('对比已保存记录');
    const comparison = within(title.closest('[role="dialog"]'));
    expect(comparison.getByText('2024-01-01 ~ 2024-02-01')).toBeInTheDocument();
    expect(comparison.getByText('2024-03-01 ~ 2024-04-01')).toBeInTheDocument();
    expect(comparison.getByRole('row', { name: '收益率 15.00% 0.00%' })).toBeInTheDocument();
    expect(comparison.getByRole('row', { name: '年化收益率 - -' })).toBeInTheDocument();
    expect(getBacktestRecord).not.toHaveBeenCalled();
  });

  test('keeps a failed history detail closed and retries from the list', async () => {
    const summary = {
      id: 'old-record', symbol: 'AAPL', strategy: 'buy_and_hold',
      timestamp: '2024-01-02T00:00:00Z', metrics: { total_return: 0.1 }, summary_only: true,
    };
    getBacktestHistory.mockResolvedValue({ success: true, total: 1, data: [summary] });
    getBacktestRecord
      .mockRejectedValueOnce({ userMessage: '请求超时，请检查网络连接' })
      .mockResolvedValueOnce({
        success: true,
        data: { ...summary, summary_only: false, result: { metrics: { total_return: 0.1 } } },
      });
    downloadBacktestReport.mockRejectedValueOnce({ userMessage: '服务器繁忙' });
    render(<AntdApp><BacktestHistory /></AntdApp>);

    const openDetails = await screen.findByRole('button', { name: '查看详情' });
    fireEvent.click(openDetails);
    expect(await screen.findByText(/回测详情加载失败.*请求超时.*重试/)).toBeInTheDocument();
    expect(screen.queryByText('回测详情')).not.toBeInTheDocument();

    fireEvent.click(openDetails);
    const dialog = (await screen.findByText('回测详情')).closest('[role="dialog"]');
    fireEvent.click(within(dialog).getByRole('button', { name: /下载报告/ }));
    expect(await screen.findByText(/PDF 下载失败.*服务器繁忙.*重试/)).toBeInTheDocument();
    expect(getBacktestRecord).toHaveBeenCalledTimes(2);
    expect(dialog).toBeInTheDocument();
  });

  test('downloads report through blob response', async () => {
    getBacktestHistory.mockResolvedValue({
      success: true,
      total: 1,
      data: [
        {
          id: 'rec-1',
          symbol: 'AAPL',
          strategy: 'buy_and_hold',
          timestamp: '2024-01-02T00:00:00Z',
          start_date: '2024-01-01',
          end_date: '2024-01-06',
          parameters: {},
          metrics: {
            total_return: 0.1,
            annualized_return: 0.2,
            sharpe_ratio: 1.5,
            max_drawdown: -0.05,
            num_trades: 1,
          },
          result: {
            total_return: 0.1,
            annualized_return: 0.2,
            sharpe_ratio: 1.5,
            max_drawdown: -0.05,
            num_trades: 1,
          },
        },
      ],
    });
    downloadBacktestReport.mockResolvedValue({
      blob: new Blob(['fake-pdf'], { type: 'application/pdf' }),
      filename: 'report.pdf',
      contentType: 'application/pdf',
    });
    getBacktestRecord.mockResolvedValue({
      success: true,
      data: {
        id: 'rec-1',
        symbol: 'AAPL',
        strategy: 'buy_and_hold',
        timestamp: '2024-01-02T00:00:00Z',
        start_date: '2024-01-01',
        end_date: '2024-01-06',
        parameters: {},
        metrics: {
          total_return: 0.1,
          annualized_return: 0.2,
          sharpe_ratio: 1.5,
          max_drawdown: -0.05,
          num_trades: 1,
        },
        result: {
          total_return: 0.1,
          annualized_return: 0.2,
          sharpe_ratio: 1.5,
          max_drawdown: -0.05,
          num_trades: 1,
          trades: [
            {
              date: '2024-01-02',
              action: 'buy',
              quantity: 5,
              price: 100,
              value: 500,
            },
          ],
        },
      },
    });

    const { container } = render(<BacktestHistory />);

    await waitFor(() => {
      expect(screen.getByText('AAPL')).toBeInTheDocument();
    });

    const anchor = { click: jest.fn(), href: '', download: '' };
    const createElementSpy = jest
      .spyOn(document, 'createElement')
      .mockImplementation((tagName) => {
        if (tagName === 'a') {
          return anchor;
        }
        return document.createElementNS('http://www.w3.org/1999/xhtml', tagName);
      });
    const appendChildSpy = jest.spyOn(document.body, 'appendChild').mockImplementation(() => anchor);
    const removeChildSpy = jest.spyOn(document.body, 'removeChild').mockImplementation(() => anchor);

    try {
      const downloadButton = container.querySelector('tbody button.ant-btn-primary');
      fireEvent.click(downloadButton);

      await waitFor(() => {
        expect(getBacktestRecord).toHaveBeenCalledWith('rec-1');
        expect(downloadBacktestReport).toHaveBeenCalled();
        expect(window.URL.createObjectURL).toHaveBeenCalled();
        expect(anchor.download).toBe('report.pdf');
        expect(anchor.click).toHaveBeenCalled();
      });
    } finally {
      createElementSpy.mockRestore();
      appendChildSpy.mockRestore();
      removeChildSpy.mockRestore();
    }
  });

  test('loads backend stats and opens highlighted history record from detail endpoint', async () => {
    getBacktestHistory.mockResolvedValue({
      success: true,
      data: [],
    });
    getBacktestRecord.mockResolvedValue({
      success: true,
      data: {
        id: 'rec-42',
        symbol: 'TSLA',
        strategy: 'macd',
        timestamp: '2024-02-01T00:00:00Z',
        start_date: '2024-01-01',
        end_date: '2024-02-01',
        parameters: { fast_period: 12 },
        metrics: {
          total_return: 0.12,
          annualized_return: 0.2,
          sharpe_ratio: 1.4,
          max_drawdown: -0.06,
          num_trades: 4,
          final_value: 11200,
          net_profit: 1200,
          avg_win: 300,
          avg_loss: -120,
          total_profit: 900,
          total_loss: -240,
          loss_rate: 0.25,
          avg_holding_days: 6.5,
          total_completed_trades: 2,
          has_open_position: false,
        },
        result: {
          total_return: 0.12,
          annualized_return: 0.2,
          sharpe_ratio: 1.4,
          max_drawdown: -0.06,
          num_trades: 4,
          portfolio_history: [
            {
              date: '2024-01-08',
              total: 10000,
              returns: 0,
              signal: 1,
            },
            {
              date: '2024-01-18',
              total: 11200,
              returns: 0.12,
              signal: -1,
            },
          ],
          trades: [
            {
              date: '2024-01-08',
              type: 'BUY',
              quantity: 5,
              price: 200,
              value: 1000,
              pnl: 0,
            },
            {
              date: '2024-01-18',
              type: 'SELL',
              quantity: 5,
              price: 240,
              value: 1200,
              pnl: 200,
            },
          ],
        },
      },
    });

    render(<BacktestHistory highlightRecordId="rec-42" />);

    await waitFor(() => {
      expect(getBacktestHistoryStats).toHaveBeenCalled();
      expect(getBacktestRecord).toHaveBeenCalledWith('rec-42');
      expect(screen.getAllByText('12 条').length).toBeGreaterThan(0);
      expect(screen.getByText('TSLA')).toBeInTheDocument();
      expect(screen.getByText('扩展诊断')).toBeInTheDocument();
      expect(screen.getByText('交易明细')).toBeInTheDocument();
      expect(screen.getByText('组合净值回放')).toBeInTheDocument();
      expect(screen.getByText('PerformanceChart')).toBeInTheDocument();
      expect(screen.getByText('$1,200.00')).toBeInTheDocument();
      expect(screen.getByText('平均盈利')).toBeInTheDocument();
      expect(screen.getByText('卖出')).toBeInTheDocument();
    });
  });

  test('restores and submits history filters through backend queries', async () => {
    window.history.replaceState(null, '', '/?tab=history&history_symbol=MSFT&history_strategy=macd&history_record_type=walk_forward');

    getBacktestHistory.mockResolvedValue({
      success: true,
      data: [],
    });

    render(<BacktestHistory />);

    await waitFor(() => {
      expect(getBacktestHistory).toHaveBeenCalledWith(10, {
        symbol: 'MSFT',
        strategy: 'macd',
        recordType: 'walk_forward',
      }, 0, {
        summaryOnly: true,
        signal: expect.any(AbortSignal),
      });
      expect(getBacktestHistoryStats).toHaveBeenCalledWith({
        symbol: 'MSFT',
        strategy: 'macd',
        recordType: 'walk_forward',
      }, { signal: expect.any(AbortSignal) });
    });

    const resetButton = screen.getByLabelText('clear').closest('button');
    fireEvent.click(resetButton);

    await waitFor(() => {
      expect(getBacktestHistory).toHaveBeenLastCalledWith(10, {
        symbol: undefined,
        strategy: undefined,
        recordType: undefined,
      }, 0, {
        summaryOnly: true,
        signal: expect.any(AbortSignal),
      });
    });
  });

  test('opens list record details with extended metrics from normalized result payload', async () => {
    getBacktestHistory.mockResolvedValue({
      success: true,
      total: 1,
      data: [
        {
          id: 'rec-99',
          symbol: 'AAPL',
          strategy: 'moving_average',
          timestamp: '2024-03-01T00:00:00Z',
          start_date: '2024-01-01',
          end_date: '2024-03-01',
          parameters: {},
          metrics: {
            total_return: 0.1,
            annualized_return: 0.12,
            sharpe_ratio: 1.3,
            max_drawdown: -0.05,
            num_trades: 4,
          },
          result: {
            total_return: 0.1,
            annualized_return: 0.12,
            sharpe_ratio: 1.3,
            max_drawdown: -0.05,
            num_trades: 4,
            avg_win: 300,
            avg_loss: -120,
            total_profit: 900,
            total_loss: -240,
            loss_rate: 0.25,
            avg_holding_days: 6.5,
            total_completed_trades: 2,
            has_open_position: false,
            trades: [
              {
                date: '2024-02-01',
                type: 'SELL',
                quantity: 5,
                price: 240,
                value: 1200,
                pnl: 200,
              },
            ],
            portfolio_history: [
              {
                date: '2024-02-01',
                total: 11200,
                returns: 0.12,
                signal: -1,
              },
            ],
          },
        },
      ],
    });

    render(<BacktestHistory />);

    await waitFor(() => {
      expect(screen.getByText('AAPL')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText('eye'));

    await waitFor(() => {
      expect(screen.getByText('平均盈利')).toBeInTheDocument();
      expect(screen.getByText('$300.00')).toBeInTheDocument();
      expect(screen.getByText('$900.00')).toBeInTheDocument();
      expect(screen.getByText('6.5 天')).toBeInTheDocument();
      expect(screen.getByText('已全部平仓')).toBeInTheDocument();
    });
  });

  test('renders advanced batch experiment details without backtest-only sections', async () => {
    getBacktestHistory.mockResolvedValue({
      success: true,
      total: 1,
      data: [
        {
          id: 'advanced-1',
          record_type: 'batch_backtest',
          title: '批量回测 · AAPL',
          symbol: 'AAPL',
          strategy: 'batch_backtest',
          timestamp: '2024-03-01T00:00:00Z',
          start_date: '2024-01-01',
          end_date: '2024-03-01',
          parameters: {
            ranking_metric: 'sharpe_ratio',
          },
          metrics: {
            total_return: 0.08,
            sharpe_ratio: 1.1,
            total_tasks: 2,
            successful: 2,
          },
          result: {
            summary: {
              total_tasks: 2,
              successful: 2,
            },
            results: [
              {
                task_id: 'task_1',
                strategy: 'moving_average',
                success: true,
                metrics: {
                  total_return: 0.1,
                  sharpe_ratio: 1.2,
                },
              },
            ],
          },
        },
      ],
    });
    getBacktestRecord.mockResolvedValue({
      success: true,
      data: {
        id: 'advanced-1',
        record_type: 'batch_backtest',
        title: '批量回测 · AAPL',
        symbol: 'AAPL',
        strategy: 'batch_backtest',
        timestamp: '2024-03-01T00:00:00Z',
        start_date: '2024-01-01',
        end_date: '2024-03-01',
        parameters: {
          ranking_metric: 'sharpe_ratio',
        },
        metrics: {
          total_return: 0.08,
          sharpe_ratio: 1.1,
          total_tasks: 2,
          successful: 2,
        },
        result: {
          summary: {
            total_tasks: 2,
            successful: 2,
          },
          results: [
            {
              task_id: 'task_1',
              strategy: 'moving_average',
              success: true,
              metrics: {
                total_return: 0.1,
                sharpe_ratio: 1.2,
              },
            },
          ],
        },
      },
    });

    render(<BacktestHistory />);

    await waitFor(() => {
      expect(screen.getByText('AAPL')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByLabelText('eye'));

    await waitFor(() => {
      expect(screen.getByText('实验摘要')).toBeInTheDocument();
      expect(screen.getByText('总任务数')).toBeInTheDocument();
      expect(screen.getByText('成功率')).toBeInTheDocument();
      expect(screen.getByText('批量结果明细')).toBeInTheDocument();
      expect(screen.getAllByText('批量回测').length).toBeGreaterThan(0);
      expect(screen.queryByText('组合净值回放')).not.toBeInTheDocument();
      expect(screen.queryByText('交易明细')).not.toBeInTheDocument();
    });
    expect(screen.queryByText('下载报告')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: '导出实验 JSON' }));
    expect(exportToJSON).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'advanced-1',
        record_type: 'batch_backtest',
        parameters: { ranking_metric: 'sharpe_ratio' },
        metrics: { total_return: 0.08, sharpe_ratio: 1.1, total_tasks: 2, successful: 2 },
        result: expect.not.objectContaining({ equity_curve: expect.anything() }),
      }),
      'experiment_advanced-1',
    );
    expect(downloadBacktestReport).not.toHaveBeenCalled();
  });
});

test.each([
  ['handleRunBatch', 'handleSaveBatchHistory', 'batchForm', runBatchBacktest, 'batch_backtest'],
  ['handleRunWalkForward', 'handleSaveWalkHistory', 'walkForm', runWalkForwardBacktest, 'walk_forward'],
])('keeps the submitted parameters for %s after editing the form', async (run, save, form, api, type) => {
  const strategies = [{ name: 'buy_and_hold' }];
  const { result } = renderHook(() => useAdvancedBacktestLab({ strategies }));
  const runResult = { summary: {}, aggregate_metrics: {} };
  api.mockResolvedValueOnce({ success: true, data: runResult });
  saveAdvancedHistoryRecord.mockResolvedValueOnce({ success: true });
  await act(() => result.current[run]({
    symbol: 'aapl',
    strategies: ['buy_and_hold'],
    strategy: 'buy_and_hold',
    dateRange: [dayjs('2020-01-01'), dayjs('2024-12-31')],
    commission: 0.1,
    train_period: 250,
  }));
  act(() => {
    result.current[form].setFieldsValue({ symbol: 'MSFT', train_period: 100 });
    result.current.setWalkParams({ changed: true });
  });
  await act(() => result.current[save]());
  expect(saveAdvancedHistoryRecord).toHaveBeenCalledWith(expect.objectContaining({
    record_type: type,
    symbol: 'AAPL',
    start_date: '2020-01-01',
    end_date: '2024-12-31',
    parameters: api.mock.calls[0][0],
    result: runResult,
  }));
});
