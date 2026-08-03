FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    TRADEGRAPH_MODE=development \
    CHRONOS_PROVIDER=local \
    CHRONOS_MODEL_ID=amazon/chronos-2 \
    CHRONOS_MODEL_REVISION=29ec3766d36d6f73f0696f85560a422f50e8498c \
    CHRONOS_DEVICE=cpu

WORKDIR /app

COPY requirements.txt .

# Install the CPU PyTorch wheel first. The Chronos package then reuses it.
RUN python -m pip install --no-cache-dir \
        --index-url https://download.pytorch.org/whl/cpu \
        "torch>=2.2,<3" \
    && python -m pip install --no-cache-dir -r requirements.txt

COPY tradegraph_forecast ./tradegraph_forecast

EXPOSE 8000

CMD ["uvicorn", "tradegraph_forecast.app:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "1"]
