# TradeGraph Forecast

FastAPI microservice for conditional probabilistic FX forecasting. The provider
is selected explicitly:

- `local`: official `chronos-forecasting==2.3.1` and
  `amazon/chronos-2`
- `mock`: deterministic demo/test random-walk output, clearly labeled as mock

A local provider initialization or model-download failure never changes the
provider to mock. The service stays diagnosable through a `503` health response,
and forecast calls return `chronos_unavailable`.

## Requirements

- Python 3.10+
- For local inference, practical memory of 6–8 GB is recommended
- The first local start downloads a roughly 478 MB checkpoint unless it is
  already cached

The pinned defaults are:

```text
chronos-forecasting=2.3.1
model=amazon/chronos-2
revision=29ec3766d36d6f73f0696f85560a422f50e8498c
device=cpu
```

## Run

```bash
cd services/tradegraph-forecast
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements-dev.txt
uvicorn tradegraph_forecast.app:app --host 127.0.0.1 --port 8000
```

For an explicit lightweight demo:

```bash
TRADEGRAPH_MODE=demo CHRONOS_PROVIDER=mock \
  uvicorn tradegraph_forecast.app:app --host 127.0.0.1 --port 8000
```

Mock is rejected unless `TRADEGRAPH_MODE` is `demo` or `test`.

For offline local inference, pre-populate the Hugging Face cache and set:

```bash
CHRONOS_PROVIDER=local
CHRONOS_LOCAL_FILES_ONLY=true
CHRONOS_CACHE_DIR=/models/huggingface
```

Alternatively, `CHRONOS_MODEL_ID` may point to a local model directory. Keep the
model revision and artifact checksum in the system provenance registry.

## API

### `GET /health`

Local ready response:

```json
{
  "status": "ready",
  "provider": "local",
  "ready": true,
  "isMock": false,
  "modelId": "amazon/chronos-2",
  "modelRevision": "29ec3766d36d6f73f0696f85560a422f50e8498c",
  "packageVersion": "2.3.1",
  "device": "cpu",
  "error": null
}
```

If local initialization fails, this endpoint returns HTTP 503 with
`provider=local`; it does not report mock readiness.

### `POST /forecast`

```json
{
  "itemId": "USD/KRW",
  "timestamps": [
    "2026-07-20T00:00:00Z",
    "2026-07-21T00:00:00Z",
    "2026-07-22T00:00:00Z",
    "2026-07-23T00:00:00Z",
    "2026-07-24T00:00:00Z"
  ],
  "target": [1382.1, 1380.4, 1388.2, 1390.1, 1387.6],
  "pastCovariates": {
    "event_intensity": [0, 0, 0.2, 0.4, 0.3],
    "scheduled_policy": [false, false, false, true, false]
  },
  "futureCovariates": {
    "scheduled_policy": [false, true, false]
  },
  "predictionLength": 3,
  "frequency": "D",
  "evidenceIds": ["evidence:policy-calendar:2026-07"],
  "covariateFrameId": "kg2ts:usdkrw:2026-07-24:v1"
}
```

`futureTimestamps` is optional. When omitted it is generated directly after the
last historical timestamp using `frequency`.

Validation rules mirror the official Chronos-2 API:

- At least five observed target values; the latest must be observed.
- FX targets must be finite and greater than zero.
- Historical timestamps must be unique, ordered, and regular at `frequency`.
- Every past covariate has exactly the historical target length.
- Every future covariate has exactly `predictionLength` values.
- Future covariate keys are a subset of past covariate keys.
- A covariate is consistently numeric, string, or boolean.
- Maximum context is 8192 and maximum prediction length is 1024.

For market holidays, resample to the chosen regular calendar and retain an
explicit observation/missing flag. `predictionLength` is a number of time
steps, while response `horizonDays` contains calendar-day offsets from `asOf`.

The result contains native p10/p50/p90 quantiles. Chronos-2 does not return an
OOD score or calibrated model confidence, so this service returns confidence
`0` with a diagnostic method explaining that rolling backtests are required.
Those values must be produced by the ensemble/calibration layer, not invented
by this adapter.

### `POST /forecast/scenarios`

```json
{
  "base": {
    "itemId": "USD/KRW",
    "timestamps": [
      "2026-07-20T00:00:00Z",
      "2026-07-21T00:00:00Z",
      "2026-07-22T00:00:00Z",
      "2026-07-23T00:00:00Z",
      "2026-07-24T00:00:00Z"
    ],
    "target": [1382.1, 1380.4, 1388.2, 1390.1, 1387.6],
    "pastCovariates": {
      "scheduled_policy": [false, false, false, true, false]
    },
    "predictionLength": 3,
    "frequency": "D",
    "evidenceIds": [],
    "covariateFrameId": "kg2ts:usdkrw:2026-07-24:v1"
  },
  "scenarios": [
    {
      "scenarioId": "baseline",
      "futureCovariates": {
        "scheduled_policy": [false, false, false]
      }
    },
    {
      "scenarioId": "scheduled-announcement",
      "futureCovariates": {
        "scheduled_policy": [false, true, false]
      },
      "evidenceIds": ["evidence:scheduled-announcement"]
    }
  ]
}
```

Scenario values are assumptions or already-known schedules. They must not be
stored as observed future macroeconomic values.

## Tests

Tests do not download Chronos-2 and run against the explicit mock or a failed
local loader:

```bash
pytest -q
```

## Docker

```bash
docker build -t tradegraph-forecast services/tradegraph-forecast
docker run --rm -p 8000:8000 \
  -e TRADEGRAPH_MODE=demo \
  -e CHRONOS_PROVIDER=mock \
  tradegraph-forecast
```

Use one Uvicorn worker for local inference. Each additional worker loads another
copy of the model.
