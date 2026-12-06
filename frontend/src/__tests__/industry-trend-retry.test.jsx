import { act, render, screen } from '@testing-library/react';
import IndustryTrendPanel from '../components/IndustryTrendPanel';
import { getIndustryTrend } from '../services/api';

vi.mock('../services/api', () => ({ getIndustryTrend: vi.fn() }));

const pending = Object.assign(new Error('pending'), {
  errorCode: 'INDUSTRY_TREND_PENDING',
  userMessage: '行业趋势仍在生成',
});

describe('industry trend refresh', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    getIndustryTrend.mockReset();
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('polls through a pending response and a stale result until fresh data arrives', async () => {
    getIndustryTrend.mockRejectedValueOnce(pending)
      .mockResolvedValueOnce({ cache_stale: true })
      .mockResolvedValueOnce({ cache_stale: false });

    render(<IndustryTrendPanel industryName="银行" days={30} />);
    await act(() => vi.advanceTimersByTimeAsync(2000));
    expect(screen.getByText('当前显示上次缓存的行业趋势')).toBeInTheDocument();

    await act(() => vi.advanceTimersByTimeAsync(4000));
    expect(screen.queryByText('当前显示上次缓存的行业趋势')).toBeNull();
    expect(getIndustryTrend).toHaveBeenCalledTimes(3);
  });

  it('stops after three retries and keeps manual refresh available', async () => {
    getIndustryTrend.mockRejectedValue(pending);
    render(<IndustryTrendPanel industryName="银行" days={30} />);

    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(getIndustryTrend).toHaveBeenCalledTimes(4);
    expect(screen.getByText('行业趋势仍在生成')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /刷新/ })).toBeEnabled();
  });

  it('cancels old requests when the industry changes or the panel closes', async () => {
    getIndustryTrend.mockRejectedValue(pending);
    const panel = render(<IndustryTrendPanel industryName="银行" days={30} />);
    await act(() => vi.advanceTimersByTimeAsync(0));

    panel.rerender(<IndustryTrendPanel industryName="半导体" days={30} />);
    const firstSignal = getIndustryTrend.mock.calls[0][2].signal;
    const secondSignal = getIndustryTrend.mock.calls[1][2].signal;
    expect(firstSignal.aborted).toBe(true);
    expect(getIndustryTrend.mock.calls[1][0]).toBe('半导体');

    panel.unmount();
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(secondSignal.aborted).toBe(true);
    expect(getIndustryTrend).toHaveBeenCalledTimes(2);
  });
});
