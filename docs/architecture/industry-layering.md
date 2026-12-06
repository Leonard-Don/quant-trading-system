# Industry Domain — Layering Charter

行业热度模块的领域分析、运行时编排与 HTTP 路由分层如下。

## 速查表

| 文件 | 角色 | 职责 |
|------|------|------|
| `src/analytics/industry_analyzer.py` | 领域分析核心 | 给一个 provider，返回行业排名 / 热力图 / 趋势 / 轮动等纯领域计算结果 |
| `src/analytics/industry_stock_details.py` | 字段规范化辅助 | 把 provider 返回的股票字段统一形状（normalize / merge / backfill） |
| `backend/app/services/industry/runtime.py` | 编排、缓存与调度 | 缓存键、in-flight 去重、prewarm、payload 序列化、磁盘持久化、fallback 兜底 |
| `backend/app/api/v1/endpoints/industry/` | HTTP 路由 | 热力图、龙头股和轮动路由直接调用 runtime |

## 调用链

```text
HTTP request
    │
    ▼
backend/app/api/v1/endpoints/industry/{heatmap,leaders,rotation}.py
    │
    ▼
backend/app/services/industry/runtime.py
    │  缓存 / 调度 / 预热 / payload 组装 / 持久化 / fallback
    │
    ▼
src/analytics/industry_analyzer.py
    │  9 个公共方法 (rank_industries / cluster_hot_industries /
    │   get_industry_heatmap_data / get_industry_trend /
    │   get_industry_rotation / analyze_money_flow /
    │   calculate_industry_historical_volatility /
    │   calculate_industry_momentum / build_rank_score_breakdown)
    │
    ▼
src/data/providers/* (akshare / sina_ths / yahoo / ...)
```

## 三层各自该 / 不该做什么

### `src/analytics/industry_analyzer.py` (领域核心)

✅ **该做**：行业排名打分、聚类、热力图数据源构造、趋势/轮动/资金流计算、波动率与动量等**纯函数式领域算法**。给定 provider 与参数，返回 DataFrame 或 dict。

❌ **不该做**：HTTP 概念、缓存、prewarm、调度、payload 序列化、错误响应封装。该层不知道自己在哪里被调用。

### `backend/app/services/industry/runtime.py` (编排层)

✅ **该做**：

- 缓存（`_endpoint_cache`、`_parity_cache`、`_heatmap_history`）的读写、stale 兜底
- 在 ThreadPoolExecutor 上调度 prewarm / 后台计算
- 多次请求同一资源时的 in-flight 去重
- 把领域返回的 DataFrame 变成 Pydantic response 模型
- Yahoo / 备用 provider 的降级 fallback
- 磁盘持久化 (`_load_heatmap_history_from_disk` / `_persist_heatmap_history_to_disk`)

❌ **不该做**：领域算法（要调用 `IndustryAnalyzer`，不要在这里重写排名公式）；HTTP 层概念（不要在这里写 `HTTPException`，由 endpoint 层把抛出的结构化错误翻译成 HTTP 状态码）。

### `backend/app/api/v1/endpoints/industry/` (HTTP)

✅ **该做**：

- 真正的 `@router.get(...)` 装饰路由
- 把 runtime 抛出的领域错误翻译成 `HTTPException` / `JSONResponse`

❌ **不该做**：在路由函数体内做缓存、调度或领域计算。这些应该委托给 runtime helper。

## 修改本模块时的检查点

- HTTP 行为用 `TestClient` 验证。需要替换 provider、缓存或调度依赖时，在实际读取该依赖的模块上使用 `monkeypatch`。
- 改 `industry_analyzer.py` → 跑 `tests/unit/test_industry_analyzer.py` + `tests/unit/test_industry_analyzer_fast_path.py`
- 改 `runtime.py` → 跑 `tests/unit/test_industry_leader_endpoint.py` + `tests/unit/test_runtime_state.py` + `tests/unit/test_industry_stock_details.py`
- 改 `endpoints/industry/` → 跑 `tests/unit/test_industry_rotation_endpoint_exceptions.py`、`tests/integration/test_api.py` 和上述测试
