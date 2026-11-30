import { Card, Button, Space, Input, AutoComplete, Tag } from 'antd';
import { SearchOutlined, SyncOutlined } from '@ant-design/icons';

const RealtimeWorkbenchTools = ({
  searchOptions,
  searchSymbol,
  onSearch,
  onViewSymbol,
  onAddSymbol,
  canViewSymbol,
  canAddSymbol,
  marketSentiment,
  marketMoodLoading,
  marketMoodError,
  onRefreshMarketMood,
  overviewSummary,
  overviewPrimaryStats,
}) => (
  <div className="app-page-section-block">
    <div className="app-page-section-kicker">工作台工具</div>
    <div className="realtime-overview-grid">
      <Card
        className="realtime-search-card"
        style={{
          borderRadius: 24,
          border: '1px solid var(--border-color)',
          boxShadow: '0 14px 34px rgba(15, 23, 42, 0.06)',
        }}
      >
        <div className="realtime-block-title">搜索标的</div>
        <Space.Compact className="realtime-search-compact" style={{ width: '100%', marginTop: 14 }}>
          <AutoComplete
            style={{ flex: 1, minWidth: 0 }}
            options={searchOptions}
            value={searchSymbol}
            onChange={onSearch}
          >
            <Input
              aria-label="标的搜索"
              name="symbol_search"
              autoComplete="off"
              placeholder="代码或名称，例如 600519.SS、AAPL、纳指"
              prefix={<SearchOutlined />}
              allowClear
              size="large"
            />
          </AutoComplete>
          <Button size="large" aria-label="查看" disabled={!canViewSymbol} onClick={onViewSymbol}>查看</Button>
          <Button type="primary" size="large" aria-label="加入" disabled={!canAddSymbol} onClick={onAddSymbol}>加入</Button>
        </Space.Compact>
      </Card>

      <Card
        className="realtime-overview-card"
        style={{
          borderRadius: 24,
          border: '1px solid var(--border-color)',
          boxShadow: '0 14px 34px rgba(15, 23, 42, 0.06)',
        }}
      >
        <div className="realtime-block-title">市场概览</div>
        <div className="realtime-block-subtitle">先看覆盖面、涨跌分布与情绪状态，再进入主看盘区处理细节。</div>
        <div className="realtime-overview-brief">
          <div className="realtime-overview-brief__label">
            市场情绪
            {marketSentiment.source === 'tushare' && (
              <Tag color="blue" style={{ marginLeft: 8 }}>Tushare 盘后</Tag>
            )}
            <Button
              type="text"
              size="small"
              icon={<SyncOutlined spin={marketMoodLoading} />}
              onClick={onRefreshMarketMood}
              style={{ marginLeft: 4, paddingInline: 4 }}
            >
              更新
            </Button>
          </div>
          <div className="realtime-overview-brief__value">{marketSentiment.label}</div>
          <div className="realtime-overview-brief__detail">{overviewSummary}</div>
          {marketMoodError && marketSentiment.source !== 'tushare' && (
            <div className="realtime-overview-brief__detail">
              Tushare 盘后情绪暂不可用，已使用当前分组样本。
            </div>
          )}
        </div>
        <div className="realtime-overview-stats realtime-overview-stats--compact">
          {overviewPrimaryStats.map((item) => (
            <div key={item.key} className={`realtime-overview-stat realtime-overview-stat--${item.tone}`}>
              <div className="realtime-overview-stat__label">{item.label}</div>
              <div className="realtime-overview-stat__value">{item.value}</div>
              <div className="realtime-overview-stat__detail">{item.detail}</div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  </div>
);

export default RealtimeWorkbenchTools;
